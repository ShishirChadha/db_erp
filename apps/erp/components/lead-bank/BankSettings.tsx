'use client'

import { useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import { useRole } from '@/lib/auth/useRole'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Field } from './ui'

export function BankSettings() {
  const { isOwner } = useRole()
  const [c, setC] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [purge, setPurge] = useState<{ months: number; count: number } | null>(null)
  useEffect(() => { apiFetch('/api/lead-bank/settings').then((r) => r.json()).then(setC) }, [])
  if (!c) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
  const set = (k: string, v: unknown) => setC((p: any) => ({ ...p, [k]: v }))
  const setCool = (k: string, v: string) => setC((p: any) => ({ ...p, cooldown_days: { ...p.cooldown_days, [k]: Number(v) } }))
  const ro = !isOwner

  const save = async () => {
    setBusy(true)
    const res = await apiFetch('/api/lead-bank/settings', { method: 'PUT', body: JSON.stringify({
      ...c,
      signal_keywords: Array.isArray(c.signal_keywords) ? c.signal_keywords : String(c.signal_keywords).split('\n'),
      youtube_keywords: Array.isArray(c.youtube_keywords) ? c.youtube_keywords : String(c.youtube_keywords).split('\n'),
      alert_feeds: Array.isArray(c.alert_feeds) ? c.alert_feeds : String(c.alert_feeds).split('\n'),
    }) })
    setBusy(false)
    if (res.ok) { setC(await res.json()); toast.success('Settings saved.') } else toast.error((await res.json().catch(() => ({}))).error || 'Could not save.')
  }
  const lines = (v: unknown) => (Array.isArray(v) ? v.join('\n') : String(v || ''))

  return (
    <div className="space-y-5 max-w-2xl">
      {ro && <p className="text-sm text-muted-foreground">Only the owner can change these settings.</p>}
      <section className="space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Money limits</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Claude per day for lead finding (₹)" hint="Searches stop for the day when this is reached. About ₹4-8 per search."><Input type="number" disabled={ro} value={c.claude_daily_inr_cap} onChange={(e) => set('claude_daily_inr_cap', e.target.value)} /></Field>
          <Field label="Claude model" hint="Sonnet 5.5 costs about half as much as Opus 5.5.">
            <Select value={c.claude_model} onValueChange={(v) => set('claude_model', v)} disabled={ro}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="claude-opus-5-5">Claude Opus 5.5</SelectItem><SelectItem value="claude-sonnet-5-5">Claude Sonnet 5.5</SelectItem></SelectContent>
            </Select>
          </Field>
          <Field label="Apify: max per month ($)" hint="The free plan gives $5. Runs never start on a paid plan."><Input type="number" step="0.5" disabled={ro} value={c.apify_monthly_usd_cap} onChange={(e) => set('apify_monthly_usd_cap', e.target.value)} /></Field>
          <Field label="Apify: keep for GST lookups ($)"><Input type="number" step="0.5" disabled={ro} value={c.apify_reserve_usd} onChange={(e) => set('apify_reserve_usd', e.target.value)} /></Field>
        </div>
      </section>

      <section className="space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Callers</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="New leads per caller per day"><Input type="number" disabled={ro} value={c.employee_daily_draw_cap} onChange={(e) => set('employee_daily_draw_cap', e.target.value)} /></Field>
          <Field label="Cold calls per caller per day (warning)" hint="Too many calls from one SIM gets it reported to TRAI and blocked."><Input type="number" disabled={ro} value={c.employee_daily_call_cap} onChange={(e) => set('employee_daily_call_cap', e.target.value)} /></Field>
          <Field label="Unanswered tries before resting"><Input type="number" disabled={ro} value={c.max_no_answer_attempts} onChange={(e) => set('max_no_answer_attempts', e.target.value)} /></Field>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Field label="No answer: rest days"><Input type="number" disabled={ro} value={c.cooldown_days?.no_answer} onChange={(e) => setCool('no_answer', e.target.value)} /></Field>
          <Field label="After last try"><Input type="number" disabled={ro} value={c.cooldown_days?.no_answer_final} onChange={(e) => setCool('no_answer_final', e.target.value)} /></Field>
          <Field label="Not interested"><Input type="number" disabled={ro} value={c.cooldown_days?.not_interested} onChange={(e) => setCool('not_interested', e.target.value)} /></Field>
          <Field label="Bought elsewhere"><Input type="number" disabled={ro} value={c.cooldown_days?.already_bought} onChange={(e) => setCool('already_bought', e.target.value)} /></Field>
        </div>
      </section>

      <section className="space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Pitch templates</div>
        <p className="text-xs text-muted-foreground">{'{name}'} and {'{staff}'} are filled in. Always say who we are, where we found them, and how to opt out.</p>
        <Field label="WhatsApp"><Textarea rows={4} disabled={ro} value={c.pitch_whatsapp} onChange={(e) => set('pitch_whatsapp', e.target.value)} /></Field>
        <Field label="Email subject"><Input disabled={ro} value={c.pitch_email_subject} onChange={(e) => set('pitch_email_subject', e.target.value)} /></Field>
        <Field label="Email body"><Textarea rows={7} disabled={ro} value={c.pitch_email_body} onChange={(e) => set('pitch_email_body', e.target.value)} /></Field>
      </section>

      <section className="space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Buying signals</div>
        <Field label="Search words (one per line)"><Textarea rows={5} disabled={ro} value={lines(c.signal_keywords)} onChange={(e) => set('signal_keywords', e.target.value)} /></Field>
        <Field label="YouTube search words (one per line)"><Textarea rows={3} disabled={ro} value={lines(c.youtube_keywords)} onChange={(e) => set('youtube_keywords', e.target.value)} /></Field>
        <Field label="Google Alerts RSS links (one per line)" hint="google.com/alerts → create an alert (e.g. “refurbished laptop” Noida) → Deliver to: RSS feed → copy the feed link here."><Textarea rows={3} disabled={ro} value={lines(c.alert_feeds)} onChange={(e) => set('alert_feeds', e.target.value)} /></Field>
        <label className="flex items-center gap-2 text-sm"><Checkbox disabled={ro} checked={!!c.reddit_rss_enabled} onCheckedChange={(v) => set('reddit_rss_enabled', v === true)} /> Also read Reddit search feeds (r/delhi, r/noida, r/gurgaon…). Off by default: Reddit&apos;s terms limit automated use.</label>
      </section>

      {isOwner && <Button onClick={save} loading={busy}>Save settings</Button>}

      {isOwner && (
        <section className="space-y-2 border-t pt-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Clean up</div>
          <p className="text-xs text-muted-foreground">Delete fetched contacts that nobody ever called and that are older than 12 months (past customers are never deleted).</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={async () => {
              const r = await apiFetch('/api/lead-bank/purge', { method: 'POST', body: JSON.stringify({ months: 12, dry_run: true }) })
              if (r.ok) setPurge(await r.json())
            }}>Count them</Button>
            {purge && <span className="text-sm">{purge.count} contacts would be deleted.</span>}
            {purge && purge.count > 0 && (
              <Button size="sm" variant="outline" className="text-destructive" onClick={async () => {
                if (!confirm(`Delete ${purge.count} untouched contacts for good?`)) return
                const r = await apiFetch('/api/lead-bank/purge', { method: 'POST', body: JSON.stringify({ months: 12, dry_run: false }) })
                if (r.ok) { toast.success(`Deleted ${(await r.json()).count}.`); setPurge(null) }
              }}>Delete them</Button>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
