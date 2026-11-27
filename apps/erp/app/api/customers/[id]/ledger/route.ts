import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { financialYear } from '@db/shared'
import { fetchEntityBranding } from '@/lib/documents/entityBranding'

// Customer ledger (statement of account): one row per live sale to this
// customer, with the invoice-line detail (HSN, rate, CGST/SGST/IGST) when the
// sale is on an ERP invoice. Selling-side columns only -- no cost, vendor or
// margin field is read, so it is safe for every role and for sharing with the
// customer.
const HOME_STATE = '09' // Digitalbluez's GST home state (UP)

const r2 = (n: number) => Math.round(n * 100) / 100

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(sessionUser, 'customers')) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const { id } = await params

  const { data: customer, error: cErr } = await supabaseAdmin
    .from('customers')
    .select('id, customer_name, gst_number, phone, email, address, state, state_code')
    .eq('id', id)
    .maybeSingle()
  if (cErr) return NextResponse.json({ error: cErr.message }, { status: 500 })
  if (!customer) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })

  const sales: any[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabaseAdmin
      .from('sales')
      .select('id, sale_date, invoice_number, invoice_id, asset_number, asset_description, serial_number, sku, brand, sale_base_price, sale_gst, sale_total, accessory_quantity, amount_paid, payment_status, payment_account, created_at, inv:invoice_id(invoice_date, place_of_supply), al:asset_ledger_id(sku:sku_id(sku_description)), acc:accessory_id(sku_description, full_sku_code), rj:repair_job_id(job_number), ra:rental_agreement_id(agreement_number)')
      .eq('customer_id', id)
      .eq('is_deleted', false)
      .order('sale_date', { ascending: true })
      .order('created_at', { ascending: true })
      .range(from, from + 999)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    sales.push(...(data || []))
    if (!data || data.length < 1000) break
  }

  // Invoice lines linked to these sales, for HSN / GST split.
  const itemBySale = new Map<string, any>()
  const ids = sales.map((s) => s.id)
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabaseAdmin
      .from('invoice_items')
      .select('sale_id, hsn_code, quantity, rate, gst_rate, cgst_amount, sgst_amount, igst_amount, amount')
      .in('sale_id', ids.slice(i, i + 200))
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    for (const it of data || []) if (it.sale_id && !itemBySale.has(it.sale_id)) itemBySale.set(it.sale_id, it)
  }

  const intraState = customer.state_code ? String(customer.state_code).padStart(2, '0') === HOME_STATE : null

  const rows = sales.map((s) => {
    const it = itemBySale.get(s.id)
    const total = Number(s.sale_total) || 0
    const gst = Number(s.sale_gst) || 0
    const taxable = s.sale_base_price != null ? Number(s.sale_base_price) : total - gst
    const qty = it ? Number(it.quantity) || 1 : Number(s.accessory_quantity) || 1
    let cgst = 0, sgst = 0, igst = 0
    if (it && (Number(it.cgst_amount) || Number(it.sgst_amount) || Number(it.igst_amount))) {
      cgst = Number(it.cgst_amount) || 0; sgst = Number(it.sgst_amount) || 0; igst = Number(it.igst_amount) || 0
    } else if (gst > 0) {
      // place_of_supply is a state code ("07") or, on older rows, a state name.
      const pos = String(s.inv?.place_of_supply || '').trim()
      const intra = /^\d\d/.test(pos) ? pos.slice(0, 2) === HOME_STATE
        : pos ? /uttar\s*pradesh/i.test(pos) : intraState
      if (intra === false) igst = gst
      else { cgst = r2(gst / 2); sgst = r2(gst - cgst) }
    }
    const paid = Number(s.amount_paid) || 0
    const date = s.sale_date ? String(s.sale_date).slice(0, 10) : null
    return {
      id: s.id,
      date,
      fy: date ? financialYear(new Date(`${date}T12:00:00`)) : '',
      invoice_number: s.invoice_number || null,
      invoice_date: s.inv?.invoice_date || null,
      billed_by: s.payment_account || null,
      item: (s.asset_description || s.al?.sku?.sku_description || s.acc?.sku_description || s.acc?.full_sku_code || s.sku
        || (s.rj?.job_number && `Repair job ${s.rj.job_number}`)
        || (s.ra?.agreement_number && `Rental ${s.ra.agreement_number}`) || '').replace(/\s+/g, ' ').trim(),
      asset_number: s.asset_number || null,
      serial_number: s.serial_number || null,
      hsn: it?.hsn_code || null,
      qty,
      rate: r2(qty ? taxable / qty : taxable),
      taxable: r2(taxable),
      gst_rate: it ? Number(it.gst_rate) || 0 : taxable > 0 && gst > 0 ? Math.round((gst / taxable) * 100) : 0,
      cgst: r2(cgst), sgst: r2(sgst), igst: r2(igst),
      gst: r2(gst),
      total: r2(total),
      paid: r2(paid),
      due: r2(Math.max(0, total - paid)),
      payment_status: s.payment_status || null,
    }
  })

  // Receipts (credit side): the append-only sale_payments ledger.
  const saleInfo = new Map(rows.map((r) => [r.id, r]))
  const payments: { id: string; date: string; amount: number; account: string | null; note: string | null; sale_id: string; invoice_number: string | null }[] = []
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabaseAdmin
      .from('sale_payments')
      .select('id, sale_id, amount, payment_account, note, recorded_at')
      .in('sale_id', ids.slice(i, i + 200))
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    for (const p of data || []) {
      const sale = saleInfo.get(p.sale_id)
      let date = String(p.recorded_at).slice(0, 10)
      // A payment can't predate its own sale on the statement.
      if (sale?.date && date < sale.date) date = sale.date
      payments.push({ id: p.id, date, amount: r2(Number(p.amount) || 0), account: p.payment_account, note: p.note, sale_id: p.sale_id, invoice_number: sale?.invoice_number || null })
    }
  }

  // Letterhead: Digitalbluez's business profile + logo (as a data URL for jsPDF).
  const { data: bp } = await supabaseAdmin
    .from('business_profiles')
    .select('legal_name, address, gstin, contact, logo_url')
    .eq('key', 'digitalbluez')
    .maybeSingle()
  const branding = await fetchEntityBranding(bp)
  const logo = branding.logo
    ? { dataUrl: `data:image/${branding.logo.format.toLowerCase()};base64,${Buffer.from(branding.logo.bytes).toString('base64')}`, format: branding.logo.format }
    : null
  const contact = bp?.contact && typeof bp.contact === 'object'
    ? Object.values(bp.contact as Record<string, unknown>).filter((v) => typeof v === 'string' && v.trim()).join(' · ')
    : null

  return NextResponse.json({
    customer,
    rows,
    payments,
    company: bp ? { name: bp.legal_name, address: bp.address, gstin: bp.gstin, contact, logo } : null,
  })
}
