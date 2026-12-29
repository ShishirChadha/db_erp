import { supabaseAdmin } from './supabase/service'
import { appendSalesToInvoice, resolveEntityKey } from './invoice-finalize'
import { invoicePeriodBlock, moveInvoiceToCustomer } from './invoice-customer'
import { logFieldCorrections } from './field-corrections'
import { logAuditEvent } from './audit-log'

// Move Invoice (owner, Invoices page): re-bill an existing invoice -- keep its number
// and date, give it a customer and a set of that customer's sales. Built after
// DBI2026/27-00820/00822 (2026-12-30): two Zoho numbers had been recorded against the
// wrong sales, and the only fix was by hand, because removing an invoice's LAST item
// is refused (DELETE /api/invoices/[id]/items/[saleId]) and recording a Zoho number
// can only append to an invoice of the same customer.
//
// What it does, in an order that never leaves the invoice empty:
//   1. customer changes -> re-snapshot the customer block + place of supply
//      (moveInvoiceToCustomer, the same step a sale's customer edit uses);
//   2. add the chosen sales that aren't on it yet (appendSalesToInvoice, the same
//      line building as Generate / Record Zoho Invoice);
//   3. take off the sales that weren't chosen: their lines go, the sales go back to
//      "Awaiting Invoice" exactly like Remove-from-invoice does;
//   4. recompute totals from the lines that are left;
//   5. optionally put the taken-off sales on another invoice of THEIR customer
//      (release_to), e.g. the old customer's other invoice.
// Price, payments and stock never change -- only which invoice a sale is on.

export interface MoveSaleRow {
  id: string
  sale_date: string | null
  customer_id: string | null
  customer_name: string | null
  label: string
  serial_number: string | null
  asset_number: string | null
  sale_total: number
  payment_status: string | null
  on_this_invoice: boolean
}

export interface MoveOptions {
  invoice: {
    id: string
    invoice_number: string
    invoice_date: string
    entity_key: string
    customer_id: string | null
    customer_name: string | null
    place_of_supply: string | null
  }
  /** Live sales on the invoice now. */
  current: MoveSaleRow[]
  /** The chosen customer's sales that could go on it: un-invoiced, same entity, not voided. */
  candidates: MoveSaleRow[]
  /** Voided sales (unit returned or replaced) whose lines are still on the invoice -- a
   *  move always takes those lines off. */
  voided: MoveSaleRow[]
  /** Why this invoice can't be moved at all, or null. */
  blocked: string | null
}

const SALE_COLUMNS = `id, sale_date, customer_id, customer_name, asset_number, serial_number, asset_description, sku, brand,
  sale_total, payment_status, payment_account, finalized, invoice_id, is_deleted, accessory_id, asset_ledger_id,
  repair_job_id, rental_agreement_id,
  unit:asset_ledger!sales_asset_ledger_id_fkey(serial_number, sku_master!purchase_order_asset_mapping_sku_id_fkey(sku_description)),
  accessory:sku_master!sales_accessory_id_fkey(sku_description)`

function toRow(s: any, invoiceId: string): MoveSaleRow {
  const unitSku = s.unit?.sku_master?.sku_description
  const label = (unitSku || s.accessory?.sku_description || s.asset_description || [s.brand, s.sku].filter(Boolean).join(' ')
    || (s.repair_job_id ? 'Repair job' : s.rental_agreement_id ? 'Rental charge' : 'Sale')).replace(/\s+/g, ' ').trim()
  return {
    id: s.id,
    sale_date: s.sale_date,
    customer_id: s.customer_id,
    customer_name: s.customer_name,
    label,
    serial_number: s.serial_number || s.unit?.serial_number || null,
    asset_number: s.asset_number,
    sale_total: Number(s.sale_total) || 0,
    payment_status: s.payment_status,
    on_this_invoice: s.invoice_id === invoiceId,
  }
}

