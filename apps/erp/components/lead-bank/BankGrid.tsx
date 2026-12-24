'use client'

import { useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { SimpleModal } from '@/components/SimpleModal'
import { Plus, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Field, ago, type Category, type Locality, type useGrid } from './ui'

export function BankGrid({ grid }: { grid: ReturnType<typeof useGrid> }) {
  const [loc, setLoc] = useState<Locality | 'new' | null>(null)
  const [cat, setCat] = useState<Category | 'new' | null>(null)
  const [q, setQ] = useState('')
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const hit = (...fields: (string | null | undefined)[]) => {
    const text = fields.filter(Boolean).join(' ').toLowerCase()
    return words.every((w) => text.includes(w))
  }
  const localities = grid.localities.filter((l) => hit(l.name, l.city, l.state, l.pincodes.join(' ')))
  const categories = grid.categories.filter((c) => hit(c.name, c.key, c.search_terms.join(' ')))
  return (
    <div className="space-y-6 max-w-3xl">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search areas, cities, pincodes or categories…" className="pl-8" />
      </div>
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Localities{words.length ? ` (${localities.length} of ${grid.localities.length})` : ""}</div>
          <Button size="sm" variant="outline" onClick={() => setLoc('new')}><Plus className="h-4 w-4 mr-1" />Add</Button>
        </div>
        <p className="text-xs text-muted-foreground">Map fetches search a circle around each locality. Pincodes let new companies from the registers land in the right locality.</p>
        {words.length > 0 && localities.length === 0 && <p className="text-sm text-muted-foreground">No area matches &quot;{q}&quot;. Press Add to create it.</p>}
        {localities.map((l) => (
          <button key={l.id} type="button" onClick={() => setLoc(l)} className="w-full rounded-md border p-2 text-left text-sm hover:bg-muted/30">
            <div className="flex flex-wrap justify-between gap-2">
              <span className="font-medium">{l.name}{l.city ? `, ${l.city}` : ''} {!l.active && <span className="text-xs text-muted-foreground">(off)</span>}</span>
              <span className="text-xs text-muted-foreground">OSM {ago(l.last_fetched?.osm)} · Maps {ago(l.last_fetched?.gmaps)}</span>
            </div>
            <div className="text-xs text-muted-foreground">{l.pincodes.join(', ') || 'no pincodes'} · {l.radius_m / 1000} km{l.lat == null ? ' · map position found on first fetch' : ''}</div>
          </button>
        ))}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Categories{words.length ? ` (${categories.length} of ${grid.categories.length})` : ""}</div>
          <Button size="sm" variant="outline" onClick={() => setCat('new')}><Plus className="h-4 w-4 mr-1" />Add</Button>
        </div>
        <p className="text-xs text-muted-foreground">Weight (0-3) multiplies a contact&apos;s score, so higher-weight categories are handed out first. Raise the ones that convert.</p>
        {words.length > 0 && categories.length === 0 && <p className="text-sm text-muted-foreground">No category matches &quot;{q}&quot;.</p>}
        {categories.map((c) => (
          <button key={c.id} type="button" onClick={() => setCat(c)} className="w-full rounded-md border p-2 text-left text-sm hover:bg-muted/30">
            <div className="flex flex-wrap justify-between gap-2">
              <span className="font-medium">{c.name} {!c.active && <span className="text-xs text-muted-foreground">(off)</span>}</span>
              <span className="text-xs tabular-nums text-muted-foreground">weight {c.weight}</span>
            </div>
            <div className="text-xs text-muted-foreground">{c.search_terms.join(', ')}</div>
          </button>
        ))}
      </div>

      {loc && <LocalityEditor loc={loc === 'new' ? null : loc} onClose={() => setLoc(null)} onSaved={() => { setLoc(null); grid.reload() }} />}
      {cat && <CategoryEditor cat={cat === 'new' ? null : cat} onClose={() => setCat(null)} onSaved={() => { setCat(null); grid.reload() }} />}
    </div>
  )
}

async function save(body: Record<string, unknown>): Promise<boolean> {
  const res = await apiFetch('/api/lead-bank/grid', { method: 'POST', body: JSON.stringify(body) })
  if (!res.ok) { toast.error((await res.json().catch(() => ({}))).error || 'Could not save.'); return false }
  toast.success('Saved.')
  return true
}

function LocalityEditor({ loc, onClose, onSaved }: { loc: Locality | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: loc?.name || '', city: loc?.city || '', state: loc?.state || '', pincodes: (loc?.pincodes || []).join(', '), lat: loc?.lat ?? '', lng: loc?.lng ?? '', radius_km: String((loc?.radius_m || 2500) / 1000), active: loc?.active ?? true })
  const set = (k: string, v: unknown) => setF((p) => ({ ...p, [k]: v }))
  return (
    <SimpleModal isOpen onClose={onClose} title={loc ? loc.name : 'New locality'} closeOnBackdropClick={false}>
      <div className="space-y-3">
        <Field label="Name *"><Input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Sector 18" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="City"><Input value={f.city} onChange={(e) => set('city', e.target.value)} /></Field>
          <Field label="State"><Input value={f.state} onChange={(e) => set('state', e.target.value)} /></Field>
        </div>
        <Field label="Pincodes" hint="Comma-separated"><Input value={f.pincodes} onChange={(e) => set('pincodes', e.target.value)} /></Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Latitude"><Input value={String(f.lat)} onChange={(e) => set('lat', e.target.value)} placeholder="auto" /></Field>
          <Field label="Longitude"><Input value={String(f.lng)} onChange={(e) => set('lng', e.target.value)} placeholder="auto" /></Field>
          <Field label="Radius (km)" hint="0.3 to 6 km around the area's map point."><Input type="number" min={0.3} max={6} step={0.5} value={f.radius_km} onChange={(e) => set('radius_km', e.target.value)} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={f.active} onCheckedChange={(v) => set('active', v === true)} /> Active</label>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!f.name.trim()} onClick={async () => { if (await save({ kind: 'locality', id: loc?.id, ...f, radius_km: undefined, radius_m: Math.round((Number(f.radius_km) || 2.5) * 1000), lat: f.lat === '' ? null : f.lat, lng: f.lng === '' ? null : f.lng })) onSaved() }}>Save</Button>
        </div>
      </div>
    </SimpleModal>
  )
}

