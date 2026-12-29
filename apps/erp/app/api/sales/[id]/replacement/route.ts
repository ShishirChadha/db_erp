import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { resolveEffectiveSkuId } from '@/lib/effective-sku'
import { checkPeriodLock } from '@/lib/period-lock'

// GET /api/sales/[id]/replacement -- the Replacement Job this sale belongs to, if
// any, read from either side: on the NEW unit's sale ("this laptop replaced X")
// or on the OLD unit's voided sale ("this laptop was replaced by Y").
//
// Exists because a replacement voids the old sale (lib/rma.ts) and folds its
// paid amount into one payment row on the new sale, so the ledger alone showed
// neither which laptop went back, what it cost, nor how much of the new sale's
// payment was fresh money. The GST side matters as much: the old sale's invoice
// stays live after the void, and it needs a credit note (CGST s.34) before the
// new laptop is invoiced at full value, or both bills land in GSTR-1.
//
// Read-only and selling-price only (no cost/vendor), so the same page grants
// as GET /api/sales/[id].

type Unit = { serial_number: string | null; description: string | null }

async function describeUnits(assetIds: string[]): Promise<Map<string, Unit>> {
  const out = new Map<string, Unit>()
  if (!assetIds.length) return out
  const { data: assets } = await supabaseAdmin
    .from('asset_ledger')
    .select('id, serial_number, sku_id, current_sku_id, purchase_order_items(sku_id)')
    .in('id', assetIds)
  const skuIds = [...new Set((assets || []).map((a: any) => resolveEffectiveSkuId(a)).filter(Boolean))] as string[]
  const { data: skus } = skuIds.length
    ? await supabaseAdmin.from('sku_master').select('id, sku_description, full_sku_code').in('id', skuIds)
    : { data: [] as any[] }
  const skuById = new Map((skus || []).map((s: any) => [s.id, s]))
  for (const a of assets || []) {
    const sku = skuById.get(resolveEffectiveSkuId(a as any) || '')
    out.set(a.id, { serial_number: a.serial_number, description: sku?.sku_description || sku?.full_sku_code || null })
  }
  return out
}