async function invoiceBlock(inv: any): Promise<string | null> {
  if (inv.is_deleted) return 'This invoice is deleted.'
  if (inv.invoice_type === 'credit_note') return "A credit note can't be moved -- it follows the invoice it credits."
  const { count } = await supabaseAdmin.from('invoices').select('id', { count: 'exact', head: true })
    .eq('credit_note_of_invoice_id', inv.id).eq('is_deleted', false)
  if (count) return 'This invoice has a credit note against it, so it can no longer be re-billed.'
  return invoicePeriodBlock(inv.entity_key, inv.invoice_date)
}

export async function loadMoveOptions(invoiceId: string, customerId: string | null): Promise<MoveOptions | null> {
  const { data: inv } = await supabaseAdmin.from('invoices').select('*').eq('id', invoiceId).maybeSingle()
  if (!inv) return null
  const forCustomer = customerId || inv.customer_id

  const [{ data: current }, { data: open }, blocked, voided] = await Promise.all([
    supabaseAdmin.from('sales').select(SALE_COLUMNS).eq('invoice_id', invoiceId).eq('is_deleted', false)
      .order('sale_date', { ascending: false }),
    forCustomer
      ? supabaseAdmin.from('sales').select(SALE_COLUMNS).eq('customer_id', forCustomer).eq('is_deleted', false)
          .eq('finalized', false).is('invoice_id', null)
          .order('sale_date', { ascending: false }).order('created_at', { ascending: false }).limit(200)
      : Promise.resolve({ data: [] as any[] }),
    invoiceBlock(inv),
    voidedSalesWithLines(invoiceId, SALE_COLUMNS),
  ])

  return {
    invoice: {
      id: inv.id, invoice_number: inv.invoice_number, invoice_date: inv.invoice_date, entity_key: inv.entity_key,
      customer_id: inv.customer_id, customer_name: inv.customer_name, place_of_supply: inv.place_of_supply,
    },
    current: (current || []).map((s) => toRow(s, invoiceId)),
    candidates: (open || [])
      .filter((s: any) => resolveEntityKey(s.payment_account) === inv.entity_key)
      .map((s) => toRow(s, invoiceId)),
    voided: voided.map((s) => toRow(s, invoiceId)),
    blocked,
  }
}

// A void (or a customer return / replacement, which voids the old sale -- lib/rma.ts)
// leaves the sale's line on its invoice: voiding never touches the invoice. That line
// is a laptop that came back, so it must not stay on the bill. Found on
// DBI2026/27-00828 (2026-12-30): a replaced unit's line sat next to its replacement's.
// Only voided sales that still have a line here count; the sale keeps its
// invoice_id/invoice_number as history (that is how the Sales Ledger's Replacement
// section sees the invoice was re-billed to the new unit).
async function voidedSalesWithLines(invoiceId: string, columns: string): Promise<any[]> {
  const [{ data: sales }, { data: items }] = await Promise.all([
    supabaseAdmin.from('sales').select(columns).eq('invoice_id', invoiceId).eq('is_deleted', true),
    supabaseAdmin.from('invoice_items').select('sale_id, ledger_asset_id').eq('invoice_id', invoiceId),
  ])
  const lineSales = new Set((items || []).map((it: any) => it.sale_id).filter(Boolean))
  const lineAssets = new Set((items || []).filter((it: any) => !it.sale_id).map((it: any) => it.ledger_asset_id).filter(Boolean))
  return ((sales || []) as any[]).filter((s) => lineSales.has(s.id) || (s.asset_ledger_id && lineAssets.has(s.asset_ledger_id)))
}

// Invoice totals from whatever lines are on it. `subtotal` is the GST return's taxable
// value, so a 0%-GST line is left out of it but kept in grand_total -- the same formula
// as DELETE /api/invoices/[id]/items/[saleId].
export async function recomputeInvoiceTotals(invoiceId: string): Promise<string | null> {
  const [{ data: items }, { data: linked }] = await Promise.all([
    supabaseAdmin.from('invoice_items').select('rate, quantity, gst_rate, cgst_amount, sgst_amount, igst_amount, amount').eq('invoice_id', invoiceId),
    supabaseAdmin.from('sales').select('payment_status').eq('invoice_id', invoiceId).eq('is_deleted', false),
  ])
  const rows = items || []
  const subtotal = rows.filter((r) => Number(r.gst_rate) > 0).reduce((a, r) => a + Number(r.rate) * Number(r.quantity), 0)
  const totalGst = rows.reduce((a, r) => a + Number(r.cgst_amount || 0) + Number(r.sgst_amount || 0) + Number(r.igst_amount || 0), 0)
  const grandTotal = rows.reduce((a, r) => a + Number(r.amount), 0)
  const allPaid = (linked || []).length > 0 && (linked || []).every((s: any) => s.payment_status === 'paid')
  const { error } = await supabaseAdmin.from('invoices').update({
    subtotal, total_gst: totalGst, grand_total: grandTotal, total_amount: subtotal, gst_total: totalGst,
    payment_status: allPaid ? 'paid' : 'pending',
  }).eq('id', invoiceId)
  return error ? error.message : null
}

