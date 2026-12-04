import { supabaseAdmin } from '@/lib/supabase/service'
import { isSerializedCategory } from '@/lib/sku-categories'
import { callRouteAsDb } from './call-route'

// A vendor's purchase bill (PDF or photo) booked in one go (2026-12-04): the
// vendor (registered if new), new accessory SKUs, the stock-in, the PO and the
// Purchase Invoice with the bill attached -- the same routes the owner's
// screens use (Vendors, SKU Master, Receive Stock, PO from stock, Purchase
// Invoices). Those are owner-only, so the confirm runs them with the OWNER's
// own session (the request in which he tapped Confirm), never DB's; and the
// card always needs a tap (ALWAYS_TAP_KINDS), a spoken yes is not enough.
//
// Laptops/desktops (serialized) on the bill must already be in Live Stock by
// serial (staff stock them in; the bill is the owner's paperwork): they are
// attached to the PO with their cost. Quantity items (accessories, UPS, RAM...)
// are received here and attached in the same PO.

export const ATTACHMENT_PREFIX = 'assistant-attachments/'
export const PURCHASE_TYPES = ['GST', 'Cash'] as const
export const PURCHASE_BUYERS = ['Digitalbluez', 'Techtenth', 'Cash'] as const

export interface PurchaseBillInput {
  attachment_ref?: string | null
  vendor: { name: string; gstin?: string | null; phone?: string | null; email?: string | null; address_line1?: string | null; address_line2?: string | null; city?: string | null; pincode?: string | null }
  invoice_number: string
  invoice_date: string
  buyer: (typeof PURCHASE_BUYERS)[number]
  lines: {
    sku_id?: string | null
    new_item?: { brand?: string | null; item_name: string; description: string; hsn_code?: string | null } | null
    serial_numbers?: string[] | null
    quantity: number
    unit_price: number
    gst_rate: number
  }[]
  bill_totals?: { taxable?: number | null; gst?: number | null; grand?: number | null } | null
  payment_status?: 'pending' | 'paid' | null
}

type Line = {
  label: string
  sku_id: string | null // null = new SKU, created on confirm
  new_item: { brand: string; item_name: string; description: string; hsn_code: string | null } | null
  serialized: boolean
  unit_ids: string[] // asset_ledger rows (serialized)
  serials: string[]
  quantity: number
  unit_price: number
  gst_rate: number
}

export interface PreparedPurchaseBill {
  vendor: { id: string | null; name: string; create: Record<string, any> | null }
  invoice_number: string
  invoice_date: string
  buyer: string
  purchase_type: 'GST' | 'Cash'
  payment_status: 'pending' | 'paid'
  lines: Line[]
  totals: { taxable: number; gst: number; grand: number }
  attachment_ref: string | null
}

const r2 = (n: number) => Math.round(n * 100) / 100
const money = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/
const clean = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim()

