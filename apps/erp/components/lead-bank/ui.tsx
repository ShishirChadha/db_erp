'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { apiFetch } from '@/lib/api-client'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Info } from 'lucide-react'

export interface Locality { id: string; name: string; city: string | null; state: string | null; pincodes: string[]; lat: number | null; lng: number | null; radius_m: number; active: boolean; last_fetched: Record<string, string> }
export interface Category { id: string; key: string; name: string; osm_tags: [string, string][]; nic_prefixes: string[]; search_terms: string[]; weight: number; active: boolean; last_fetched: Record<string, string> }

export function useGrid() {
  const [localities, setLocalities] = useState<Locality[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [loaded, setLoaded] = useState(false)
  const reload = useCallback(async () => {
    const res = await apiFetch('/api/lead-bank/grid')
    if (res.ok) {
      const d = await res.json()
      setLocalities(d.localities || [])
      setCategories(d.categories || [])
    }
    setLoaded(true)
  }, [])
  useEffect(() => { reload() }, [reload])
  return { localities, categories, loaded, reload }
}

/** Wrapping tick-chips (no sideways scrolling). */
export function ChipPicker<T extends { id: string }>({ items, value, onChange, label, max, render, dim }: {
  items: T[]; value: string[]; onChange: (v: string[]) => void; label: (t: T) => ReactNode; max?: number; render?: (t: T) => ReactNode
  /** Shown faded (still clickable), e.g. an area with no contacts yet. */
  dim?: (t: T) => boolean
}) {
  const [q, setQ] = useState('')
  const toggle = (id: string) => {
    if (value.includes(id)) onChange(value.filter((v) => v !== id))
    else if (!max || value.length < max) onChange([...value, id])
  }
  // Long lists (30 areas) get a filter box; picked tags always stay visible.
  const searchable = items.length > 12
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const textOf = (t: T) => { const l = label(t); return (typeof l === 'string' ? l : t.id).toLowerCase() }
  const shown = words.length ? items.filter((t) => value.includes(t.id) || words.every((w) => textOf(t).includes(w))) : items
  return (
    <div className="space-y-1.5">
    {searchable && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…" className="h-7 max-w-xs text-xs" />}
    <div className="flex flex-wrap gap-1.5">
      {words.length > 0 && shown.length === 0 && <span className="text-xs text-muted-foreground">Nothing matches &quot;{q}&quot;.</span>}
      {shown.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => toggle(t.id)}
          className={cn('rounded-full border px-2.5 py-1 text-xs transition-colors', value.includes(t.id) ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted', !value.includes(t.id) && dim?.(t) && 'text-muted-foreground/60 border-dashed')}
        >
          {label(t)}{render?.(t)}
        </button>
      ))}
    </div>
    </div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium">{label}</div>
      {children}
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  )
}

/** A small (i) that opens an explanation on tap (works on phones, unlike a hover title). */
export function InfoTip({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={title ? `What is ${title}?` : 'What is this?'} className={cn('inline-flex h-4 w-4 items-center justify-center rounded-full text-muted-foreground hover:text-foreground', className)} onClick={(e) => e.stopPropagation()}>
          <Info className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 max-w-[calc(100vw-2rem)] space-y-1.5 text-xs leading-relaxed" onClick={(e) => e.stopPropagation()}>
        {title && <div className="text-sm font-semibold">{title}</div>}
        {children}
      </PopoverContent>
    </Popover>
  )
}

export function Stat({ label, value, hint, info }: { label: string; value: ReactNode; hint?: ReactNode; info?: ReactNode }) {
  return (
    <div className="rounded-md border p-3">
      <div className="flex items-center gap-1 text-xs text-muted-foreground">{label}{info && <InfoTip title={label}>{info}</InfoTip>}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
    </div>
  )
}

export function ago(iso: string | null | undefined): string {
  if (!iso) return 'never'
  const d = (Date.now() - new Date(iso).getTime()) / 86400_000
  if (d < 1) return 'today'
  if (d < 2) return 'yesterday'
  if (d < 60) return `${Math.floor(d)} days ago`
  return new Date(iso).toLocaleDateString()
}

export const inr = (n: number) => `₹${(Math.round(n * 100) / 100).toLocaleString('en-IN')}`
