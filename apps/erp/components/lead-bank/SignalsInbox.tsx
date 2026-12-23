'use client'

// Buying signals: public posts where someone asks to buy a laptop. A link +
// snippet, never a scraped number. Open the post, reply from the business
// account, mark it Replied; if they share a number, "Add to my leads".

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import { useRole } from '@/lib/auth/useRole'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { SimpleModal } from '@/components/SimpleModal'
import { StatusBadge } from '@/components/StatusBadge'
import { Loader2, ExternalLink, Search, Plus, Youtube, Rss } from 'lucide-react'
import { toast } from 'sonner'
import { SIGNAL_PLATFORMS } from '@/lib/lead-bank/constants'
import { ChipPicker, Field, ago } from './ui'

interface Signal {
  id: string; url: string; platform: string; kind: string; title: string | null; snippet: string | null; author_handle: string | null
  keyword: string | null; locality_guess: string | null; posted_at: string | null; found_at: string; intent_score: number | null; reason: string | null
  status: 'new' | 'working' | 'replied' | 'converted' | 'ignored'; contact_id: string | null; expires_at: string | null
  assignee: { id: string; name: string | null } | null
}
const TONE = { new: 'info', working: 'warning', replied: 'purple', converted: 'success', ignored: 'neutral' } as const

