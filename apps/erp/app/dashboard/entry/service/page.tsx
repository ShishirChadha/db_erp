'use client'

import { useState, useEffect, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import { NON_SERIALIZED_CATEGORIES } from '@/lib/sku-categories'
import { Checkbox } from '@/components/ui/checkbox'
import { SearchableCustomerSelect } from '@/components/SearchableCustomerSelect'
import AddCustomerDialog from '@/components/AddCustomerDialog'
import { SearchableSelect } from '@/components/SearchableSelect'
import { useCustomOptions } from '@/lib/useCustomOptions'
import RequirePageAccess from '@/components/RequirePageAccess'
import { useAsyncAction } from '@/lib/useAsyncAction'

const PAYMENT_ACCOUNTS = ['Digitalbluez', 'Techtenth', 'Cash']

interface StockUnit {
  id: string
  asset_number: string | null
  serial_number: string | null
  sku_code: string
  description: string
  status: string
}

// The unit being swapped out was already sold via the normal Sell flow -- when it's
// selected on the Replacement tab, this is what that original sale looked like, so the
// form can show what's carrying over and prefill the new unit's bundled accessories.
interface OldSaleInfo {
  customer_name: string | null
  amount_paid: number
  sale_total: number | null
  bundled_accessories: Array<{ accessory_id: string; quantity: number; unit_price?: number }>
}

interface Accessory {
  id: string
  accessory_name: string
}

interface BundledAccessory {
  accessory_id: string
  accessory_name: string
  quantity: number
  price: number
}

const ACCESSORY_CATEGORIES = NON_SERIALIZED_CATEGORIES.join(',')
function mapSkuToAccessory(s: any): Accessory {
  return { id: s.id, accessory_name: s.sku_description || s.model_name || s.full_sku_code }
}

const RETURN_REASONS = ['Defective on arrival', 'Not as described', 'Changed mind', 'Wrong item', 'Other']

// Items added to a repair job -- physical parts (battery, screen, keyboard, etc.)
// AND services (Windows install, IC repair labor, diagnostic fee) -- are all real
// sku_master rows. Consuming one becomes a real, priced accessory sale
// (sales.repair_job_id) via POST /api/repair-jobs's parts array (see
// lib/repair-jobs.ts's consumeRepairParts), same mechanism a normal accessory sale
// uses, just tagged back to this job. A repair job requires at least one of these --
// there is no more free-typed "labor charge" (its price can be ₹0 if not yet known).
const PART_CATEGORIES = [...NON_SERIALIZED_CATEGORIES, 'SERVICE']

interface PartOption {
  id: string
  label: string
  price: number
}

function unitLabel(u: StockUnit) {
  return u.asset_number || (u.serial_number ? `SN: ${u.serial_number}` : 'no tag yet')
}

function today() {
  return new Date().toISOString().slice(0, 10)
}

// Restricted to source=employee_intake -- the interim system's Service flow only
// operates on stock that came through the new Stock Intake / Sell system, kept
// separate from the main ERP's historical/legacy stock.
function UnitPicker({
  statusFilter, selected, onSelect, onClear, placeholder, browsable = false,
}: {
  statusFilter: string
  selected: StockUnit | null
  onSelect: (u: StockUnit) => void
  onClear: () => void
  placeholder: string
  browsable?: boolean
}) {
  const [search, setSearch] = useState('')
  const [options, setOptions] = useState<StockUnit[]>([])
  const [browsableList, setBrowsableList] = useState<StockUnit[]>([])

  useEffect(() => {
    if (!browsable) return
    apiFetch(`/api/stock?status=${statusFilter}&source=employee_intake`).then(res => res.json()).then((data) => {
      setBrowsableList(Array.isArray(data) ? data : [])
    })
  }, [browsable, statusFilter])

  useEffect(() => {
    if (!search.trim()) { setOptions([]); return }
    const timer = setTimeout(async () => {
      const res = await apiFetch(`/api/stock?status=${statusFilter}&source=employee_intake&search=${encodeURIComponent(search)}`)
      const data = await res.json()
      setOptions(Array.isArray(data) ? data : [])
    }, 300)
    return () => clearTimeout(timer)
  }, [search, statusFilter])

  if (selected) {
    return (
      <div className="border p-2 rounded flex justify-between items-center bg-info/15">
        <div>
          <div className="font-medium">{unitLabel(selected)}</div>
          <div className="text-xs text-muted-foreground">{selected.sku_code} — {selected.description}</div>
        </div>
        <button onClick={onClear} className="text-destructive text-sm">✕ Change</button>
      </div>
    )
  }

  return (
    <>
      {browsable && (
        <p className="text-xs text-muted-foreground mb-1">
          Search here, or browse/select from <a href="/dashboard/live-stock" className="underline">Live Stock</a>.
        </p>
      )}
      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={placeholder} className="border p-2 w-full rounded" />
      {options.length > 0 && (
        <ul className="border rounded mt-1 max-h-48 overflow-y-auto">
          {options.map(u => (
            <li key={u.id} onClick={() => { onSelect(u); setSearch(''); setOptions([]) }} className="p-2 hover:bg-muted cursor-pointer border-b last:border-b-0">
              <div className="font-medium">{unitLabel(u)}</div>
              <div className="text-xs text-muted-foreground">{u.sku_code} — {u.description}</div>
            </li>
          ))}
        </ul>
      )}
      {browsable && !search.trim() && browsableList.length > 0 && (
        <ul className="border rounded mt-2 max-h-64 overflow-y-auto">
          {browsableList.map(u => (
            <li key={u.id} onClick={() => onSelect(u)} className="p-2 hover:bg-muted cursor-pointer border-b last:border-b-0 flex justify-between">
              <span className="font-medium">{unitLabel(u)}</span>
              <span className="text-xs text-muted-foreground">{u.sku_code} — {u.description}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function ServicePageInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const prefillSubtype = searchParams.get('subtype') as 'repair' | 'replacement' | 'return' | null
  const prefillAssetId = searchParams.get('asset_id')
  // Where to return after Back/Done -- the page this form was opened from (Repair
  // Jobs, Stock, etc.), falling back to the New Entry hub when opened from there.
  const returnTo = searchParams.get('return_to')
  const backHref = returnTo && returnTo.startsWith('/dashboard') ? returnTo : '/dashboard/entry'

  const [subType, setSubType] = useState<'repair' | 'replacement' | 'return'>(prefillSubtype || 'repair')
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  const [serviceDate, setServiceDate] = useState(today())
  const [customerId, setCustomerId] = useState<string | null>(null)
  const [isOwnStock, setIsOwnStock] = useState(!!prefillSubtype)
  const [ownUnit, setOwnUnit] = useState<StockUnit | null>(null)
  const [deviceDescription, setDeviceDescription] = useState('')
  const [deviceSerial, setDeviceSerial] = useState('')
  const [problem, setProblem] = useState('')
  const [amountCharged, setAmountCharged] = useState<number | ''>('')
  const [paymentAccount, setPaymentAccount] = useState('Digitalbluez')
  const [replacementUnit, setReplacementUnit] = useState<StockUnit | null>(null)
  const [customerRefreshKey, setCustomerRefreshKey] = useState(0)

  // Replacement-only: accessories are fungible (no per-unit row) so swapping one
  // requires a SKU+quantity picker instead of the serialized UnitPicker -- see
  // docs/decisions.md. Toggle only matters when subType === 'replacement'.
  const [replacementItemKind, setReplacementItemKind] = useState<'unit' | 'accessory'>(
    (searchParams.get('item_kind') as 'unit' | 'accessory') || 'unit'
  )
  const [oldAccessorySku, setOldAccessorySku] = useState<Accessory | null>(null)
  const [oldAccessorySkuSearch, setOldAccessorySkuSearch] = useState('')
  const [oldAccessorySkuOptions, setOldAccessorySkuOptions] = useState<Accessory[]>([])
  const [oldAccessoryQty, setOldAccessoryQty] = useState<number | ''>('')
  const [replacementSku, setReplacementSku] = useState<Accessory | null>(null)
  const [replacementSkuSearch, setReplacementSkuSearch] = useState('')
  const [replacementSkuOptions, setReplacementSkuOptions] = useState<Accessory[]>([])
  const [replacementQty, setReplacementQty] = useState<number | ''>(1)

  useEffect(() => {
    if (!oldAccessorySkuSearch.trim()) { setOldAccessorySkuOptions([]); return }
    const timer = setTimeout(async () => {
      const res = await apiFetch(`/api/sku-master?category=${ACCESSORY_CATEGORIES}&search=${encodeURIComponent(oldAccessorySkuSearch)}`)
      const data = await res.json()
      setOldAccessorySkuOptions(Array.isArray(data) ? data.map(mapSkuToAccessory) : [])
    }, 300)
    return () => clearTimeout(timer)
  }, [oldAccessorySkuSearch])

  useEffect(() => {
    if (!replacementSkuSearch.trim()) { setReplacementSkuOptions([]); return }
    const timer = setTimeout(async () => {
      const res = await apiFetch(`/api/sku-master?category=${ACCESSORY_CATEGORIES}&search=${encodeURIComponent(replacementSkuSearch)}`)
      const data = await res.json()
      setReplacementSkuOptions(Array.isArray(data) ? data.map(mapSkuToAccessory) : [])
    }, 300)
    return () => clearTimeout(timer)
  }, [replacementSkuSearch])

  const [partsUsed, setPartsUsed] = useState<{ sku_id: string; label: string; quantity: number; unit_price: number }[]>([])
  const [partsSearch, setPartsSearch] = useState('')
  const [partsOptions, setPartsOptions] = useState<PartOption[]>([])

  // Replacement-only: what's carrying over from the old unit's original sale, the new
  // unit's bundled accessories (defaulted from that old sale), and the sale-specific
  // fields needed to create a real `sales` row for the new unit (see POST /api/repair-jobs).
  const [oldSaleInfo, setOldSaleInfo] = useState<OldSaleInfo | null>(null)
  const [bundled, setBundled] = useState<BundledAccessory[]>([])
  const [bundleSearch, setBundleSearch] = useState('')
  const [bundleOptions, setBundleOptions] = useState<Accessory[]>([])
  const [additionalAmountPaid, setAdditionalAmountPaid] = useState<number | ''>('')
  const [soldBy, setSoldBy] = useState('')
  const [saleType, setSaleType] = useState<'GST' | 'Cash'>('GST')
  const [gstPercent, setGstPercent] = useState(18)
  // Repair-only: GST applies exactly when Received Into is Digitalbluez (the only
  // GST-registered entity) -- Cash/Techtenth stay untaxed, same rule the finalize
  // route applies when the job is marked done and a sales row is created.
  const [repairGstPercent, setRepairGstPercent] = useState(18)
  const { values: staffNameOptions } = useCustomOptions('staff_names')

  useEffect(() => {
    if (subType !== 'replacement' || !isOwnStock || !ownUnit) { setOldSaleInfo(null); return }
    let cancelled = false
    apiFetch(`/api/stock?id=${ownUnit.id}`).then(res => res.json()).then(async (data) => {
      if (cancelled) return
      const unit = Array.isArray(data) && data[0] ? data[0] : null
      if (!unit) return
      const oldBundled: Array<{ accessory_id: string; quantity: number; unit_price?: number }> =
        Array.isArray(unit.bundled_accessories) ? unit.bundled_accessories : []
      setOldSaleInfo({
        customer_name: unit.customer_name ?? null,
        amount_paid: unit.amount_paid ?? 0,
        sale_total: unit.sale_total ?? null,
        bundled_accessories: oldBundled,
      })
      const resolved: BundledAccessory[] = []
      for (const b of oldBundled) {
        if (!b?.accessory_id) continue
        const skuRes = await apiFetch(`/api/sku-master?id=${b.accessory_id}`)
        const skuData = await skuRes.json()
        const sku = Array.isArray(skuData) && skuData[0] ? skuData[0] : null
        resolved.push({
          accessory_id: b.accessory_id,
          accessory_name: sku ? mapSkuToAccessory(sku).accessory_name : 'Accessory',
          quantity: b.quantity || 1,
          price: b.unit_price || 0,
        })
      }
      if (!cancelled) setBundled(resolved)
    })
    return () => { cancelled = true }
  }, [ownUnit, isOwnStock, subType])

  useEffect(() => {
    if (!bundleSearch.trim()) { setBundleOptions([]); return }
    const timer = setTimeout(async () => {
      const res = await apiFetch(`/api/sku-master?category=${ACCESSORY_CATEGORIES}&search=${encodeURIComponent(bundleSearch)}`)
      const data = await res.json()
      setBundleOptions(Array.isArray(data) ? data.map(mapSkuToAccessory) : [])
    }, 300)
    return () => clearTimeout(timer)
  }, [bundleSearch])

  const addBundled = (a: Accessory) => {
    if (bundled.some(b => b.accessory_id === a.id)) return
    setBundled(prev => [...prev, { accessory_id: a.id, accessory_name: a.accessory_name, quantity: 1, price: 0 }])
    setBundleSearch(''); setBundleOptions([])
  }
  const updateBundled = (idx: number, patch: Partial<BundledAccessory>) =>
    setBundled(prev => prev.map((b, i) => i === idx ? { ...b, ...patch } : b))
  const removeBundled = (idx: number) => setBundled(prev => prev.filter((_, i) => i !== idx))

  useEffect(() => {
    if (!partsSearch.trim()) { setPartsOptions([]); return }
    const timer = setTimeout(async () => {
      const res = await apiFetch(`/api/sku-master?category=${PART_CATEGORIES.join(',')}&search=${encodeURIComponent(partsSearch)}`)
      const data = await res.json()
      setPartsOptions(Array.isArray(data) ? data.map((s: any) => ({ id: s.id, label: s.sku_description || s.full_sku_code, price: Number(s.selling_price_default) || 0 })) : [])
    }, 300)
    return () => clearTimeout(timer)
  }, [partsSearch])

  const addPart = (p: PartOption) => {
    if (partsUsed.some(x => x.sku_id === p.id)) return
    setPartsUsed(prev => [...prev, { sku_id: p.id, label: p.label, quantity: 1, unit_price: p.price }])
    setPartsSearch(''); setPartsOptions([])
  }
  const updatePart = (idx: number, patch: Partial<{ quantity: number; unit_price: number }>) =>
    setPartsUsed(prev => prev.map((x, i) => i === idx ? { ...x, ...patch } : x))

  const [returnItemKind, setReturnItemKind] = useState<'unit' | 'accessory'>('unit')
  const [returnUnit, setReturnUnit] = useState<StockUnit | null>(null)
  const [returnSku, setReturnSku] = useState<Accessory | null>(null)
  const [returnSkuSearch, setReturnSkuSearch] = useState('')
  const [returnSkuOptions, setReturnSkuOptions] = useState<Accessory[]>([])
  const [returnQty, setReturnQty] = useState<number | ''>('')
  const [returnReason, setReturnReason] = useState(RETURN_REASONS[0])
  const [returnNotes, setReturnNotes] = useState('')
  // Set once the server rejects a unit return with 409 refund_required (lib/rma.ts's
  // processCustomerReturn) -- mirrors app/dashboard/rma/page.tsx's identical
  // confirm-and-retry shape, since this page's Return tab hits the same /api/rma route.
  const [refundRequiredAmount, setRefundRequiredAmount] = useState<number | null>(null)
  const [resolutionType, setResolutionType] = useState<'refund' | 'credit_note'>('refund')
  const [resolutionAmount, setResolutionAmount] = useState(0)
  const [resolutionAccount, setResolutionAccount] = useState('')

  useEffect(() => {
    if (!returnSkuSearch.trim()) { setReturnSkuOptions([]); return }
    const timer = setTimeout(async () => {
      const res = await apiFetch(`/api/sku-master?category=${ACCESSORY_CATEGORIES}&search=${encodeURIComponent(returnSkuSearch)}`)
      const data = await res.json()
      setReturnSkuOptions(Array.isArray(data) ? data.map(mapSkuToAccessory) : [])
    }, 300)
    return () => clearTimeout(timer)
  }, [returnSkuSearch])

  // Prefill from Live Stock's "Repair" / "Return" row actions.
  useEffect(() => {
    if (!prefillAssetId) return
    apiFetch(`/api/stock?id=${prefillAssetId}`).then(res => res.json()).then((data) => {
      const unit = Array.isArray(data) && data[0] ? data[0] : null
      if (!unit) return
      if (prefillSubtype === 'return') {
        setSubType('return')
        setReturnUnit(unit)
      } else {
        setSubType(prefillSubtype || 'repair')
        setIsOwnStock(true)
        setOwnUnit(unit)
      }
    })
  }, [prefillAssetId, prefillSubtype])

  const resetForm = () => {
    setCustomerId(null); setIsOwnStock(false); setOwnUnit(null)
    setDeviceDescription(''); setDeviceSerial(''); setProblem(''); setAmountCharged('')
    setPaymentAccount('Digitalbluez')
    setReplacementUnit(null); setReturnItemKind('unit'); setReturnUnit(null); setReturnSku(null); setReturnSkuSearch(''); setReturnSkuOptions([]); setReturnQty('')
    setReturnReason(RETURN_REASONS[0]); setReturnNotes('')
    setRefundRequiredAmount(null); setResolutionType('refund'); setResolutionAmount(0); setResolutionAccount('')
    setReplacementItemKind('unit')
    setOldAccessorySku(null); setOldAccessorySkuSearch(''); setOldAccessorySkuOptions([]); setOldAccessoryQty('')
    setReplacementSku(null); setReplacementSkuSearch(''); setReplacementSkuOptions([]); setReplacementQty(1)
    setServiceDate(today())
    setPartsUsed([]); setPartsSearch(''); setPartsOptions([])
    setOldSaleInfo(null); setBundled([]); setBundleSearch(''); setBundleOptions([])
    setAdditionalAmountPaid(''); setSoldBy(''); setSaleType('GST'); setGstPercent(18); setRepairGstPercent(18)
  }

  // Customer is optional only for a repair on our own stock that hasn't sold yet
  // (an internal fix, e.g. a QC-failed unit needing a part) -- every other case
  // still needs a real customer, enforced again server-side.
  const customerOptionalForRepair = subType === 'repair' && isOwnStock && !!ownUnit && ownUnit.status !== 'sold'

  const { run: handleSubmitRepairOrReplacement, pending: submittingRepair } = useAsyncAction(async () => {
    setError('')
    const isAccessoryReplacement = subType === 'replacement' && replacementItemKind === 'accessory'
    if (!customerId && !customerOptionalForRepair) { setError('Select or add a customer.'); return }
    if (isAccessoryReplacement) {
      if (isOwnStock && (!oldAccessorySku || !oldAccessoryQty || oldAccessoryQty <= 0)) {
        setError('Select the accessory being returned and enter a quantity.'); return
      }
      if (!isOwnStock && !deviceDescription.trim()) { setError('Describe the customer\'s item.'); return }
      if (!replacementSku || !replacementQty || replacementQty <= 0) {
        setError('Select the replacement accessory and enter a quantity.'); return
      }
    } else {
      if (isOwnStock && !ownUnit) { setError('Select the unit from our stock.'); return }
      if (!isOwnStock && !deviceDescription.trim()) { setError('Describe the customer\'s device.'); return }
      if (subType === 'replacement' && !replacementUnit) { setError('Select the replacement unit.'); return }
      // Nothing gets billed with a free-typed amount anymore -- every repair charge
      // (part or service) must come from a real SKU, so at least one is required
      // before the job can be created at all (its price can be ₹0 if not yet known).
      if (subType === 'repair' && partsUsed.length === 0) {
        setError('Add at least one item or service (its price can be ₹0 if not yet known).')
        return
      }
    }
    if (subType === 'replacement') {
      if (amountCharged === '' || Number(amountCharged) < 0) {
        setError("Enter the new item's sale value (0 is allowed for a free replacement).")
        return
      }
      if (Number(additionalAmountPaid) < 0) {
        setError('Additional amount paid now cannot be negative.')
        return
      }
    }

    try {
      const endpoint = isAccessoryReplacement
        ? '/api/accessory-replacement-jobs'
        : subType === 'replacement' ? '/api/replacement-jobs' : '/api/repair-jobs'
      const payload = isAccessoryReplacement
        ? {
            customer_id: customerId,
            is_own_stock: isOwnStock,
            old_sku_id: isOwnStock ? oldAccessorySku!.id : null,
            old_quantity: isOwnStock ? oldAccessoryQty : null,
            customer_device_description: deviceDescription,
            replacement_sku_id: replacementSku!.id,
            replacement_quantity: replacementQty,
            problem_description: problem,
            amount_charged: amountCharged === '' ? null : amountCharged,
            payment_account: paymentAccount,
            job_date: serviceDate,
            parts: partsUsed.map(p => ({ sku_id: p.sku_id, quantity: p.quantity, unit_price: p.unit_price })),
            sold_by: soldBy || undefined,
            sale_type: saleType,
            gst_percentage: saleType === 'GST' ? gstPercent : 0,
            additional_amount_paid: additionalAmountPaid === '' ? 0 : additionalAmountPaid,
          }
        : subType === 'replacement'
        ? {
            customer_id: customerId,
            is_own_stock: isOwnStock,
            asset_id: isOwnStock ? ownUnit!.id : null,
            customer_device_description: deviceDescription,
            customer_device_serial: deviceSerial,
            replacement_asset_id: replacementUnit!.id,
            problem_description: problem,
            amount_charged: amountCharged === '' ? null : amountCharged,
            payment_account: paymentAccount,
            job_date: serviceDate,
            parts: partsUsed.map(p => ({ sku_id: p.sku_id, quantity: p.quantity, unit_price: p.unit_price })),
            bundled_accessories: bundled.map(b => ({ accessory_id: b.accessory_id, quantity: b.quantity, unit_price: b.price || 0 })),
            sold_by: soldBy || undefined,
            sale_type: saleType,
            gst_percentage: saleType === 'GST' ? gstPercent : 0,
            additional_amount_paid: additionalAmountPaid === '' ? 0 : additionalAmountPaid,
          }
        : {
            customer_id: customerId || undefined,
            is_own_stock: isOwnStock,
            asset_id: isOwnStock ? ownUnit!.id : null,
            customer_device_description: deviceDescription,
            customer_device_serial: deviceSerial,
            problem_description: problem,
            payment_account: paymentAccount,
            gst_percentage: paymentAccount === 'Digitalbluez' ? repairGstPercent : null,
            job_date: serviceDate,
            parts: partsUsed.map(p => ({ sku_id: p.sku_id, quantity: p.quantity, unit_price: p.unit_price })),
          }
      let res = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        if (subType === 'replacement' && err.error_code === 'exceeds_sale_total' && confirm(`${err.error}\n\nProceed anyway?`)) {
          res = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify({ ...payload, confirm_overpayment: true }) })
        }
        if (!res.ok) {
          const err2 = await res.json().catch(() => ({}))
          throw new Error(err2.error || 'Failed to save job.')
        }
      }
      const body = await res.json()
      setDone(`Job ${body.job_number} saved.`)
      resetForm()
      router.replace(returnTo ? `/dashboard/entry/service?return_to=${encodeURIComponent(returnTo)}` : '/dashboard/entry/service')
    } catch (err: any) {
      setError(err.message)
    }
  })

  const { run: handleSubmitReturn, pending: submittingReturn } = useAsyncAction(async () => {
    setError('')
    if (returnItemKind === 'unit') {
      if (!returnUnit) { setError('Select the unit being returned.'); return }
    } else {
      if (!returnSku) { setError('Select the accessory being returned.'); return }
      if (!returnQty || returnQty <= 0) { setError('Enter a quantity.'); return }
    }
    if (refundRequiredAmount !== null && resolutionType === 'refund' && !resolutionAccount) {
      setError('Select which account the refund was paid out of.'); return
    }

    try {
      const res = await apiFetch(returnItemKind === 'unit' ? '/api/rma' : '/api/accessory-rma', {
        method: 'POST',
        body: JSON.stringify(
          returnItemKind === 'unit'
            ? {
                asset_id: returnUnit!.id,
                direction: 'from_customer',
                reason: returnReason,
                notes: returnNotes,
                event_date: serviceDate,
                ...(refundRequiredAmount !== null
                  ? { resolution: { type: resolutionType, amount: resolutionAmount, payment_account: resolutionType === 'refund' ? resolutionAccount : undefined } }
                  : {}),
              }
            : {
                sku_id: returnSku!.id,
                quantity: returnQty,
                direction: 'from_customer',
                reason: returnReason,
                notes: returnNotes,
                event_date: serviceDate,
              }
        ),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        if (err.error_code === 'refund_required') {
          setRefundRequiredAmount(err.amount_paid || 0)
          setResolutionAmount(err.amount_paid || 0)
          return
        }
        throw new Error(err.error || 'Failed to record return.')
      }
      setDone(returnItemKind === 'unit' ? 'Return recorded. Unit sent back to QC.' : 'Return recorded. Stock updated.')
      resetForm()
      router.replace(returnTo ? `/dashboard/entry/service?return_to=${encodeURIComponent(returnTo)}` : '/dashboard/entry/service')
    } catch (err: any) {
      setError(err.message)
    }
  })

  return (
    <div className="p-4 max-w-2xl mx-auto">
      <button onClick={() => router.push(backHref)} className="text-sm text-muted-foreground hover:text-foreground mb-2">
        ← Back
      </button>
      <h1 className="text-2xl font-bold mb-1">Service</h1>
      <p className="text-sm text-muted-foreground mb-4">Repair, replacement, or return.</p>

      <div className="flex mb-4 border rounded overflow-hidden w-fit">
        {(['repair', 'replacement', 'return'] as const).map(t => (
          <button
            key={t}
            onClick={() => { setSubType(t); setError(''); setDone('') }}
            className={`px-4 py-2 text-sm font-medium capitalize ${subType === t ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground'}`}
          >
            {t}
          </button>
        ))}
      </div>

      {done && (
        <div className="bg-success/15 border border-success/20 text-success rounded p-3 mb-4 flex justify-between items-center">
          <span>{done}</span>
          <button onClick={() => setDone('')} className="text-sm underline">Add another</button>
        </div>
      )}
      {error && <div className="text-destructive mb-4">{error}</div>}

      {subType !== 'return' ? (
        <div className="space-y-4 bg-card p-4 rounded shadow">
          <div>
            <label className="block font-medium text-sm mb-1">Date</label>
            <input
              type="date"
              value={serviceDate}
              max={today()}
              onChange={(e) => setServiceDate(e.target.value)}
              className="border p-2 w-full rounded"
            />
            <p className="text-xs text-muted-foreground mt-1">Backdate this if the job actually happened earlier.</p>
          </div>

          <div>
            <label className="block font-medium text-sm mb-1">
              {customerOptionalForRepair ? 'Customer (optional -- not yet sold, no one to bill)' : 'Customer *'}
            </label>
            <div className="flex gap-2 items-start">
              <div className="flex-1">
                <SearchableCustomerSelect key={customerRefreshKey} value={customerId} onChange={setCustomerId} onCustomerData={() => {}} />
              </div>
              <AddCustomerDialog onAdd={(created) => {
                if (created?.id) { setCustomerId(created.id); setCustomerRefreshKey(k => k + 1) }
              }} />
            </div>
          </div>

          {subType === 'replacement' && (
            <div>
              <label className="block font-medium text-sm mb-1">Item Type</label>
              <div className="flex mb-2 border rounded overflow-hidden w-fit">
                {(['unit', 'accessory'] as const).map(k => (
                  <button
                    key={k}
                    onClick={() => setReplacementItemKind(k)}
                    className={`px-3 py-1.5 text-sm capitalize ${replacementItemKind === k ? 'bg-primary text-primary-foreground' : 'bg-card'}`}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center gap-2">
            <Checkbox id="ownStock" checked={isOwnStock} onCheckedChange={(v) => setIsOwnStock(!!v)} />
            <label htmlFor="ownStock" className="text-sm">This is our own stock (not a customer's personal device)</label>
          </div>

          {subType === 'replacement' && replacementItemKind === 'accessory' ? (
            isOwnStock ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                <div>
                  <label className="block font-medium text-sm mb-1">Accessory Being Returned *</label>
                  {oldAccessorySku ? (
                    <div className="flex items-center justify-between border p-2 rounded bg-muted">
                      <span>{oldAccessorySku.accessory_name}</span>
                      <button onClick={() => setOldAccessorySku(null)} className="text-destructive text-xs underline">Change</button>
                    </div>
                  ) : (
                    <>
                      <input
                        type="text"
                        placeholder="Search accessory..."
                        value={oldAccessorySkuSearch}
                        onChange={(e) => setOldAccessorySkuSearch(e.target.value)}
                        className="border p-2 w-full rounded"
                      />
                      {oldAccessorySkuOptions.length > 0 && (
                        <div className="border rounded mt-1 max-h-40 overflow-y-auto">
                          {oldAccessorySkuOptions.map(a => (
                            <button
                              key={a.id}
                              onClick={() => { setOldAccessorySku(a); setOldAccessorySkuOptions([]) }}
                              className="block w-full text-left px-2 py-1 hover:bg-muted text-sm"
                            >
                              {a.accessory_name}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
                <div>
                  <label className="block font-medium text-sm mb-1">Quantity *</label>
                  <input
                    type="number"
                    min={1}
                    value={oldAccessoryQty}
                    onChange={(e) => setOldAccessoryQty(e.target.value === '' ? '' : Number(e.target.value))}
                    className="border p-2 w-full rounded"
                  />
                </div>
              </div>
            ) : (
              <div>
                <label className="block font-medium text-sm mb-1">Device / Item Description *</label>
                <input value={deviceDescription} onChange={(e) => setDeviceDescription(e.target.value)} placeholder="e.g. Customer's own charger, non-DB purchase" className="border p-2 w-full rounded" />
              </div>
            )
          ) : isOwnStock ? (
            <div>
              <label className="block font-medium text-sm mb-1">Unit *</label>
              <UnitPicker
                statusFilter={subType === 'replacement' ? 'sold' : 'ready_for_sale,qc_passed,qc_pending,sold,faulty'}
                selected={ownUnit}
                onSelect={setOwnUnit}
                onClear={() => setOwnUnit(null)}
                placeholder={subType === 'replacement' ? 'Search sold units by asset number or serial...' : 'Search our stock by asset number or serial...'}
                browsable
              />
              {subType === 'replacement' && oldSaleInfo && (
                <p className="text-xs text-muted-foreground mt-1">
                  Sold to {oldSaleInfo.customer_name || 'unknown customer'}
                  {oldSaleInfo.sale_total != null && ` for ₹${oldSaleInfo.sale_total}`}
                  , ₹{oldSaleInfo.amount_paid} already paid — this will carry over automatically, and the unit returns to QC.
                </p>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-medium text-sm mb-1">Device Description *</label>
                <input value={deviceDescription} onChange={(e) => setDeviceDescription(e.target.value)} placeholder="e.g. Dell Latitude 5420, i5 11th" className="border p-2 w-full rounded" />
              </div>
              <div>
                <label className="block font-medium text-sm mb-1">Serial Number</label>
                <input value={deviceSerial} onChange={(e) => setDeviceSerial(e.target.value)} className="border p-2 w-full rounded" />
              </div>
            </div>
          )}

          <div>
            <label className="block font-medium text-sm mb-1">Problem</label>
            <textarea value={problem} onChange={(e) => setProblem(e.target.value)} rows={2} className="border p-2 w-full rounded" />
          </div>

          <div>
            <label className="block font-medium text-sm mb-1">
              {subType === 'repair' ? 'Items / Services *' : 'Parts Used (e.g. battery, screen, keyboard)'}
            </label>
            <input
              value={partsSearch}
              onChange={(e) => setPartsSearch(e.target.value)}
              placeholder={subType === 'repair' ? 'Search a part or service to add...' : 'Search to add...'}
              className="border p-2 w-full rounded"
            />
            {partsOptions.length > 0 && (
              <ul className="border rounded mt-1 max-h-40 overflow-y-auto">
                {partsOptions.map(p => (
                  <li key={p.id} onClick={() => addPart(p)} className="p-2 hover:bg-muted cursor-pointer border-b last:border-b-0">
                    {p.label}
                  </li>
                ))}
              </ul>
            )}
            {partsUsed.length > 0 && (
              <div className="mt-2 space-y-1">
                {partsUsed.map((p, idx) => (
                  <div key={p.sku_id} className="flex items-center gap-2 text-sm bg-muted border rounded p-2">
                    <span className="flex-1">{p.label}</span>
                    <input
                      type="number"
                      min={1}
                      value={p.quantity}
                      onChange={(e) => updatePart(idx, { quantity: Number(e.target.value) })}
                      className="w-14 border rounded text-center"
                      title="Quantity"
                    />
                    <input
                      type="number"
                      min={0}
                      value={p.unit_price}
                      onChange={(e) => updatePart(idx, { unit_price: Number(e.target.value) })}
                      placeholder="₹"
                      className="w-20 border rounded text-center"
                      title="Price each (₹)"
                    />
                    <button onClick={() => setPartsUsed(prev => prev.filter((_, i) => i !== idx))} className="text-destructive">✕</button>
                  </div>
                ))}
              </div>
            )}
            {partsUsed.length > 0 && (
              <p className="text-xs text-muted-foreground mt-1">
                Prefilled from each SKU's usual selling price — adjust per-job as needed. Each part becomes its own itemized sale, combinable with the repair charge into one invoice.
              </p>
            )}
          </div>

          {subType === 'replacement' && replacementItemKind === 'accessory' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
              <div>
                <label className="block font-medium text-sm mb-1">Replacement Accessory (given to customer) *</label>
                {replacementSku ? (
                  <div className="flex items-center justify-between border p-2 rounded bg-muted">
                    <span>{replacementSku.accessory_name}</span>
                    <button onClick={() => setReplacementSku(null)} className="text-destructive text-xs underline">Change</button>
                  </div>
                ) : (
                  <>
                    <input
                      type="text"
                      placeholder="Search accessory..."
                      value={replacementSkuSearch}
                      onChange={(e) => setReplacementSkuSearch(e.target.value)}
                      className="border p-2 w-full rounded"
                    />
                    {replacementSkuOptions.length > 0 && (
                      <div className="border rounded mt-1 max-h-40 overflow-y-auto">
                        {replacementSkuOptions.map(a => (
                          <button
                            key={a.id}
                            onClick={() => { setReplacementSku(a); setReplacementSkuOptions([]) }}
                            className="block w-full text-left px-2 py-1 hover:bg-muted text-sm"
                          >
                            {a.accessory_name}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
              <div>
                <label className="block font-medium text-sm mb-1">Quantity *</label>
                <input
                  type="number"
                  min={1}
                  value={replacementQty}
                  onChange={(e) => setReplacementQty(e.target.value === '' ? '' : Number(e.target.value))}
                  className="border p-2 w-full rounded"
                />
              </div>
            </div>
          )}

          {subType === 'replacement' && replacementItemKind === 'unit' && (
            <div>
              <label className="block font-medium text-sm mb-1">Replacement Unit (given to customer) *</label>
              <UnitPicker
                statusFilter="ready_for_sale,qc_passed"
                selected={replacementUnit}
                onSelect={setReplacementUnit}
                onClear={() => setReplacementUnit(null)}
                placeholder="Search available stock..."
                browsable
              />
            </div>
          )}

          {subType === 'replacement' && replacementItemKind === 'unit' && (
            <div>
              <label className="block font-medium text-sm mb-1">Bundled Accessories (given with the new unit)</label>
              <input
                value={bundleSearch}
                onChange={(e) => setBundleSearch(e.target.value)}
                placeholder="Search to add..."
                className="border p-2 w-full rounded"
              />
              {bundleOptions.length > 0 && (
                <ul className="border rounded mt-1 max-h-40 overflow-y-auto">
                  {bundleOptions.map(a => (
                    <li key={a.id} onClick={() => addBundled(a)} className="p-2 hover:bg-muted cursor-pointer border-b last:border-b-0 text-sm">
                      {a.accessory_name}
                    </li>
                  ))}
                </ul>
              )}
              {bundled.length > 0 && (
                <div className="mt-2 space-y-1">
                  {bundled.map((b, idx) => (
                    <div key={b.accessory_id} className="flex items-center gap-2 text-sm bg-muted border rounded p-2">
                      <span className="flex-1">{b.accessory_name}</span>
                      <input
                        type="number"
                        min={1}
                        value={b.quantity}
                        onChange={(e) => updateBundled(idx, { quantity: Number(e.target.value) })}
                        className="w-14 border rounded text-center"
                      />
                      <input
                        type="number"
                        min={0}
                        value={b.price}
                        onChange={(e) => updateBundled(idx, { price: Number(e.target.value) })}
                        placeholder="₹"
                        className="w-20 border rounded text-center"
                      />
                      <button onClick={() => removeBundled(idx)} className="text-destructive">✕</button>
                    </div>
                  ))}
                </div>
              )}
              <p className="text-xs text-muted-foreground mt-1">Prefilled from the old sale, if any — add, remove, or adjust as needed.</p>
            </div>
          )}

          {subType === 'repair' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-medium text-sm mb-1">Received Into</label>
                <select value={paymentAccount} onChange={(e) => setPaymentAccount(e.target.value)} className="border p-2 w-full rounded">
                  {PAYMENT_ACCOUNTS.map(a => <option key={a} value={a}>{a}</option>)}
                </select>
              </div>
              {paymentAccount === 'Digitalbluez' && (
                <div>
                  <label className="block font-medium text-sm mb-1">GST % (for items added to this job)</label>
                  <input
                    type="number"
                    value={repairGstPercent}
                    onChange={(e) => setRepairGstPercent(Number(e.target.value))}
                    className="border p-2 w-full rounded"
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-medium text-sm mb-1">
                  {subType === 'replacement' ? "New Unit's Sale Value (₹, pre-GST)" : 'Amount Charged (₹)'}
                </label>
                <input type="number" value={amountCharged} onChange={(e) => setAmountCharged(e.target.value === '' ? '' : Number(e.target.value))} className="border p-2 w-full rounded" />
              </div>
              <div>
                <label className="block font-medium text-sm mb-1">Received Into</label>
                <select value={paymentAccount} onChange={(e) => setPaymentAccount(e.target.value)} className="border p-2 w-full rounded">
                  {PAYMENT_ACCOUNTS.map(a => <option key={a} value={a}>{a}</option>)}
                </select>
              </div>
            </div>
          )}

          {subType === 'replacement' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-medium text-sm mb-1">Sale Type</label>
                <div className="flex gap-2">
                  <select value={saleType} onChange={(e) => setSaleType(e.target.value as 'GST' | 'Cash')} className="border p-2 w-full rounded">
                    <option value="GST">GST</option>
                    <option value="Cash">Cash</option>
                  </select>
                  {saleType === 'GST' && (
                    <input
                      type="number"
                      value={gstPercent}
                      onChange={(e) => setGstPercent(Number(e.target.value))}
                      className="w-20 border rounded text-center"
                      title="GST %"
                    />
                  )}
                </div>
              </div>
              <div>
                <label className="block font-medium text-sm mb-1">Additional Amount Paid Now (₹)</label>
                <input
                  type="number"
                  value={additionalAmountPaid}
                  onChange={(e) => setAdditionalAmountPaid(e.target.value === '' ? '' : Number(e.target.value))}
                  className="border p-2 w-full rounded"
                />
                {oldSaleInfo && (oldSaleInfo.amount_paid || 0) > 0 && (
                  <p className="text-xs text-muted-foreground mt-1">On top of the ₹{oldSaleInfo.amount_paid} already carried over from the old sale.</p>
                )}
              </div>
            </div>
          )}

          {subType === 'replacement' && (
            <div>
              <label className="block font-medium text-sm mb-1">Sold By</label>
              <SearchableSelect options={staffNameOptions} value={soldBy} onChange={setSoldBy} placeholder="Myself / select..." />
            </div>
          )}

          <div className="flex justify-end">
            <button onClick={() => handleSubmitRepairOrReplacement()} disabled={submittingRepair} className="bg-primary text-primary-foreground px-6 py-2 rounded disabled:opacity-50 inline-flex items-center gap-1.5">
              {submittingRepair && <Loader2 className="size-4 animate-spin" />}
              {submittingRepair ? 'Saving...' : `Save ${subType === 'repair' ? 'Repair' : 'Replacement'}`}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4 bg-card p-4 rounded shadow">
          <div>
            <label className="block font-medium text-sm mb-1">Return Date</label>
            <input
              type="date"
              value={serviceDate}
              max={today()}
              onChange={(e) => setServiceDate(e.target.value)}
              className="border p-2 w-full rounded"
            />
            <p className="text-xs text-muted-foreground mt-1">Backdate this if the return actually happened earlier.</p>
          </div>

          <div>
            <label className="block font-medium text-sm mb-1">Return Type</label>
            <div className="flex mb-2 border rounded overflow-hidden w-fit">
              {(['unit', 'accessory'] as const).map(k => (
                <button
                  key={k}
                  onClick={() => setReturnItemKind(k)}
                  className={`px-3 py-1.5 text-sm capitalize ${returnItemKind === k ? 'bg-primary text-primary-foreground' : 'bg-card'}`}
                >
                  {k}
                </button>
              ))}
            </div>
          </div>

          {returnItemKind === 'unit' ? (
            <div>
              <label className="block font-medium text-sm mb-1">Unit Being Returned *</label>
              <UnitPicker
                statusFilter="sold"
                selected={returnUnit}
                onSelect={(u) => { setReturnUnit(u); setRefundRequiredAmount(null) }}
                onClear={() => { setReturnUnit(null); setRefundRequiredAmount(null) }}
                placeholder="Search sold units by asset number or serial..."
                browsable
              />
            </div>
          ) : (
            <>
              <div>
                <label className="block font-medium text-sm mb-1">Accessory Being Returned *</label>
                {returnSku ? (
                  <div className="flex items-center justify-between border p-2 rounded bg-muted">
                    <span>{returnSku.accessory_name}</span>
                    <button onClick={() => setReturnSku(null)} className="text-destructive text-xs underline">Change</button>
                  </div>
                ) : (
                  <>
                    <input
                      type="text"
                      placeholder="Search accessory..."
                      value={returnSkuSearch}
                      onChange={(e) => setReturnSkuSearch(e.target.value)}
                      className="border p-2 w-full rounded"
                    />
                    {returnSkuOptions.length > 0 && (
                      <div className="border rounded mt-1 max-h-40 overflow-y-auto">
                        {returnSkuOptions.map(a => (
                          <button
                            key={a.id}
                            onClick={() => { setReturnSku(a); setReturnSkuOptions([]) }}
                            className="block w-full text-left px-2 py-1 hover:bg-muted text-sm"
                          >
                            {a.accessory_name}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
              <div>
                <label className="block font-medium text-sm mb-1">Quantity *</label>
                <input
                  type="number"
                  min={1}
                  value={returnQty}
                  onChange={(e) => setReturnQty(e.target.value === '' ? '' : Number(e.target.value))}
                  className="border p-2 w-full rounded"
                />
              </div>
            </>
          )}
          <div>
            <label className="block font-medium text-sm mb-1">Reason *</label>
            <select value={returnReason} onChange={(e) => setReturnReason(e.target.value)} className="border p-2 w-full rounded">
              {RETURN_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          <div>
            <label className="block font-medium text-sm mb-1">Notes</label>
            <textarea value={returnNotes} onChange={(e) => setReturnNotes(e.target.value)} rows={2} className="border p-2 w-full rounded" />
          </div>

          {refundRequiredAmount !== null && (
            <div className="border rounded p-3 bg-muted space-y-2">
              <p className="text-sm font-medium">
                ₹{refundRequiredAmount.toFixed(2)} was paid on this sale -- choose how it's being resolved before completing the return.
              </p>
              <div className="flex gap-4 text-sm">
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={resolutionType === 'refund'} onChange={() => setResolutionType('refund')} />
                  Refunded
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={resolutionType === 'credit_note'} onChange={() => setResolutionType('credit_note')} />
                  Credit Note
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">Amount (₹)</label>
                  <input
                    type="number"
                    value={resolutionAmount}
                    onChange={(e) => setResolutionAmount(Number(e.target.value))}
                    className="border p-2 w-full rounded text-right"
                  />
                </div>
                {resolutionType === 'refund' && (
                  <div>
                    <label className="block text-xs text-muted-foreground mb-1">Refunded From</label>
                    <select value={resolutionAccount} onChange={(e) => setResolutionAccount(e.target.value)} className="border p-2 w-full rounded">
                      <option value="">Select account...</option>
                      <option value="Digitalbluez">Digitalbluez</option>
                      <option value="Techtenth">Techtenth</option>
                      <option value="Cash">Cash</option>
                    </select>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex justify-end">
            <button onClick={() => handleSubmitReturn()} disabled={submittingReturn} className="bg-primary text-primary-foreground px-6 py-2 rounded disabled:opacity-50 inline-flex items-center gap-1.5">
              {submittingReturn && <Loader2 className="size-4 animate-spin" />}
              {submittingReturn ? 'Saving...' : 'Record Return'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default function ServicePage() {
  return (
    <RequirePageAccess pageKey="new_entry">
      <Suspense fallback={<div className="p-4">Loading...</div>}>
        <ServicePageInner />
      </Suspense>
    </RequirePageAccess>
  )
}