function CategoryEditor({ cat, onClose, onSaved }: { cat: Category | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: cat?.name || '', search_terms: (cat?.search_terms || []).join(', '), nic_prefixes: (cat?.nic_prefixes || []).join(', '), osm_tags: JSON.stringify(cat?.osm_tags || []), weight: String(cat?.weight ?? 1), active: cat?.active ?? true })
  const set = (k: string, v: unknown) => setF((p) => ({ ...p, [k]: v }))
  return (
    <SimpleModal isOpen onClose={onClose} title={cat ? cat.name : 'New category'} closeOnBackdropClick={false}>
      <div className="space-y-3">
        <Field label="Name *"><Input value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Search words" hint="Used for Google Maps and Claude searches. Comma-separated."><Input value={f.search_terms} onChange={(e) => set('search_terms', e.target.value)} /></Field>
        <Field label="NIC activity codes" hint="Matches companies/MSMEs from the government registers (e.g. 62 = IT, 851 = schools)."><Input value={f.nic_prefixes} onChange={(e) => set('nic_prefixes', e.target.value)} /></Field>
        <Field label="OpenStreetMap tags" hint='Advanced. e.g. [["office","^(it|software)$"]]'><Textarea value={f.osm_tags} onChange={(e) => set('osm_tags', e.target.value)} rows={2} className="font-mono text-xs" /></Field>
        <Field label="Weight (0-3)"><Input type="number" step="0.1" min={0} max={3} value={f.weight} onChange={(e) => set('weight', e.target.value)} className="w-28" /></Field>
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={f.active} onCheckedChange={(v) => set('active', v === true)} /> Active</label>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!f.name.trim()} onClick={async () => {
            let tags: unknown
            try { tags = JSON.parse(f.osm_tags || '[]') } catch { toast.error('OpenStreetMap tags are not valid JSON.'); return }
            if (await save({ kind: 'category', id: cat?.id, name: f.name, search_terms: f.search_terms, nic_prefixes: f.nic_prefixes, osm_tags: tags, weight: Number(f.weight), active: f.active })) onSaved()
          }}>Save</Button>
        </div>
      </div>
    </SimpleModal>
  )
}