export async function preparePurchaseBill(input: PurchaseBillInput):
  Promise<{ error: string } | { body: PreparedPurchaseBill; summary: string; warnings: string[] }> {
  const warnings: string[] = []
  const invoice_number = clean(input.invoice_number)
  if (!invoice_number) return { error: 'The bill has no invoice number -- read it from the bill or ask him.' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.invoice_date) || Number.isNaN(Date.parse(input.invoice_date))) return { error: 'invoice_date must be YYYY-MM-DD (the date printed on the bill).' }
  if (!PURCHASE_BUYERS.includes(input.buyer)) return { error: `buyer must be one of ${PURCHASE_BUYERS.join(', ')} (who the bill is made out to).` }

  const { data: dupInv } = await supabaseAdmin.from('invoices').select('id, po_id').eq('invoice_type', 'purchase').ilike('invoice_number', invoice_number).limit(1)
  if (dupInv?.length) {
    const { data: po } = await supabaseAdmin.from('purchase_orders').select('po_number').eq('id', dupInv[0].po_id).maybeSingle()
    return { error: `Bill ${invoice_number} is already recorded${po?.po_number ? ` (${po.po_number})` : ''}. Nothing to do.` }
  }

  // ---- vendor: by GSTIN, then by name; otherwise registered on confirm
  const name = clean(input.vendor?.name)
  const gstin = clean(input.vendor?.gstin).toUpperCase().replace(/\s/g, '')
  if (!name) return { error: 'Read the vendor (seller) name from the bill.' }
  if (gstin && !GSTIN_RE.test(gstin)) return { error: `GSTIN "${gstin}" doesn't look right (15 characters) -- read it again from the bill.` }
  let vendorRow: { id: string; company_name: string } | null = null
  if (gstin) {
    const { data } = await supabaseAdmin.from('vendors').select('id, company_name').eq('is_deleted', false).ilike('gst_number', gstin).limit(1)
    vendorRow = data?.[0] || null
  }
  if (!vendorRow) {
    const { data } = await supabaseAdmin.from('vendors').select('id, company_name, gst_number').eq('is_deleted', false).ilike('company_name', name).limit(1)
    if (data?.[0]) {
      vendorRow = data[0]
      if (gstin && data[0].gst_number && data[0].gst_number.toUpperCase() !== gstin) warnings.push(`Vendor "${data[0].company_name}" is on file with GSTIN ${data[0].gst_number}, but this bill says ${gstin}.`)
    }
  }
  const pin = clean(input.vendor?.pincode).replace(/\s/g, '')
  const vendorCreate = vendorRow ? null : {
    company_name: name, has_gst: !!gstin, gst_number: gstin, gst_company_name: gstin ? name : '',
    phone: clean(input.vendor?.phone).replace(/[^\d+]/g, '').slice(0, 15), email: clean(input.vendor?.email),
    address_line1: clean(input.vendor?.address_line1), address_line2: clean(input.vendor?.address_line2),
    city: clean(input.vendor?.city), pincode: /^\d{6}$/.test(pin) ? pin : '', state_code: gstin ? gstin.slice(0, 2) : null,
    address: [clean(input.vendor?.address_line1), clean(input.vendor?.address_line2), clean(input.vendor?.city), pin].filter(Boolean).join(', ') || null,
    supplies_accessories: true, remarks: `Registered by DB from bill ${invoice_number}.`,
  }

  // ---- lines
  if (!Array.isArray(input.lines) || !input.lines.length) return { error: 'The bill has no item lines.' }
  const lines: Line[] = []
  const priceBySku = new Map<string, number>()
  for (const [i, l] of input.lines.entries()) {
    const n = i + 1
    if (!(l.quantity > 0) || !Number.isInteger(l.quantity)) return { error: `Line ${n}: quantity must be a whole number.` }
    if (!(l.unit_price >= 0)) return { error: `Line ${n}: unit_price (before GST) is missing.` }
    if (!(l.gst_rate >= 0 && l.gst_rate <= 28)) return { error: `Line ${n}: gst_rate must be 0-28.` }
    const serials = (l.serial_numbers || []).map((s) => clean(s).toUpperCase()).filter(Boolean)
    if (l.sku_id) {
      const { data: sku } = await supabaseAdmin.from('sku_master').select('id, category, sku_description, full_sku_code, status').eq('id', l.sku_id).maybeSingle()
      if (!sku) return { error: `Line ${n}: SKU ${l.sku_id} not found -- use find_products.` }
      const serialized = isSerializedCategory(sku.category)
      const line: Line = { label: `${(sku.sku_description || '').replace(/\s+/g, ' ').trim()} (${sku.full_sku_code})`, sku_id: sku.id, new_item: null, serialized, unit_ids: [], serials, quantity: l.quantity, unit_price: l.unit_price, gst_rate: l.gst_rate }
      if (serialized) {
        if (serials.length !== l.quantity) return { error: `Line ${n}: a ${sku.category} needs one serial number per unit (${l.quantity} units, ${serials.length} serials).` }
        for (const s of serials) {
          const { data: units } = await supabaseAdmin.from('asset_ledger').select('id, sku_id, source, po_id, from_trade_in').ilike('serial_number', s).limit(2)
          const u = units?.[0]
          if (!u) return { error: `Serial ${s} is not in stock yet. Stock it in first (propose_stock_in), then book this bill.` }
          if (u.po_id) return { error: `Serial ${s} is already attached to a PO.` }
          if (u.source !== 'employee_intake' || u.from_trade_in) return { error: `Serial ${s} can't go on a vendor PO (not a stock-in unit, or a trade-in).` }
          if (u.sku_id !== sku.id) return { error: `Serial ${s} is in stock under a different SKU (${u.sku_id}) -- use that SKU on this line.` }
          line.unit_ids.push(u.id)
        }
      } else if (serials.length) {
        warnings.push(`Serial ${serials.join(', ')} is noted on the stock entry (this item is counted by quantity).`)
      }
      lines.push(line)
    } else if (l.new_item) {
      const item_name = clean(l.new_item.item_name).slice(0, 40)
      const description = clean(l.new_item.description).slice(0, 120)
      if (!item_name || !description) return { error: `Line ${n}: a new item needs item_name and description.` }
      lines.push({
        label: `${description} (new SKU)`, sku_id: null,
        new_item: { brand: clean(l.new_item.brand).slice(0, 40), item_name, description, hsn_code: clean(l.new_item.hsn_code).replace(/\s/g, '') || null },
        serialized: false, unit_ids: [], serials, quantity: l.quantity, unit_price: l.unit_price, gst_rate: l.gst_rate,
      })
    } else {
      return { error: `Line ${n}: give sku_id (from find_products) or new_item (an accessory not in the catalogue). Laptops/desktops are never new_item.` }
    }
    const key = lines[lines.length - 1].sku_id
    if (key) {
      if (priceBySku.has(key) && priceBySku.get(key) !== l.unit_price) return { error: `Line ${n}: the same SKU appears twice at different prices; one PO line holds one price per SKU.` }
      priceBySku.set(key, l.unit_price)
    }
  }

  const taxable = r2(lines.reduce((s, l) => s + l.quantity * l.unit_price, 0))
  const gst = r2(lines.reduce((s, l) => s + l.quantity * l.unit_price * l.gst_rate / 100, 0))
  const grand = r2(taxable + gst)
  const printed = input.bill_totals?.grand
  if (printed && Math.abs(printed - grand) > 1) warnings.push(`The bill's total is ${money(printed)} but the lines add up to ${money(grand)} -- check the prices before confirming.`)

  let attachment_ref: string | null = null
  if (input.attachment_ref) {
    if (!input.attachment_ref.startsWith(ATTACHMENT_PREFIX) || input.attachment_ref.includes('..')) return { error: 'attachment_ref must be the file ref from his message.' }
    attachment_ref = input.attachment_ref
  } else warnings.push('No bill file to attach (he did not send one in this conversation).')

  const purchase_type = gst > 0 ? 'GST' : 'Cash'
  const payment_status = input.payment_status === 'paid' ? 'paid' : 'pending'
  const steps = [
    vendorCreate ? 'register vendor' : null,
    lines.some((l) => !l.sku_id) ? `create ${lines.filter((l) => !l.sku_id).length} SKU` : null,
    lines.some((l) => !l.serialized) ? 'stock in' : null,
    'PO', 'purchase invoice' + (attachment_ref ? ' with the bill' : ''),
  ].filter(Boolean).join(', ')
  const summary = [
    `${vendorRow ? vendorRow.company_name : `${name} (NEW vendor${gstin ? `, GSTIN ${gstin}` : ''})`} · bill ${invoice_number} · ${input.invoice_date} · bought by ${input.buyer}`,
    ...lines.map((l) => `${l.quantity} × ${l.label} @ ${money(l.unit_price)} + ${l.gst_rate}%${l.serials.length ? ` · ${l.serials.join(', ')}` : ''}`),
    `Total ${money(grand)} (GST ${money(gst)}) · payment ${payment_status}`,
    `Will do: ${steps}`,
  ].join('\n')
  return {
    body: { vendor: { id: vendorRow?.id || null, name: vendorRow?.company_name || name, create: vendorCreate }, invoice_number, invoice_date: input.invoice_date, buyer: input.buyer, purchase_type, payment_status, lines, totals: { taxable, gst, grand }, attachment_ref },
    summary, warnings,
  }
}

