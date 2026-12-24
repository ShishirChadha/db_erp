'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { SimpleModal } from '@/components/SimpleModal'
import { Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { SIZE_EST_LABELS, SOURCE_LABELS, type CampaignFilters } from '@/lib/lead-bank/constants'
import { ChipPicker, Field, type useGrid } from './ui'

interface Campaign {
  id: string; name: string; description: string | null; filters: CampaignFilters; member_ids: string[]
  batch_size: number; release_after_days: number; active: boolean; available: number; created_at: string
}
interface Staff { id: string; full_name: string | null; role: string }

const BANK_SOURCES = ['osm', 'gmaps', 'mca', 'udyam', 'customer', 'hiring', 'startups', 'associations', 'exhibitors', 'linkedin', 'signal', 'manual', 'import', 'upload']

export function BankCampaigns({ grid }: { grid: ReturnType<typeof useGrid> }) {
  const [list, setList] = useState<Campaign[] | null>(null)
  const [staff, setStaff] = useState<Staff[]>([])
  const [editing, setEditing] = useState<Campaign | 'new' | null>(null)
  const load = useCallback(async () => {
    const res = await apiFetch('/api/lead-bank/campaigns')
    if (res.ok) setList(await res.json())
  }, [])
  useEffect(() => {
    load()
    apiFetch('/api/lead-sets/assignable-users').then((r) => (r.ok ? r.json() : [])).then((d) => setStaff(d || []))
  }, [load])

  const give = async (c: Campaign, userId: string) => {
    const res = await apiFetch(`/api/lead-bank/campaigns/${c.id}/next-batch`, { method: 'POST', body: JSON.stringify({ assignee_id: userId }) })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(j.error || 'Could not hand out leads.'); return }
    toast.success(j.added ? `${j.added} leads handed out${j.released ? `, ${j.released} untouched returned` : ''}.` : j.cap_reached ? 'That person reached today\'s limit.' : 'Nothing left that matches this campaign.')
    load()
  }

  if (!list) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
  const name = (id: string) => staff.find((s) => s.id === id)?.full_name || 'Staff'

  return (
    <div className="space-y-3 max-w-3xl">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">A campaign is a saved filter plus the callers who work it. Callers press &quot;Get next batch&quot; on the Leads page; the best-scored available numbers go to them, never to two people at once.</p>
        <Button size="sm" onClick={() => setEditing('new')}><Plus className="h-4 w-4 mr-1" />New</Button>
      </div>
      {list.length === 0 && <p className="text-sm text-muted-foreground">No campaigns yet.</p>}
      {list.map((c) => (
        <div key={c.id} className="rounded-md border p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs text-muted-foreground tabular-nums">{new Date(c.created_at).toLocaleDateString()}</div>
              <div className="font-medium">{c.name} {!c.active && <Badge variant="outline">paused</Badge>}</div>
              {c.description && <div className="text-xs text-muted-foreground">{c.description}</div>}
            </div>
            <div className="text-right">
              <div className="tabular-nums font-medium">{c.available.toLocaleString('en-IN')} available</div>
              <Button size="sm" variant="link" className="px-0" onClick={() => setEditing(c)}>Edit</Button>
            </div>
          </div>
          <div className="text-xs text-muted-foreground">{describe(c.filters, grid)}</div>
          <div className="flex flex-wrap gap-2">
            {c.member_ids.length === 0 && <span className="text-xs text-muted-foreground">No callers yet: add some in Edit.</span>}
            {c.active && c.member_ids.map((id) => (
              <Button key={id} size="sm" variant="outline" onClick={() => give(c, id)}>Give {c.batch_size} to {name(id)}</Button>
            ))}
          </div>
        </div>
      ))}
      {editing && <CampaignEditor grid={grid} staff={staff} campaign={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} />}
    </div>
  )
}

function describe(f: CampaignFilters, grid: ReturnType<typeof useGrid>): string {
  const parts: string[] = []
  if (f.locality_ids?.length) parts.push(f.locality_ids.map((id) => grid.localities.find((l) => l.id === id)?.name || '?').join(', '))
  if (f.category_ids?.length) parts.push(f.category_ids.map((id) => grid.categories.find((c) => c.id === id)?.name || '?').join(', '))
  if (f.sources?.length) parts.push(f.sources.map((s) => SOURCE_LABELS[s] || s).join(', '))
  if (f.party_type) parts.push(f.party_type === 'business' ? 'businesses' : 'individuals')
  if (f.size_est?.length) parts.push(f.size_est.map((s) => SIZE_EST_LABELS[s]).join(', '))
  if (f.customers_only) parts.push('past customers only')
  parts.push({ phone: 'has a phone', mobile: 'has a mobile', email: 'has an email', any: 'phone or email' }[f.contact_via || 'phone'])
  if (f.min_score) parts.push(`score ≥ ${f.min_score}`)
  return parts.join(' · ')
}

