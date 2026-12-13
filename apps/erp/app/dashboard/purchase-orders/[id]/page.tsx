'use client'

import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import dynamic from 'next/dynamic'
import { apiFetch } from '@/lib/api-client'
import RequireOwner from '@/components/RequireOwner'
import { useAsyncAction } from '@/lib/useAsyncAction'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useLineReorder, LineGrip, lineDropRowClass } from '@/components/LineReorder'
import { downloadPdfFromResponse, previewablePdfUrl } from '@/lib/download-pdf'
import { Eye, FileText, MessageCircle, X } from 'lucide-react'

// Each of these only renders behind a click (gated by a state flag) -- code-split
// out of the initial bundle rather than shipped unconditionally.
const EditPoItemDialog = dynamic(() => import('@/components/EditPoItemDialog').then(m => m.EditPoItemDialog), { ssr: false })
const EditPoVendorDialog = dynamic(() => import('@/components/EditPoVendorDialog').then(m => m.EditPoVendorDialog), { ssr: false })
const AttachUnitsDialog = dynamic(() => import('@/components/AttachUnitsDialog').then(m => m.AttachUnitsDialog), { ssr: false })
const PdfPreviewDialog = dynamic(() => import('@/components/PdfPreviewDialog'), { ssr: false })
const MoveUnitDialog = dynamic(() => import('@/components/MoveUnitDialog').then(m => m.MoveUnitDialog), { ssr: false })
const AddVendorPaymentDialog = dynamic(() => import('@/components/AddVendorPaymentDialog').then(m => m.AddVendorPaymentDialog), { ssr: false })

interface POItem {
  id: string
  line_item_number: number
  sku_id: string
  base_sku_code: string
  variant_number: number
  sku_code: string
  sku_description: string
  sku_brand: string
  sku_model: string
  sku_specs: Record<string, any>
  hsn_code: string
  quantity: number
  unit_price: number
  gst_percentage: number
  line_total: number
  asset_numbers_reserved: string[]
  serial_numbers: string[]
  units: { asset_number: string; serial_number: string | null; entry_date: string | null; status: string }[]
  sku_category: string | null
  is_serialized: boolean
  received_quantity: number
  notes?: string | null
}

interface PurchaseOrder {
  id: string
  po_number: string
  po_date: string
  vendor_id: string
  vendor_name: string
  po_status: string
  purchase_type: string
  purchased_by_type: string
  expected_delivery_date: string | null
  delivery_location: string | null
  remarks: string | null
  total_amount: number
  gst_total: number
  grand_total: number
  amount_paid: number
  payment_status: string
  items: POItem[]
}

interface VendorPayment {
  id: string
  amount: number
  payment_account: string | null
  paid_on: string
  method: string | null
  reference: string | null
  note: string | null
  recorded_at: string
  recorded_by_name: string | null
}