// Runs the steps in order as the owner. Stops at the first failure and says
// exactly what was already done, so nothing is silently half-booked.
export async function executePurchaseBill(b: PreparedPurchaseBill, owner: { token: string; sessionId: string }): Promise<{ ok: boolean; done: string[]; error?: string; po_number?: string }> {
  const done: string[] = []
  const fail = (step: string, res: { status: number; data: any }) => ({ ok: false, done, error: `${step} failed (${res.status}): ${res.data?.error || 'unknown error'}` })

  let vendorId = b.vendor.id
  if (!vendorId && b.vendor.create) {
    const res = await callRouteAsDb('vendor_create', b.vendor.create, owner)
    if (!res.ok || !res.data?.id) return fail('Registering the vendor', res)
    vendorId = res.data.id
    done.push(`vendor ${res.data.company_name}${res.data.vendor_code ? ` (${res.data.vendor_code})` : ''} registered`)
  }
  if (!vendorId) return { ok: false, done, error: 'No vendor.' }

  const lines = b.lines.map((l) => ({ ...l }))
  for (const l of lines) {
    if (l.sku_id || !l.new_item) continue
    const res = await callRouteAsDb('sku_create', {
      category: 'ACC', item_type: 'Accessory (General)', brand: l.new_item.brand, model_name: '',
      specifications: { brand: l.new_item.brand, item_name: l.new_item.item_name, description: l.new_item.description },
      sku_description: l.new_item.description, hsn_code: l.new_item.hsn_code, base_cost: l.unit_price, reorder_level: 0,
    }, owner)
    if (!res.ok || !res.data?.sku?.id) return fail(`Creating SKU "${l.new_item.description}"`, res)
    l.sku_id = res.data.sku.id
    l.label = `${l.new_item.description} (${res.data.sku.full_sku_code})`
    done.push(`SKU ${res.data.sku.full_sku_code}${res.data.message?.startsWith('Exact match') ? ' (already existed)' : ' created'}`)
  }

  const fungible = lines.filter((l) => !l.serialized)
  for (const l of fungible) {
    const res = await callRouteAsDb('accessory_receipt', {
      movement_type: 'receipt', quantity_change: l.quantity, vendor_id: vendorId, unit_price: l.unit_price, gst_percentage: l.gst_rate,
      purchase_date: b.invoice_date, notes: `${b.vendor.name} bill ${b.invoice_number}${l.serials.length ? `, serial ${l.serials.join(', ')}` : ''} (booked by DB)`,
    }, owner, { id: l.sku_id! })
    if (!res.ok) return fail(`Stocking in ${l.label}`, res)
    done.push(`${l.quantity} × ${l.label} stocked in`)
  }

  const common = { vendor_id: vendorId, po_date: b.invoice_date, purchase_type: b.purchase_type, purchased_by_type: b.buyer }
  const serialized = lines.filter((l) => l.serialized)
  let poId: string, poNumber: string
  if (serialized.length) {
    const res = await callRouteAsDb('po_from_intake', {
      ...common, asset_ledger_ids: serialized.flatMap((l) => l.unit_ids),
      cost_inputs: serialized.map((l) => ({ sku_id: l.sku_id, cost_price: l.unit_price, gst_percentage: l.gst_rate })),
    }, owner)
    if (!res.ok || !res.data?.po_id) return fail('Creating the PO', res)
    poId = res.data.po_id; poNumber = res.data.po_number
    for (const l of fungible) {
      const add = await callRouteAsDb('po_attach_accessory', { sku_id: l.sku_id, cost_price: l.unit_price, gst_percentage: l.gst_rate, quantity: l.quantity }, owner, { id: poId })
      if (!add.ok) return { ...fail(`Adding ${l.label} to ${poNumber}`, add), po_number: poNumber }
    }
  } else {
    const res = await callRouteAsDb('po_from_accessory', {
      ...common, sku_inputs: fungible.map((l) => ({ sku_id: l.sku_id, cost_price: l.unit_price, gst_percentage: l.gst_rate, quantity: l.quantity })),
    }, owner)
    if (!res.ok || !res.data?.po_id) return fail('Creating the PO', res)
    poId = res.data.po_id; poNumber = res.data.po_number
  }
  await supabaseAdmin.from('purchase_orders').update({ vendor_invoice_number: b.invoice_number, vendor_invoice_date: b.invoice_date }).eq('id', poId)
  done.push(`${poNumber} created`)

  // The bill file: copied from where the panel upload put it to the folder the
  // New Invoice page uses, so it opens from the Purchase Invoice like any other.
  const attachments: string[] = []
  if (b.attachment_ref) {
    const ext = b.attachment_ref.split('.').pop() || 'pdf'
    const key = `purchase-invoices/${poNumber}/invoice-${Date.now()}.${ext}`
    const { error } = await supabaseAdmin.storage.from('purchase-files').copy(b.attachment_ref, key)
    if (!error) attachments.push(key)
  }
  const { data: po } = await supabaseAdmin.from('purchase_orders').select('total_amount, gst_total, grand_total').eq('id', poId).single()
  const inv = await callRouteAsDb('purchase_invoice', {
    po_id: poId, invoice_number: b.invoice_number, invoice_date: b.invoice_date,
    total_amount: po?.total_amount ?? b.totals.taxable, gst_total: po?.gst_total ?? b.totals.gst, grand_total: po?.grand_total ?? b.totals.grand,
    payment_status: b.payment_status, attachment_urls: attachments, notes: `Booked by DB from the vendor's bill.`,
  }, owner)
  if (!inv.ok) return { ...fail('Recording the purchase invoice', inv), po_number: poNumber }
  done.push(`purchase invoice ${b.invoice_number} recorded${attachments.length ? ' with the bill attached' : b.attachment_ref ? ' (the bill file could not be attached)' : ''}`)
  return { ok: true, done, po_number: poNumber }
}