// Which invoice lines belong to each sale. Every line made after 2026-09-28 carries
// sale_id (a sale can have more than one); older ones are matched the way
// Remove-from-invoice backfills them (unit, repair job, or accessory + amount), and
// only when exactly one line fits. A bundled line pointing at a removed line is
// cleared by the FK (ON DELETE SET NULL).
async function linesBySale(invoiceId: string, sales: any[]): Promise<
  { error: string } | { lines: Map<string, string[]>; unlinked: number }
> {
  const { data: items } = await supabaseAdmin.from('invoice_items')
    .select('id, sale_id, ledger_asset_id, repair_job_id, accessory_id, amount').eq('invoice_id', invoiceId)
  const all = items || []
  const lines = new Map<string, string[]>()
  const used = new Set<string>()
  for (const s of sales) {
    const direct = all.filter((it) => it.sale_id === s.id)
    if (direct.length) { lines.set(s.id, direct.map((it) => it.id)); direct.forEach((it) => used.add(it.id)); continue }
    const fallback = all.filter((it) => !it.sale_id && !used.has(it.id) && (
      s.asset_ledger_id ? it.ledger_asset_id === s.asset_ledger_id
        : s.repair_job_id ? it.repair_job_id === s.repair_job_id
        : s.accessory_id ? it.accessory_id === s.accessory_id && Math.abs(Number(it.amount) - Number(s.sale_total)) < 0.01
        : false))
    if (fallback.length > 1) return { error: 'More than one line on the invoice could belong to one sale -- remove the extra line by hand first.' }
    if (fallback.length === 1) { lines.set(s.id, [fallback[0].id]); used.add(fallback[0].id) }
  }
  // Lines not belonging to any live sale on the invoice (a charge added by hand, say).
  return { lines, unlinked: all.filter((it) => !used.has(it.id)).length }
}

export interface MoveInvoiceInput {
  invoiceId: string
  customerId: string
  saleIds: string[]
  /** Invoice number to put the taken-off sales on (their customer's), or null to send them back to Awaiting Invoice. */
  releaseToInvoiceNumber: string | null
  reason: string
  actor: { id: string; email?: string | null; role?: string | null }
}

type Fail = { ok: false; status: number; error: string }

export async function moveInvoice(input: MoveInvoiceInput): Promise<
  { ok: true; invoice_number: string; added: number; released: number; released_to: string | null; returned_removed: number } | Fail
