'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import { Loader2, AlertTriangle } from 'lucide-react'
import { SOURCE_LABELS } from '@/lib/lead-bank/constants'
import { Stat, inr } from './ui'

interface Overview {
  counts: { total: number; ready_to_call: number; in_set: number; resting: number; converted: number; suppressed: number; no_contact_yet: number; websites_unread: number }
  campaigns: { id: string; name: string; members: number; available: number; drawn_last_7_days: number; days_left: number | null }[]
  suggestions: { osm: { id: string; name: string; last: string | null }[]; gmaps: { id: string; name: string; last: string | null }[]; mca_last_day: string | null; udyam_last_day: string | null }
  conversion: { source: string; touches: number; interested: number; converted: number }[]
  budget: { claude_spent_today: number; claude_cap: number; claude_model: string; apify: { plan: string; usedUsd: number; limitUsd: number } | null }
  keys: { data_gov_sample: boolean; youtube: boolean; anthropic: boolean; apify: boolean }
  calls_today: number
}

export function BankOverview({ refreshKey }: { refreshKey: number }) {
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

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Ready to call" value={d.counts.ready_to_call.toLocaleString('en-IN')} hint="have a phone, nobody holds them" info={<>
          <p>Contacts with a phone number that no caller has right now and that aren&apos;t resting. These are what campaigns hand out when someone presses &quot;Get next batch&quot;.</p>
          <p>It includes contacts whose rest period is over: they come back here by themselves.</p>
          <p className="text-muted-foreground">Contacts with only an email are not counted here.</p>
        </>} />
        <Stat label="With a caller" value={d.counts.in_set.toLocaleString('en-IN')} info={<>
          <p>Handed out to a caller and sitting in their Lead Set. Only that caller works them, so two people never ring the same number.</p>
          <p>If a caller doesn&apos;t touch a lead within the campaign&apos;s release days (default 7), it goes back to Ready to call the next time anyone draws a batch. &quot;Return unworked to bank&quot; on a Lead Set does the same at once.</p>
        </>} />
        <Stat label="Resting" value={d.counts.resting.toLocaleString('en-IN')} hint="come back by themselves after the rest period" info={<>
          <p>Called recently, so they are held back for a while instead of being rung again tomorrow:</p>
          <ul className="list-disc pl-4 space-y-0.5">
            <li>No answer / switched off: 3 days. After 3 unanswered tries, 30 days.</li>
            <li>Not interested: 120 days.</li>
            <li>Already bought elsewhere: 180 days.</li>
          </ul>
          <p>When the time is up they return to Ready to call without anyone pressing anything. The days can be changed in Settings.</p>
        </>} />
        <Stat label="No phone/email yet" value={d.counts.no_contact_yet.toLocaleString('en-IN')} hint="nobody can call or write yet" info={<>
          <p>In the bank but with no phone and no email, so no caller can use them. Most are new companies from the MCA/Udyam registers (which never list a phone) and older map places.</p>
          <p>Fetch leads → Other sources → &quot;Read business websites&quot; (free) or &quot;Find phone for companies with none&quot; (Claude ₹) fills in a number. Campaigns never hand these out.</p>
          <p className="text-muted-foreground">From 24 Dec 2026, map fetches skip places with no phone, no email and no website.</p>
        </>} />
        <Stat label="Bought" value={d.counts.converted.toLocaleString('en-IN')} info={<>
          <p>A caller pressed &quot;Bought&quot; on the lead. They are never handed out as a cold lead again.</p>
          <p>Once they are a customer in the ERP, Customer win-back brings them back later (by default 18–48 months after their last purchase) for an upgrade, trade-in or accessories.</p>
        </>} />
        <Stat label="Do not contact" value={d.counts.suppressed.toLocaleString('en-IN')} info={<>
          <p>Marked &quot;Do not contact&quot; or &quot;Wrong number&quot;. The number is never fetched, imported or handed out again, from any source.</p>
          <p>Only a scrambled copy (hash) of the number is kept, so it stays blocked even after the person&apos;s details are erased. The list is under Do not contact.</p>
        </>} />
        <Stat label="Calls today" value={d.calls_today.toLocaleString('en-IN')} info={<p>Calls logged by everyone since midnight (an outcome button pressed with &quot;Call&quot; picked). WhatsApp and email are not counted. Each caller also has a daily call limit, set in Settings.</p>} />
        <Stat label="Claude today" value={`${inr(d.budget.claude_spent_today)} / ${inr(d.budget.claude_cap)}`} hint={d.budget.apify ? `Apify ${d.budget.apify.plan}: $${d.budget.apify.usedUsd.toFixed(2)} of $${d.budget.apify.limitUsd} this month` : 'Apify not connected'} info={<>
          <p>What the Claude sources (hiring companies, startups, LinkedIn pages, finding phones…) have cost today, against the daily limit. Once the limit is reached they refuse to run until midnight.</p>
          <p>The Apify line is the free monthly credit used by Google Maps fetches and GST-number lookups.</p>
        </>} />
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
          <p className="text-xs text-muted-foreground">Raise the weight of categories that convert (Fetch leads → Manage areas &amp; categories) so their numbers are handed out first.</p>
        </div>
      )}
    </div>
  )
}