const SALE_COLS = 'id, asset_ledger_id, customer_id, sale_date, original_sold_date, sale_base_price, sale_gst, sale_total, amount_paid, payment_account, invoice_id, invoice_number, finalized, is_deleted, created_at'

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser(req)
  if (!hasPageAccess(sessionUser, ['live_stock', 'sales', 'stock'])) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const { id } = await params
  const { data: sale } = await supabaseAdmin.from('sales').select(SALE_COLS).eq('id', id).maybeSingle()
  if (!sale) return NextResponse.json({ error: 'Sale not found' }, { status: 404 })
  if (!sale.asset_ledger_id) return NextResponse.json({ replacement: null })

  const JOB_COLS = 'id, job_number, job_date, status, problem_description, is_own_stock, asset_id, replacement_asset_id, customer_device_description, customer_device_serial, customer_id, created_at'

  // NEW side: the job that handed this unit out. The replacement sale is inserted
  // right after its job row, so the job is the newest one created before the sale.
  const { data: asNew } = await supabaseAdmin
    .from('replacement_jobs').select(JOB_COLS)
    .eq('replacement_asset_id', sale.asset_ledger_id)
    .eq('customer_id', sale.customer_id)
    .lte('created_at', sale.created_at)
    .order('created_at', { ascending: false }).limit(1).maybeSingle()

  // OLD side: the job that took this unit back -- the first one opened after this
  // sale. Only counts if this sale was that unit's live sale at the time (no newer
  // sale of the same unit in between).
  let job = asNew
  let role: 'new' | 'old' = 'new'
  if (!job) {
    const { data: asOld } = await supabaseAdmin
      .from('replacement_jobs').select(JOB_COLS)
      .eq('asset_id', sale.asset_ledger_id)
      .gt('created_at', sale.created_at)
      .order('created_at', { ascending: true }).limit(1).maybeSingle()
    if (asOld) {
      const { count } = await supabaseAdmin
        .from('sales').select('id', { count: 'exact', head: true })
        .eq('asset_ledger_id', sale.asset_ledger_id)
        .gt('created_at', sale.created_at).lt('created_at', asOld.created_at)
      if (!count) { job = asOld; role = 'old' }
    }
  }
  if (!job) return NextResponse.json({ replacement: null })

  // Both sales of the swap.
  let oldSale: any = null
  let newSale: any = null
  if (role === 'new') {
    newSale = sale
    if (job.is_own_stock && job.asset_id) {
      const { data } = await supabaseAdmin
        .from('sales').select(SALE_COLS)
        .eq('asset_ledger_id', job.asset_id).lt('created_at', job.created_at)
        .order('created_at', { ascending: false }).limit(1).maybeSingle()
      oldSale = data
    }
  } else {
    oldSale = sale
    const { data } = await supabaseAdmin
      .from('sales').select(SALE_COLS)
      .eq('asset_ledger_id', job.replacement_asset_id).gte('created_at', job.created_at)
      .order('created_at', { ascending: true }).limit(1).maybeSingle()
    newSale = data
  }

  const units = await describeUnits([job.asset_id, job.replacement_asset_id].filter(Boolean) as string[])
  const oldUnit = job.is_own_stock && job.asset_id
    ? { own_stock: true, ...(units.get(job.asset_id) || { serial_number: null, description: null }) }
    : { own_stock: false, serial_number: job.customer_device_serial || null, description: job.customer_device_description || null }
  const newUnit = units.get(job.replacement_asset_id) || { serial_number: null, description: null }

  const salesIds = [oldSale?.id, newSale?.id].filter(Boolean) as string[]
  const invoiceIds = [oldSale?.invoice_id, newSale?.invoice_id].filter(Boolean) as string[]
  const [{ data: payments }, { data: invoices }, { data: creditNotes }, { count: oldLineCount }] = await Promise.all([
    salesIds.length
      ? supabaseAdmin.from('sale_payments').select('sale_id, amount, payment_account, recorded_at').in('sale_id', salesIds).order('recorded_at', { ascending: true })
      : Promise.resolve({ data: [] as any[] }),
    invoiceIds.length
      ? supabaseAdmin.from('invoices').select('id, invoice_number, invoice_date, status, entity_key, grand_total').in('id', invoiceIds)
      : Promise.resolve({ data: [] as any[] }),
    oldSale?.invoice_id
      ? supabaseAdmin.from('invoices').select('id, invoice_number, invoice_date, status, grand_total').eq('credit_note_of_invoice_id', oldSale.invoice_id).eq('is_deleted', false).order('invoice_date')
      : Promise.resolve({ data: [] as any[] }),
    // Is the returned laptop's own line still on its invoice? A void never touches
    // the invoice, so after a re-bill (Move invoice) the line can linger next to the
    // new laptop's -- DBI2026/27-00828 had exactly that.
    oldSale?.invoice_id
      ? supabaseAdmin.from('invoice_items').select('id', { count: 'exact', head: true })
          .eq('invoice_id', oldSale.invoice_id)
          .or(`sale_id.eq.${oldSale.id}${job.asset_id ? `,and(sale_id.is.null,ledger_asset_id.eq.${job.asset_id})` : ''}`)
      : Promise.resolve({ count: 0 }),
  ])
  const invById = new Map((invoices || []).map((i: any) => [i.id, i]))

  // Money: what the old sale had collected is carried into the new sale as part of
  // its first payment row (one row, dated the replacement day when a top-up came
  // with it). Everything on the new sale beyond that carry-over is fresh money.
  const oldPayments = (payments || []).filter((p: any) => p.sale_id === oldSale?.id)
  const carriedOver = oldSale ? Number(oldSale.amount_paid) || 0 : 0
  let carryLeft = carriedOver
  const topUps: Array<{ amount: number; date: string; payment_account: string | null }> = []
  for (const p of (payments || []).filter((p: any) => p.sale_id === newSale?.id)) {
    const amt = Number(p.amount) || 0
    const fromCarry = Math.min(amt, carryLeft)
    carryLeft -= fromCarry
    const fresh = Math.round((amt - fromCarry) * 100) / 100
    if (fresh > 0.005) topUps.push({ amount: fresh, date: String(p.recorded_at).slice(0, 10), payment_account: p.payment_account })
  }

  // GST: does the old invoice still need a credit note?
  const oldInvoice = oldSale?.invoice_id ? invById.get(oldSale.invoice_id) || null : null
  let oldInvoiceFiled = false
  if (oldInvoice) {
    oldInvoiceFiled = (await checkPeriodLock('sales', oldInvoice.invoice_date, oldInvoice.entity_key)).locked
  }
  const credited = (creditNotes || []).reduce((s: number, c: any) => s + (Number(c.grand_total) || 0), 0)
  const oldTotal = Number(oldSale?.sale_total) || 0
  const newTotal = Number(newSale?.sale_total) || 0
  let gstAction: 'credit_note_needed' | 'credited' | 'same_invoice' | 'free_swap' | 'old_not_invoiced' | 'not_gst' | 'no_old_sale'
  if (!oldSale) gstAction = 'no_old_sale'
  else if (!(Number(oldSale.sale_gst) > 0)) gstAction = 'not_gst'
  else if (!oldInvoice) gstAction = 'old_not_invoiced'
  else if (newSale?.invoice_id && newSale.invoice_id === oldSale.invoice_id) gstAction = 'same_invoice'
  else if (credited >= oldTotal - 0.5) gstAction = 'credited'
  else if (newSale && newTotal <= 0.005) gstAction = 'free_swap'
  else gstAction = 'credit_note_needed'

  const r2 = (n: number) => Math.round(n * 100) / 100
  const saleOut = (s: any) => s && ({
    id: s.id,
    sale_date: s.sale_date,
    original_sold_date: s.original_sold_date,
    base: Number(s.sale_base_price) || 0,
    gst: Number(s.sale_gst) || 0,
    total: Number(s.sale_total) || 0,
    amount_paid: Number(s.amount_paid) || 0,
    is_deleted: !!s.is_deleted,
    invoice: s.invoice_id && invById.get(s.invoice_id)
      ? { id: s.invoice_id, number: invById.get(s.invoice_id).invoice_number, date: invById.get(s.invoice_id).invoice_date }
      : s.invoice_number ? { id: null, number: s.invoice_number, date: null } : null,
  })

  return NextResponse.json({
    replacement: {
      role,
      job: { id: job.id, job_number: job.job_number, job_date: job.job_date, status: job.status, problem_description: job.problem_description },
      old_unit: oldUnit,
      new_unit: newUnit,
      old_sale: saleOut(oldSale),
      new_sale: saleOut(newSale),
      old_paid_on: oldPayments[0] ? String(oldPayments[0].recorded_at).slice(0, 10) : null,
      carried_over: carriedOver,
      top_ups: topUps,
      top_up_total: r2(topUps.reduce((s, t) => s + t.amount, 0)),
      balance_due: newSale ? r2(Math.max(0, newTotal - (Number(newSale.amount_paid) || 0))) : 0,
      price_difference: oldSale && newSale ? r2(newTotal - oldTotal) : null,
      gst_difference: oldSale && newSale ? r2((Number(newSale.sale_gst) || 0) - (Number(oldSale.sale_gst) || 0)) : null,
      old_invoice_filed: oldInvoiceFiled,
      old_line_on_invoice: (oldLineCount || 0) > 0,
      credit_notes: (creditNotes || []).map((c: any) => ({ id: c.id, number: c.invoice_number, date: c.invoice_date, total: Number(c.grand_total) || 0 })),
      gst_action: gstAction,
    },
  })
}