export function SignalsInbox() {
  const { isManagerOrAbove } = useRole()
  const [rows, setRows] = useState<Signal[] | null>(null)
  const [status, setStatus] = useState('open')
  const [platform, setPlatform] = useState('all')
  const [staff, setStaff] = useState<{ id: string; full_name: string | null; role: string }[]>([])
  const [toBank, setToBank] = useState<Signal | null>(null)
  const [adding, setAdding] = useState(false)

  // search controls (manager)
  const [platforms, setPlatforms] = useState<string[]>(['reddit', 'quora', 'olx', 'facebook'])
  const [keywords, setKeywords] = useState('')
  const [locality, setLocality] = useState('Delhi NCR')
  const [days, setDays] = useState('30')
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const qs = new URLSearchParams()
    if (status !== 'all') qs.set('status', status)
    if (platform !== 'all') qs.set('platform', platform)
    const res = await apiFetch(`/api/lead-bank/signals?${qs}`)
    if (res.ok) setRows((await res.json()).data)
  }, [status, platform])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (isManagerOrAbove) apiFetch('/api/lead-sets/assignable-users').then((r) => (r.ok ? r.json() : [])).then((d) => setStaff(d || []))
  }, [isManagerOrAbove])

  const search = async (source: 'claude' | 'youtube' | 'feeds') => {
    setBusy(source)
    const kw = keywords.split(/[,\n]/).map((k) => k.trim()).filter(Boolean)
    const res = await apiFetch('/api/lead-bank/signals', { method: 'POST', body: JSON.stringify({ source, platforms, keywords: kw, locality, days: Number(days) }) })
    const j = await res.json().catch(() => ({}))
    setBusy(null)
    if (res.ok) { toast.success(j.message || 'Done.'); load() } else toast.error(j.error || 'Search failed.')
  }

  const patch = async (s: Signal, body: Record<string, unknown>) => {
    const res = await apiFetch(`/api/lead-bank/signals/${s.id}`, { method: 'PATCH', body: JSON.stringify(body) })
    if (res.ok) load(); else toast.error((await res.json().catch(() => ({}))).error || 'Could not update.')
  }

  return (
    <div className="space-y-4">
      {isManagerOrAbove && (
        <div className="rounded-md border p-4 space-y-3">
          <Field label="Where to look (public pages only, found through web search; we never log in)">
            <ChipPicker items={SIGNAL_PLATFORMS.map((p) => ({ id: p.key, label: p.label }))} value={platforms} onChange={setPlatforms} label={(p) => p.label} />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label="Words (blank = your saved list)"><Input value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="refurbished laptop, dell latitude" /></Field>
            <Field label="Area"><Input value={locality} onChange={(e) => setLocality(e.target.value)} /></Field>
            <Field label="Posted within">
              <Select value={days} onValueChange={setDays}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{['7', '14', '30', '60'].map((d) => <SelectItem key={d} value={d}>{d} days</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => search('claude')} loading={busy === 'claude'} disabled={!!busy}><Search className="h-4 w-4 mr-1" />Search with Claude (≈₹5)</Button>
            <Button size="sm" variant="outline" onClick={() => search('youtube')} loading={busy === 'youtube'} disabled={!!busy}><Youtube className="h-4 w-4 mr-1" />YouTube comments (free)</Button>
            <Button size="sm" variant="outline" onClick={() => search('feeds')} loading={busy === 'feeds'} disabled={!!busy}><Rss className="h-4 w-4 mr-1" />Check feeds (free)</Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="open">Open</SelectItem><SelectItem value="all">All</SelectItem>
            {['new', 'working', 'replied', 'converted', 'ignored'].map((s) => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={platform} onValueChange={setPlatform}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Every platform</SelectItem>
            {[...SIGNAL_PLATFORMS.map((p) => ({ key: p.key, label: p.label })), { key: 'youtube', label: 'YouTube' }].map((p) => <SelectItem key={p.key} value={p.key}>{p.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" onClick={() => setAdding(true)}><Plus className="h-4 w-4 mr-1" />Add a post I found</Button>
      </div>

      {!rows ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No signals here.{isManagerOrAbove ? ' Run a search above.' : ' Your manager assigns them to you, or add a post you found.'}</p>
      ) : (
        <div className="space-y-2">
          {rows.map((s) => (
            <div key={s.id} className="rounded-md border p-3 space-y-2">
              <div className="text-xs text-muted-foreground tabular-nums">
                {s.posted_at ? `Posted ${ago(s.posted_at)}` : `Found ${ago(s.found_at)}`} · {SIGNAL_PLATFORMS.find((p) => p.key === s.platform)?.label || s.platform}
                {s.author_handle ? ` · ${s.author_handle}` : ''}{s.locality_guess ? ` · ${s.locality_guess}` : ''}
              </div>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <a href={s.url} target="_blank" rel="noreferrer" className="font-medium hover:underline break-words inline-flex items-start gap-1">{s.title || s.url}<ExternalLink className="h-3 w-3 mt-1 shrink-0" /></a>
                <span className="flex gap-1">
                  {s.intent_score != null && <Badge variant="outline" className="tabular-nums">Intent {s.intent_score}</Badge>}
                  <StatusBadge tone={TONE[s.status]}>{s.status}</StatusBadge>
                </span>
              </div>
              {s.snippet && <p className="text-sm text-muted-foreground">{s.snippet}</p>}
              {s.reason && <p className="text-xs text-muted-foreground">{s.reason}</p>}
              <div className="flex flex-wrap items-center gap-2">
                {isManagerOrAbove && (
                  <Select value={s.assignee?.id || ''} onValueChange={(v) => patch(s, { assignee_id: v })}>
                    <SelectTrigger className="h-8 w-44"><SelectValue placeholder="Assign to…" /></SelectTrigger>
                    <SelectContent>{staff.map((u) => <SelectItem key={u.id} value={u.id}>{u.full_name || u.role}</SelectItem>)}</SelectContent>
                  </Select>
                )}
                {!isManagerOrAbove && s.assignee && <span className="text-xs text-muted-foreground">Assigned to you</span>}
                {s.status !== 'replied' && s.status !== 'converted' && <Button size="sm" variant="outline" onClick={() => patch(s, { status: 'replied' })}>Replied</Button>}
                {s.status !== 'converted' && <Button size="sm" variant="outline" onClick={() => setToBank(s)}>They shared a number</Button>}
                {s.status !== 'ignored' && s.status !== 'converted' && <Button size="sm" variant="ghost" onClick={() => patch(s, { status: 'ignored' })}>Not relevant</Button>}
              </div>
            </div>
          ))}
        </div>
      )}

      {toBank && <ToBankModal signal={toBank} onClose={() => setToBank(null)} onDone={() => { setToBank(null); load() }} />}
      {adding && <AddSignalModal onClose={() => setAdding(false)} onDone={() => { setAdding(false); load() }} />}
    </div>
  )
}

function ToBankModal({ signal, onClose, onDone }: { signal: Signal; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(signal.author_handle || '')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [note, setNote] = useState('')
  const [business, setBusiness] = useState(false)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    const res = await apiFetch(`/api/lead-bank/signals/${signal.id}`, { method: 'POST', body: JSON.stringify({ action: 'to_bank', name, phone, email, note, party_type: business ? 'business' : 'individual' }) })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (res.ok) { toast.success('Added to your "Signal leads" list.'); onDone() } else toast.error(j.error || 'Could not add.')
  }
  return (
    <SimpleModal isOpen onClose={onClose} title="They shared their details" closeOnBackdropClick={false}>
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">Only add details the person gave you themselves (in a reply or DM). They go into your own &quot;Signal leads&quot; list, marked as consented.</p>
        <Field label="Name *"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Phone"><Input value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
          <Field label="Email"><Input value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        </div>
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. needs 3 laptops for office, budget 25k each" /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="radio" checked={!business} onChange={() => setBusiness(false)} /> Individual <input type="radio" className="ml-3" checked={business} onChange={() => setBusiness(true)} /> Business</label>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={busy} disabled={!name.trim() || (!phone.trim() && !email.trim())}>Add to my leads</Button>
        </div>
      </div>
    </SimpleModal>
  )
}

function AddSignalModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    const res = await apiFetch('/api/lead-bank/signals', { method: 'POST', body: JSON.stringify({ source: 'manual', url: url.trim(), title, note }) })
    const j = await res.json().catch(() => ({}))
    setBusy(false)
    if (res.ok) { toast.success('Added.'); onDone() } else toast.error(j.error || 'Could not add.')
  }
  return (
    <SimpleModal isOpen onClose={onClose} title="Add a post you found" closeOnBackdropClick={false}>
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">Seen someone asking for a laptop in a Facebook group, on LinkedIn, Instagram, Telegram or WhatsApp? Paste the link here so it is tracked.</p>
        <Field label="Link *"><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" /></Field>
        <Field label="What they asked"><Input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={busy} disabled={!url.trim()}>Add</Button>
        </div>
      </div>
    </SimpleModal>
  )
}
