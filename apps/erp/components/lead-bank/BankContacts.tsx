'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import { useCustomOptions } from '@/lib/useCustomOptions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { SimpleModal } from '@/components/SimpleModal'
import { Pagination } from '@/components/Pagination'
import { Loader2, Plus, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { BANK_STATUS_LABELS, CHANNEL_LABELS, OUTCOME_LABELS, SIZE_EST_LABELS, SOURCE_LABELS } from '@/lib/lead-bank/constants'
import { Field, InfoTip, ago, type useGrid } from './ui'

interface ContactRow {
  id: string; name: string; contact_person: string | null; phone_display: string | null; phone_norm: string | null; phone_kind: string | null
  email_norm: string | null; website: string | null; address: string | null; pincode: string | null; city: string | null
  party_type: string; size_est: string | null; size_band_actual: string | null; source: string; note: string | null
  bank_status: string; cooldown_until: string | null; attempts: number; last_outcome: string | null; last_contacted_at: string | null
  score: number; first_seen_at: string; existing_customer_id: string | null
  locality: { id: string; name: string } | null; category: { id: string; name: string } | null; current_set: { id: string; name: string } | null
}

const PAGE_SIZE = 50
const ALL = '__all'

function statusLabel(c: ContactRow): string {
  if (c.bank_status === 'cooling') return c.cooldown_until && new Date(c.cooldown_until) <= new Date() ? 'Available' : `Resting until ${new Date(c.cooldown_until || '').toLocaleDateString()}`
  return BANK_STATUS_LABELS[c.bank_status] || c.bank_status
}

export function BankContacts({ grid }: { grid: ReturnType<typeof useGrid> }) {
  const [rows, setRows] = useState<ContactRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [status, setStatus] = useState(ALL)
  const [source, setSource] = useState(ALL)
  const [has, setHas] = useState(ALL)
  const [localityId, setLocalityId] = useState(ALL)
  const [categoryId, setCategoryId] = useState(ALL)
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const qs = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) })
    if (q.trim()) qs.set('q', q.trim())
    if (status !== ALL) qs.set('status', status)
    if (source !== ALL) qs.set('source', source)
    if (has !== ALL) qs.set('has', has)
    if (localityId !== ALL) qs.set('locality_id', localityId)
    if (categoryId !== ALL) qs.set('category_id', categoryId)
    const res = await apiFetch(`/api/lead-bank/contacts?${qs}`)
    if (res.ok) { const d = await res.json(); setRows(d.data); setTotal(d.total) }
    setLoading(false)
  }, [page, q, status, source, has, localityId, categoryId])
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [load])
  useEffect(() => { setPage(1) }, [q, status, source, has, localityId, categoryId])

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-end">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, phone or email…" className="w-56" />
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Any status</SelectItem>
            <SelectItem value="ready">Ready to call</SelectItem>
            {Object.entries(BANK_STATUS_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={source} onValueChange={setSource}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Any source</SelectItem>
            {Object.entries(SOURCE_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={has} onValueChange={setHas}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Any contact</SelectItem>
            <SelectItem value="phone">Has a phone</SelectItem>
            <SelectItem value="mobile">Has a mobile</SelectItem>
            <SelectItem value="email">Has an email</SelectItem>
            <SelectItem value="none">No phone or email</SelectItem>
          </SelectContent>
        </Select>
        <Select value={localityId} onValueChange={setLocalityId}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Any locality</SelectItem>
            {grid.localities.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}{l.city ? `, ${l.city}` : ''}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={categoryId} onValueChange={setCategoryId}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Any category</SelectItem>
            {grid.categories.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" onClick={() => setAdding(true)}><Plus className="h-4 w-4 mr-1" />Add by hand</Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>{total.toLocaleString('en-IN')} contacts. The bank can&apos;t be exported, by design: callers only ever see the leads handed to them.</span>
        <span className="inline-flex items-center gap-1">How the score works <InfoTip title="Score (0–100)"><ScoreExplained /></InfoTip></span>
      </div>

      {loading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <div className="space-y-2">
          {rows.length === 0 && <p className="text-sm text-muted-foreground">No contacts match.</p>}
          {rows.map((c) => (
            <button key={c.id} type="button" onClick={() => setOpen(c.id)} className="w-full rounded-md border p-3 text-left hover:bg-muted/30">
              <div className="text-xs text-muted-foreground tabular-nums">Added {ago(c.first_seen_at)} · {SOURCE_LABELS[c.source] || c.source}</div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium break-words">{c.name}</span>
                <span className="flex flex-wrap gap-1">
                  <Badge variant="outline">{statusLabel(c)}</Badge>
                  <Badge variant="outline" className="tabular-nums">Score {c.score}</Badge>
                </span>
              </div>
              <div className="text-sm text-muted-foreground flex flex-wrap gap-x-4">
                {c.phone_norm ? <span>{c.phone_display || c.phone_norm}{c.phone_kind === 'landline' ? ' (landline)' : ''}</span> : <span className="italic">no phone</span>}
                {c.email_norm && <span>{c.email_norm}</span>}
                {c.category && <span>{c.category.name}</span>}
                {c.locality && <span>{c.locality.name}</span>}
                {c.current_set && <span>with “{c.current_set.name}”</span>}
                {c.existing_customer_id && <span>customer</span>}
              </div>
              {c.note && <div className="text-xs text-muted-foreground">{c.note}</div>}
            </button>
          ))}
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
        </div>
      )}

      {open && <ContactDetail id={open} grid={grid} onClose={() => setOpen(null)} onChanged={load} />}
      {adding && <AddContact grid={grid} onClose={() => setAdding(false)} onDone={() => { setAdding(false); load() }} />}
    </div>
  )
}

// Mirrors lead_contact_score_trg() in supabase/migrations/20261224_lead_bank.sql,
// which is what actually computes the score. Change both together.
function ScoreExplained() {
  const rows: [string, string][] = [
    ['Mobile number', '+30'],
    ['Landline', '+15'],
    ['Toll-free number', '+10'],
    ['Has an email', '+10'],
    ['Has a website', '+5'],
    ['A business (not a person)', '+10'],
    ['Company registered in the last 90 days', '+15'],
    ['Found hiring right now', '+15'],
    ['Gave us the number themselves / buying-signal post', '+25'],
    ['Past customer (win-back)', '+20'],
    ['Each unanswered call', '−5'],
  ]
  return (
    <>
      <p>How likely a contact is to be worth a call. Campaigns hand out the highest scores first.</p>
      <table className="w-full">
        <tbody>
          {rows.map(([what, pts]) => <tr key={what}><td className="py-0.5 pr-2">{what}</td><td className="py-0.5 text-right tabular-nums font-medium">{pts}</td></tr>)}
        </tbody>
      </table>
      <p>The total is then multiplied by the category&apos;s weight (0–3, default 1; e.g. IT companies 1.5 rank above retail shops) and kept between 0 and 100.</p>
      <p className="text-muted-foreground">Recalculated whenever the contact changes. Change a category&apos;s weight in Fetch leads → Manage areas &amp; categories.</p>
    </>
  )
}

function ContactDetail({ id, grid, onClose, onChanged }: { id: string; grid: ReturnType<typeof useGrid>; onClose: () => void; onChanged: () => void }) {
  const [d, setD] = useState<any>(null)
  const { values: sizeBands } = useCustomOptions('lead_size_band')
  const load = useCallback(async () => {
    const res = await apiFetch(`/api/lead-bank/contacts/${id}`)
    if (res.ok) setD(await res.json())
  }, [id])
  useEffect(() => { load() }, [load])

  const patch = async (body: Record<string, unknown>) => {
    const res = await apiFetch(`/api/lead-bank/contacts/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
    if (res.ok) { toast.success('Saved.'); load(); onChanged() } else toast.error((await res.json().catch(() => ({}))).error || 'Could not save.')
  }
  const erase = async () => {
    if (!confirm('Erase this person\'s data everywhere (bank and Lead Sets)? Only a hashed copy of the number/email is kept, so they are never fetched or called again. This cannot be undone.')) return
    const res = await apiFetch(`/api/lead-bank/contacts/${id}`, { method: 'POST', body: JSON.stringify({ action: 'erase', reason: 'Asked to be removed' }) })
    if (res.ok) { toast.success('Erased.'); onChanged(); onClose() } else toast.error('Could not erase.')
  }

  const c = d?.contact
  return (
    <SimpleModal isOpen onClose={onClose} title={c?.name || 'Contact'} wide>
      {!c ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
        <div className="space-y-4 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div><span className="text-muted-foreground">Phone:</span> {c.phone_display || c.phone_norm || '-'}</div>
            <div><span className="text-muted-foreground">Email:</span> {c.email_norm || '-'}</div>
            <div className="sm:col-span-2"><span className="text-muted-foreground">Address:</span> {[c.address, c.pincode].filter(Boolean).join(', ') || '-'}</div>
            {c.website && <div className="sm:col-span-2"><a href={c.website} target="_blank" rel="noreferrer" className="text-info inline-flex items-center gap-1"><ExternalLink className="h-3 w-3" />{c.website}</a></div>}
            {c.note && <div className="sm:col-span-2 text-muted-foreground">{c.note}</div>}
            <div className="flex flex-wrap items-center gap-1"><span className="text-muted-foreground">Status:</span> {statusLabel(c)} · {c.attempts} unanswered tries · score {c.score} <InfoTip title="Score (0–100)"><ScoreExplained /></InfoTip></div>
            {c.size_est && <div><span className="text-muted-foreground">Size:</span> {SIZE_EST_LABELS[c.size_est]} {c.size_basis ? `(${c.size_basis})` : ''}</div>}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Category">
              <Select value={c.category_id || ALL} onValueChange={(v) => patch({ category_id: v === ALL ? null : v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value={ALL}>None</SelectItem>{grid.categories.map((x) => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field label="Locality">
              <Select value={c.locality_id || ALL} onValueChange={(v) => patch({ locality_id: v === ALL ? null : v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value={ALL}>None</SelectItem>{grid.localities.map((x) => <SelectItem key={x.id} value={x.id}>{x.name}{x.city ? `, ${x.city}` : ''}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field label="Type">
              <Select value={c.party_type} onValueChange={(v) => patch({ party_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="business">Business</SelectItem><SelectItem value="individual">Individual</SelectItem></SelectContent>
              </Select>
            </Field>
            <Field label="Turnover band (as told on the call)">
              <Select value={c.size_band_actual || ALL} onValueChange={(v) => patch({ size_band_actual: v === ALL ? null : v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value={ALL}>Not known</SelectItem>{sizeBands.map((b) => <SelectItem key={b} value={b}>{b}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          </div>

          <div className="space-y-1">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Where we found them</div>
            {d.sources.map((s: any) => (
              <div key={s.id} className="text-xs">
                <span className="tabular-nums text-muted-foreground">{new Date(s.seen_at).toLocaleDateString()}</span> {SOURCE_LABELS[s.source] || s.source}
                {s.url && /^https?:\/\//.test(s.url) && <> · <a href={s.url} target="_blank" rel="noreferrer" className="text-info break-all">{s.url}</a></>}
              </div>
            ))}
          </div>

          {d.touches.length > 0 && (
            <div className="space-y-1">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Calls &amp; messages</div>
              {d.touches.map((t: any) => (
                <div key={t.id} className="text-xs">
                  <span className="tabular-nums text-muted-foreground">{new Date(t.created_at).toLocaleString()}</span> {CHANNEL_LABELS[t.channel as keyof typeof CHANNEL_LABELS]}: {OUTCOME_LABELS[t.outcome as keyof typeof OUTCOME_LABELS]}
                  {t.author?.full_name && <span className="text-muted-foreground"> · {t.author.full_name}</span>}
                  {t.note && <div className="text-muted-foreground">{t.note}</div>}
                </div>
              ))}
            </div>
          )}
          {d.leads.length > 0 && (
            <div className="text-xs text-muted-foreground">In Lead Sets: {d.leads.map((l: any) => `${l.set?.name || 'Set'}${l.is_deleted ? ' (returned)' : ''}`).join(', ')}</div>
          )}

          <div className="flex justify-between gap-2 border-t pt-3">
            <Button size="sm" variant="outline" className="text-destructive" onClick={erase}>Erase on request</Button>
            <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
          </div>
        </div>
      )}
    </SimpleModal>
  )
}

function AddContact({ grid, onClose, onDone }: { grid: ReturnType<typeof useGrid>; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: '', phone: '', email: '', website: '', address: '', note: '', locality_id: ALL, category_id: ALL, party_type: 'business', consented: false })
  const [busy, setBusy] = useState(false)
  const set = (k: string, v: unknown) => setF((p) => ({ ...p, [k]: v }))
  const submit = async () => {
    setBusy(true)
    const res = await apiFetch('/api/lead-bank/contacts', { method: 'POST', body: JSON.stringify({ ...f, locality_id: f.locality_id === ALL ? null : f.locality_id, category_id: f.category_id === ALL ? null : f.category_id }) })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { toast.error(j.error || 'Could not add.'); return }
    if (j.suppressed) toast.warning('That number is on the do-not-contact list; not added.')
    else if (j.already_in_bank) toast.info('Already in the bank (nothing new added).')
    else if (j.invalid) toast.error('That phone number or email is not valid.')
    else toast.success('Added to the bank.')
    onDone()
  }
  return (
    <SimpleModal isOpen onClose={onClose} title="Add a contact by hand" closeOnBackdropClick={false}>
      <div className="space-y-3">
        <Field label="Name *"><Input value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Phone"><Input value={f.phone} onChange={(e) => set('phone', e.target.value)} /></Field>
          <Field label="Email"><Input value={f.email} onChange={(e) => set('email', e.target.value)} /></Field>
        </div>
        <Field label="Website"><Input value={f.website} onChange={(e) => set('website', e.target.value)} /></Field>
        <Field label="Address"><Input value={f.address} onChange={(e) => set('address', e.target.value)} /></Field>
        <Field label="Note for the caller"><Input value={f.note} onChange={(e) => set('note', e.target.value)} placeholder="e.g. met at the IT expo" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Select value={f.locality_id} onValueChange={(v) => set('locality_id', v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value={ALL}>Locality…</SelectItem>{grid.localities.map((x) => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={f.category_id} onValueChange={(v) => set('category_id', v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value={ALL}>Category…</SelectItem>{grid.categories.map((x) => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={f.consented} onCheckedChange={(v) => set('consented', v === true)} /> They gave us this number themselves</label>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={busy} disabled={!f.name.trim() || (!f.phone.trim() && !f.email.trim())}>Add</Button>
        </div>
      </div>
    </SimpleModal>
  )
}