function CampaignEditor({ grid, staff, campaign, onClose, onSaved }: { grid: ReturnType<typeof useGrid>; staff: Staff[]; campaign: Campaign | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(campaign?.name || '')
  const [description, setDescription] = useState(campaign?.description || '')
  const [f, setF] = useState<CampaignFilters>({ contact_via: 'phone', party_type: '', ...(campaign?.filters || {}) })
  const [members, setMembers] = useState<string[]>(campaign?.member_ids || [])
  const [batch, setBatch] = useState(String(campaign?.batch_size || 25))
  const [release, setRelease] = useState(String(campaign?.release_after_days || 7))
  const [active, setActive] = useState(campaign?.active ?? true)
  const [available, setAvailable] = useState<number | null>(null)
  const [byLocality, setByLocality] = useState<Record<string, number> | null>(null)
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof CampaignFilters>(k: K, v: CampaignFilters[K]) => setF((p) => ({ ...p, [k]: v }))

  useEffect(() => {
    const t = setTimeout(async () => {
      const res = await apiFetch('/api/lead-bank/campaigns/preview', { method: 'POST', body: JSON.stringify({ filters: f, by_locality: true }) })
      if (res.ok) { const d = await res.json(); setAvailable(d.available); setByLocality(d.by_locality || null) }
    }, 300)
    return () => clearTimeout(t)
  }, [f])

  const save = async () => {
    setBusy(true)
    const body = { name, description, filters: f, member_ids: members, batch_size: Number(batch), release_after_days: Number(release), active }
    const res = await apiFetch(campaign ? `/api/lead-bank/campaigns/${campaign.id}` : '/api/lead-bank/campaigns', { method: campaign ? 'PATCH' : 'POST', body: JSON.stringify(body) })
    setBusy(false)
    if (res.ok) { toast.success('Campaign saved.'); onSaved() } else toast.error((await res.json().catch(() => ({}))).error || 'Could not save.')
  }

  return (
    <SimpleModal isOpen onClose={onClose} title={campaign ? 'Edit campaign' : 'New campaign'} wide closeOnBackdropClick={false}>
      <div className="space-y-4">
        <Field label="Name *"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Noida schools & coaching" /></Field>
        <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label="Localities (none = anywhere)" hint="The number is how many contacts that area would add with the filters below. Greyed-out areas have none yet: fetch them first.">
          <ChipPicker
            items={grid.localities}
            value={f.locality_ids || []}
            onChange={(v) => set('locality_ids', v)}
            label={(l) => `${l.name}${l.city ? `, ${l.city}` : ''}`}
            dim={(l) => byLocality != null && !byLocality[l.id] && !(f.locality_ids || []).includes(l.id)}
            render={(l) => byLocality && <span className="ml-1 tabular-nums opacity-70">· {(byLocality[l.id] || 0).toLocaleString('en-IN')}</span>}
          />
        </Field>
        <Field label="Categories (none = any)">
          <ChipPicker items={grid.categories} value={f.category_ids || []} onChange={(v) => set('category_ids', v)} label={(c) => c.name} />
        </Field>
        <Field label="Sources (none = any)">
          <ChipPicker items={BANK_SOURCES.map((s) => ({ id: s }))} value={f.sources || []} onChange={(v) => set('sources', v)} label={(s) => SOURCE_LABELS[s.id] || s.id} />
        </Field>
        <Field label="Estimated size (none = any)">
          <ChipPicker items={Object.keys(SIZE_EST_LABELS).map((s) => ({ id: s }))} value={f.size_est || []} onChange={(v) => set('size_est', v)} label={(s) => SIZE_EST_LABELS[s.id]} />
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Type">
            <Select value={f.party_type || 'any'} onValueChange={(v) => set('party_type', v === 'any' ? '' : (v as 'business' | 'individual'))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="any">Any</SelectItem><SelectItem value="business">Businesses</SelectItem><SelectItem value="individual">Individuals</SelectItem></SelectContent>
            </Select>
          </Field>
          <Field label="Must have">
            <Select value={f.contact_via || 'phone'} onValueChange={(v) => set('contact_via', v as CampaignFilters['contact_via'])}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="phone">A phone</SelectItem><SelectItem value="mobile">A mobile (WhatsApp)</SelectItem><SelectItem value="email">An email</SelectItem><SelectItem value="any">Phone or email</SelectItem></SelectContent>
            </Select>
          </Field>
          <Field label="Minimum score"><Input type="number" min={0} max={100} value={f.min_score || 0} onChange={(e) => set('min_score', Number(e.target.value))} /></Field>
        </div>
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={!!f.customers_only} onCheckedChange={(v) => set('customers_only', v === true)} /> Past customers only (win-back campaign)</label>
          {!f.customers_only && <label className="flex items-center gap-2 text-sm"><Checkbox checked={!!f.include_customers} onCheckedChange={(v) => set('include_customers', v === true)} /> Also include numbers that are already customers</label>}
        </div>
        <div className="rounded-md bg-muted/40 p-2 text-sm tabular-nums">{available === null ? 'Counting…' : `${available.toLocaleString('en-IN')} contacts available right now`}</div>

        <Field label="Callers">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
            {staff.map((s) => (
              <label key={s.id} className="flex items-center gap-2 text-sm">
                <Checkbox checked={members.includes(s.id)} onCheckedChange={(v) => setMembers((p) => (v === true ? [...p, s.id] : p.filter((x) => x !== s.id)))} />
                {s.full_name || s.role}
              </label>
            ))}
          </div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Batch size" hint="How many a caller gets per &quot;Get next batch&quot;."><Input type="number" min={1} max={200} value={batch} onChange={(e) => setBatch(e.target.value)} /></Field>
          <Field label="Return untouched after (days)" hint="Leads nobody called go back to the bank when the caller asks for more."><Input type="number" min={1} max={90} value={release} onChange={(e) => setRelease(e.target.value)} /></Field>
        </div>
        {campaign && <label className="flex items-center gap-2 text-sm"><Checkbox checked={active} onCheckedChange={(v) => setActive(v === true)} /> Active</label>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} loading={busy} disabled={!name.trim()}>Save</Button>
        </div>
      </div>
    </SimpleModal>
  )
}
