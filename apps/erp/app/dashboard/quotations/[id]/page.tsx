'use client'

import { useState, useEffect, useCallback } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { ArrowLeft, Pencil, Send, CheckCircle2, XCircle, Ban, Eye, FileText, Mail, Printer, User, Copy, MessageCircle, X } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import RequirePageAccess from '@/components/RequirePageAccess'
import { useAsyncAction } from '@/lib/useAsyncAction'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/StatusBadge'
import { SALES_DOCUMENT_STATUS_TONES, toneFor } from '@/lib/status-styles'
import PdfPreviewDialog from '@/components/PdfPreviewDialog'
import { downloadPdfFromResponse, previewablePdfUrl } from '@/lib/download-pdf'
import { SalesDocumentEditorDialog } from '@/components/SalesDocumentForm'
import { CornerRibbon } from '@/components/CornerRibbon'
import type { Tone } from '@/lib/status-styles'

function money(n: number | null | undefined) {
  return `₹${Number(n || 0).toFixed(2)}`
}

// Only the statuses worth a banner-level callout -- draft/sent already read
// fine from the StatusBadge pill in the header band just below.
const DOC_RIBBONS: Record<string, { label: string; tone: Tone }> = {
  accepted: { label: 'Accepted', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'danger' },
  expired: { label: 'Expired', tone: 'warning' },
  void: { label: 'Void', tone: 'neutral' },
}

