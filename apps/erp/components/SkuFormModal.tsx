'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api-client'
import { useAsyncAction } from '@/lib/useAsyncAction'
import { CategorySpecFields, parseFieldSchema } from '@/components/CategorySpecFields'

interface SKU {
  id: string
  full_sku_code: string
  base_sku_code: string
  variant_number: number
  category: string
  item_type: string
  brand: string
  model_name: string
  specifications: any
  sku_description: string
  base_cost: number | null
  selling_price_default: number | null
  quantity_in_stock: number
  reorder_level: number
  hsn_code?: string | null
  sac_code_id?: string | null
}

interface SacCodeOption {
  id: string
  code: string
  description: string
}

interface CategoryTemplate {
  category: string
  display_name: string
  field_schema: any
  sku_code_format?: string
  default_hsn_code?: string | null
}

export function SkuFormModal({
  templates,
  existingSku,
  onClose,
  onSaved,
}: {
  templates: CategoryTemplate[]
  existingSku: SKU | null
  onClose: () => void
  onSaved: (sku: SKU) => void
}) {
  const router = useRouter()
  const defaultCategory =
    existingSku?.category ??
    (templates.some(t => t.category === 'LAP') ? 'LAP' : templates[0]?.category) ??
    ''

  const [category, setCategory] = useState(defaultCategory)
  const [specs, setSpecs] = useState<any>(existingSku?.specifications || {})
  const [skuCode, setSkuCode] = useState(existingSku?.full_sku_code || '')
  const [description, setDescription] = useState(existingSku?.sku_description || '')
  const [descManuallyEdited, setDescManuallyEdited] = useState(false)
  const [hsnCode, setHsnCode] = useState(existingSku?.hsn_code || '')
  const [sacCodeId, setSacCodeId] = useState(existingSku?.sac_code_id || '')
  const [sacCodes, setSacCodes] = useState<SacCodeOption[]>([])

  const isService = category === 'SERVICE'

  // Services carry a real GST SAC code (owner-managed list, Settings -> SAC Codes)
  // instead of a free-typed HSN -- fetched once, filtered to active codes so a
  // retired code can't be picked on a new SKU (an existing SKU that already
  // references one keeps working regardless).
  useEffect(() => {
    if (!isService) return
    apiFetch('/api/sac-codes?active=true').then(res => res.json()).then((data) => {
      setSacCodes(Array.isArray(data) ? data : [])
    })
  }, [isService])

  const selectedTemplate = templates.find(t => t.category === category)

  // HSN is mandatory for a goods SKU (services use sac_code_id instead) -- auto-fill
  // from the category's owner-configured default (Settings -> SKU Categories) so
  // most categories never need it typed by hand; a category left without a default
  // (e.g. a catch-all "Other") just leaves this blank and the required check below
  // forces it to be typed in.
  useEffect(() => {
    if (!existingSku && !isService && !hsnCode && selectedTemplate?.default_hsn_code) {
      setHsnCode(selectedTemplate.default_hsn_code)
    }
  }, [category, selectedTemplate, existingSku, isService])

  const fieldSchema = parseFieldSchema(selectedTemplate?.field_schema)
  const fields = fieldSchema?.fields || []

  // ─── SKU Generation (category‑aware) ───
  const skuFormat = selectedTemplate?.sku_code_format || ''

  const generatedSku = useMemo(() => {
    if (!skuFormat) return ''
    let preview = skuFormat

    const placeholders = preview.match(/\{(\w+)\}/g) || []
    for (const ph of placeholders) {
      const fieldName = ph.slice(1, -1)
      let rawValue = specs[fieldName]

      if (rawValue === undefined || rawValue === null || rawValue === '') {
        return ''
      }

      const sanitized = String(rawValue)
        .replace(/\s+/g, '-')
        .replace(/[^a-zA-Z0-9-]/g, '')
        .toUpperCase()

      preview = preview.replace(ph, sanitized)
    }

    return existingSku ? existingSku.full_sku_code : preview + '-???'
  }, [skuFormat, specs, existingSku, category])

  useEffect(() => {
    if (!existingSku && skuCode === '') {
      setSkuCode(generatedSku)
    }
  }, [generatedSku, existingSku])

  // ─── Auto‑generated description ───
  const generatedDescription = useMemo(() => {
    if (!selectedTemplate || !fields.length) return ''
    const parts: string[] = []
    fields.forEach((field: any) => {
      const value = specs[field.name]
      if (value !== undefined && value !== '' && value !== null) {
        let displayVal = value
        if (typeof value === 'boolean') displayVal = value ? 'Yes' : 'No'
        else if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value))) {
          // Carry the unit from the label ("Capacity (GB)" -> "16GB") so the
          // description is searchable the way staff type it ("16GB").
          const unit = /\(([A-Za-z]+)\)\s*$/.exec(field.label || '')?.[1]
          displayVal = `${value}${unit === 'inches' ? '"' : unit || ''}`
        }
        parts.push(displayVal)
      }
    })
    return parts.join('  ')
  }, [specs, fields, selectedTemplate])

  useEffect(() => {
    if (!existingSku && !descManuallyEdited) {
      setDescription(generatedDescription)
    }
  }, [generatedDescription, existingSku, descManuallyEdited])

  const handleSpecChange = (name: string, value: any) => {
    setSpecs((prev: any) => ({ ...prev, [name]: value }))
  }

  const handleDescriptionChange = (val: string) => {
    setDescription(val)
    setDescManuallyEdited(true)
  }

  const { run: handleSubmit, pending: submitting } = useAsyncAction(async (e: React.FormEvent) => {
    e.preventDefault()
    // Relying only on the native HTML5 `required` attribute (CategorySpecFields.tsx)
    // silently blocks the form submit with no visible feedback if the bubble lands
    // outside the modal's scrolled viewport -- check explicitly so a missing
    // required spec (e.g. Keyboard's "Brand") always surfaces a clear message.
    const missingField = fields.find((f: any) => f.required && !specs[f.name] && specs[f.name] !== 0 && specs[f.name] !== false)
    if (missingField) {
      alert(`"${missingField.label}" is required for this category.`)
      return
    }
    if (isService && !sacCodeId) {
      alert('Select a SAC code for this service.')
      return
    }
    if (!isService && !hsnCode.trim()) {
      alert('HSN code is required. Set a default for this category in Settings → SKU Categories, or type one in here.')
      return
    }
    const payload: any = {
      category,
      item_type: selectedTemplate?.display_name || category,
      brand: specs.brand || '',
      model_name: specs.model || '',
      sku_description: description,
      specifications: specs,
      ...(isService ? { sac_code_id: sacCodeId } : { hsn_code: hsnCode }),
    }
    if (!existingSku) {
      payload.manual_sku_code = skuCode || generatedSku
    } else {
      payload.full_sku_code = skuCode || existingSku.full_sku_code
    }
    const url = existingSku ? `/api/sku-master/${existingSku.id}` : '/api/sku-master'
    const method = existingSku ? 'PUT' : 'POST'
    const res = await apiFetch(url, { method, body: JSON.stringify(payload) })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      alert(err.error || 'Save failed')
      return
    }
    const data = await res.json()
    if (!existingSku && data.possible_duplicates?.length > 0) {
      const match = data.possible_duplicates[0]
      toast(`This looks similar to an existing SKU: ${match.full_sku_code} (${match.quantity_in_stock ?? 0} in stock)`, {
        description: 'Consider merging these on the SKU Master page instead of keeping both.',
        duration: 10000,
        action: { label: 'Review', onClick: () => router.push('/dashboard/sku-master') },
      })
    }
    onSaved(existingSku ? data : data.sku)
    onClose()
  })

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-card p-6 rounded shadow-lg max-w-xl w-full max-h-[90vh] overflow-y-auto">
        <h2 className="text-xl font-bold mb-4">{existingSku ? 'Edit SKU' : 'New SKU'}</h2>
        <form onSubmit={handleSubmit}>
          <div className="mb-3">
            <label className="block text-sm font-medium">Category</label>
            <select
              value={category}
              onChange={(e) => {
                setCategory(e.target.value)
                if (!existingSku) setSpecs({})
              }}
              className="border p-2 w-full rounded"
            >
              {templates.map(t => (
                <option key={t.category} value={t.category}>{t.display_name}</option>
              ))}
            </select>
          </div>

          <CategorySpecFields fields={fields} specs={specs} category={category} onChange={handleSpecChange} />

          <div className="mb-3">
            <label className="block text-sm font-medium">SKU Code</label>
            <input
              type="text"
              value={skuCode}
              onChange={(e) => setSkuCode(e.target.value)}
              className="border p-2 w-full rounded bg-muted"
              placeholder={generatedSku || 'Fill all required specs to auto-generate'}
            />
            {generatedSku && (
              <p className="text-xs text-muted-foreground mt-1">Auto: {generatedSku} (you can edit above)</p>
            )}
          </div>

          <div className="mb-3">
            <label className="block text-sm font-medium">Description</label>
            <input
              type="text"
              value={description}
              onChange={(e) => handleDescriptionChange(e.target.value)}
              className="border p-2 w-full rounded"
              placeholder={generatedDescription || 'Auto‑generated from specs'}
            />
          </div>

          {/* HSN (goods) or SAC (services) code */}
          {isService ? (
            <div className="mb-3">
              <label className="block text-sm font-medium">SAC Code *</label>
              <select
                value={sacCodeId}
                onChange={(e) => setSacCodeId(e.target.value)}
                className="border p-2 w-full rounded"
                required
              >
                <option value="">Select a SAC code...</option>
                {sacCodes.map(c => (
                  <option key={c.id} value={c.id}>{c.code} — {c.description}</option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground mt-1">
                Managed in Settings → SAC Codes. A service SKU can't be saved without one.
              </p>
            </div>
          ) : (
            <div className="mb-3">
              <label className="block text-sm font-medium">HSN Code *</label>
              <input
                type="text"
                value={hsnCode}
                onChange={(e) => setHsnCode(e.target.value)}
                className="border p-2 w-full rounded"
                placeholder="e.g., 84713010"
                required
              />
              <p className="text-xs text-muted-foreground mt-1">
                Auto-filled from this category's default (Settings → SKU Categories) when one is set. A goods SKU can't be saved without one.
              </p>
            </div>
          )}

          <div className="flex justify-end space-x-2 mt-4">
            <button type="button" onClick={onClose} disabled={submitting} className="px-4 py-2 border rounded disabled:opacity-50">Cancel</button>
            <button type="submit" disabled={submitting} className="px-4 py-2 bg-primary text-primary-foreground rounded disabled:opacity-50 inline-flex items-center gap-1.5">
              {submitting && <Loader2 className="size-4 animate-spin" />}
              {existingSku ? 'Update' : 'Create'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
