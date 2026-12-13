'use client'

import { useState, useEffect, useRef } from 'react'
import { Plus, X, GripVertical } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import { SearchableCustomerSelect } from '@/components/SearchableCustomerSelect'
import AddCustomerDialog from '@/components/AddCustomerDialog'
import { useAsyncAction } from '@/lib/useAsyncAction'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ResizableDialogContent } from '@/components/ResizableDialogContent'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type SalesDocType = 'quotation' | 'proforma'

export interface SalesDocLineItem {
  item_type: 'sku' | 'accessory' | 'custom'
  sku_id?: string
  accessory_id?: string
  description: string
  hsn_code?: string
  quantity: number
  rate: number
  gst_rate: number
  // Set only when the rate was typed as a tax-paid (incl. GST) price: then a GST %
  // change keeps that price fixed and re-derives `rate`. Never sent as the rate --
  // `rate` is always the pre-GST figure the server stores.
  incl_rate?: number
  // Client-only stable row key, so a dragged line keeps its own inputs. Never sent.
  uid?: string
}

let lineUidSeq = 0
const newLineUid = () => `line-${++lineUidSeq}`
// Fresh keys for lines coming back from a saved draft, so they can never clash
// with keys this session hands out.
const withLineUids = (items: SalesDocLineItem[]): SalesDocLineItem[] =>
  items.map((it) => ({ ...it, uid: newLineUid() }))

// Nearest ancestor that scrolls vertically (the dialog body), for auto-scroll while dragging.
function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  for (let n = el?.parentElement; n; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n
  }
  return null
}

// Drafts autosaved before per-line pre/post-GST entry carried a document-wide
// mode; an 'inclusive' one held tax-paid rates, converted back on restore.
export type PriceMode = 'exclusive' | 'inclusive'

interface SalesDocumentDefaults {
  next_number: string | null
  is_gst_registered: boolean
  default_notes: string | null
  default_terms: string | null
  entity_state_code: string | null
  place_of_supply: string | null
}

export const ENTITY_LABELS: Record<string, string> = { digitalbluez: 'Digitalbluez', techtenth: 'Techtenth', cash: 'Cash' }

export const DOC_LABELS: Record<SalesDocType, string> = { quotation: 'Quotation', proforma: 'Proforma Invoice' }

const GST_RATE_OPTIONS = [0, 5, 18, 40]

const round2 = (n: number) => Math.round(n * 100) / 100
const toExclusive = (rate: number, gstRate: number) => round2(rate / (1 + gstRate / 100))
const toInclusive = (rate: number, gstRate: number) => round2(rate * (1 + gstRate / 100))

// One line's base / tax split / total, computed exactly like computeLineGst() in
// lib/sales-documents.ts (same rounding) from the pre-GST rate the server will
// store -- so what the form shows per line is what gets saved, in either mode.
function lineBreakdown(it: SalesDocLineItem, isGstRegistered: boolean, isIntraState: boolean) {
  const base = it.quantity * it.rate
  const gst = isGstRegistered ? Math.round(base * it.gst_rate * 100) / 10000 : 0
  const cgst = isGstRegistered && isIntraState ? gst / 2 : 0
  const igst = isGstRegistered && !isIntraState ? gst : 0
  return { base, cgst, sgst: cgst, igst, gst, total: base + gst }
}

const money = (n: number) => `₹${n.toFixed(2)}`

// Grid templates for the Zoho-style item table (Item Details / Qty / Rate / Tax /
// Amount / remove). Only applied once the dialog itself is wide enough
// (@2xl container query, not the viewport) -- narrower, each line stacks so the
// table never scrolls sideways.
const GRID_WITH_TAX = '@2xl:grid-cols-[minmax(0,1fr)_5rem_7.5rem_6.5rem_7rem_2rem]'
const GRID_NO_TAX = '@2xl:grid-cols-[minmax(0,1fr)_5rem_7.5rem_7rem_2rem]'

