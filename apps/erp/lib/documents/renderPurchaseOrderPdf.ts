import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import { supabaseAdmin } from '@/lib/supabase/service'
import { fetchEntityBranding, fitWithinBox, IMAGE_COMPRESSION, type EntityImage } from '@/lib/documents/entityBranding'

// A Purchase Order as a PDF for the vendor (PO page -> Preview / Download PDF /
// WhatsApp). Same boxed layout as renderInvoicePdf / renderSalesDocumentPdf:
// buyer letterhead + big title, a meta strip, Vendor | Deliver To boxes, a
// gridded line table, totals + signature bottom-right, remarks/terms
// bottom-left. It carries the PO's own prices -- this document is for the
// vendor, so it is only ever produced for an owner/manager (see the routes).

// jsPDF's Helvetica has no ₹ glyph (it silently prints "¹"), hence "Rs.".
function money(n: number | null | undefined): string {
  return `Rs. ${Number(n || 0).toFixed(2)}`
}

function filenameSafe(s: string): string {
  return (s || 'Vendor').trim().replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'Vendor'
}

// The buyer on the letterhead: the entity that bought. "Cash"/"Other" purchases
// have no letterhead of their own, so they print under Digitalbluez.
export function poEntityKey(purchasedByType: string | null | undefined): string {
  return (purchasedByType || '').trim().toLowerCase() === 'techtenth' ? 'techtenth' : 'digitalbluez'
}

export interface RenderedPurchaseOrderPdf {
  buffer: ArrayBuffer
  po: any
  vendor: any
  filename: string
}

const BORDER_GRAY: [number, number, number] = [200, 200, 200]

function drawFitted(pdf: jsPDF, image: EntityImage, boxX: number, boxY: number, boxW: number, boxH: number) {
  const props = pdf.getImageProperties(image.bytes)
  const { w, h } = fitWithinBox(props.width, props.height, boxW, boxH)
  pdf.addImage(image.bytes, image.format, boxX + (boxW - w) / 2, boxY + (boxH - h) / 2, w, h, undefined, IMAGE_COMPRESSION)
}

