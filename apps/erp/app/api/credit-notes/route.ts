// Credit notes. Owner-only -- this reverses revenue that has already been
// reported, so it is money leaving the business in GST terms.
//
// A credit note is the correct remedy for a sale that has to be undone after
// its invoice went out. Voiding the sale does not retract the invoice, which is
// why /api/sales/[id]/void warns that the two will then disagree; this closes
// that gap.
//
// Amounts are stored POSITIVE, exactly like an invoice. The GSTR-1 cdnr section
// wants positives and the portal derives the reduction itself, while Table 12
// and 3B net via the view's *_signed columns.
import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, isOwner } from '@/lib/auth/session'
import { logAuditEvent } from '@/lib/audit-log'
import { financialYear } from '@db/shared'
import { checkPeriodLock, periodLockedResponse } from '@/lib/period-lock'
import { getInvoicingMode } from '@/lib/invoice-finalize'

export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!isOwner(sessionUser)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  // ?mode_for=<entity>: whether that entity's credit notes are numbered in Zoho
  // (the form then asks for Zoho's number) or by the ERP.
  const modeFor = req.nextUrl.searchParams.get('mode_for')
  if (modeFor) return NextResponse.json({ invoicing_mode: await getInvoicingMode(modeFor) })

  const { data, error } = await supabaseAdmin
    .from('invoices')
    .select('*')
    .eq('invoice_type', 'credit_note')
    .eq('is_deleted', false)
    .order('invoice_date', { ascending: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data ?? [])
}

