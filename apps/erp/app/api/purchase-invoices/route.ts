import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, isOwner } from '@/lib/auth/session'
import { logAuditEvent } from '@/lib/audit-log'
import { withRetry } from '@/lib/db-retry'

// Purchase Invoices carry vendor/cost/GST data -- owner-only, no employee access.
// ---------- GET: list purchase invoices ----------
export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUser(req)
  if (!isOwner(sessionUser)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const { searchParams } = new URL(req.url)
  const po_id = searchParams.get('po_id')
  const payment_status = searchParams.get('payment_status')
  const search = searchParams.get('search')
  const date_from = searchParams.get('date_from')
  const date_to = searchParams.get('date_to')

  let invoiceQuery = supabaseAdmin
    .from('invoices')
    .select('*')
    .eq('invoice_type', 'purchase')
    .order('invoice_date', { ascending: false })

  if (po_id) invoiceQuery = invoiceQuery.eq('po_id', po_id)
  if (payment_status) invoiceQuery = invoiceQuery.eq('payment_status', payment_status)
  if (search) invoiceQuery = invoiceQuery.ilike('invoice_number', `%${search}%`)
  if (date_from) invoiceQuery = invoiceQuery.gte('invoice_date', date_from)
  if (date_to) invoiceQuery = invoiceQuery.lte('invoice_date', date_to)

  const { data: invoices, error } = await withRetry(() => invoiceQuery)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  // Collect unique PO ids
  const poIds = invoices
    .map((inv: any) => inv.po_id)
    .filter((id: string | null): id is string => id !== null)

  let poMap: Record<string, any> = {}
  const lastPaymentByPo = new Map<string, string>()
  if (poIds.length > 0) {
    const { data: pos } = await withRetry(() => supabaseAdmin
      .from('purchase_orders')
      .select('id, po_number, vendor_name')
      .in('id', poIds))

    pos?.forEach((po: any) => {
      poMap[po.id] = po
    })

    // A PI's "payment date" is the vendor_payments ledger for its PO -- vendor
    // payments are recorded once against the PO, not per-invoice.
    const { data: payments } = await withRetry(() => supabaseAdmin
      .from('vendor_payments')
      .select('po_id, paid_on')
      .in('po_id', poIds)
      .order('paid_on', { ascending: false }))
    for (const p of payments || []) {
      if (!lastPaymentByPo.has(p.po_id)) lastPaymentByPo.set(p.po_id, p.paid_on)
    }
  }

  const result = invoices.map((inv: any) => ({
    ...inv,
    purchase_orders: poMap[inv.po_id] || null,
    last_payment_date: inv.po_id ? lastPaymentByPo.get(inv.po_id) || null : null,
  }))

  return NextResponse.json(result)
}

// ---------- POST: create a purchase invoice ----------
export async function POST(req: NextRequest) {
  const sessionUser = await getSessionUser(req)
  if (!isOwner(sessionUser)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const body = await req.json()
  const {
    po_id,
    invoice_number,
    invoice_date,
    total_amount,
    gst_total,
    grand_total,
    payment_status = 'pending',
    notes,
    attachment_urls = [],
  } = body

  // Basic validation
  // gst_total may be 0 (a non-GST bill); only a missing value is an error.
  if (!po_id || !invoice_number || !invoice_date || total_amount == null || gst_total == null || !grand_total) {
    return NextResponse.json(
      { error: 'Missing required fields: po_id, invoice_number, invoice_date, total_amount, gst_total, grand_total' },
      { status: 400 }
    )
  }

  // Check if an invoice already exists for this PO
const { data: existingInvoice } = await supabaseAdmin
  .from('invoices')
  .select('id')
  .eq('po_id', po_id)
  .eq('invoice_type', 'purchase')
  .single()

if (existingInvoice) {
  return NextResponse.json(
    { error: 'An invoice already exists for this Purchase Order.' },
    { status: 409 }  // Conflict
  )
}

  // Verify the PO exists
  const { data: po } = await supabaseAdmin
    .from('purchase_orders')
    .select('po_status')
    .eq('id', po_id)
    .single()

  if (!po) {
    return NextResponse.json({ error: 'Purchase Order not found' }, { status: 404 })
  }

  // Insert the invoice
  const { data: invoice, error: invErr } = await supabaseAdmin
    .from('invoices')
    .insert({
      po_id,
      invoice_type: 'purchase',
      invoice_number,
      invoice_date,
      total_amount,
      gst_total,
      grand_total,
      payment_status,
      notes,
      attachment_urls,
    })
    .select()
    .single()

  if (invErr) {
    return NextResponse.json({ error: invErr.message }, { status: 500 })
  }

  // Optionally update PO status to 'invoiced' if currently submitted/partially_received/received
  if (['submitted', 'partially_received', 'received'].includes(po.po_status)) {
    await supabaseAdmin
      .from('purchase_orders')
      .update({ po_status: 'invoiced' })
      .eq('id', po_id)
  }

  await logAuditEvent({
    actor: { id: sessionUser.id, email: sessionUser.email, role: sessionUser.role },
    actionType: 'create',
    module: 'purchase_orders',
    tableName: 'invoices',
    recordId: invoice.id,
    recordLabel: invoice.invoice_number,
  })

  return NextResponse.json(invoice, { status: 201 })
}