export async function renderPurchaseOrderPdf(poId: string): Promise<RenderedPurchaseOrderPdf | null> {
  const { data: po } = await supabaseAdmin.from('purchase_orders').select('*').eq('id', poId).maybeSingle()
  if (!po) return null

  const [{ data: items }, { data: vendor }, { data: entity }, { data: units }] = await Promise.all([
    supabaseAdmin
      .from('purchase_order_items')
      .select('*, sku:sku_master!purchase_order_items_sku_id_fkey ( full_sku_code, sku_description, hsn_code )')
      .eq('po_id', poId)
      .order('line_item_number', { ascending: true }),
    po.vendor_id
      ? supabaseAdmin.from('vendors').select('*').eq('id', po.vendor_id).maybeSingle()
      : Promise.resolve({ data: null }),
    supabaseAdmin.from('business_profiles').select('*').eq('key', poEntityKey(po.purchased_by_type)).maybeSingle(),
    supabaseAdmin.from('asset_ledger').select('po_item_id, serial_number').eq('po_id', poId).not('serial_number', 'is', null),
  ])

  const serialsByItem: Record<string, string[]> = {}
  for (const u of units || []) {
    if (!u.po_item_id || !u.serial_number) continue
    ;(serialsByItem[u.po_item_id] ||= []).push(u.serial_number)
  }

  const isGstPurchase = (po.purchase_type || 'GST') === 'GST'
  // Tax head for lines that don't store a CGST/SGST/IGST split (most older PO
  // lines only have gst_amount): vendor's state (GSTIN prefix, else its state
  // code) vs the buyer's. Unknown on either side -> just the amount.
  const vendorState = String(vendor?.gst_number || '').slice(0, 2).match(/^\d{2}$/) ? String(vendor.gst_number).slice(0, 2) : (vendor?.state_code || null)
  const buyerState = entity?.state_code || null
  const interState = vendorState && buyerState ? vendorState !== buyerState : null
  const branding = await fetchEntityBranding(entity)

  const pdf = new jsPDF()
  const pageWidth = pdf.internal.pageSize.getWidth()
  const pageHeight = pdf.internal.pageSize.getHeight()
  const margin = 14
  const contentW = pageWidth - margin * 2

  // ---------- Header: logo + buyer block left, big title right ----------
  const logoW = 34
  const logoH = 20
  const textX = branding.logo ? margin + logoW + 6 : margin
  if (branding.logo) drawFitted(pdf, branding.logo, margin, 12, logoW, logoH)

  const titleText = 'PURCHASE ORDER'
  pdf.setFontSize(20)
  pdf.setFont('helvetica', 'bold')
  const titleWidth = pdf.getTextWidth(titleText)
  const headerTextW = pageWidth - margin - textX - titleWidth - 8
  let y = 18
  pdf.setFontSize(14)
  const nameLines = pdf.splitTextToSize(entity?.legal_name || 'Digitalbluez Technologies Private Limited', headerTextW)
  pdf.text(nameLines, textX, y)
  y += (nameLines.length - 1) * 5.5
  pdf.setFontSize(8.5)
  pdf.setFont('helvetica', 'normal')
  if (entity?.address) {
    y += 5.5
    const addr = pdf.splitTextToSize(entity.address, headerTextW)
    pdf.text(addr, textX, y)
    y += (addr.length - 1) * 4.2
  }
  if (entity?.is_gst_registered && entity?.gstin) { y += 4.8; pdf.text(`GSTIN: ${entity.gstin}`, textX, y) }

  pdf.setFontSize(20)
  pdf.setFont('helvetica', 'bold')
  pdf.setTextColor(90, 90, 90)
  pdf.text(titleText, pageWidth - margin, 22, { align: 'right' })
  pdf.setFont('helvetica', 'normal')
  pdf.setTextColor(0, 0, 0)

  const headerBottom = Math.max(36, y + 6)
  pdf.setDrawColor(...BORDER_GRAY)
  pdf.line(margin, headerBottom, pageWidth - margin, headerBottom)

  // ---------- Meta strip ----------
  const metaY = headerBottom + 4
  const metaH = 14
  const splitX = margin + contentW * 0.55
  pdf.rect(margin, metaY, contentW, metaH)
  pdf.line(splitX, metaY, splitX, metaY + metaH)
  pdf.setFontSize(9)
  pdf.setFont('helvetica', 'bold')
  pdf.text('PO #', margin + 3, metaY + 5.5)
  pdf.text('PO Date', margin + 3, metaY + 11)
  pdf.setFont('helvetica', 'normal')
  pdf.text(`: ${po.po_number}`, margin + 20, metaY + 5.5)
  pdf.text(`: ${po.po_date || ''}`, margin + 20, metaY + 11)
  if (po.expected_delivery_date) {
    pdf.setFont('helvetica', 'bold')
    pdf.text('Expected Delivery', splitX + 4, metaY + 5.5)
    pdf.setFont('helvetica', 'normal')
    pdf.text(`: ${po.expected_delivery_date}`, splitX + 36, metaY + 5.5)
  }
  if (po.vendor_invoice_number) {
    pdf.setFont('helvetica', 'bold')
    pdf.text('Your Invoice #', splitX + 4, metaY + 11)
    pdf.setFont('helvetica', 'normal')
    pdf.text(`: ${po.vendor_invoice_number}${po.vendor_invoice_date ? ` (${po.vendor_invoice_date})` : ''}`, splitX + 36, metaY + 11)
  }

  // ---------- Vendor | Deliver To ----------
  const boxY = metaY + metaH + 4
  const halfW = contentW / 2
  const vendorName = vendor?.company_name || po.vendor_name || 'Vendor'
  const vendorAddress = vendor
    ? [vendor.address_line1, vendor.address_line2, [vendor.city, vendor.state, vendor.pincode].filter(Boolean).join(', ')].filter(Boolean).join(', ') || vendor.address || ''
    : ''
  const vendorLines: string[] = []
  if (vendorAddress) vendorLines.push(...pdf.splitTextToSize(vendorAddress, halfW - 6))
  if (vendor?.phone) vendorLines.push(`Mobile: ${vendor.phone}`)
  if (vendor?.gst_number) vendorLines.push(`GSTIN: ${vendor.gst_number}`)
  const deliverName = entity?.legal_name || 'Digitalbluez Technologies Private Limited'
  const deliverLines: string[] = pdf.splitTextToSize(po.delivery_location || entity?.address || '', halfW - 6)
  const boxH = Math.max(26, 10 + Math.max(vendorLines.length, deliverLines.length) * 4 + 3)

  pdf.setFillColor(245, 245, 245)
  pdf.rect(margin, boxY, contentW, 6, 'F')
  pdf.setDrawColor(...BORDER_GRAY)
  pdf.rect(margin, boxY, contentW, boxH)
  pdf.line(margin + halfW, boxY, margin + halfW, boxY + boxH)
  pdf.setFontSize(8.5)
  pdf.setFont('helvetica', 'bold')
  pdf.text('Vendor', margin + 3, boxY + 4.2)
  pdf.text('Deliver To', margin + halfW + 3, boxY + 4.2)
  const drawParty = (x: number, name: string, lines: string[]) => {
    let py = boxY + 10
    pdf.setFont('helvetica', 'bold')
    pdf.text(pdf.splitTextToSize(name, halfW - 6)[0], x, py)
    pdf.setFont('helvetica', 'normal')
    lines.forEach((line) => { py += 4; pdf.text(line, x, py) })
  }
  drawParty(margin + 3, vendorName, vendorLines)
  drawParty(margin + halfW + 3, deliverName, deliverLines)

  // ---------- Line items ----------
  const head = isGstPurchase
    ? [['#', 'Item', 'HSN', 'Qty', 'Rate', 'GST%', 'Tax', 'Amount']]
    : [['#', 'Item', 'Qty', 'Rate', 'Amount']]
  const body = (items || []).map((it: any) => {
    const code = it.sku?.full_sku_code || it.base_sku_code || ''
    const desc = it.sku?.sku_description || ''
    const serials = serialsByItem[it.id] || []
    const label = [code, desc, serials.length ? `S/N: ${serials.join(', ')}` : ''].filter(Boolean).join('\n')
    const cgst = Number(it.cgst_amount || 0), sgst = Number(it.sgst_amount || 0), igst = Number(it.igst_amount || 0)
    const gstAmt = Number(it.gst_amount || 0)
    const tax = igst > 0 ? `IGST ${money(igst)}`
      : (cgst > 0 || sgst > 0) ? `C ${money(cgst)} / S ${money(sgst)}`
      : gstAmt > 0 && interState === true ? `IGST ${money(gstAmt)}`
      : gstAmt > 0 && interState === false ? `C ${money(gstAmt / 2)} / S ${money(gstAmt / 2)}`
      : money(gstAmt)
    return isGstPurchase
      ? [String(it.line_item_number ?? ''), label, it.sku?.hsn_code || '-', String(it.quantity), money(it.unit_price), `${it.gst_percentage || 0}%`, tax, money(it.line_total)]
      : [String(it.line_item_number ?? ''), label, String(it.quantity), money(it.unit_price), money(it.line_total)]
  })

  autoTable(pdf, {
    startY: boxY + boxH + 6,
    head,
    body,
    margin: { left: margin, right: margin },
    theme: 'grid',
    headStyles: { fillColor: [245, 245, 245], textColor: 30, fontStyle: 'bold', fontSize: 8, lineColor: BORDER_GRAY, lineWidth: 0.2 },
    bodyStyles: { lineColor: BORDER_GRAY, lineWidth: 0.2 },
    styles: { fontSize: 8 },
    columnStyles: isGstPurchase ? { 1: { cellWidth: 62 } } : { 1: { cellWidth: 100 } },
  })

  const finalY = (pdf as any).lastAutoTable.finalY + 6

  // ---------- Totals + signature (right), remarks/terms (left) ----------
  const leftW = contentW * 0.58
  const rightX = margin + leftW + 6
  const rightW = contentW - leftW - 6
  const lineHeight = 4.2

  const totalsRows: [string, string][] = [['Subtotal', money(po.total_amount)]]
  if (isGstPurchase) totalsRows.push(['GST', money(po.gst_total)])
  autoTable(pdf, {
    startY: finalY,
    body: totalsRows,
    margin: { left: rightX, right: margin },
    tableWidth: rightW,
    theme: 'grid',
    styles: { fontSize: 8.5, lineColor: BORDER_GRAY, lineWidth: 0.2, cellPadding: 2 },
    columnStyles: { 1: { halign: 'right' } },
  })
  autoTable(pdf, {
    startY: (pdf as any).lastAutoTable.finalY,
    body: [['Total', money(po.grand_total)]],
    margin: { left: rightX, right: margin },
    tableWidth: rightW,
    theme: 'grid',
    styles: { fontSize: 10, fontStyle: 'bold', lineColor: BORDER_GRAY, lineWidth: 0.2, cellPadding: 2.5 },
    columnStyles: { 1: { halign: 'right' } },
  })
  let sigY = (pdf as any).lastAutoTable.finalY + 10
  if (branding.signature || branding.stamp) {
    const sigBoxW = 26
    const sigBoxH = 17
    const gap = 3
    const totalW = (branding.stamp ? sigBoxW : 0) + (branding.signature ? sigBoxW : 0) + (branding.stamp && branding.signature ? gap : 0)
    let sigX = rightX + (rightW - totalW) / 2
    if (branding.stamp) { drawFitted(pdf, branding.stamp, sigX, sigY, sigBoxW, sigBoxH); sigX += sigBoxW + gap }
    if (branding.signature) drawFitted(pdf, branding.signature, sigX, sigY, sigBoxW, sigBoxH)
    sigY += sigBoxH + 4
  } else {
    sigY += 10
  }
  pdf.setFontSize(8)
  pdf.setFont('helvetica', 'normal')
  pdf.text('Authorized Signatory', rightX + rightW / 2, sigY, { align: 'center' })

  let leftY = finalY
  const BOTTOM_MARGIN = 16
  const ensureRoom = (needed: number) => {
    if (leftY + needed > pageHeight - BOTTOM_MARGIN) { pdf.addPage(); leftY = 20 }
  }
  const writeBlock = (label: string, text: string) => {
    const lines = pdf.splitTextToSize(text, leftW)
    ensureRoom(4.2 + lines.length * lineHeight + 3.5)
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8.5)
    pdf.text(label, margin, leftY)
    pdf.setFont('helvetica', 'normal')
    leftY += 4.2
    pdf.text(lines, margin, leftY)
    leftY += lines.length * lineHeight + 3.5
  }
  if (po.remarks) writeBlock('Remarks', po.remarks)
  if (po.terms_and_conditions) writeBlock('Terms & Conditions', po.terms_and_conditions)

  pdf.setFontSize(7.5)
  pdf.setTextColor(140, 140, 140)
  pdf.text('This is a computer generated purchase order.', pageWidth / 2, pageHeight - 8, { align: 'center' })

  return {
    buffer: pdf.output('arraybuffer'),
    po,
    vendor,
    filename: `PO_${filenameSafe(vendorName)}_${String(po.po_number).replace(/\//g, '-')}.pdf`,
  }
}
