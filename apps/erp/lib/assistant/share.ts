import { supabaseAdmin } from '@/lib/supabase/service'
import { renderSalesDocumentPdf } from '@/lib/documents/renderSalesDocumentPdf'
import { renderInvoicePdf } from '@/lib/documents/renderInvoicePdf'
import { renderPurchaseOrderPdf, poEntityKey } from '@/lib/documents/renderPurchaseOrderPdf'
import { buildWhatsAppDirectLink, buildWhatsAppShareLink } from '@/lib/marketing/share-links'
import { randomInt } from 'crypto'

// A PI/quotation the owner has approved, as something WhatsApp can carry: the
// PDF goes to the private `documents` bucket, and the message carries a short
// link on the shop's website -- digitalbluez.com/d/<code> (2026-11-24; it used
// to paste a ~300-character signed URL). That page shows the document's title
// (WhatsApp turns it into a preview card) and opens the PDF through a fresh
// signed URL; the code stops working after LINK_DAYS. The message is
// pre-filled into a wa.me link. Nothing is sent automatically -- the owner (or
// whoever holds the phone) taps the link and presses send. No Meta Cloud API
// setup, no template approval, works from any WhatsApp number.
const LINK_DAYS = 30
const STOREFRONT = (process.env.NEXT_PUBLIC_STOREFRONT_URL || 'https://www.digitalbluez.com').replace(/\/+$/, '') // www: the bare domain 308-redirects there, and previews are surer without the hop
// 10 letters from a 32-character alphabet without look-alikes (no 0/1/l/o).
const CODE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'
const newCode = () => Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')

// A short digitalbluez.com/d/<code> link to a PDF already in the private
// `documents` bucket. Used for PIs/quotations, invoices, purchase orders and customer ledgers.
export async function createShareLink(opts: {
  storagePath: string; title: string; documentId?: string | null; invoiceId?: string | null; poId?: string | null; customerId?: string | null; createdBy?: string | null
}): Promise<string> {
  let code = ''
  for (let attempt = 0; attempt < 3 && !code; attempt++) {
    const candidate = newCode()
    const { error } = await supabaseAdmin.from('document_share_links').insert({
      code: candidate, document_id: opts.documentId ?? null, invoice_id: opts.invoiceId ?? null, po_id: opts.poId ?? null, customer_id: opts.customerId ?? null,
      storage_path: opts.storagePath, title: opts.title,
      expires_at: new Date(Date.now() + LINK_DAYS * 86400_000).toISOString(),
      created_by: opts.createdBy ?? null,
    })
    if (!error) code = candidate
    else if (error.code !== '23505') throw new Error(error.message)
  }
  if (!code) throw new Error('Could not create the PDF link.')
  return `${STOREFRONT}/d/${code}`
}

// Indian mobile as wa.me wants it (91XXXXXXXXXX), or null.
export function whatsappNumber(phone: string | null | undefined): string | null {
  const digits = (phone || '').replace(/\D/g, '')
  return digits.length === 10 ? `91${digits}` : digits.length === 12 && digits.startsWith('91') ? digits : null
}

export async function shareSalesDocument(documentId: string, createdBy: string | null = null) {
  const { data: doc } = await supabaseAdmin
    .from('sales_documents')
    .select('id, doc_type, document_number, customer_name, customer_phone, grand_total, entity_key')
    .eq('id', documentId).maybeSingle()
  if (!doc) throw new Error('Document not found.')

  const rendered = await renderSalesDocumentPdf(documentId)
  if (!rendered) throw new Error('Could not render the PDF.')

  const path = `assistant-shares/${doc.id}/${rendered.filename}`
  const { error: upErr } = await supabaseAdmin.storage.from('documents')
    .upload(path, rendered.buffer, { contentType: 'application/pdf', upsert: true })
  if (upErr) throw new Error(upErr.message)
  const label = doc.doc_type === 'proforma' ? 'Proforma Invoice' : 'Quotation'
  const link = await createShareLink({ storagePath: path, title: `${label} ${doc.document_number}`, documentId: doc.id, createdBy })

  const total = Number(doc.grand_total).toLocaleString('en-IN', { maximumFractionDigits: 2 })
  const message =
    `Dear ${doc.customer_name || 'Customer'},\n\n` +
    `Please find our ${label} ${doc.document_number} for ₹${total}:\n${link}\n\n` +
    `Thank you,\n${doc.entity_key === 'techtenth' ? 'Techtenth' : 'Digitalbluez'}`

  const customerPhone = whatsappNumber(doc.customer_phone)
  return {
    document_number: doc.document_number,
    pdf_url: link,
    whatsapp_to_customer: customerPhone ? buildWhatsAppDirectLink(customerPhone, message) : null,
    // "Send it to me first": the same message, choose the chat yourself.
    whatsapp_pick_chat: buildWhatsAppShareLink(message),
    customer_has_phone: !!customerPhone,
  }
}

