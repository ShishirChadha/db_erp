'use client'

import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { apiFetch } from '@/lib/api-client'
import RequireOwner from '@/components/RequireOwner'
import { useAsyncAction } from '@/lib/useAsyncAction'
import { AddVendorPaymentDialog } from '@/components/AddVendorPaymentDialog'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useLineReorder, LineGrip, lineDropRowClass } from '@/components/LineReorder'

interface PO {
  id: string
  po_number: string
  po_date: string
  vendor_name: string
  purchased_by_type: string
  po_status: string
  amount_paid: number | null
  payment_status: string | null
  grand_total: number | null
}

interface VendorPayment {
  id: string
  amount: number
  payment_account: string | null
  paid_on: string
  method: string | null
  reference: string | null
  note: string | null
  recorded_by_name: string | null
}

interface AssetItem {
  asset_number: string
  serial_number: string | null
  status: string
}

interface POItem {
  id: string
  line_item_number: number
  sku_id: string
  sku_code: string
  sku_desc: string
  quantity: number
  unit_price: number
  gst_percentage: number
  line_total: number
  assets: AssetItem[]
}

interface Invoice {
  id: string
  invoice_number: string
  invoice_date: string
  po_id: string | null
  total_amount: number | null
  gst_total: number | null
  grand_total: number | null
  payment_status: string
  notes: string | null
  attachment_urls: string[] | null
  purchase_order: PO | null
  po_items: POItem[]
}