// A line's rate as two linked boxes -- before GST and incl. GST -- so a price can
// be typed either way per line. The box being typed in keeps its raw text (no
// reformatting mid-typing); the other one follows. Non-GST entities get one box.
// `rate` is always the pre-GST figure; `incl_rate` is the tax-paid price only when
// that's the box the person typed in. Shared by the Quotation/PI and Invoice forms.
export function DualRateInput({ it, showGst, onRate }: {
  it: { rate: number; gst_rate: number; incl_rate?: number }
  showGst: boolean
  onRate: (rate: number, inclRate?: number) => void
}) {
  const [editing, setEditing] = useState<'pre' | 'incl' | null>(null)
  const [text, setText] = useState('')
  const fmt = (n: number) => (n ? String(round2(n)) : '')
  const pre = editing === 'pre' ? text : fmt(it.rate)
  const incl = editing === 'incl' ? text : fmt(it.incl_rate ?? toInclusive(it.rate, it.gst_rate))
  const box = 'border p-1.5 rounded text-sm text-right tabular-nums w-full'
  if (!showGst) {
    return <input type="number" step="0.01" value={pre} placeholder="0.00" className={box}
      onFocus={() => { setEditing('pre'); setText(fmt(it.rate)) }} onBlur={() => setEditing(null)}
      onChange={(e) => { setText(e.target.value); onRate(Number(e.target.value) || 0) }} />
  }
  return (
    <div className="space-y-1">
      <input type="number" step="0.01" value={pre} placeholder="before GST" title="Rate before GST" className={box}
        onFocus={() => { setEditing('pre'); setText(fmt(it.rate)) }} onBlur={() => setEditing(null)}
        onChange={(e) => { setText(e.target.value); onRate(Number(e.target.value) || 0) }} />
      <input type="number" step="0.01" value={incl} placeholder="incl. GST" title="Rate including GST" className={cn(box, 'bg-muted/40')}
        onFocus={() => { setEditing('incl'); setText(fmt(it.incl_rate ?? toInclusive(it.rate, it.gst_rate))) }} onBlur={() => setEditing(null)}
        onChange={(e) => { setText(e.target.value); const v = Number(e.target.value) || 0; onRate(toExclusive(v, it.gst_rate), v) }} />
    </div>
  )
}