> {
  const fail = (status: number, error: string): Fail => ({ ok: false, status, error })
  const { invoiceId, customerId, reason, actor } = input
  const saleIds = [...new Set(input.saleIds.filter(Boolean))]
  if (!reason.trim()) return fail(400, 'Give a reason for moving the invoice.')
  if (!customerId) return fail(400, 'Pick the customer the invoice belongs to.')
  if (!saleIds.length) return fail(400, 'Pick at least one sale for the invoice -- an invoice cannot be empty.')

  const { data: inv } = await supabaseAdmin.from('invoices').select('*').eq('id', invoiceId).maybeSingle()
  if (!inv) return fail(404, 'Invoice not found.')
  const blocked = await invoiceBlock(inv)
  if (blocked) return fail(409, blocked)

  const { data: customer } = await supabaseAdmin.from('customers').select('id, customer_name, is_deleted').eq('id', customerId).maybeSingle()
  if (!customer || customer.is_deleted) return fail(400, 'That customer was not found.')

  const [{ data: current }, { data: chosen }, voidedSales] = await Promise.all([
    supabaseAdmin.from('sales').select('*').eq('invoice_id', invoiceId).eq('is_deleted', false),
    supabaseAdmin.from('sales').select('*').in('id', saleIds),
    voidedSalesWithLines(invoiceId, '*'),
  ])
  if ((chosen || []).length !== saleIds.length) return fail(404, 'One or more of the chosen sales were not found.')
  for (const s of chosen || []) {
    const name = s.serial_number || s.asset_number || s.id.slice(0, 8)
    if (s.is_deleted) return fail(400, `Sale ${name} is voided.`)
    if (s.customer_id !== customerId) return fail(400, `Sale ${name} belongs to ${s.customer_name || 'another customer'}, not ${customer.customer_name}. Change the sale's customer first.`)
    if (resolveEntityKey(s.payment_account) !== inv.entity_key) return fail(400, `Sale ${name} was paid into ${s.payment_account || 'another account'}, so it can't go on a ${inv.entity_key} invoice.`)
    if (s.invoice_id !== invoiceId && (s.finalized || s.invoice_id)) return fail(400, `Sale ${name} is already on invoice ${s.invoice_number || 'another invoice'}. Take it off that one first (or use Move Invoice there).`)
  }

  const currentSales = current || []
  const chosenIds = new Set(saleIds)
  const added = (chosen || []).filter((s) => s.invoice_id !== invoiceId)
  const released = currentSales.filter((s) => !chosenIds.has(s.id))
  const customerChanging = inv.customer_id !== customerId
  if (!customerChanging && !added.length && !released.length && !voidedSales.length) return fail(400, 'Nothing would change.')

  const mapped = await linesBySale(invoiceId, [...currentSales, ...voidedSales])
  if ('error' in mapped) return fail(409, mapped.error)
  const extra = mapped.unlinked
  if (customerChanging && extra) {
    return fail(409, `This invoice has ${extra} extra line${extra === 1 ? '' : 's'} not tied to a sale (a charge added by hand). Remove ${extra === 1 ? 'it' : 'them'} first, and add ${extra === 1 ? 'it' : 'them'} back after the move if needed.`)
  }
  if (customerChanging && inv.eway_bill_number) {
    return fail(409, `This invoice has e-way bill ${inv.eway_bill_number} for the old customer. Clear the e-way bill first.`)
  }

  // Where the taken-off sales go.
  const releaseTo = (input.releaseToInvoiceNumber || '').trim() || null
  let target: any = null
  if (releaseTo) {
    if (!released.length) return fail(400, 'No sale is being taken off this invoice, so there is nothing to put on another one.')
    const { data: t } = await supabaseAdmin.from('invoices').select('*').eq('invoice_number', releaseTo).eq('is_deleted', false).maybeSingle()
    if (!t) return fail(404, `Invoice ${releaseTo} was not found.`)
    if (t.id === invoiceId) return fail(400, 'Pick a different invoice for the taken-off sales.')
    if (t.entity_key !== inv.entity_key) return fail(400, `Invoice ${releaseTo} is a ${t.entity_key} invoice; these sales are ${inv.entity_key}.`)
    const wrong = released.filter((s) => s.customer_id !== t.customer_id)
    if (wrong.length) return fail(400, `Invoice ${releaseTo} is billed to ${t.customer_name || 'another customer'}, but ${wrong.length === released.length ? 'the taken-off sales belong' : `${wrong.length} of the taken-off sales belong`} to ${wrong[0].customer_name || 'someone else'}.`)
    const tBlocked = await invoiceBlock(t)
    if (tBlocked) return fail(409, `Invoice ${releaseTo}: ${tBlocked}`)
    target = t
  }

  // 1. Customer block + place of supply.
  let customerMove: any = null
  if (customerChanging) {
    customerMove = await moveInvoiceToCustomer(invoiceId, customerId)
    if (!customerMove.ok) return fail(500, customerMove.message)
  }

  // 2. Add the new sales, taxed at the invoice's (possibly new) place of supply.
  if (added.length) {
    const { data: posRow } = await supabaseAdmin.from('invoices').select('place_of_supply').eq('id', invoiceId).single()
    const res = await appendSalesToInvoice({
      invoiceId, sales: added, entityKey: inv.entity_key, userId: actor.id, attachmentUrls: [],
      placeOfSupplyOverride: posRow?.place_of_supply ?? null,
    })
    if (!res.ok) return fail(res.status, `Could not add the sales: ${res.error}`)
  }

  // 3a. Lines of voided sales (units that came back) always come off. The sale
  // itself is left as it is -- voided, still naming this invoice as history.
  if (voidedSales.length) {
    const lineIds = voidedSales.flatMap((s) => mapped.lines.get(s.id) || [])
    if (lineIds.length) {
      const { error } = await supabaseAdmin.from('invoice_items').delete().in('id', lineIds)
      if (error) return fail(500, `Taking the returned units' lines off failed: ${error.message}`)
    }
  }

  // 3. Take off the sales that weren't chosen.
  const fieldCorrectionIds: string[] = []
  if (released.length) {
    const lineIds = released.flatMap((s) => mapped.lines.get(s.id) || [])
    if (lineIds.length) {
      const { error } = await supabaseAdmin.from('invoice_items').delete().in('id', lineIds)
      if (error) return fail(500, `The new sales were added, but taking the old lines off failed: ${error.message}`)
    }
    const { error: saleErr } = await supabaseAdmin.from('sales')
      .update({ finalized: false, finalized_by: null, finalized_at: null, invoice_id: null, invoice_number: null })
      .in('id', released.map((s) => s.id))
    if (saleErr) return fail(500, `Lines were taken off, but resetting the sales failed: ${saleErr.message}`)
    for (const s of released) {
      fieldCorrectionIds.push(...await logFieldCorrections('sales', s.id, [
        { field: 'invoice_id', oldValue: invoiceId, newValue: null },
        { field: 'invoice_number', oldValue: inv.invoice_number, newValue: null },
        { field: 'finalized', oldValue: true, newValue: false },
      ], actor.id, reason))
    }
  }

  // 4. Totals from what's left.
  const totalsErr = await recomputeInvoiceTotals(invoiceId)
  if (totalsErr) return fail(500, `Invoice moved, but updating its totals failed: ${totalsErr}`)

  // 5. The taken-off sales onto the other invoice.
  if (target) {
    const { data: fresh } = await supabaseAdmin.from('sales').select('*').in('id', released.map((s) => s.id))
    const res = await appendSalesToInvoice({
      invoiceId: target.id, sales: fresh || [], entityKey: inv.entity_key, userId: actor.id, attachmentUrls: [],
      placeOfSupplyOverride: target.place_of_supply ?? null,
    })
    if (!res.ok) {
      return fail(res.status, `Invoice ${inv.invoice_number} was moved, but putting the taken-off sales on ${target.invoice_number} failed (${res.error}). They are back in Awaiting Invoice -- record them there.`)
    }
    await logAuditEvent({
      actor, actionType: 'update', module: 'invoices', tableName: 'invoices', recordId: target.id,
      recordLabel: target.invoice_number, reason,
      metadata: { appended: true, sale_ids: released.map((s) => s.id), moved_from_invoice: inv.invoice_number },
    })
  }

  await logAuditEvent({
    actor, actionType: 'update', module: 'invoices', tableName: 'invoices', recordId: invoiceId,
    recordLabel: inv.invoice_number, reason, fieldCorrectionIds,
    metadata: {
      move_invoice: true,
      ...(customerChanging ? { customer_from: inv.customer_name, customer_to: customer.customer_name } : {}),
      ...(customerMove?.placeOfSupply ? { place_of_supply: customerMove.placeOfSupply } : {}),
      added_sale_ids: added.map((s) => s.id),
      released_sale_ids: released.map((s) => s.id),
      ...(voidedSales.length ? { voided_lines_removed_for_sale_ids: voidedSales.map((s) => s.id) } : {}),
      released_to: target?.invoice_number ?? null,
    },
  })

  return { ok: true, invoice_number: inv.invoice_number, added: added.length, released: released.length, released_to: target?.invoice_number ?? null, returned_removed: voidedSales.length }
}