function InvoiceDetailPage() {
  const params = useParams()
  const router = useRouter()
  const invoiceId = params.id as string

  const [invoice, setInvoice] = useState<Invoice | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [payments, setPayments] = useState<VendorPayment[]>([])
  const [showAddPayment, setShowAddPayment] = useState(false)

  const { run: handleDelete, pending: deleting } = useAsyncAction(async () => {
    if (!confirm('Permanently delete this invoice? This cannot be undone.')) return
    const res = await apiFetch(`/api/purchase-invoices/${invoiceId}`, { method: 'DELETE' })
    if (res.ok) {
      alert('Invoice deleted.')
      router.push('/dashboard/purchase-invoices')
    } else {
      const err = await res.json().catch(() => ({}))
      alert(err.error || 'Failed to delete invoice')
    }
  })

  const fetchInvoice = async () => {
    try {
      const res = await apiFetch(`/api/purchase-invoices/${invoiceId}`)
      if (!res.ok) {
        const errText = await res.text()
        throw new Error(errText || 'Invoice not found')
      }
      const data = await res.json()
      setInvoice(data)
      return data as Invoice
    } catch (err: any) {
      setError(err.message)
      return null
    } finally {
      setLoading(false)
    }
  }

  // Vendor payments are recorded once against the PO (see AddVendorPaymentDialog),
  // not per-invoice -- an invoice's "payment date" is that same ledger, filtered by
  // its own po_id.
  const loadPayments = async (poId: string | null) => {
    if (!poId) { setPayments([]); return }
    const res = await apiFetch(`/api/purchase-orders/${poId}/payments`)
    if (res.ok) setPayments(await res.json())
  }

  useEffect(() => {
    fetchInvoice().then((data) => loadPayments(data?.po_id ?? null))
  }, [invoiceId])

  // A purchase invoice has no lines of its own -- these are its PO's lines. Dragging
  // the grip reorders them through the PO's renumber-only route (same as the PO
  // page), so the PO and this invoice always show the same order.
  const { listRef: itemsBodyRef, ...reorder } = useLineReorder<HTMLTableSectionElement>((from, to) => {
    if (!invoice?.po_id) return
    const next = [...invoice.po_items]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setInvoice({ ...invoice, po_items: next.map((it, i) => ({ ...it, line_item_number: i + 1 })) })
    apiFetch(`/api/purchase-orders/${invoice.po_id}/items/order`, { method: 'PUT', body: JSON.stringify({ item_ids: next.map((it) => it.id) }) })
      .then(async (res) => {
        if (res.ok) return
        const e = await res.json().catch(() => ({}))
        alert(e.error || 'Could not save the new line order.')
        fetchInvoice()
      })
      .catch(() => { alert('Could not save the new line order.'); fetchInvoice() })
  })
  const canReorder = !!invoice?.po_id && invoice?.purchase_order?.po_status !== 'cancelled'

  const deletePayment = async (paymentId: string) => {
    if (!invoice?.po_id) return
    if (!confirm('Remove this payment entry?')) return
    const res = await apiFetch(`/api/purchase-orders/${invoice.po_id}/payments/${paymentId}`, { method: 'DELETE' })
    if (res.ok) {
      loadPayments(invoice.po_id)
      fetchInvoice()
    }
  }

  // Vendor invoice number/date are what GSTR-2B matching and the ITC month use.
  const [editing, setEditing] = useState(false)
  const [editNumber, setEditNumber] = useState('')
  const [editDate, setEditDate] = useState('')
  const [editErr, setEditErr] = useState('')
  const { run: saveEdit, pending: savingEdit } = useAsyncAction(async () => {
    setEditErr('')
    const res = await apiFetch(`/api/purchase-invoices/${invoiceId}`, {
      method: 'PATCH',
      body: JSON.stringify({ invoice_number: editNumber, invoice_date: editDate }),
    })
    if (!res.ok) {
      const e = await res.json().catch(() => ({}))
      setEditErr(e.error || 'Could not save.')
      return
    }
    setEditing(false)
    fetchInvoice()
  })

  if (loading) return <div className="p-4">Loading invoice…</div>
  if (error) return <div className="p-4 text-destructive">Error: {error}</div>
  if (!invoice) return <div className="p-4 text-destructive">Invoice not found.</div>

  return (
    <div className="p-4 max-w-4xl mx-auto">
      <div className="flex justify-between items-center mb-4">
        <h1 className="text-2xl font-bold">{invoice.invoice_number}</h1>
        <div className="flex items-center gap-2">
          {!editing && (
            <Button size="sm" variant="outline" onClick={() => {
              setEditNumber(invoice.invoice_number); setEditDate(invoice.invoice_date); setEditErr(''); setEditing(true)
            }}>
              Edit number / date
            </Button>
          )}
          <span className="px-2 py-1 rounded bg-muted text-muted-foreground capitalize">
            {invoice.payment_status}
          </span>
        </div>
      </div>

      {editing && (
        <div className="bg-card p-4 shadow rounded mb-4 space-y-2">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm">
              <span className="block text-xs text-muted-foreground mb-1">Vendor invoice number</span>
              <input value={editNumber} onChange={(e) => setEditNumber(e.target.value)}
                className="h-8 w-56 rounded-md border border-input bg-background px-2 text-sm" />
            </label>
            <label className="text-sm">
              <span className="block text-xs text-muted-foreground mb-1">Invoice date (as on the vendor&apos;s bill)</span>
              <input type="date" value={editDate} onChange={(e) => setEditDate(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-sm" />
            </label>
            <Button size="sm" onClick={() => saveEdit()} loading={savingEdit}>Save</Button>
            <Button size="sm" variant="outline" onClick={() => setEditing(false)} disabled={savingEdit}>Cancel</Button>
          </div>
          <p className="text-xs text-muted-foreground">Used to match GSTR-2B and to decide the month the ITC belongs to. Not allowed once that month&apos;s GSTR-3B is filed.</p>
          {editErr && <p className="text-xs text-destructive">{editErr}</p>}
        </div>
      )}

      <div className="bg-card p-4 shadow rounded mb-4 grid grid-cols-2 gap-4">
        <div>
          <p><strong>Invoice Date:</strong> {invoice.invoice_date}</p>
          <p><strong>Total Amount:</strong> ₹{invoice.total_amount?.toFixed(2)}</p>
          <p><strong>GST:</strong> ₹{invoice.gst_total?.toFixed(2)}</p>
          <p><strong>Grand Total:</strong> ₹{invoice.grand_total?.toFixed(2)}</p>
        </div>
        <div>
          {invoice.purchase_order && (
            <>
              <p><strong>PO Number:</strong> {invoice.purchase_order.po_number}</p>
              <p><strong>PO Date:</strong> {invoice.purchase_order.po_date}</p>
              <p><strong>Vendor:</strong> {invoice.purchase_order.vendor_name}</p>
              <p><strong>Purchased By:</strong> {invoice.purchase_order.purchased_by_type}</p>
              <p><strong>PO Status:</strong> {(invoice.purchase_order.po_status || '').replace('_', ' ')}</p>
            </>
          )}
        </div>
      </div>

      {invoice.po_items.length > 0 && (
        <div className="mb-4">
          <h2 className="text-lg font-semibold mb-2">Purchased Items</h2>
          <div className="overflow-x-auto max-h-80 overflow-y-auto border rounded">
            <table className="min-w-full text-sm">
              <thead>
                <tr>
                  <th className="border p-2" title={canReorder ? 'Drag the grip to reorder lines (also reorders the PO)' : undefined}>Item #</th>
                  <th className="border p-2">SKU</th>
                  <th className="border p-2">Description</th>
                  <th className="border p-2">Qty</th>
                  <th className="border p-2">Unit Price</th>
                  <th className="border p-2">GST</th>
                  <th className="border p-2">Line Total</th>
                  <th className="border p-2">Asset Numbers (Serial)</th>
                </tr>
              </thead>
              <tbody ref={itemsBodyRef}>
                {invoice.po_items.map((item, idx) => (
                  <tr key={item.id} data-line-row className={cn(reorder.dragFrom === idx && 'opacity-50', lineDropRowClass(reorder, idx, invoice.po_items.length))}>
                    <td className="border p-2">
                      <div className="flex items-center gap-1">
                        {canReorder && <LineGrip reorder={reorder} index={idx} count={invoice.po_items.length} />}
                        <span className="tabular-nums">{item.line_item_number}</span>
                      </div>
                    </td>
                    <td className="border p-2">{item.sku_code}</td>
                    <td className="border p-2">{item.sku_desc}</td>
                    <td className="border p-2">{item.quantity}</td>
                    <td className="border p-2">₹{item.unit_price.toFixed(2)}</td>
                    <td className="border p-2">{item.gst_percentage}%</td>
                    <td className="border p-2">₹{item.line_total.toFixed(2)}</td>
                    <td className="border p-2 text-sm">
                      {item.assets.length > 0 ? (
                        <div>
                          {item.assets.map((asset, i) => (
                            <div key={i}>
                              <strong>{asset.asset_number}</strong>
                              {asset.serial_number ? ` (${asset.serial_number})` : ''}
                              <span className="ml-1 text-muted-foreground">[{asset.status}]</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {invoice.purchase_order && (
        <div className="border rounded p-3 space-y-2 mb-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="font-medium">Vendor Payment</p>
              <div className="text-sm capitalize">
                {invoice.purchase_order.payment_status} · ₹{(invoice.purchase_order.amount_paid ?? 0).toFixed(2)} of ₹{(invoice.purchase_order.grand_total ?? 0).toFixed(2)}
              </div>
            </div>
            {invoice.purchase_order.payment_status !== 'paid' && (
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
      )}

      {invoice.notes && (
        <div className="mb-4">
          <h3 className="font-semibold mb-1">Notes</h3>
          <p className="text-muted-foreground">{invoice.notes}</p>
        </div>
      )}
      {invoice.attachment_urls && invoice.attachment_urls.length > 0 && (
        <div className="mb-4">
          <h3 className="font-semibold mb-1">Attachments</h3>
          <div className="flex flex-col gap-1">
            {invoice.attachment_urls.map((key, idx) => (
              <Button
                key={idx}
                type="button"
                variant="link"
                size="sm"
                className="justify-start p-0 h-auto"
                onClick={async () => {
                  const res = await apiFetch('/api/storage/download-url', {
                    method: 'POST',
                    body: JSON.stringify({ key, expiresIn: 300 }),
                  })
                  if (!res.ok) {
                    alert('Could not open attachment')
                    return
                  }
                  const { url } = await res.json()
                  window.open(url, '_blank')
                }}
              >
                View Attachment {idx + 1}
              </Button>
            ))}
          </div>
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="destructive" onClick={() => handleDelete()} loading={deleting}>
          Delete Invoice
        </Button>
        <Button variant="outline" onClick={() => router.back()} disabled={deleting}>Back</Button>
      </div>

      {showAddPayment && invoice.po_id && invoice.purchase_order && (
        <AddVendorPaymentDialog
          poId={invoice.po_id}
          balanceDue={(invoice.purchase_order.grand_total ?? 0) - (invoice.purchase_order.amount_paid ?? 0)}
          onClose={() => setShowAddPayment(false)}
          onSaved={() => { loadPayments(invoice.po_id); fetchInvoice() }}
        />
      )}
    </div>
  )
}

export default function InvoiceDetailPageGuarded() {
  return (
    <RequireOwner>
      <InvoiceDetailPage />
    </RequireOwner>
  )
}