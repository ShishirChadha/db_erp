'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Loader2, AlertTriangle } from 'lucide-react'
import { SOURCE_LABELS, type FetchSourceKey } from '@/lib/lead-bank/constants'
import { Stat, ago, inr } from './ui'

interface Overview {
  counts: { total: number; ready_to_call: number; in_set: number; resting: number; converted: number; suppressed: number; no_contact_yet: number; websites_unread: number }
  campaigns: { id: string; name: string; members: number; available: number; drawn_last_7_days: number; days_left: number | null }[]
  suggestions: { osm: { id: string; name: string; last: string | null }[]; gmaps: { id: string; name: string; last: string | null }[]; mca_last_day: string | null; udyam_last_day: string | null }
  conversion: { source: string; touches: number; interested: number; converted: number }[]
  budget: { claude_spent_today: number; claude_cap: number; claude_model: string; apify: { plan: string; usedUsd: number; limitUsd: number } | null }
  keys: { data_gov_sample: boolean; youtube: boolean; anthropic: boolean; apify: boolean }
  calls_today: number
}

export type FetchPreset = { source: FetchSourceKey; locality_ids?: string[]; date_from?: string }

export function BankOverview({ onFetch, refreshKey }: { onFetch: (p: FetchPreset) => void; refreshKey: number }) {
  const [d, setD] = useState<Overview | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const load = useCallback(async () => {
    const res = await apiFetch('/api/lead-bank/overview')
    const json = await res.json().catch(() => ({}))
    if (res.ok) setD(json)
    else setErr(json.error || 'Could not load.')
  }, [])
  useEffect(() => { load() }, [load, refreshKey])

  if (err) return <p className="text-sm text-destructive">{err}</p>
  if (!d) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
  const nextDay = (last: string | null) => (last ? new Date(new Date(last).getTime() + 86400_000).toISOString().slice(0, 10) : new Date(Date.now() - 14 * 86400_000).toISOString().slice(0, 10))

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Ready to call" value={d.counts.ready_to_call.toLocaleString('en-IN')} hint="have a phone, nobody holds them" />
        <Stat label="With a caller" value={d.counts.in_set.toLocaleString('en-IN')} />
        <Stat label="Resting" value={d.counts.resting.toLocaleString('en-IN')} hint="come back by themselves after the rest period" />
        <Stat label="No phone/email yet" value={d.counts.no_contact_yet.toLocaleString('en-IN')} hint="new companies waiting to be looked up" />
        <Stat label="Bought" value={d.counts.converted.toLocaleString('en-IN')} />
        <Stat label="Do not contact" value={d.counts.suppressed.toLocaleString('en-IN')} />
        <Stat label="Calls today" value={d.calls_today.toLocaleString('en-IN')} />
        <Stat label="Claude today" value={`${inr(d.budget.claude_spent_today)} / ${inr(d.budget.claude_cap)}`} hint={d.budget.apify ? `Apify ${d.budget.apify.plan}: $${d.budget.apify.usedUsd.toFixed(2)} of $${d.budget.apify.limitUsd} this month` : 'Apify not connected'} />
      </div>

      {(d.keys.data_gov_sample || !d.keys.youtube) && (
        <div className="flex items-start gap-2 rounded-md bg-amber-50 p-3 text-xs text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <div className="space-y-1">
            {d.keys.data_gov_sample && <div>Government registers run on data.gov.in&apos;s public sample key (10 rows per call, slow). A free key from data.gov.in (Sign up → My Account → API key) set as DATA_GOV_IN_API_KEY makes them about 50× faster.</div>}
            {!d.keys.youtube && <div>YouTube comment search needs a free YOUTUBE_API_KEY (Google Cloud console → YouTube Data API v3 → Credentials → API key; no billing).</div>}
          </div>
        </div>
      )}

      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Campaigns</div>
        {d.campaigns.length === 0 && <p className="text-sm text-muted-foreground">No campaigns yet. Create one in Campaigns so callers can press &quot;Get next batch&quot;.</p>}
        {d.campaigns.map((c) => (
          <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
            <div>
              <div className="font-medium">{c.name}</div>
              <div className="text-xs text-muted-foreground">{c.members} callers · {c.drawn_last_7_days} handed out in 7 days</div>
            </div>
            <div className={`tabular-nums text-right ${c.days_left !== null && c.days_left < 3 ? 'text-destructive font-medium' : ''}`}>
              {c.available.toLocaleString('en-IN')} left{c.days_left !== null ? ` ≈ ${c.days_left} days` : ''}
            </div>
          </div>
        ))}
      </div>

      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">What to fetch next</div>
        <div className="space-y-2">
          {d.suggestions.osm.map((l) => (
            <SuggestRow key={`osm-${l.id}`} text={`OpenStreetMap: ${l.name}`} sub={`last fetched ${ago(l.last)} · free`} onClick={() => onFetch({ source: 'osm', locality_ids: [l.id] })} />
          ))}
          <SuggestRow text="New companies (MCA register)" sub={d.suggestions.mca_last_day ? `fetched up to ${d.suggestions.mca_last_day} · free` : 'never fetched · free'} onClick={() => onFetch({ source: 'mca', date_from: nextDay(d.suggestions.mca_last_day) })} />
          <SuggestRow text="New MSMEs (Udyam register)" sub={d.suggestions.udyam_last_day ? `fetched up to ${d.suggestions.udyam_last_day} · free` : 'never fetched · free'} onClick={() => onFetch({ source: 'udyam', date_from: nextDay(d.suggestions.udyam_last_day) })} />
          <SuggestRow text="Customer win-back" sub="customers whose last purchase was 18-48 months ago · free" onClick={() => onFetch({ source: 'customer' })} />
          {d.counts.websites_unread > 0 && <SuggestRow text={`Read ${d.counts.websites_unread} business websites`} sub="finds phone/email the businesses publish · free" onClick={() => onFetch({ source: 'website' })} />}
          {d.counts.no_contact_yet > 0 && <SuggestRow text={`Look up phones for ${d.counts.no_contact_yet} companies with none`} sub="Claude web search, 5 companies per call" onClick={() => onFetch({ source: 'claude_enrich' })} />}
          {d.suggestions.gmaps.slice(0, 2).map((l) => (
            <SuggestRow key={`gm-${l.id}`} text={`Google Maps: ${l.name}`} sub={`last fetched ${ago(l.last)} · Apify free credit`} onClick={() => onFetch({ source: 'gmaps', locality_ids: [l.id] })} />
          ))}
        </div>
      </div>

      {d.conversion.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Which sources work (last 90 days)</div>
          <div className="rounded-md border overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-muted-foreground">
                <tr><th className="p-2">Source</th><th className="p-2 text-right">Calls/messages</th><th className="p-2 text-right">Interested</th><th className="p-2 text-right">Bought</th></tr>
              </thead>
              <tbody>
                {d.conversion.map((r) => (
                  <tr key={r.source} className="border-t">
                    <td className="p-2">{SOURCE_LABELS[r.source] || r.source}</td>
                    <td className="p-2 text-right tabular-nums">{r.touches}</td>
                    <td className="p-2 text-right tabular-nums">{r.interested}</td>
                    <td className="p-2 text-right tabular-nums">{r.converted}{r.touches ? ` (${Math.round((r.converted / r.touches) * 1000) / 10}%)` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">Raise the weight of categories that convert (Localities &amp; categories) so their numbers are handed out first.</p>
        </div>
      )}
    </div>
  )
}

function SuggestRow({ text, sub, onClick }: { text: string; sub: string; onClick: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
      <div>
        <div className="text-sm font-medium">{text}</div>
        <div className="text-xs text-muted-foreground">{sub}</div>
      </div>
      <Button size="sm" variant="outline" onClick={onClick}>Set up fetch</Button>
    </div>
  )
}