// `docId`/`embedded` let this exact component be reused inline inside the
// Quotations/Proforma list page's detail pane instead of duplicating this
// rendering logic a second time -- embedded mode fetches by the given id
// instead of a route param, drops the standalone-page chrome (Back button,
// outer max-width), and reports back through `onUpdated` after every mutating
// action so the list pane's own status badge stays in sync. Matches
// ViewInvoicePage's embedded convention exactly.
export function ViewSalesDocumentPage({ docId, embedded, onUpdated, onCloned }: { docId?: string; embedded?: boolean; onUpdated?: () => void; onCloned?: (newId: string) => void } = {}) {
  const params = useParams()
  const id = docId ?? (params.id as string)
  const router = useRouter()
  const [doc, setDoc] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)

  const fetchDoc = useCallback(async () => {
    const res = await apiFetch(`/api/sales-documents/${id}`)
    if (!res.ok) { if (!embedded) router.push('/dashboard/quotations'); return }
    setDoc(await res.json())
    setLoading(false)
    onUpdated?.()
  }, [id, router, embedded, onUpdated])

  useEffect(() => { fetchDoc() }, [fetchDoc])

  const { run: changeStatus, pending: changingStatus } = useAsyncAction(async (status: string) => {
    await apiFetch(`/api/sales-documents/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) })
    await fetchDoc()
  })

  const { run: downloadPdf, pending: downloading } = useAsyncAction(async () => {
    const res = await apiFetch(`/api/sales-documents/${id}/pdf`)
    if (!res.ok) return
    await downloadPdfFromResponse(res, `${doc.document_number}.pdf`)
  })

  const { run: previewPdf, pending: previewing } = useAsyncAction(async () => {
    const res = await apiFetch(`/api/sales-documents/${id}/pdf`)
    if (!res.ok) return
    setPreviewUrl(await previewablePdfUrl(res, `${doc.document_number}.pdf`))
  })

  const { run: emailDoc, pending: emailing } = useAsyncAction(async () => {
    const to = window.prompt('Send to which email address?', doc.customer_email || '')
    if (!to) return
    const res = await apiFetch(`/api/sales-documents/${id}/email`, { method: 'POST', body: JSON.stringify({ to }) })
    const data = await res.json().catch(() => ({}))
    alert(res.ok ? `Sent to ${data.sent_to}.` : (data.error || 'Failed to send email.'))
  })

  // Clone opens the normal New form prefilled from this document (entity,
  // customer, Ship To, line items, notes/terms) -- nothing is created until the
  // user saves it, and Cancel leaves no trace and consumes no number.
  const [cloning, setCloning] = useState(false)

  // WhatsApp: the server makes the PDF + a short digitalbluez.com/d/<code> link and
  // returns pre-filled wa.me links. Shown as links to tap (not auto-opened) because a
  // window opened after an await is blocked as a pop-up. Nothing sends by itself.
  const [share, setShare] = useState<{ whatsapp_to_customer: string | null; whatsapp_pick_chat: string; pdf_url: string; customer_has_phone: boolean } | null>(null)
  const [copied, setCopied] = useState(false)
  const { run: shareWhatsApp, pending: sharing } = useAsyncAction(async () => {
    setCopied(false)
    const res = await apiFetch(`/api/sales-documents/${id}/share`, { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { alert(data.error || 'Could not create the WhatsApp link.'); return }
    setShare(data)
  })

  const busy = changingStatus || downloading || previewing || emailing || sharing

  const convertLine = (item: any) => {
    const params = new URLSearchParams({
      customer_id: doc.customer_id,
      source_document_item_id: item.id,
      prefill_rate: String(item.rate),
      prefill_gst_rate: String(item.gst_rate || 0),
    })
    if (item.sku_id && item.description) params.set('sku_search', item.description.split(' ')[0])
    window.open(`/dashboard/entry/sell?${params.toString()}`, '_blank')
  }

  if (loading) return <div className="p-6 text-muted-foreground">Loading...</div>
  if (!doc) return <div className="p-6 text-muted-foreground">Document not found</div>

  // A document can only be content-edited (entity/customer/line items) while nothing on
  // it has been converted into a real sale yet -- see the PATCH route's own guard, which
  // is the actual enforcement; this just decides whether to show the button at all.
  // Per-line split straight from the stored row: amount is the GST-inclusive
  // total, the tax heads are what the server computed, and base = amount - tax.
  const isGstDoc = doc.items.some((i: any) => i.gst_type)
  const sumOf = (field: string) => doc.items.reduce((a: number, i: any) => a + Number(i[field] || 0), 0)
  const isIntra = doc.items.some((i: any) => i.gst_type === 'CGST_SGST')

  const canEditContent = ['draft', 'sent'].includes(doc.status) && !doc.items.some((i: any) => i.converted)
  const docLabel = doc.doc_type === 'quotation' ? 'Quotation' : 'Proforma Invoice'

  return (
    <div className={embedded ? "space-y-6" : "max-w-5xl mx-auto space-y-6"}>
      {/* ---------- Toolbar ---------- */}
      <div className="flex flex-wrap justify-between items-center gap-2">
        {embedded ? <span /> : (
          <Button variant="ghost" onClick={() => router.back()}>
            <ArrowLeft className="mr-2 h-4 w-4" /> Back
          </Button>
        )}
        <div className="flex flex-wrap gap-2">
          {canEditContent && (
            <Button variant="outline" onClick={() => setEditing(true)} disabled={busy}>
              <Pencil className="mr-2 h-4 w-4" /> Edit
            </Button>
          )}
          <Button variant="outline" onClick={() => setCloning(true)} disabled={busy} title={`Start a new ${docLabel.toLowerCase()} prefilled from this one`}>
            <Copy className="mr-2 h-4 w-4" /> Clone
          </Button>
          {doc.status === 'draft' && (
            <Button variant="outline" onClick={() => changeStatus('sent')} disabled={busy} loading={changingStatus}>
              <Send className="mr-2 h-4 w-4" /> Mark Sent
            </Button>
          )}
          {['draft', 'sent'].includes(doc.status) && (
            <Button variant="outline" onClick={() => changeStatus('accepted')} disabled={busy} loading={changingStatus}>
              <CheckCircle2 className="mr-2 h-4 w-4 text-success" /> Mark Accepted
            </Button>
          )}
          {['draft', 'sent'].includes(doc.status) && (
            <Button variant="outline" onClick={() => changeStatus('rejected')} disabled={busy} loading={changingStatus}>
              <XCircle className="mr-2 h-4 w-4 text-destructive" /> Mark Rejected
            </Button>
          )}
          {doc.status !== 'void' && (
            <Button variant="outline" onClick={() => changeStatus('void')} disabled={busy} loading={changingStatus}>
              <Ban className="mr-2 h-4 w-4" /> Void
            </Button>
          )}
          <Button variant="outline" onClick={() => previewPdf()} disabled={busy} loading={previewing}>
            <Eye className="mr-2 h-4 w-4" /> Preview
          </Button>
          <Button variant="outline" onClick={() => downloadPdf()} disabled={busy} loading={downloading}>
            <FileText className="mr-2 h-4 w-4" /> Download PDF
          </Button>
          <Button variant="outline" onClick={() => emailDoc()} disabled={busy} loading={emailing}>
            <Mail className="mr-2 h-4 w-4" /> Email
          </Button>
          <Button variant="outline" onClick={() => shareWhatsApp()} disabled={busy} loading={sharing} title="Send this document to the customer on WhatsApp">
            <MessageCircle className="mr-2 h-4 w-4 text-success" /> WhatsApp
          </Button>
          <Button variant="outline" onClick={() => window.print()}>
            <Printer className="mr-2 h-4 w-4" /> Print
          </Button>
        </div>
      </div>

      {share && (
        <div className="rounded-md border border-success/40 bg-success/5 p-3 text-sm flex flex-wrap items-center gap-2">
          <MessageCircle className="h-4 w-4 text-success shrink-0" />
          {share.whatsapp_to_customer ? (
            <a href={share.whatsapp_to_customer} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center rounded-md bg-success text-success-foreground px-3 py-1.5 text-sm font-medium hover:opacity-90">
              Send to {doc.customer_name || 'customer'}{doc.customer_phone ? ` (${doc.customer_phone})` : ''}
            </a>
          ) : (
            <span className="text-muted-foreground">No valid mobile number on this document —</span>
          )}
          <a href={share.whatsapp_pick_chat} target="_blank" rel="noopener noreferrer" className="underline">Choose chat</a>
          <button type="button" className="underline"
            onClick={() => { navigator.clipboard?.writeText(share.pdf_url).then(() => setCopied(true)).catch(() => {}) }}>
            {copied ? 'Link copied' : 'Copy link'}
          </button>
          <span className="text-xs text-muted-foreground">Link works for 30 days.</span>
          <button type="button" onClick={() => setShare(null)} className="ml-auto text-muted-foreground hover:text-foreground" title="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* ---------- Document sheet ---------- */}
      <div className="relative border rounded-xl bg-card shadow-sm overflow-hidden">
        {DOC_RIBBONS[doc.status] && (
          <CornerRibbon label={DOC_RIBBONS[doc.status].label} tone={DOC_RIBBONS[doc.status].tone} />
        )}
        {/* Header band */}
        <div className="p-5 md:p-6 border-b bg-muted/30">
          <div className="flex flex-wrap justify-between items-start gap-4">
            <div>
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">{docLabel}</p>
              <h1 className="text-3xl font-bold tabular-nums">#{doc.document_number}</h1>
              <p className="text-sm text-muted-foreground mt-1">
                {doc.document_date}
                {doc.valid_until && ` · Valid until ${doc.valid_until}`}
                {doc.place_of_supply && ` · Place of Supply: ${doc.place_of_supply}`}
              </p>
            </div>
            <StatusBadge tone={toneFor(SALES_DOCUMENT_STATUS_TONES, doc.status)} className="text-sm px-3 py-1">
              {doc.status}
            </StatusBadge>
          </div>
        </div>

        <div className="p-5 md:p-6 space-y-6">
          {/* Customer: Bill To + Ship To */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-3xl">
            <div className="border rounded-lg p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-muted-foreground mb-2">
                <User className="h-4 w-4" /> Bill To
              </div>
              <p className="text-base font-medium">{doc.customer_name}</p>
              {doc.customer_address && <p className="text-sm text-muted-foreground mt-0.5">{doc.customer_address}</p>}
              {doc.customer_gst && <p className="text-sm text-muted-foreground mt-0.5">GSTIN: {doc.customer_gst}</p>}
              {doc.customer_phone && (
                <p className="text-sm text-muted-foreground mt-0.5 flex items-center gap-1.5">
                  Phone: {doc.customer_phone}
                  <button type="button" onClick={() => shareWhatsApp()} disabled={busy} title="Send this document on WhatsApp"
                    className="text-success hover:opacity-80 disabled:opacity-50">
                    <MessageCircle className="h-4 w-4" />
                  </button>
                </p>
              )}
              {doc.customer_email && <p className="text-sm text-muted-foreground mt-0.5">Email: {doc.customer_email}</p>}
            </div>
            <div className="border rounded-lg p-4">
              <div className="text-sm font-semibold text-muted-foreground mb-2">Ship To</div>
              <p className="text-base font-medium">{doc.customer_name}</p>
              <p className="text-sm text-muted-foreground mt-0.5">{doc.shipping_address || doc.customer_address || 'Same as billing address'}</p>
            </div>
          </div>

          {/* Line items */}
          <div className="overflow-x-auto max-h-80 overflow-y-auto rounded-md border">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted/50 text-left text-muted-foreground">
                  <th className="py-2.5 px-3 font-medium">Description</th>
                  {isGstDoc && <th className="py-2.5 px-3 font-medium">HSN</th>}
                  <th className="py-2.5 px-3 font-medium text-right">Qty</th>
                  <th className="py-2.5 px-3 font-medium text-right">Rate</th>
                  {isGstDoc && <th className="py-2.5 px-3 font-medium text-right">Base</th>}
                  {isGstDoc && <th className="py-2.5 px-3 font-medium text-right">GST</th>}
                  <th className="py-2.5 px-3 font-medium text-right">Amount</th>
                  <th className="py-2.5 px-3 font-medium"></th>
                </tr>
              </thead>
              <tbody>
                {doc.items.map((item: any) => (
                  <tr key={item.id} className="border-t">
                    <td className="py-2.5 px-3">{item.description}</td>
                    {isGstDoc && <td className="py-2.5 px-3 text-muted-foreground whitespace-nowrap">{item.hsn_code || '-'}</td>}
                    <td className="py-2.5 px-3 text-right tabular-nums">{item.quantity}</td>
                    <td className="py-2.5 px-3 text-right tabular-nums">{money(item.rate)}</td>
                    {isGstDoc && <td className="py-2.5 px-3 text-right tabular-nums">{money(Number(item.amount) - Number(item.cgst_amount || 0) - Number(item.sgst_amount || 0) - Number(item.igst_amount || 0))}</td>}
                    {isGstDoc && (
                      <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap text-xs">
                        {item.gst_type === 'IGST' ? (
                          <div>IGST {Number(item.gst_rate)}% {money(item.igst_amount)}</div>
                        ) : item.gst_type ? (
                          <>
                            <div>CGST {Number(item.gst_rate) / 2}% {money(item.cgst_amount)}</div>
                            <div>SGST {Number(item.gst_rate) / 2}% {money(item.sgst_amount)}</div>
                          </>
                        ) : '-'}
                      </td>
                    )}
                    <td className="py-2.5 px-3 text-right tabular-nums font-medium">{money(item.amount)}</td>
                    <td className="py-2.5 px-3 text-right">
                      {item.converted ? (
                        <span className="text-success text-xs font-medium">✓ Converted</span>
                      ) : (
                        <Button variant="link" size="sm" onClick={() => convertLine(item)} className="text-warning">Convert →</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals */}
          <div className="flex justify-end">
            <div className="w-full max-w-xs space-y-1.5">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Subtotal{isGstDoc && ' (before GST)'}</span>
                <span className="tabular-nums">{money(doc.subtotal)}</span>
              </div>
              {isGstDoc && (isIntra ? (
                <>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">CGST</span>
                    <span className="tabular-nums">{money(sumOf('cgst_amount'))}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">SGST</span>
                    <span className="tabular-nums">{money(sumOf('sgst_amount'))}</span>
                  </div>
                </>
              ) : (
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">IGST</span>
                  <span className="tabular-nums">{money(sumOf('igst_amount'))}</span>
                </div>
              ))}
              <div className="flex justify-between text-lg font-bold border-t pt-2 mt-1">
                <span>Total</span>
                <span className="tabular-nums">{money(doc.grand_total)}</span>
              </div>
            </div>
          </div>

          {/* Notes / terms */}
          {(doc.notes || doc.terms_conditions) && (
            <div className="grid md:grid-cols-2 gap-4 border-t pt-6">
              {doc.notes && (
                <div>
                  <h3 className="text-sm font-semibold mb-1">Notes</h3>
                  <p className="text-sm text-muted-foreground whitespace-pre-line">{doc.notes}</p>
                </div>
              )}
              {doc.terms_conditions && (
                <div>
                  <h3 className="text-sm font-semibold mb-1">Terms & Conditions</h3>
                  <p className="text-sm text-muted-foreground whitespace-pre-line">{doc.terms_conditions}</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {editing && (
        <SalesDocumentEditorDialog
          mode="edit"
          docType={doc.doc_type}
          source={doc}
          onClose={() => setEditing(false)}
          onSaved={async () => { setEditing(false); await fetchDoc() }}
        />
      )}
      {cloning && (
        <SalesDocumentEditorDialog
          mode="clone"
          docType={doc.doc_type}
          source={doc}
          onClose={() => setCloning(false)}
          onSaved={(newId) => {
            setCloning(false)
            if (embedded && onCloned) onCloned(newId)
            else router.push(`/dashboard/quotations/${newId}`)
          }}
        />
      )}
      {previewUrl && (
        <PdfPreviewDialog url={previewUrl} title={`${docLabel} ${doc.document_number}`} onClose={() => { URL.revokeObjectURL(previewUrl); setPreviewUrl(null); }} />
      )}
    </div>
  )
}

export default function ViewSalesDocumentPageGuarded() {
  return (
    <RequirePageAccess pageKey="quotations">
      <ViewSalesDocumentPage />
    </RequirePageAccess>
  )
}