// `poId`/`embedded` let this exact component be reused inline inside the
// Purchase Orders list page's detail pane (see app/dashboard/purchase-orders/
// page.tsx) instead of duplicating this ~500 lines of fetch/receive/edit logic
// a second time -- embedded mode just fetches by the given id instead of a
// route param, and drops the standalone-page chrome (back link, outer padding/
// max-width, which the list page's pane already supplies).
export function PODetailPage({ poId: poIdProp, embedded, onDeleted }: { poId?: string; embedded?: boolean; onDeleted?: () => void } = {}) {
  const params = useParams()
  const router = useRouter()
  const poId = poIdProp ?? (params.id as string)

  const [po, setPo] = useState<PurchaseOrder | null>(null)
  const [loading, setLoading] = useState(true)
  const [showReceiveModal, setShowReceiveModal] = useState(false)
  const [receipts, setReceipts] = useState<Record<string, string>>({}) // serialized: asset_number -> serial
  const [fungibleReceipts, setFungibleReceipts] = useState<Record<string, number | ''>>({}) // fungible: po_item_id -> qty received now
  const [editingItemId, setEditingItemId] = useState<string | null>(null)
  const [editingVendor, setEditingVendor] = useState(false)
  const [attachingUnits, setAttachingUnits] = useState(false)
  const [movingUnit, setMovingUnit] = useState<{ assetNumber: string; serialNumber: string | null; entryDate: string | null; skuLabel: string } | null>(null)
  const [removingAssetNumber, setRemovingAssetNumber] = useState<string | null>(null)
  const [removingItemId, setRemovingItemId] = useState<string | null>(null)
  const [payments, setPayments] = useState<VendorPayment[]>([])
  const [showAddPayment, setShowAddPayment] = useState(false)

  const fetchPO = async () => {
    setLoading(true)
    const res = await apiFetch(`/api/purchase-orders/${poId}`)
    if (res.ok) {
      const data = await res.json()
      // Ensure items is an array
      data.items = data.items || []
      setPo(data)
    }
    setLoading(false)
  }

  const loadPayments = async () => {
    const res = await apiFetch(`/api/purchase-orders/${poId}/payments`)
    if (res.ok) setPayments(await res.json())
  }

  useEffect(() => {
    fetchPO()
    loadPayments()
  }, [poId])

  // Drag the grip to reorder lines: shown at once, then saved by renumbering
  // line_item_number only (PUT /items/order) -- the line rows themselves, and the
  // units/receipts tied to them, are untouched. On failure the PO is reloaded.
  const { listRef: itemsBodyRef, ...reorder } = useLineReorder<HTMLTableSectionElement>((from, to) => {
    if (!po) return
    const next = [...po.items]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setPo({ ...po, items: next.map((it, i) => ({ ...it, line_item_number: i + 1 })) })
    apiFetch(`/api/purchase-orders/${poId}/items/order`, { method: 'PUT', body: JSON.stringify({ item_ids: next.map((it) => it.id) }) })
      .then(async (res) => {
        if (res.ok) return
        const e = await res.json().catch(() => ({}))
        alert(e.error || 'Could not save the new line order.')
        fetchPO()
      })
      .catch(() => { alert('Could not save the new line order.'); fetchPO() })
  })
  const canReorder = po?.po_status !== 'cancelled'

  // PDF for the vendor (Preview / Download) and WhatsApp: the server makes the PDF
  // + a 30-day digitalbluez.com/d/<code> link and hands back wa.me links that
  // pre-fill the message to the vendor's mobile (same as invoices/PIs). Nothing is
  // sent until someone presses send in WhatsApp.
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const pdfName = () => `PO_${(po?.po_number || 'PO').replace(/\//g, '-')}.pdf`
  const { run: previewPdf, pending: previewing } = useAsyncAction(async () => {
    const res = await apiFetch(`/api/purchase-orders/${poId}/pdf`)
    if (!res.ok) { alert('Could not make the PDF.'); return }
    setPreviewUrl(await previewablePdfUrl(res, pdfName()))
  })
  const { run: downloadPdf, pending: downloading } = useAsyncAction(async () => {
    const res = await apiFetch(`/api/purchase-orders/${poId}/pdf`)
    if (!res.ok) { alert('Could not make the PDF.'); return }
    await downloadPdfFromResponse(res, pdfName())
  })
  const [share, setShare] = useState<{ whatsapp_to_vendor: string | null; whatsapp_pick_chat: string; pdf_url: string; vendor_name: string | null; vendor_phone: string | null } | null>(null)
  const [copied, setCopied] = useState(false)
  const { run: shareWhatsApp, pending: sharing } = useAsyncAction(async () => {
    setCopied(false)
    const res = await apiFetch(`/api/purchase-orders/${poId}/share`, { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { alert(data.error || 'Could not create the WhatsApp link.'); return }
    setShare(data)
  })

  const deletePayment = async (paymentId: string) => {
    if (!confirm('Remove this payment entry?')) return
    const res = await apiFetch(`/api/purchase-orders/${poId}/payments/${paymentId}`, { method: 'DELETE' })
    if (res.ok) {
      loadPayments()
      fetchPO()
    }
  }

  const { run: handleReceiveSubmit, pending: receiving } = useAsyncAction(async () => {
    if (!po) return
    const itemsPayload: any[] = []
    for (const item of po.items) {
      if (item.is_serialized) {
        const assetsToReceive = (item.asset_numbers_reserved || []).filter(asset => receipts[asset])
        if (assetsToReceive.length === 0) continue
        const assets = assetsToReceive.map(asset => ({ asset_number: asset, serial_number: receipts[asset] }))
        itemsPayload.push({ po_item_id: item.id, assets })
      } else {
        // Fungible line: a single quantity received now (no serials).
        const qty = fungibleReceipts[item.id]
        if (!qty || qty <= 0) continue
        itemsPayload.push({ po_item_id: item.id, quantity: qty })
      }
    }
    if (itemsPayload.length === 0) {
      alert('Nothing entered to receive.')
      return
    }
    const res = await apiFetch(`/api/purchase-orders/${poId}/receive`, {
      method: 'POST',
      body: JSON.stringify({ items: itemsPayload }),
    })
    if (res.ok) {
      const result = await res.json().catch(() => ({}))
      const promoted = result.promoted_count || 0
      alert(
        promoted > 0
          ? `Goods received successfully! (${promoted} matched existing employee-intake stock -- no duplicate stock added.)`
          : 'Goods received successfully!'
      )
      setShowReceiveModal(false)
      setReceipts({})
      setFungibleReceipts({})
      fetchPO()
      return
    }
    const err = await res.json().catch(() => ({}))
    // One or more serials already exist elsewhere in the system -- hard block, no
    // confirm-and-proceed override. Surface exactly which ones collided.
    if (err.error_code === 'duplicate_serial') {
      const lines = (err.duplicates || []).map((d: any) =>
        `${d.serial_number} -- already ${d.existing.asset_number || 'untagged'} (status: ${d.existing.status}, source: ${d.existing.source})`
      ).join('\n')
      alert(`${err.error}\n\n${lines}`)
      return
    }
    alert(err.error || 'Failed to receive goods.')
  })

  const { run: handleSubmitPO, pending: submittingPO } = useAsyncAction(async () => {
    const res = await apiFetch(`/api/purchase-orders/${poId}/submit`, { method: 'POST' })
    if (res.ok) {
      alert('PO submitted successfully.')
      fetchPO()
    } else {
      const err = await res.json().catch(() => ({}))
      alert(err.error || 'Submission failed')
    }
  })

  const { run: handleCancelPO, pending: cancellingPO } = useAsyncAction(async () => {
    if (!confirm('Are you sure you want to cancel this Purchase Order?')) return
    const res = await apiFetch(`/api/purchase-orders/${poId}`, {
      method: 'PUT',
      body: JSON.stringify({ po_status: 'cancelled' })
    })
    if (res.ok) {
      alert('Purchase Order cancelled.')
      fetchPO()
    } else {
      const err = await res.json().catch(() => ({}))
      alert(err.error || 'Failed to cancel PO')
    }
  })

  const { run: handleDeletePO, pending: deletingPO } = useAsyncAction(async () => {
    if (!confirm('PERMANENTLY DELETE this Purchase Order? All items and assets will be removed. This cannot be undone.')) return
    const res = await apiFetch(`/api/purchase-orders/${poId}/hard-delete`, { method: 'DELETE' })
    if (res.ok) {
      alert('Purchase Order permanently deleted.')
      // Embedded (list page's detail pane) needs the parent to drop the now-gone
      // id and refetch its list -- a same-route router.push wouldn't remount us.
      if (onDeleted) onDeleted()
      else router.push('/dashboard/purchase-orders')
    } else {
      const err = await res.json().catch(() => ({}))
      alert(err.error || 'Failed to delete PO')
    }
  })

  // Accessory (quantity-only) line attached by mistake: takes it off the PO and returns
  // its receipts to "not on a PO" -- stock is unchanged (see DELETE on the items route).
  const handleRemoveLine = async (item: any) => {
    if (removingItemId) return
    const label = item.sku?.full_sku_code || 'this line'
    if (!confirm(`Remove ${label} (qty ${item.quantity}) from this PO?\n\nThe items stay in stock and go back to "not on a PO", ready to attach to the right PO.`)) return
    setRemovingItemId(item.id)
    try {
      let res = await apiFetch(`/api/purchase-orders/${poId}/items/${item.id}`, { method: 'DELETE', body: JSON.stringify({}) })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        if (err.error_code === 'already_invoiced') {
          if (!confirm(`${err.error}\n\nProceed anyway?`)) return
          res = await apiFetch(`/api/purchase-orders/${poId}/items/${item.id}`, { method: 'DELETE', body: JSON.stringify({ confirm_despite_invoice: true }) })
        }
        if (!res.ok) {
          const err2 = await res.json().catch(() => ({}))
          alert(err2.error || 'Failed to remove line.')
          return
        }
      }
      fetchPO()
    } finally {
      setRemovingItemId(null)
    }
  }

  const handleRemoveUnit = async (assetNumber: string) => {
    if (removingAssetNumber) return
    if (!confirm(`Remove ${assetNumber} from this PO?`)) return
    setRemovingAssetNumber(assetNumber)
    try {
      const body = { asset_number: assetNumber }
      let res = await apiFetch(`/api/purchase-orders/${poId}/remove-unit`, { method: 'POST', body: JSON.stringify(body) })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        if (err.error_code === 'already_invoiced') {
          if (!confirm(`${err.error}\n\nProceed anyway?`)) return
          res = await apiFetch(`/api/purchase-orders/${poId}/remove-unit`, {
            method: 'POST',
            body: JSON.stringify({ ...body, confirm_despite_invoice: true }),
          })
        }
        if (!res.ok) {
          const err2 = await res.json().catch(() => ({}))
          alert(err2.error || 'Failed to remove unit.')
          return
        }
      }
      fetchPO()
    } finally {
      setRemovingAssetNumber(null)
    }
  }

  if (loading) return <div className="p-4">Loading PO...</div>
  if (!po) return <div className="p-4 text-destructive">Purchase Order not found.</div>

  return (
    <div className={embedded ? '' : 'p-4 max-w-4xl mx-auto'}>
      {!embedded && (
        <button onClick={() => router.push('/dashboard/purchase-orders')} className="text-sm text-muted-foreground hover:text-foreground mb-2">
          ← Back to Purchase Orders
        </button>
      )}
      <div className="flex flex-wrap justify-between items-center gap-2 mb-4">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold">{po.po_number}</h1>
          <span className={`px-2 py-1 rounded text-primary-foreground capitalize ${po.po_status === 'draft' ? 'bg-muted-foreground' : 'bg-success'}`}>
            {(po.po_status || '').replace('_', ' ')}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => previewPdf()} loading={previewing}>
            <Eye className="mr-1.5 h-4 w-4" /> Preview
          </Button>
          <Button variant="outline" size="sm" onClick={() => downloadPdf()} loading={downloading}>
            <FileText className="mr-1.5 h-4 w-4" /> Download PDF
          </Button>
          <Button variant="outline" size="sm" onClick={() => shareWhatsApp()} loading={sharing} title="Send this PO to the vendor on WhatsApp">
            <MessageCircle className="mr-1.5 h-4 w-4 text-success" /> WhatsApp
          </Button>
        </div>
      </div>

      {share && (
        <div className="mb-4 rounded-md border border-success/40 bg-success/5 p-3 text-sm flex flex-wrap items-center gap-2">
          <MessageCircle className="h-4 w-4 text-success shrink-0" />
          {share.whatsapp_to_vendor ? (
            <a href={share.whatsapp_to_vendor} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center rounded-md bg-success text-success-foreground px-3 py-1.5 text-sm font-medium hover:opacity-90">
              Send to {share.vendor_name || 'vendor'}{share.vendor_phone ? ` (${share.vendor_phone})` : ''}
            </a>
          ) : (
            <span className="text-muted-foreground">No valid mobile number for this vendor —</span>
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

      <div className="grid grid-cols-2 gap-4 mb-4 bg-card p-4 shadow rounded">
        <div>
          <p>
            <strong>Vendor:</strong> {po.vendor_name}
            {po.po_status !== 'cancelled' && (
              <Button variant="link" size="sm" onClick={() => setEditingVendor(true)} className="ml-1 text-xs">Edit</Button>
            )}
          </p>
          <p>
            <strong>PO Date:</strong> {po.po_date}
            {po.po_status !== 'cancelled' && (
              <Button variant="link" size="sm" onClick={() => setEditingVendor(true)} className="ml-1 text-xs">Edit</Button>
            )}
          </p>
          <p><strong>Expected Delivery:</strong> {po.expected_delivery_date || 'N/A'}</p>
        </div>
        <div>
          <p><strong>Type:</strong> {po.purchase_type} / {po.purchased_by_type}</p>
          <p><strong>Status:</strong> {(po.po_status || '').replace('_', ' ')}</p>
          <p><strong>Remarks:</strong> {po.remarks || '-'}</p>
        </div>
      </div>

      <div className="flex justify-between items-center mb-2">
        <h2 className="text-lg font-semibold">Line Items</h2>
        {po.po_status !== 'cancelled' && (
          <Button variant="link" size="sm" onClick={() => setAttachingUnits(true)} className="text-sm">
            + Add Units from Stock
          </Button>
        )}
      </div>
      <div className="max-h-80 overflow-y-auto border mb-4">
      <table className="min-w-full text-sm">
        <thead>
          <tr>
            <th className="border p-2" title={canReorder ? 'Drag the grip to reorder lines' : undefined}>Item #</th>
            <th className="border p-2">SKU</th>
            <th className="border p-2">Specs</th>
            <th className="border p-2">HSN</th>
            <th className="border p-2">Qty</th>
            <th className="border p-2">Unit Price</th>
            <th className="border p-2">GST</th>
            <th className="border p-2">Line Total</th>
            <th className="border p-2">Assets Reserved</th>
            <th className="border p-2">Received</th>
            {po.po_status !== 'cancelled' && <th className="border p-2">Edit</th>}
          </tr>
        </thead>
        <tbody ref={itemsBodyRef}>
          {(po.items || []).map((item, idx) => {
            // Build specs summary
            const specsSummary = [
              item.sku_brand,
              item.sku_model,
              ...Object.entries(item.sku_specs || {})
                .filter(([_, val]) => val !== null && val !== '' && val !== undefined)
                .map(([key, val]) => `${key}: ${val}`)
            ].filter(Boolean).join(', ') || '—'

            return (
              <tr key={item.id} data-line-row className={cn(reorder.dragFrom === idx && 'opacity-50', lineDropRowClass(reorder, idx, po.items.length))}>
                <td className="border p-2">
                  <div className="flex items-center gap-1">
                    {canReorder && <LineGrip reorder={reorder} index={idx} count={po.items.length} />}
                    <span className="tabular-nums">{item.line_item_number}</span>
                  </div>
                </td>
                <td className="border p-2">
                  <div className="font-medium">{item.sku_code || `${item.base_sku_code}-${String(item.variant_number).padStart(3, '0')}`}</div>
                  <div className="text-xs text-muted-foreground">{item.sku_description}</div>
                </td>
                <td className="border p-2 text-xs text-muted-foreground">{specsSummary}</td>
                <td className="border p-2 text-xs">{item.hsn_code || '—'}</td>
                <td className="border p-2">{item.quantity}</td>
                <td className="border p-2">₹{(item.unit_price ?? 0).toFixed(2)}</td>
                <td className="border p-2">{item.gst_percentage}%</td>
                <td className="border p-2">₹{(item.line_total ?? 0).toFixed(2)}</td>
                <td className="border p-2 text-sm">
                  {item.is_serialized ? (
                    (item.units || []).length > 0 ? (
                      <div className="space-y-0.5">
                        {item.units.map((unit) => (
                          <div key={unit.asset_number} className="flex items-center gap-1">
                            <span>{unit.asset_number}</span>
                            <span className="text-xs text-muted-foreground">
                              ({unit.entry_date ? unit.entry_date.slice(0, 10) : 'no entry date'})
                            </span>
                            {po.po_status !== 'cancelled' && (
                              <Button
                                variant="link"
                                size="sm"
                                onClick={() => setMovingUnit({
                                  assetNumber: unit.asset_number,
                                  serialNumber: unit.serial_number,
                                  entryDate: unit.entry_date,
                                  skuLabel: item.sku_code,
                                })}
                                className="text-xs text-muted-foreground hover:text-primary/80"
                              >
                                Move
                              </Button>
                            )}
                            {po.po_status !== 'cancelled' && (
                              <Button
                                variant="link"
                                size="sm"
                                onClick={() => handleRemoveUnit(unit.asset_number)}
                                disabled={removingAssetNumber === unit.asset_number}
                                className="text-xs text-muted-foreground hover:text-destructive"
                              >
                                Remove
                              </Button>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : '-'
                  ) : <span className="text-muted-foreground">quantity item</span>}
                </td>
                <td className="border p-2 text-sm">
                  {item.is_serialized
                    ? ((item.serial_numbers || []).join(', ') || '-')
                    : `${item.received_quantity} of ${item.quantity}`}
                </td>
                {po.po_status !== 'cancelled' && (
                  <td className="border p-2 text-center">
                    <Button variant="link" size="sm" onClick={() => setEditingItemId(item.id)} className="text-xs">Edit</Button>
                    {!item.is_serialized && (
                      <Button
                        variant="link"
                        size="sm"
                        onClick={() => handleRemoveLine(item)}
                        loading={removingItemId === item.id}
                        disabled={!!removingItemId}
                        className="text-xs text-destructive"
                        title="Take this line off the PO; the items stay in stock"
                      >
                        Remove
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
      </div>

      <div className="text-right font-bold text-lg">
        Grand Total: ₹{(po.grand_total ?? 0).toFixed(2)}
      </div>

      <div className="border rounded p-3 space-y-2 mt-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="font-medium">Vendor Payment</p>
            <div className="text-sm capitalize">
              {po.payment_status} · ₹{(po.amount_paid ?? 0).toFixed(2)} of ₹{(po.grand_total ?? 0).toFixed(2)}
            </div>
          </div>
          {po.payment_status !== 'paid' && (
            <Button variant="outline" size="sm" onClick={() => setShowAddPayment(true)}>
              Add Payment
            </Button>
          )}
        </div>
        {payments.length > 0 && (
          <ul className="text-xs border-t pt-2 divide-y max-h-32 overflow-y-auto">
            {payments.map((p) => (
              <li key={p.id} className="py-1 flex items-center justify-between gap-2">
                <div>
                  ₹{p.amount.toFixed(2)}{p.payment_account ? ` · ${p.payment_account}` : ''}{p.method ? ` · ${p.method}` : ''}
                  {p.note ? ` · ${p.note}` : ''}
                  <div className="text-muted-foreground">
                    {new Date(p.paid_on).toLocaleDateString()}{p.recorded_by_name ? ` · ${p.recorded_by_name}` : ''}
                  </div>
                </div>
                <Button variant="link" size="sm" onClick={() => deletePayment(p.id)} className="text-destructive shrink-0">
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Primary PO actions -- merged into a single wrapping row (each used to be
          its own full-width mt-4 block, which wasted vertical space whenever more
          than one applied for the current status, e.g. draft shows Submit+Cancel+
          Delete all at once). */}
      <div className="mt-4 flex flex-wrap gap-2">
        {['submitted', 'partially_received'].includes(po.po_status || '') && (
          <Button onClick={() => setShowReceiveModal(true)}>Receive Goods</Button>
        )}

        {po.po_status === 'draft' && (
          <Button variant="secondary" onClick={() => handleSubmitPO()} loading={submittingPO}>
            Submit PO
          </Button>
        )}

        {['draft', 'submitted'].includes(po.po_status || '') && (
          <Button variant="destructive" onClick={() => handleCancelPO()} loading={cancellingPO}>
            Cancel PO
          </Button>
        )}

        {['draft', 'cancelled'].includes(po.po_status || '') && (
          <Button variant="destructive" onClick={() => handleDeletePO()} loading={deletingPO}>
            Delete PO
          </Button>
        )}

        {['submitted', 'partially_received', 'received', 'invoiced'].includes(po.po_status || '') && (
          <Button variant="outline" onClick={() => router.push(`/dashboard/purchase-invoices/new?po_id=${poId}`)}>
            Create Invoice
          </Button>
        )}
      </div>

      {/* Receive Modal (unchanged) */}
      {showReceiveModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-card p-6 rounded shadow-lg max-w-lg w-full max-h-[90vh] overflow-y-auto">
            <h2 className="text-xl font-bold mb-4">Receive Goods</h2>
            <p className="mb-4 text-sm text-muted-foreground">
              Enter serial numbers for serialized units, or a received quantity for accessory lines.
            </p>
            {po.items.map(item => {
              const remaining = item.quantity - item.received_quantity
              return (
                <div key={item.id} className="mb-4">
                  <p className="font-medium">
                    {item.sku_code || `${item.base_sku_code}-${String(item.variant_number).padStart(3, '0')}`} (Qty: {item.quantity})
                    {!item.is_serialized && item.received_quantity > 0 && (
                      <span className="text-xs text-muted-foreground"> — {item.received_quantity} already received</span>
                    )}
                  </p>
                  {item.is_serialized ? (
                    (item.asset_numbers_reserved || []).map(asset => (
                      <div key={asset} className="flex items-center gap-2 mt-1">
                        <label className="w-24 text-sm">{asset}</label>
                        <input
                          type="text"
                          value={receipts[asset] || ''}
                          onChange={(e) => setReceipts(prev => ({ ...prev, [asset]: e.target.value }))}
                          className="border p-1 flex-1 rounded"
                          placeholder="Serial #"
                        />
                      </div>
                    ))
                  ) : remaining > 0 ? (
                    <div className="flex items-center gap-2 mt-1">
                      <label className="text-sm">Quantity received now:</label>
                      <input
                        type="number"
                        min={1}
                        max={remaining}
                        value={fungibleReceipts[item.id] ?? ''}
                        onChange={(e) => setFungibleReceipts(prev => ({ ...prev, [item.id]: e.target.value === '' ? '' : Number(e.target.value) }))}
                        className="border p-1 w-24 rounded"
                        placeholder={`max ${remaining}`}
                      />
                    </div>
                  ) : (
                    <p className="text-xs text-success mt-1">Fully received.</p>
                  )}
                </div>
              )
            })}
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowReceiveModal(false)}>
                Cancel
              </Button>
              <Button onClick={() => handleReceiveSubmit()} loading={receiving}>
                Confirm Receipt
              </Button>
            </div>
          </div>
        </div>
      )}

      {editingItemId && po.items.find(i => i.id === editingItemId) && (
        <EditPoItemDialog
          poId={poId}
          poStatus={po.po_status}
          item={(() => {
            const i = po.items.find(x => x.id === editingItemId)!
            return { id: i.id, sku_id: i.sku_id, sku_code: i.sku_code, quantity: i.quantity, unit_price: i.unit_price, gst_percentage: i.gst_percentage, notes: i.notes, hsn_code: i.hsn_code }
          })()}
          allItems={po.items.map(i => ({ id: i.id, sku_id: i.sku_id, sku_code: i.sku_code, quantity: i.quantity, unit_price: i.unit_price, gst_percentage: i.gst_percentage, notes: i.notes }))}
          onClose={() => setEditingItemId(null)}
          onSaved={fetchPO}
        />
      )}

      {editingVendor && (
        <EditPoVendorDialog
          poId={poId}
          currentVendorId={po.vendor_id}
          currentPoDate={po.po_date}
          onClose={() => setEditingVendor(false)}
          onSaved={fetchPO}
        />
      )}

      {attachingUnits && (
        <AttachUnitsDialog
          poId={poId}
          onClose={() => setAttachingUnits(false)}
          onSaved={fetchPO}
        />
      )}

      {movingUnit && (
        <MoveUnitDialog
          sourcePoId={poId}
          assetNumber={movingUnit.assetNumber}
          serialNumber={movingUnit.serialNumber}
          entryDate={movingUnit.entryDate}
          skuLabel={movingUnit.skuLabel}
          onClose={() => setMovingUnit(null)}
          onSaved={fetchPO}
        />
      )}

      {showAddPayment && po && (
        <AddVendorPaymentDialog
          poId={poId}
          balanceDue={(po.grand_total ?? 0) - (po.amount_paid ?? 0)}
          onClose={() => setShowAddPayment(false)}
          onSaved={() => {
            loadPayments()
            fetchPO()
          }}
        />
      )}
      {previewUrl && (
        <PdfPreviewDialog url={previewUrl} title={`Purchase Order ${po.po_number}`} onClose={() => { URL.revokeObjectURL(previewUrl); setPreviewUrl(null) }} />
      )}
    </div>
  )
}

export default function PODetailPageGuarded() {
  return (
    <RequireOwner>
      <PODetailPage />
    </RequireOwner>
  )
}