const ENTITY_SIGN_OFF: Record<string, string> = { techtenth: 'Techtenth', digitalbluez: 'Digitalbluez', cash: 'Digitalbluez' }

// Same as a PI/quotation, for an issued invoice or credit note (Invoices ->
// WhatsApp). The mobile is the invoice's own snapshot, falling back to the
// customer record's when the invoice has none.
export async function shareInvoice(invoiceId: string, createdBy: string | null = null) {
  const rendered = await renderInvoicePdf(invoiceId)
  if (!rendered) throw new Error('Invoice not found.')
  const inv = rendered.invoice

  const path = `invoice-shares/${inv.id}/${rendered.filename}`
  const { error: upErr } = await supabaseAdmin.storage.from('documents')
    .upload(path, rendered.buffer, { contentType: 'application/pdf', upsert: true })
  if (upErr) throw new Error(upErr.message)
  const label = inv.invoice_type === 'credit_note' ? 'Credit Note' : 'Invoice'
  const link = await createShareLink({ storagePath: path, title: `${label} ${inv.invoice_number}`, invoiceId: inv.id, createdBy })

  let phone: string | null = inv.customer_phone || null
  if (!whatsappNumber(phone) && inv.customer_id) {
    const { data: cust } = await supabaseAdmin.from('customers').select('phone').eq('id', inv.customer_id).maybeSingle()
    phone = cust?.phone || phone
  }

  const total = Math.abs(Number(inv.grand_total || 0)).toLocaleString('en-IN', { maximumFractionDigits: 2 })
  const message =
    `Dear ${inv.customer_name || 'Customer'},\n\n` +
    `Please find our ${label} ${inv.invoice_number} for ₹${total}:\n${link}\n\n` +
    `Thank you,\n${ENTITY_SIGN_OFF[inv.entity_key] || 'Digitalbluez'}`

  const customerPhone = whatsappNumber(phone)
  return {
    invoice_number: inv.invoice_number as string,
    pdf_url: link,
    whatsapp_to_customer: customerPhone ? buildWhatsAppDirectLink(customerPhone, message) : null,
    whatsapp_pick_chat: buildWhatsAppShareLink(message),
    customer_phone: phone,
    customer_has_phone: !!customerPhone,
  }
}

// A purchase order to its vendor (PO page -> WhatsApp). Same link mechanism; the
// message goes to the vendor's mobile (phone, else alt phone) and signs off with
// the buying entity.
export async function sharePurchaseOrder(poId: string, createdBy: string | null = null) {
  const rendered = await renderPurchaseOrderPdf(poId)
  if (!rendered) throw new Error('Purchase Order not found.')
  const { po, vendor } = rendered

  const path = `po-shares/${po.id}/${rendered.filename}`
  const { error: upErr } = await supabaseAdmin.storage.from('documents')
    .upload(path, rendered.buffer, { contentType: 'application/pdf', upsert: true })
  if (upErr) throw new Error(upErr.message)
  const link = await createShareLink({ storagePath: path, title: `Purchase Order ${po.po_number}`, poId: po.id, createdBy })

  const phone: string | null = (whatsappNumber(vendor?.phone) ? vendor?.phone : null) || (whatsappNumber(vendor?.alt_phone) ? vendor?.alt_phone : null) || vendor?.phone || null
  const greeting = vendor?.spoc_name || vendor?.company_name || po.vendor_name || 'Sir/Madam'
  const total = Number(po.grand_total || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })
  const message =
    `Dear ${greeting},\n\n` +
    `Please find our Purchase Order ${po.po_number} for ₹${total}:\n${link}\n\n` +
    `Thank you,\n${ENTITY_SIGN_OFF[poEntityKey(po.purchased_by_type)] || 'Digitalbluez'}`

  const vendorPhone = whatsappNumber(phone)
  return {
    po_number: po.po_number as string,
    pdf_url: link,
    whatsapp_to_vendor: vendorPhone ? buildWhatsAppDirectLink(vendorPhone, message) : null,
    whatsapp_pick_chat: buildWhatsAppShareLink(message),
    vendor_name: (vendor?.company_name || po.vendor_name || null) as string | null,
    vendor_phone: phone,
  }
}