// ---------- Shared entry-form fields ----------
// Used by every way a quotation/proforma is entered (New, Edit, Clone) via
// SalesDocumentEditorDialog below, so all three look and behave identically.
export function DocumentFormFields({
  docType, documentNumber, numberIsPreview, isGstRegistered, isIntraState, entityKey, setEntityKey, customerId, setCustomerId,
  validUntil, setValidUntil, notes, setNotes, terms, setTerms, items, setItems, shippingAddress, setShippingAddress,
  showErrors,
}: {
  docType: SalesDocType
  documentNumber: string | null
  numberIsPreview: boolean
  isGstRegistered: boolean
  isIntraState: boolean
  entityKey: string; setEntityKey: (v: string) => void
  customerId: string | null; setCustomerId: (v: string | null) => void
  validUntil: string; setValidUntil: (v: string) => void
  notes: string; setNotes: (v: string) => void
  terms: string; setTerms: (v: string) => void
  items: SalesDocLineItem[]; setItems: React.Dispatch<React.SetStateAction<SalesDocLineItem[]>>
  shippingAddress: string; setShippingAddress: (v: string) => void
  showErrors: boolean
}) {
  // Billing is shown read-only (it's the customer record's address, snapshotted
  // server-side); Ship To defaults to the customer's saved shipping address and
  // stays editable per document. Only set on an actual pick, so editing an
  // existing document keeps its own saved Ship To until the customer changes.
  const [billingAddress, setBillingAddress] = useState<string | null>(null)
  const pickCustomer = (c: any) => {
    setBillingAddress(c?.address || null)
    setShippingAddress(c?.shipping_address || '')
  }
  const [skuSearch, setSkuSearch] = useState('')
  const [skuResults, setSkuResults] = useState<any[]>([])

  useEffect(() => {
    if (!skuSearch.trim()) { setSkuResults([]); return }
    const timer = setTimeout(async () => {
      const res = await apiFetch(`/api/sku-master?search=${encodeURIComponent(skuSearch)}`)
      const data = await res.json()
      setSkuResults(Array.isArray(data) ? data.slice(0, 15) : [])
    }, 300)
    return () => clearTimeout(timer)
  }, [skuSearch])

  const addSkuLine = (sku: any) => {
    const price = Number(sku.selling_price_default) || 0
    setItems((prev) => [...prev, {
      uid: newLineUid(),
      item_type: 'sku',
      sku_id: sku.id,
      description: sku.sku_description || sku.full_sku_code,
      hsn_code: sku.hsn_code || '',
      quantity: 1,
      rate: price,
      gst_rate: 18,
    }])
    setSkuSearch(''); setSkuResults([])
  }
  const addCustomLine = (description = '') => setItems((prev) => [...prev, { uid: newLineUid(), item_type: 'custom', description, hsn_code: '', quantity: 1, rate: 0, gst_rate: 18 }])
  // Typed text that isn't picked from the SKU list becomes a free-text line as-is.
  const addTypedLine = () => {
    const text = skuSearch.trim()
    if (!text) return
    addCustomLine(text)
    setSkuSearch(''); setSkuResults([])
  }
  const updateItem = (idx: number, field: keyof SalesDocLineItem, value: any) => setItems((prev) => prev.map((it, i) => {
    if (i !== idx) return it
    // A price typed incl. GST stays the price when the GST % changes.
    if (field === 'gst_rate' && it.incl_rate !== undefined) return { ...it, gst_rate: value, rate: toExclusive(it.incl_rate, value) }
    return { ...it, [field]: value }
  }))
  const setRate = (idx: number, rate: number, inclRate?: number) =>
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, rate, incl_rate: inclRate } : it)))
  const removeItem = (idx: number) => setItems((prev) => prev.filter((_, i) => i !== idx))
  const moveItem = (from: number, to: number) => setItems((prev) => {
    if (from === to || from < 0 || from >= prev.length || to < 0 || to > prev.length) return prev
    const next = [...prev]
    const [moved] = next.splice(from, 1)
    next.splice(to > from ? to - 1 : to, 0, moved)
    return next
  })

  // ---- Drag to reorder lines ----
  // Pointer Events (not native HTML5 drag) so it works with touch as well as a
  // mouse -- same approach as NavigationManager. Drag the grip; a line shows
  // where the row will land (`dropAt` = the gap index, 0..items.length). The
  // grip also takes ArrowUp/ArrowDown from the keyboard.
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const dropAtRef = useRef<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const beginLineDrag = (idx: number) => (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    dropAtRef.current = idx
    setDragFrom(idx); setDropAt(idx)
  }
  useEffect(() => {
    if (dragFrom === null) return
    const scroller = scrollParentOf(listRef.current)
    const gapAt = (y: number) => {
      const rows = listRef.current ? Array.from(listRef.current.querySelectorAll<HTMLElement>('[data-line-row]')) : []
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i].getBoundingClientRect()
        if (y < r.top + r.height / 2) return i
      }
      return rows.length
    }
    const track = (y: number) => {
      const gap = gapAt(y)
      if (gap !== dropAtRef.current) { dropAtRef.current = gap; setDropAt(gap) }
    }
    let lastY: number | null = null
    let raf = 0
    // Auto-scroll the dialog while the pointer is near its top/bottom edge.
    const tick = () => {
      if (scroller && lastY !== null) {
        const b = scroller.getBoundingClientRect()
        const edge = 48
        const before = scroller.scrollTop
        if (lastY < b.top + edge) scroller.scrollTop -= 12
        else if (lastY > b.bottom - edge) scroller.scrollTop += 12
        if (scroller.scrollTop !== before) track(lastY)
      }
      raf = requestAnimationFrame(tick)
    }
    const onMove = (e: PointerEvent) => { lastY = e.clientY; track(e.clientY) }
    const finish = (commit: boolean) => () => {
      const at = dropAtRef.current
      if (commit && at !== null) moveItem(dragFrom, at)
      dropAtRef.current = null
      setDropAt(null)
      setDragFrom(null)
    }
    const onUp = finish(true)
    const onCancel = finish(false)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel() }
    raf = requestAnimationFrame(tick)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragFrom])
  // Dropping a row right above or below itself changes nothing -- no marker there.
  const showDropLine = (gap: number) => dragFrom !== null && dropAt === gap && gap !== dragFrom && gap !== dragFrom + 1

  const lines = items.map((it) => lineBreakdown(it, isGstRegistered, isIntraState))
  const totals = lines.reduce(
    (acc, l) => ({ base: acc.base + l.base, cgst: acc.cgst + l.cgst, sgst: acc.sgst + l.sgst, igst: acc.igst + l.igst, total: acc.total + l.total }),
    { base: 0, cgst: 0, sgst: 0, igst: 0, total: 0 },
  )
  const gridCols = isGstRegistered ? GRID_WITH_TAX : GRID_NO_TAX
  const docLabel = DOC_LABELS[docType]

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-3">
          <div>
            <label className="block text-sm font-medium mb-1">Entity</label>
            <select value={entityKey} onChange={(e) => setEntityKey(e.target.value)} className="border p-2 w-full rounded">
              {Object.entries(ENTITY_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">{docLabel} #</label>
            <input
              readOnly
              value={documentNumber ?? '…'}
              className="border p-2 w-full rounded bg-muted text-muted-foreground font-mono"
            />
            {numberIsPreview && (
              <p className="text-xs text-muted-foreground mt-1">Assigned on save — nothing is reserved until then.</p>
            )}
          </div>
        </div>
        {docType === 'quotation' && (
          <div>
            <label className="block text-sm font-medium mb-1">Valid Until</label>
            <input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} className="border p-2 w-full rounded" />
          </div>
        )}
      </div>

      <div>
        <label className="block text-sm font-medium mb-1">Customer</label>
        <div className="flex gap-2 items-start">
          <div className="flex-1">
            <SearchableCustomerSelect value={customerId} onChange={setCustomerId} onCustomerData={pickCustomer} />
          </div>
          <AddCustomerDialog onAdd={(created) => { if (created) { setCustomerId(created.id); pickCustomer(created) } }} />
        </div>
      </div>

      {customerId && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">Bill To</label>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap border rounded p-2 min-h-[4.5rem] bg-muted/40">
              {billingAddress || 'From the customer record'}
            </p>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Ship To</label>
            <textarea
              value={shippingAddress}
              onChange={(e) => setShippingAddress(e.target.value)}
              placeholder="Leave blank to ship to the billing address"
              rows={3}
              className="border p-2 w-full rounded text-sm"
            />
          </div>
        </div>
      )}

      {/* ---------- Item table (Zoho layout) ---------- */}
      <div className="@container space-y-2">
        <div className="flex flex-wrap justify-between items-center gap-2">
          <label className="text-sm font-medium">Item Table</label>
          {isGstRegistered && (
            <span className="text-xs text-muted-foreground">Type each rate before GST or incl. GST — the other fills in.</span>
          )}
        </div>

        <div className="rounded-md border">
          <div className={cn('hidden @2xl:grid gap-2 px-3 py-2 bg-muted/50 text-xs font-medium uppercase tracking-wide text-muted-foreground border-b', gridCols)}>
            <span>Item Details</span>
            <span className="text-right">Quantity</span>
            <span className="text-right">{isGstRegistered ? 'Rate (before / incl. GST)' : 'Rate'}</span>
            {isGstRegistered && <span>Tax</span>}
            <span className="text-right">Amount{isGstRegistered && ' (incl.)'}</span>
            <span />
          </div>

          <div ref={listRef}>
          {items.map((it, idx) => {
            const hsnMissing = showErrors && isGstRegistered && !String(it.hsn_code || '').trim()
            const descMissing = showErrors && !it.description.trim()
            const line = lines[idx]
            const halfRate = it.gst_rate / 2
            return (
              <div key={it.uid ?? idx} data-line-row
                className={cn('relative grid grid-cols-2 gap-2 px-3 py-2 border-b items-start', gridCols, dragFrom === idx && 'opacity-50 bg-muted/40')}>
                {showDropLine(idx) && <div className="pointer-events-none absolute inset-x-0 -top-px h-0.5 bg-primary" />}
                {idx === items.length - 1 && showDropLine(items.length) && <div className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 bg-primary" />}
                <div className="col-span-2 @2xl:col-span-1 space-y-1.5">
                  <div className="flex items-start gap-1.5">
                    {items.length > 1 && (
                      <button
                        type="button"
                        onPointerDown={beginLineDrag(idx)}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowUp' && idx > 0) { e.preventDefault(); moveItem(idx, idx - 1) }
                          if (e.key === 'ArrowDown' && idx < items.length - 1) { e.preventDefault(); moveItem(idx, idx + 2) }
                        }}
                        className="touch-none cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground py-1.5 -ml-1.5 shrink-0"
                        title="Drag to move this line (or focus and use the arrow keys)"
                        aria-label={`Move line ${idx + 1}`}
                      >
                        <GripVertical className="size-4" />
                      </button>
                    )}
                    {/* rows=2 by default, auto-growing with content. */}
                    <textarea
                      value={it.description}
                      onChange={(e) => updateItem(idx, 'description', e.target.value)}
                      onInput={(e) => { const el = e.currentTarget; el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px` }}
                      rows={2}
                      className={cn('border p-1.5 flex-1 min-w-0 rounded text-sm resize-y', descMissing && 'border-destructive')}
                      placeholder="Item name / description"
                    />
                    <button type="button" onClick={() => removeItem(idx)} className="@2xl:hidden text-destructive p-1 shrink-0" title="Remove line">
                      <X className="size-4" />
                    </button>
                  </div>
                  {isGstRegistered && (
                    <label className="flex items-center gap-2 text-xs">
                      <span className="text-muted-foreground">HSN/SAC<span className="text-destructive">*</span></span>
                      <input
                        value={it.hsn_code || ''}
                        onChange={(e) => updateItem(idx, 'hsn_code', e.target.value)}
                        className={cn('border px-1.5 py-1 rounded w-28 font-mono', hsnMissing && 'border-destructive')}
                        placeholder="e.g. 8471"
                      />
                    </label>
                  )}
                </div>
                <label className="flex flex-col gap-0.5 text-xs">
                  <span className="text-muted-foreground @2xl:hidden">Quantity</span>
                  <input type="number" min={1} value={it.quantity} onChange={(e) => updateItem(idx, 'quantity', Number(e.target.value))} className="border p-1.5 rounded text-sm text-right tabular-nums w-full" />
                </label>
                <label className="flex flex-col gap-0.5 text-xs">
                  <span className="text-muted-foreground @2xl:hidden">{isGstRegistered ? 'Rate (before / incl. GST)' : 'Rate'}</span>
                  <DualRateInput it={it} showGst={isGstRegistered} onRate={(rate, inclRate) => setRate(idx, rate, inclRate)} />
                </label>
                {isGstRegistered && (
                  <label className="flex flex-col gap-0.5 text-xs">
                    <span className="text-muted-foreground @2xl:hidden">Tax</span>
                    <select value={it.gst_rate} onChange={(e) => updateItem(idx, 'gst_rate', Number(e.target.value))} className="border p-1.5 rounded text-sm w-full">
                      {[...new Set([...GST_RATE_OPTIONS, it.gst_rate])].sort((a, b) => a - b).map((r) => (
                        <option key={r} value={r}>{r === 0 ? 'No GST' : `GST ${r}%`}</option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="flex flex-col gap-0.5 text-xs text-right">
                  <span className="text-muted-foreground @2xl:hidden">Amount{isGstRegistered && ' (incl. GST)'}</span>
                  <span className="text-sm font-medium tabular-nums py-1.5">{money(line.total)}</span>
                </div>
                <button type="button" onClick={() => removeItem(idx)} className="hidden @2xl:block text-destructive py-1.5" title="Remove line">
                  <X className="size-4" />
                </button>
                {/* Per-line split, shown in both Tax Exclusive and Inclusive modes. */}
                {isGstRegistered && (
                  <div className="col-span-2 @2xl:col-span-full flex flex-wrap justify-end gap-x-4 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                    <span>Base <span className="text-foreground">{money(line.base)}</span></span>
                    {isIntraState ? (
                      <>
                        <span>CGST {halfRate}% <span className="text-foreground">{money(line.cgst)}</span></span>
                        <span>SGST {halfRate}% <span className="text-foreground">{money(line.sgst)}</span></span>
                      </>
                    ) : (
                      <span>IGST {it.gst_rate}% <span className="text-foreground">{money(line.igst)}</span></span>
                    )}
                    <span>Total <span className="font-medium text-foreground">{money(line.total)}</span></span>
                  </div>
                )}
              </div>
            )
          })}
          </div>

          <div className="flex flex-wrap items-start gap-2 p-2">
            <div className="relative flex-1 min-w-[14rem]">
              <input
                value={skuSearch}
                onChange={(e) => setSkuSearch(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTypedLine() } }}
                placeholder="Type an item — pick from SKU master or press Enter to use your text"
                className="border p-1.5 w-full rounded text-sm"
              />
              {skuSearch.trim() && (
                <ul className="border rounded mt-1 max-h-48 overflow-y-auto absolute bg-card w-full z-10 shadow">
                  <li onClick={addTypedLine} className="p-2 hover:bg-muted cursor-pointer border-b text-sm">
                    + Add &quot;<span className="font-medium">{skuSearch.trim()}</span>&quot; as a new line <span className="text-xs text-muted-foreground">(Enter)</span>
                  </li>
                  {skuResults.map((sku) => (
                    <li key={sku.id} onClick={() => addSkuLine(sku)} className="p-2 hover:bg-muted cursor-pointer border-b last:border-b-0 text-sm">
                      <div className="font-medium">{sku.full_sku_code}</div>
                      <div className="text-xs text-muted-foreground">{sku.sku_description} — {sku.quantity_in_stock} in stock</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => addCustomLine()}>
              <Plus className="size-3.5 mr-1" /> Add New Row
            </Button>
          </div>
        </div>

        <div className="flex justify-end">
          <div className="w-full max-w-xs space-y-1 text-sm rounded-md bg-muted/40 p-3">
            <div className="flex justify-between"><span className="text-muted-foreground">Sub Total{isGstRegistered && ' (before GST)'}</span><span className="tabular-nums">{money(totals.base)}</span></div>
            {isGstRegistered && (isIntraState ? (
              <>
                <div className="flex justify-between"><span className="text-muted-foreground">CGST</span><span className="tabular-nums">{money(totals.cgst)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">SGST</span><span className="tabular-nums">{money(totals.sgst)}</span></div>
              </>
            ) : (
              <div className="flex justify-between"><span className="text-muted-foreground">IGST</span><span className="tabular-nums">{money(totals.igst)}</span></div>
            ))}
            <div className="flex justify-between font-bold border-t pt-1"><span>Total (₹)</span><span className="tabular-nums">{money(totals.total)}</span></div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium mb-1">Notes</label>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} className="border p-2 w-full rounded text-sm" rows={3} />
        </div>
        <div>
          <label className="block text-sm font-medium mb-1">Terms & Conditions</label>
          <textarea value={terms} onChange={(e) => setTerms(e.target.value)} className="border p-2 w-full rounded text-sm" rows={3} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground -mt-2">New documents start with the entity&apos;s default Notes and T&amp;C, set by the owner in Settings → Business Profiles.</p>
    </div>
  )
}

// ---------- Editor dialog: New / Edit / Clone ----------
// One dialog for all three, so Clone is just "New, prefilled from another
// document" -- the user can change anything, cancel (nothing is written, no
// number consumed), or save (mints a fresh number via POST). Edit saves via
// PATCH and is only offered while the document is still draft/sent with nothing
// converted -- the PATCH route enforces this itself.
// Mount it only while open: every open starts from fresh state.
export function SalesDocumentEditorDialog({ mode, docType, source, onClose, onSaved }: {
  mode: 'create' | 'edit' | 'clone'
  docType: SalesDocType
  source?: any
  onClose: () => void
  onSaved: (savedId: string) => void
}) {
  const [entityKey, setEntityKey] = useState<string>(source?.entity_key || 'digitalbluez')
  const [customerId, setCustomerId] = useState<string | null>(source?.customer_id ?? null)
  // A clone's old validity date is almost always already past -- start it blank.
  const [validUntil, setValidUntil] = useState(mode === 'edit' ? (source?.valid_until || '') : '')
  const [notes, setNotes] = useState<string>(source?.notes || '')
  const [terms, setTerms] = useState<string>(source?.terms_conditions || '')
  const [shippingAddress, setShippingAddress] = useState<string>(source?.shipping_address || '')
  const [items, setItems] = useState<SalesDocLineItem[]>(() => (source?.items || []).map((i: any) => ({
    uid: newLineUid(),
    item_type: i.item_type,
    sku_id: i.sku_id || undefined,
    accessory_id: i.accessory_id || undefined,
    description: i.description,
    hsn_code: i.hsn_code || '',
    quantity: Number(i.quantity),
    rate: Number(i.rate),
    gst_rate: Number(i.gst_rate) || 0,
  })))
  const [defaults, setDefaults] = useState<SalesDocumentDefaults | null>(null)
  const [error, setError] = useState('')
  const [showErrors, setShowErrors] = useState(false)

  // Entity defaults (GST status, number preview, Notes/T&C). Notes/T&C are only
  // swapped in while the field is empty or still holds the previous entity's
  // default, so switching Entity never clobbers text the user actually typed --
  // and a clone's own copied notes are kept. Edit never touches them. Re-fetched
  // on customer change too, since the customer decides CGST+SGST vs IGST.
  const prevDefaultsRef = useRef<SalesDocumentDefaults | null>(null)
  useEffect(() => {
    let cancelled = false
    const qs = new URLSearchParams({ doc_type: docType, entity_key: entityKey })
    if (customerId) qs.set('customer_id', customerId)
    apiFetch(`/api/sales-documents/defaults?${qs.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((d: SalesDocumentDefaults | null) => {
        if (cancelled || !d) return
        if (mode !== 'edit') {
          const prev = prevDefaultsRef.current
          setNotes((cur) => (cur === '' || (prev && cur === (prev.default_notes || ''))) ? (d.default_notes || '') : cur)
          setTerms((cur) => (cur === '' || (prev && cur === (prev.default_terms || ''))) ? (d.default_terms || '') : cur)
        }
        prevDefaultsRef.current = d
        setDefaults(d)
      })
    return () => { cancelled = true }
  }, [docType, entityKey, customerId, mode])

  const isGstRegistered = defaults?.is_gst_registered ?? false
  const isIntraState = !!defaults?.entity_state_code && defaults.entity_state_code === defaults.place_of_supply
  const docLabel = DOC_LABELS[docType]

  // ---- Unsaved-work protection ----
  // A long entry form must never be lost to a stray click, Esc, refresh or crash:
  // outside clicks don't close the dialog, Esc/Cancel ask before discarding, and the
  // in-progress form is autosaved to this browser (per doc type + mode) and offered
  // back as "Restore" on the next open. Browser-local on purpose -- an unsent draft
  // is a per-person convenience, never shared state; cleared on save or discard.
  type DraftSnapshot = { entityKey: string; customerId: string | null; validUntil: string; notes: string; terms: string; shippingAddress: string; priceMode?: PriceMode; items: SalesDocLineItem[] }
  const draftKey = `salesdoc-draft-${docType}-${mode === 'create' ? 'new' : `${mode}-${source?.id}`}`
  const snapshot: DraftSnapshot = { entityKey, customerId, validUntil, notes, terms, shippingAddress, items }
  const initialRef = useRef<DraftSnapshot>(snapshot)
  const initial = initialRef.current
  // Notes/T&C count as untouched while they still hold what the form started with
  // or the entity's current defaults (which the form swaps in by itself).
  const dirty =
    customerId !== initial.customerId ||
    validUntil !== initial.validUntil ||
    shippingAddress !== initial.shippingAddress ||
    JSON.stringify(items) !== JSON.stringify(initial.items) ||
    (notes !== initial.notes && notes !== (defaults?.default_notes || '')) ||
    (terms !== initial.terms && terms !== (defaults?.default_terms || ''))

  const readDraft = (): { savedAt: string; data: DraftSnapshot } | null => {
    try { const raw = window.localStorage.getItem(draftKey); return raw ? JSON.parse(raw) : null } catch { return null }
  }
  const clearDraft = () => { try { window.localStorage.removeItem(draftKey) } catch { /* ignore */ } }
  const [pendingDraft, setPendingDraft] = useState<{ savedAt: string; data: DraftSnapshot } | null>(null)
  // Checked once on open, before this session's own autosave can overwrite it.
  const draftCheckedRef = useRef(false)
  useEffect(() => {
    if (draftCheckedRef.current) return
    draftCheckedRef.current = true
    const d = readDraft()
    if (d?.data) setPendingDraft(d)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const restoreDraft = () => {
    if (!pendingDraft) return
    const d = pendingDraft.data
    setEntityKey(d.entityKey); setCustomerId(d.customerId); setValidUntil(d.validUntil || '')
    setNotes(d.notes || ''); setTerms(d.terms || ''); setShippingAddress(d.shippingAddress || '')
    const restored = Array.isArray(d.items) ? d.items : []
    // Older drafts typed in document-wide "Tax Inclusive" mode hold tax-paid rates.
    setItems(withLineUids(d.priceMode === 'inclusive'
      ? restored.map((it) => ({ ...it, rate: toExclusive(it.rate, it.gst_rate), incl_rate: it.rate }))
      : restored))
    setPendingDraft(null)
  }
  const discardDraft = () => { clearDraft(); setPendingDraft(null) }

  // Autosave while there's real input -- but never over a not-yet-answered older
  // draft, so opening the form can't silently wipe what was saved last time.
  const snapshotJson = JSON.stringify(snapshot)
  useEffect(() => {
    if (pendingDraft || !dirty) return
    const t = setTimeout(() => {
      try { window.localStorage.setItem(draftKey, JSON.stringify({ savedAt: new Date().toISOString(), data: JSON.parse(snapshotJson) })) } catch { /* ignore */ }
    }, 400)
    return () => clearTimeout(t)
  }, [snapshotJson, dirty, pendingDraft, draftKey])

  // Warn before closing/refreshing the tab with unsaved input.
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const requestClose = () => {
    if (dirty && !window.confirm(`Discard this unsaved ${docLabel.toLowerCase()}? Everything entered will be lost.`)) return
    if (dirty) clearDraft()
    onClose()
  }

  const { run: handleSave, pending: saving } = useAsyncAction(async () => {
    setError('')
    setShowErrors(true)
    if (!customerId) { setError('Select a customer.'); return }
    if (items.length === 0) { setError('Add at least one line item.'); return }
    if (items.some((it) => !it.description.trim())) { setError('Every line needs a description.'); return }
    if (isGstRegistered && items.some((it) => !String(it.hsn_code || '').trim())) {
      setError(`HSN code is required on every line for ${ENTITY_LABELS[entityKey] || entityKey}.`); return
    }

    // `rate` is already the pre-GST figure; the typed tax-paid price isn't sent.
    const payloadItems = items.map((it) => {
      const line = { ...it, hsn_code: String(it.hsn_code || '').trim() || undefined }
      delete line.incl_rate
      delete line.uid
      return line
    })
    const body = {
      entity_key: entityKey,
      customer_id: customerId,
      notes: notes || null,
      terms_conditions: terms || null,
      items: payloadItems,
      shipping_address: shippingAddress,
    }

    const res = mode === 'edit'
      ? await apiFetch(`/api/sales-documents/${source.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ ...body, valid_until: docType === 'quotation' ? (validUntil || null) : undefined }),
        })
      : await apiFetch('/api/sales-documents', {
          method: 'POST',
          body: JSON.stringify({ ...body, doc_type: docType, valid_until: docType === 'quotation' && validUntil ? validUntil : undefined }),
        })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { setError(data.error || 'Failed to save.'); return }
    // The previewed number is a peek, not a reservation -- say so if someone else's
    // save took it first, rather than leaving the user to notice a different number.
    if (mode !== 'edit' && defaults?.next_number && data.document_number && data.document_number !== defaults.next_number) {
      alert(`Saved as ${data.document_number} (${defaults.next_number} was taken by another document in the meantime).`)
    }
    clearDraft()
    onSaved(data.id ?? source?.id)
  })

  const title = mode === 'edit' ? `Edit ${source.document_number}` : mode === 'clone' ? `New ${docLabel} (cloned from ${source.document_number})` : `New ${docLabel}`

  return (
    <Dialog open onOpenChange={(o) => { if (!o) requestClose() }}>
      <ResizableDialogContent storageKey="new-sales-document-dialog-size" defaultWidth={900} defaultHeight={720} keepOpenOnOutsideClick>
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>

        {pendingDraft && (
          <div className="rounded-md border border-warning/40 bg-warning/5 p-3 text-sm flex flex-wrap items-center gap-2 mb-3">
            <span className="flex-1 min-w-[12rem]">
              You have an unsaved {docLabel.toLowerCase()} from{' '}
              {new Date(pendingDraft.savedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
              {' '}({pendingDraft.data.items?.length || 0} line{(pendingDraft.data.items?.length || 0) === 1 ? '' : 's'}).
            </span>
            <Button size="sm" onClick={restoreDraft}>Restore</Button>
            <Button size="sm" variant="outline" onClick={discardDraft}>Discard</Button>
          </div>
        )}

        <DocumentFormFields
          docType={docType}
          documentNumber={mode === 'edit' ? source.document_number : (defaults?.next_number ?? null)}
          numberIsPreview={mode !== 'edit'}
          isGstRegistered={isGstRegistered}
          isIntraState={isIntraState}
          entityKey={entityKey} setEntityKey={setEntityKey}
          customerId={customerId} setCustomerId={setCustomerId}
          validUntil={validUntil} setValidUntil={setValidUntil}
          notes={notes} setNotes={setNotes}
          terms={terms} setTerms={setTerms}
          items={items} setItems={setItems}
          shippingAddress={shippingAddress} setShippingAddress={setShippingAddress}
          showErrors={showErrors}
        />

        {error && <p className="text-destructive text-sm mt-2">{error}</p>}

        <div className="flex justify-end gap-2 mt-4">
          <Button variant="outline" onClick={requestClose}>Cancel</Button>
          <Button onClick={() => handleSave()} loading={saving} disabled={!defaults}>
            {mode === 'edit' ? 'Save Changes' : 'Save'}
          </Button>
        </div>
      </ResizableDialogContent>
    </Dialog>
  )
}