// A credit note credits either an invoice in the ERP (invoice_id; lines copied from
// it, all or chosen quantities) or one issued before the ERP mirrored Zoho
// (original: number/date/customer typed in, lines entered by hand). Numbering
// follows the entity: while it invoices in Zoho the note is created there and its
// Zoho number recorded verbatim (source 'imported_zoho'); otherwise the ERP mints
// one from its own credit-note series.
//
// GST rules enforced (CGST Act s.34, Rule 53(1A)): not dated before the invoice;
// issued no later than 30 November after the end of the invoice's financial year;
// never more than was invoiced; number <= 16 characters, unique.
export async function POST(req: NextRequest) {
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!isOwner(sessionUser)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const body = await req.json().catch(() => null)
  if (!body?.invoice_id && !body?.original) {
    return NextResponse.json({ error: 'Pick the invoice to credit, or enter the original invoice details.' }, { status: 400 })
  }
  const reason = String(body.reason || '').trim()
  if (!reason) return NextResponse.json({ error: 'A reason is required for a credit note.' }, { status: 400 })
  const creditDate = String(body.credit_note_date || new Date().toISOString().slice(0, 10))
  if (!/^\d{4}-\d{2}-\d{2}$/.test(creditDate)) return NextResponse.json({ error: 'Credit note date is invalid.' }, { status: 400 })
  const r2 = (v: number) => Math.round(v * 100) / 100

  // ---------- The invoice being credited, and the lines ----------
  let original: any = null
  let entityKey: string
  let customer: any
  let origNumber: string
  let origDate: string
  let origTotal: number | null = null
  let rows: any[]

  if (body.invoice_id) {
    const { data, error } = await supabaseAdmin.from('invoices').select('*').eq('id', body.invoice_id).single()
    if (error || !data) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
    original = data
    if (original.invoice_type === 'credit_note') return NextResponse.json({ error: 'You cannot credit a credit note.' }, { status: 400 })
    if (!original.entity_key) {
      return NextResponse.json({ error: 'That invoice has no issuing entity, so a credit note cannot be numbered.' }, { status: 400 })
    }
    entityKey = original.entity_key
    origNumber = original.invoice_number
    origDate = original.invoice_date
    customer = {
      id: original.customer_id, customer_name: original.customer_name, gst_number: original.customer_gst,
      address: original.customer_address, shipping_address: original.shipping_address,
      phone: original.customer_phone, email: original.customer_email,
    }

    const { data: originalItems, error: iErr } = await supabaseAdmin.from('invoice_items').select('*').eq('invoice_id', original.id)
    if (iErr) return NextResponse.json({ error: iErr.message }, { status: 500 })
    if (!originalItems?.length) return NextResponse.json({ error: 'That invoice has no line items to credit.' }, { status: 400 })

    // A partial credit names the lines and quantities to reverse; omitting them
    // credits the whole invoice.
    const selections: Record<string, number> | null = body.items && typeof body.items === 'object' ? body.items : null
    try {
      rows = originalItems
        .map((li) => {
          const qty = selections ? Number(selections[li.id] ?? 0) : Number(li.quantity ?? 1)
          if (!(qty > 0)) return null
          if (qty > Number(li.quantity ?? 1)) throw new Error(`Cannot credit ${qty} of a line that was invoiced ${li.quantity}.`)
          // Tax is re-derived from the credited quantity rather than copied, so a
          // partial credit cannot carry the full invoice's tax.
          const ratio = qty / Number(li.quantity ?? 1)
          const part = (v: any) => r2((Number(v) || 0) * ratio)
          return {
            item_type: li.item_type, description: li.description, hsn_code: li.hsn_code,
            quantity: qty, rate: li.rate, gst_rate: li.gst_rate, gst_type: li.gst_type,
            cgst_amount: part(li.cgst_amount), sgst_amount: part(li.sgst_amount), igst_amount: part(li.igst_amount),
            amount: r2(qty * Number(li.rate ?? 0)),
            sku_id: li.sku_id, accessory_id: li.accessory_id, ledger_asset_id: li.ledger_asset_id,
            asset_number: li.asset_number, repair_job_id: li.repair_job_id,
          }
        })
        .filter(Boolean) as any[]
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: 400 })
    }
  } else {
    const o = body.original
    origNumber = String(o.invoice_number || '').trim()
    origDate = String(o.invoice_date || '').trim()
    entityKey = String(o.entity_key || '').trim()
    if (!origNumber) return NextResponse.json({ error: 'The original invoice number is required.' }, { status: 400 })
    if (!/^\d{4}-\d{2}-\d{2}$/.test(origDate)) return NextResponse.json({ error: 'The original invoice date is required.' }, { status: 400 })
    if (!entityKey) return NextResponse.json({ error: 'Which entity issued the original invoice?' }, { status: 400 })
    if (!o.customer_id) return NextResponse.json({ error: 'Pick the customer the invoice was issued to.' }, { status: 400 })
    if (o.invoice_total != null && o.invoice_total !== '') origTotal = Number(o.invoice_total)

    // An invoice that IS in the ERP must be credited from its own record, so its
    // lines and tax can't be retyped differently.
    const { data: inErp } = await supabaseAdmin.from('invoices').select('id')
      .eq('invoice_number', origNumber).neq('invoice_type', 'credit_note').eq('is_deleted', false).maybeSingle()
    if (inErp) {
      return NextResponse.json({ error: `${origNumber} is in the ERP -- credit it from that invoice instead.`, error_code: 'original_in_erp', invoice_id: inErp.id }, { status: 409 })
    }

    const { data: c } = await supabaseAdmin.from('customers')
      .select('id, customer_name, gst_number, state_code, address, shipping_address, phone, email').eq('id', o.customer_id).single()
    if (!c) return NextResponse.json({ error: 'Customer not found.' }, { status: 404 })
    customer = c

    const { data: ent } = await supabaseAdmin.from('business_profiles').select('state_code').eq('key', entityKey).single()
    // Place of supply as the invoice had it: typed, else the buyer's GSTIN, else their state.
    const pos = String(o.place_of_supply || '').trim() || c.gst_number?.trim().slice(0, 2) || c.state_code || ent?.state_code || null
    const intra = !!ent?.state_code && ent.state_code === pos
    customer.place_of_supply = pos

    const lines: any[] = Array.isArray(o.lines) ? o.lines : []
    rows = []
    for (const [i, l] of lines.entries()) {
      const qty = Number(l.quantity), rate = Number(l.rate), gstRate = Number(l.gst_rate)
      const description = String(l.description || '').trim()
      const hsn = String(l.hsn_code || '').replace(/\s/g, '')
      if (!description) return NextResponse.json({ error: `Line ${i + 1}: a description is required.` }, { status: 400 })
      if (!(qty > 0) || !(rate > 0)) return NextResponse.json({ error: `Line ${i + 1}: quantity and rate must be above zero.` }, { status: 400 })
      if (![0, 0.25, 3, 5, 12, 18, 28, 40].includes(gstRate)) return NextResponse.json({ error: `Line ${i + 1}: ${l.gst_rate}% is not a GST rate.` }, { status: 400 })
      if (hsn && !/^\d{4,8}$/.test(hsn)) return NextResponse.json({ error: `Line ${i + 1}: HSN/SAC must be 4 to 8 digits.` }, { status: 400 })
      const taxable = r2(qty * rate)
      const tax = r2(taxable * gstRate / 100)
      const half = r2(tax / 2)
      rows.push({
        item_type: 'custom', description, hsn_code: hsn || null, quantity: qty, rate, gst_rate: gstRate,
        gst_type: gstRate === 0 ? null : intra ? 'CGST_SGST' : 'IGST',
        cgst_amount: intra ? half : 0, sgst_amount: intra ? r2(tax - half) : 0, igst_amount: intra ? 0 : tax,
        amount: taxable,
      })
    }
  }

  if (rows.length === 0) return NextResponse.json({ error: 'Nothing was selected to credit.' }, { status: 400 })

  const { data: entity } = await supabaseAdmin.from('business_profiles').select('is_gst_registered').eq('key', entityKey).single()
  if (!entity?.is_gst_registered) {
    return NextResponse.json({
      error: 'That entity is not GST registered, so it issues a Bill of Supply rather than a tax invoice and has no credit note to reverse.',
    }, { status: 400 })
  }

  // ---------- GST timing rules ----------
  if (creditDate < origDate) {
    return NextResponse.json({ error: `A credit note can't be dated before the invoice it credits (${origDate}).` }, { status: 400 })
  }
  // s.34(2): declared by 30 November after the end of the invoice's financial year
  // (or the annual return, if filed earlier -- the owner's call, not knowable here).
  const fyEnd = Number(financialYear(new Date(`${origDate}T12:00:00`)).slice(0, 4)) + 1
  const deadline = `${fyEnd}-11-30`
  if (creditDate > deadline) {
    return NextResponse.json({
      error: `Too late: a credit note for an invoice dated ${origDate} had to be issued by ${deadline} (CGST Act s.34(2)).`,
    }, { status: 400 })
  }

  const subtotal = r2(rows.reduce((a, r) => a + Number(r.amount), 0))
  const totalGst = r2(rows.reduce((a, r) => a + Number(r.cgst_amount) + Number(r.sgst_amount) + Number(r.igst_amount), 0))
  const grandTotal = r2(subtotal + totalGst)

  // ---------- Never more than was invoiced ----------
  // Every earlier credit against the same invoice counts, so two partial notes
  // can't together exceed it.
  const { data: earlier } = await supabaseAdmin.from('invoices').select('invoice_number, grand_total')
    .eq('invoice_type', 'credit_note').eq('is_deleted', false)
    .or(original ? `credit_note_of_invoice_id.eq.${original.id}` : `original_invoice_number.eq.${origNumber}`)
  const creditedBefore = (earlier ?? []).reduce((a, e) => a + Number(e.grand_total || 0), 0)
  const cap = original ? Number(original.grand_total) : origTotal
  if (cap != null && creditedBefore + grandTotal > cap + 0.5) {
    return NextResponse.json({
      error: `That would credit ${(creditedBefore + grandTotal).toFixed(2)} in total against an invoice of ${cap.toFixed(2)}`
        + (earlier?.length ? ` (already credited: ${earlier.map((e) => e.invoice_number).join(', ')}).` : '.'),
      error_code: 'over_credit',
    }, { status: 409 })
  }

  const lock = await checkPeriodLock('sales', creditDate, entityKey)
  if (lock.locked) return NextResponse.json(periodLockedResponse(lock), { status: 409 })

  // ---------- Number: Zoho's, or the ERP series ----------
  const mode = await getInvoicingMode(entityKey)
  let number: string
  if (mode === 'external') {
    number = String(body.credit_note_number || '').trim()
    if (!number) {
      return NextResponse.json({
        error: `${entityKey} issues credit notes in Zoho -- create it there and enter Zoho's credit note number.`,
        error_code: 'zoho_number_required',
      }, { status: 400 })
    }
  } else {
    // Minted only after everything above validated, so a bad request can never burn a number.
    const { data: minted, error: nErr } = await supabaseAdmin.rpc('next_document_number', {
      p_entity_key: entityKey, p_doc_type: 'credit_note', p_financial_year: financialYear(new Date(`${creditDate}T12:00:00`)),
    })
    if (nErr) return NextResponse.json({ error: `Could not assign a number: ${nErr.message}` }, { status: 500 })
    number = minted as string
  }
  if (number.length > 16 || !/^[A-Za-z0-9/-]+$/.test(number)) {
    return NextResponse.json({ error: 'A credit note number must be at most 16 characters: letters, digits, / and - only (GST rule 46/53).' }, { status: 400 })
  }
  const { data: clash } = await supabaseAdmin.from('invoices').select('id').eq('invoice_number', number).limit(1)
  if (clash?.length) return NextResponse.json({ error: `The number ${number} is already used.` }, { status: 409 })

  const { data: note, error: cErr } = await supabaseAdmin
    .from('invoices')
    .insert({
      invoice_number: number,
      invoice_date: creditDate,
      invoice_type: 'credit_note',
      entity_key: entityKey,
      credit_note_of_invoice_id: original?.id ?? null,
      original_invoice_number: origNumber,
      original_invoice_date: origDate,
      credit_note_reason: reason,
      customer_id: customer.id,
      customer_name: customer.customer_name,
      customer_gst: customer.gst_number || null,
      customer_address: customer.address || null,
      shipping_address: customer.shipping_address || null,
      customer_phone: customer.phone || null,
      customer_email: customer.email || null,
      place_of_supply: original ? original.place_of_supply : customer.place_of_supply,
      subtotal, total_gst: totalGst, grand_total: grandTotal,
      total_amount: subtotal, gst_total: totalGst,
      status: 'approved',
      payment_status: 'pending',
      source: mode === 'external' ? 'imported_zoho' : 'system_issued',
      created_by: sessionUser.id,
    })
    .select()
    .single()
  if (cErr) return NextResponse.json({ error: cErr.message }, { status: 500 })

  const { error: liErr } = await supabaseAdmin.from('invoice_items').insert(rows.map((r) => ({ ...r, invoice_id: note.id })))
  if (liErr) {
    await supabaseAdmin.from('invoices').delete().eq('id', note.id)
    return NextResponse.json({ error: liErr.message }, { status: 500 })
  }

  await logAuditEvent({
    actor: { id: sessionUser.id, email: sessionUser.email, role: sessionUser.role },
    actionType: 'create', module: 'invoices', tableName: 'invoices',
    recordId: note.id, recordLabel: `${number} (credit note for ${origNumber})`,
    metadata: {
      credited_invoice: origNumber, original_in_erp: !!original, reason,
      partial: !!(original && body.items), grand_total: note.grand_total, numbered_by: mode === 'external' ? 'zoho' : 'erp',
    },
  })

  return NextResponse.json({ credit_note: note, lines: rows.length }, { status: 201 })
}
