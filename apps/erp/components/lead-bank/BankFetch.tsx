'use client'

// The Fetch panel: pick a source + selectors, press Fetch. Nothing runs by
// itself -- while a fetch is running and this page is open, the page keeps
// asking the server for the next short step, with a Stop button.

import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import { StatusBadge } from '@/components/StatusBadge'
import { Loader2, Play, Square, RotateCw, Info, CheckCircle2, XCircle, PauseCircle, MapPin } from 'lucide-react'
import { SimpleModal } from '@/components/SimpleModal'
import { SOURCE_INFO } from '@/lib/lead-bank/source-info'
import { toast } from 'sonner'
import { FETCH_SOURCES, NCR_UDYAM_DISTRICTS, SOURCE_LABELS, type FetchSourceKey } from '@/lib/lead-bank/constants'
import { ChipPicker, Field, inr, ago, type useGrid } from './ui'

export interface FetchRun {
  id: string; source: string; params: any; status: 'running' | 'done' | 'stopped' | 'failed'
  found: number; new_count: number; already_in_bank: number; suppressed: number; existing_customer: number; invalid: number
  cost_inr: number; message: string | null; error: string | null; started_at: string; finished_at: string | null; started_by_name?: string | null
}

const STATUS_TONE = { running: 'info', done: 'success', stopped: 'neutral', failed: 'danger' } as const
const SOURCE_NAME = (k: string) => FETCH_SOURCES.find((s) => s.key === k)?.label || SOURCE_LABELS[k] || k.replace(/^signals_/, 'Signals: ')

const today = () => new Date().toISOString().slice(0, 10)
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10)

export function FetchCard({ run }: { run: FetchRun }) {
  return (
    <div className="rounded-md border p-3 space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">{SOURCE_NAME(run.source)}</div>
        <StatusBadge tone={STATUS_TONE[run.status]}>{run.status}</StatusBadge>
      </div>
      <div className="text-xs text-muted-foreground tabular-nums">
        {new Date(run.started_at).toLocaleString()}{run.started_by_name ? ` · ${run.started_by_name}` : ''}{run.cost_inr > 0 ? ` · Claude ${inr(Number(run.cost_inr))}` : ''}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
        <span><b>{run.new_count}</b> new</span>
        <span>{run.already_in_bank} already in bank</span>
        {run.existing_customer > 0 && <span>{run.existing_customer} existing customers</span>}
        {run.suppressed > 0 && <span>{run.suppressed} on do-not-contact</span>}
        {run.invalid > 0 && <span className="text-muted-foreground">{run.invalid} skipped (no usable phone, email or website)</span>}
      </div>
      {run.message && <div className="text-xs">{run.message}</div>}
      {run.error && run.error !== run.message && <div className="text-xs text-destructive">{run.error}</div>}
    </div>
  )
}

/** Sources that search an area. One Fetch can run several of them, one after another. */
const AREA_SOURCES = ['osm', 'gmaps', 'hiring', 'startups', 'associations', 'linkedin'] as const satisfies readonly FetchSourceKey[]
/** Sources that don't work by area: registers by date, win-back, filling in contacts already in the bank. */
const OTHER_SOURCES = ['mca', 'udyam', 'customer', 'website', 'claude_enrich', 'exhibitors'] as const satisfies readonly FetchSourceKey[]
type AreaSource = (typeof AREA_SOURCES)[number]
type OtherSource = (typeof OTHER_SOURCES)[number]
const isArea = (k: string): k is AreaSource => (AREA_SOURCES as readonly string[]).includes(k)

/** compass/crawler-google-places: about $0.0045 a place plus a small start fee (same numbers as apify-maps.ts). */
const GMAPS_USD_PER_PLACE = 0.0045
const GMAPS_USD_PER_RUN = 0.01

interface Job { source: FetchSourceKey; params: Record<string, unknown> }
/** Read in click handlers only. */
const clockNow = () => Date.now()

export function BankFetch({ grid, preset, onChanged, onManageGrid }: {
  grid: ReturnType<typeof useGrid>
  preset?: { source: FetchSourceKey; locality_ids?: string[]; date_from?: string } | null
  onChanged?: () => void
  /** Opens Areas & categories (add an area, change its radius, category weights). */
  onManageGrid?: () => void
}) {
  // --- By area ---
  const [localityIds, setLocalityIds] = useState<string[]>([])
  const [areaSources, setAreaSources] = useState<AreaSource[]>(['osm'])
  const [perSearch, setPerSearch] = useState('20')
  const [gmapsCats, setGmapsCats] = useState<string[]>([])
  const [gmapsLimitOpen, setGmapsLimitOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState<string | null>(null)
  // --- Other sources ---
  const [other, setOther] = useState<OtherSource>('mca')
  const [keyword, setKeyword] = useState('')
  const [dateFrom, setDateFrom] = useState(daysAgo(7))
  const [dateTo, setDateTo] = useState(today())
  const [states, setStates] = useState<string[]>(['delhi', 'uttar pradesh'])
  const [districts, setDistricts] = useState<string[]>(['GAUTAM BUDDHA NAGAR'])
  const [monthsFrom, setMonthsFrom] = useState('18')
  const [monthsTo, setMonthsTo] = useState('48')
  const [limit, setLimit] = useState('40')

  const [active, setActive] = useState<FetchRun | null>(null)
  const [history, setHistory] = useState<FetchRun[]>([])
  const stopRef = useRef(false)
  const [looping, setLooping] = useState(false)
  const [starting, setStarting] = useState(false)
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [step, setStep] = useState<{ n: number; of: number } | null>(null)
  const resultRef = useRef<HTMLDivElement>(null)
  const [allInfo, setAllInfo] = useState(false)
  const [apifyLeft, setApifyLeft] = useState<number | null>(null)

  useEffect(() => {
    if (!preset) return
    if (isArea(preset.source)) setAreaSources([preset.source])
    else setOther(preset.source as OtherSource)
    if (preset.locality_ids) setLocalityIds(preset.locality_ids)
    if (preset.date_from) { setDateFrom(preset.date_from); setDateTo(today()) }
  }, [preset])

  const loadHistory = useCallback(async () => {
    const res = await apiFetch('/api/lead-bank/fetch')
    if (res.ok) setHistory(await res.json())
  }, [])
  useEffect(() => { loadHistory() }, [loadHistory])

  // Free Apify credit left this month, for the Google Maps estimate (read only when it's ticked).
  const wantsGmaps = areaSources.includes('gmaps')
  useEffect(() => {
    if (!wantsGmaps || apifyLeft !== null) return
    Promise.all([apiFetch('/api/lead-bank/overview').then((r) => (r.ok ? r.json() : null)), apiFetch('/api/lead-bank/settings').then((r) => (r.ok ? r.json() : null))])
      .then(([ov, cfg]) => {
        const a = ov?.budget?.apify
        if (!a || !cfg) return
        setApifyLeft(Math.max(0, Math.min(Number(cfg.apify_monthly_usd_cap), a.limitUsd || 5) - Number(cfg.apify_reserve_usd) - a.usedUsd))
      })
      .catch(() => {})
  }, [wantsGmaps, apifyLeft])

  const activeCats = grid.categories.filter((c) => c.active)
  const gmapsSearches = gmapsCats.length || activeCats.length
  const gmapsUsd = localityIds.length * (GMAPS_USD_PER_RUN + gmapsSearches * (Number(perSearch) || 20) * GMAPS_USD_PER_PLACE)
  const claudeTicked = areaSources.filter((s) => FETCH_SOURCES.find((x) => x.key === s)?.claude)
  const maxAreas = claudeTicked.length ? 5 : 10

  /** Drives one fetch to its end (the server does short steps; this page asks for the next one). */
  const loop = useCallback(async (run: FetchRun): Promise<FetchRun> => {
    setLooping(true)
    let current = run
    setActive(current)
    while (current.status === 'running' && !stopRef.current) {
      const res = await apiFetch(`/api/lead-bank/fetch/${current.id}`, { method: 'POST', body: JSON.stringify({ action: 'continue' }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(json.error || 'Step failed.'); break }
      current = json
      setActive(current)
      // Apify runs take a while on their side: wait a little between checks.
      if (current.status === 'running' && /still running on Apify/.test(current.message || '')) await new Promise((r) => setTimeout(r, 8000))
    }
    setLooping(false)
    return current
  }, [])

  /** Runs the jobs one after another; stops at the first one that fails or pauses. */
  const runJobs = async (jobs: Job[]) => {
    stopRef.current = false
    setStartedAt(clockNow())
    let added = 0
    let finished = 0
    for (let i = 0; i < jobs.length && !stopRef.current; i++) {
      const job = jobs[i]
      setStep(jobs.length > 1 ? { n: i + 1, of: jobs.length } : null)
      setStarting(true)
      setActive(null)
      const res = await apiFetch('/api/lead-bank/fetch', { method: 'POST', body: JSON.stringify(job) }).catch(() => null)
      const json = res ? await res.json().catch(() => ({})) : {}
      setStarting(false)
      if (!res?.ok) { toast.error(`${SOURCE_NAME(job.source)}: ${json.error || 'could not start.'}`); break }
      if (i === 0) setTimeout(() => resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50)
      const end = await loop(json)
      if (end.status === 'done') {
        added += end.new_count
        finished += 1
        if (jobs.length > 1) toast.success(`${SOURCE_NAME(job.source)}: ${end.new_count} new, ${end.already_in_bank} already in bank.`)
        continue
      }
      if (end.status === 'failed') toast.error(`${SOURCE_NAME(job.source)} failed: ${end.error || end.message || 'unknown error'}`)
      else if (end.status === 'running' && !stopRef.current) toast.message(`${SOURCE_NAME(job.source)} paused. Press Continue under "Unfinished fetches" to carry on.`)
      break
    }
    if (finished === jobs.length) toast.success(jobs.length > 1 ? `All ${jobs.length} sources finished: ${added} new contacts in the bank.` : `Fetch finished: ${added} new contacts in the bank.`)
    setStep(null)
    setApifyLeft(null)
    loadHistory()
    onChanged?.()
  }

  const startArea = () => {
    if (localityIds.length === 0) { toast.error('Pick at least one area.'); return }
    if (areaSources.length === 0) { toast.error('Tick at least one source.'); return }
    if (localityIds.length > maxAreas) { toast.error(`Claude sources take at most 5 areas per fetch. Untick some areas.`); return }
    // Every category is fetched: campaigns do the narrowing later.
    const jobs: Job[] = AREA_SOURCES.filter((s) => areaSources.includes(s)).map((s) => ({
      source: s,
      params: s === 'gmaps'
        ? { locality_ids: localityIds, category_ids: gmapsCats, keyword: null, per_search: Number(perSearch) }
        : { locality_ids: localityIds, category_ids: [], keyword: null },
    }))
    runJobs(jobs)
  }

  const startOther = () => {
    const spec = FETCH_SOURCES.find((s) => s.key === other)!
    const params: Record<string, unknown> = {}
    if (spec.needs === 'dates') { params.date_from = dateFrom; params.date_to = dateTo; if (other === 'mca') params.states = states; else params.districts = districts }
    if (spec.needs === 'months') { params.months_from = Number(monthsFrom); params.months_to = Number(monthsTo) }
    if (other === 'website' || other === 'claude_enrich') params.limit = Number(limit)
    if (other === 'exhibitors') { params.keyword = keyword.trim() || null; params.locality_ids = []; params.category_ids = [] }
    runJobs([{ source: other, params }])
  }

  const stop = async () => {
    stopRef.current = true
    if (active) {
      const res = await apiFetch(`/api/lead-bank/fetch/${active.id}`, { method: 'POST', body: JSON.stringify({ action: 'stop' }) })
      if (res.ok) setActive(await res.json())
    }
    loadHistory()
  }

  const busy = looping || starting || step !== null
  const running = history.filter((h) => h.status === 'running' && h.id !== active?.id)
  const otherSpec = FETCH_SOURCES.find((s) => s.key === other)!

  return (
    <div className="space-y-4 max-w-3xl">
      {allInfo && (
        <SimpleModal isOpen onClose={() => setAllInfo(false)} title="Where leads come from" wide>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">Nothing here logs in to Google, LinkedIn, Facebook or any other site with a DigitalBluez account. The only accounts used are Apify (Google Maps), the Claude API (the ₹ sources) and a free data.gov.in key (government registers).</p>
            {FETCH_SOURCES.map((s) => (
              <div key={s.key} className="space-y-1">
                <div className="text-sm font-semibold">{s.label} <span className="font-normal text-muted-foreground">· {s.claude ? 'Claude ₹' : 'free'}</span></div>
                <SourceInfoCard k={s.key} />
              </div>
            ))}
          </div>
        </SimpleModal>
      )}

      {/* ---------- Fetch by area ---------- */}
      <div className="rounded-md border p-4 space-y-4">
        <div>
          <div className="font-medium">Fetch an area</div>
          <p className="text-xs text-muted-foreground">Everything found is kept with all its details: phone, email, website, address, pincode, category and size. Campaigns pick from it later by category, size, source and the rest.</p>
        </div>
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-medium">{`1. Areas (max ${maxAreas})`}</div>
            {onManageGrid && <Button type="button" size="sm" variant="outline" onClick={onManageGrid}><MapPin className="h-4 w-4 mr-1" />Manage areas &amp; categories</Button>}
          </div>
          <ChipPicker items={grid.localities.filter((l) => l.active)} value={localityIds} onChange={setLocalityIds} max={maxAreas}
            label={(l) => `${l.name}${l.city ? `, ${l.city}` : ''}`} />
          <div className="text-xs text-muted-foreground">Area not listed? Add it, set its radius or pincodes, or change category weights under Manage areas &amp; categories.</div>
        </div>

        <Field label="2. Sources (tick one or more; they run one after another)">
          <div className="space-y-1.5">
            {AREA_SOURCES.map((k) => {
              const s = FETCH_SOURCES.find((x) => x.key === k)!
              return (
                <div key={k} className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <label className="flex flex-1 items-center gap-2 text-sm">
                      <Checkbox checked={areaSources.includes(k)} onCheckedChange={(v) => setAreaSources((p) => (v === true ? [...p, k] : p.filter((x) => x !== k)))} />
                      <span>{s.label}</span>
                      <span className="text-xs text-muted-foreground">{s.claude ? 'Claude ₹' : k === 'gmaps' ? 'free credit' : 'free'}</span>
                    </label>
                    <Button type="button" size="icon" variant={infoOpen === k ? 'secondary' : 'ghost'} className="h-7 w-7 shrink-0" aria-label={`What is ${s.label}?`} title="What is this source?" onClick={() => setInfoOpen((v) => (v === k ? null : k))}>
                      <Info className="h-4 w-4" />
                    </Button>
                  </div>
                  {infoOpen === k && <SourceInfoCard k={k} />}
                </div>
              )
            })}
            <button type="button" className="text-xs text-primary hover:underline" onClick={() => setAllInfo(true)}>All sources explained</button>
          </div>
        </Field>

        {wantsGmaps && (
          <div className="rounded-md border border-dashed p-3 space-y-3">
            <div className="text-sm font-medium">Google Maps</div>
            <Field label="Places per search" hint="One search per category; each search brings back up to this many places.">
              <Input type="number" min={5} max={60} value={perSearch} onChange={(e) => setPerSearch(e.target.value)} className="w-28" />
            </Field>
            <div className="text-sm tabular-nums">
              {localityIds.length === 0 ? 'Pick an area to see the cost.' : <>
                {gmapsSearches} searches × {Number(perSearch) || 20} places × {localityIds.length} area{localityIds.length > 1 ? 's' : ''} ≈ <b>${gmapsUsd.toFixed(2)}</b> of free Apify credit
                {apifyLeft !== null && <> · <span className={gmapsUsd > apifyLeft ? 'text-destructive font-medium' : ''}>${apifyLeft.toFixed(2)} left this month</span></>}
              </>}
            </div>
            {apifyLeft !== null && localityIds.length > 0 && gmapsUsd > apifyLeft && (
              <p className="text-xs text-destructive">That is more than the free credit left, so Google Maps will refuse to start. Lower &quot;places per search&quot;, pick fewer areas, or search fewer categories below.</p>
            )}
            <div>
              <button type="button" className="text-xs text-primary hover:underline" onClick={() => setGmapsLimitOpen((v) => !v)}>
                {gmapsLimitOpen ? 'Hide' : 'Save credit: search only some categories'}{gmapsCats.length ? ` (${gmapsCats.length} picked)` : ''}
              </button>
              {gmapsLimitOpen && (
                <div className="mt-2 space-y-1.5">
                  <p className="text-xs text-muted-foreground">None picked = every category. This only changes what Google Maps searches for; OpenStreetMap still brings everything.</p>
                  <ChipPicker items={activeCats} value={gmapsCats} onChange={setGmapsCats} label={(c) => c.name} />
                </div>
              )}
            </div>
            <p className="text-xs text-muted-foreground">Uses only Apify&apos;s free monthly credit; it refuses to start a run that could be billed, and keeps a reserve for GST lookups.</p>
          </div>
        )}
        {claudeTicked.length > 0 && (
          <p className="text-xs text-muted-foreground">The Claude sources cost about ₹4–8 per area each, and stop at the daily limit in Settings. They read only public pages from search results and never log in anywhere; phones come from each company&apos;s own website.</p>
        )}

        <FetchButtons busy={busy} label={starting && !active ? 'Starting…' : busy ? 'Fetching…' : 'Fetch'} onStart={startArea} onStop={stop} />
      </div>

      <div ref={resultRef}>
        {(starting || active) && <FetchProgress run={starting ? null : active} looping={looping} startedAt={startedAt} step={step} />}
      </div>

      {/* ---------- Other sources ---------- */}
      <div className="rounded-md border p-4 space-y-4">
        <div>
          <div className="font-medium">Other sources</div>
          <p className="text-xs text-muted-foreground">These don&apos;t search an area: government registers by date, your past customers, and filling in phones for contacts already in the bank.</p>
        </div>
        <Field label="Source">
          <div className="flex items-center gap-2">
            <Select value={other} onValueChange={(v) => setOther(v as OtherSource)}>
              <SelectTrigger className="w-full sm:w-[380px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                {OTHER_SOURCES.map((k) => { const s = FETCH_SOURCES.find((x) => x.key === k)!; return <SelectItem key={k} value={k}>{s.label}{s.claude ? ' · Claude ₹' : ' · free'}</SelectItem> })}
              </SelectContent>
            </Select>
            <Button type="button" size="icon" variant={infoOpen === other ? 'secondary' : 'outline'} className="h-8 w-8 shrink-0" aria-label="What is this source?" title="What is this source?" onClick={() => setInfoOpen((v) => (v === other ? null : other))}>
              <Info className="h-4 w-4" />
            </Button>
          </div>
        </Field>
        {infoOpen === other && <SourceInfoCard k={other} />}

        {other === 'exhibitors' && (
          <Field label="Kind of expo" hint='e.g. "IT expo", "education fair", "pharma expo"'>
            <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="e.g. IT expo" />
          </Field>
        )}
        {otherSpec.needs === 'dates' && (
          <>
            <div className="flex flex-wrap gap-3">
              <Field label="Registered from"><Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="w-44" /></Field>
              <Field label="to"><Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="w-44" /></Field>
            </div>
            {other === 'mca' ? (
              <Field label="States">
                <ChipPicker items={['delhi', 'uttar pradesh', 'haryana'].map((s) => ({ id: s }))} value={states} onChange={setStates} label={(s) => s.id.replace(/\b\w/g, (c) => c.toUpperCase())} />
              </Field>
            ) : (
              <Field label="Districts">
                <ChipPicker items={NCR_UDYAM_DISTRICTS.map((d) => ({ id: d }))} value={districts} onChange={setDistricts} label={(d) => d.id.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())} />
              </Field>
            )}
          </>
        )}
        {otherSpec.needs === 'months' && (
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Last bought between (months ago)"><Input type="number" value={monthsFrom} onChange={(e) => setMonthsFrom(e.target.value)} className="w-24" /></Field>
            <Field label="and"><Input type="number" value={monthsTo} onChange={(e) => setMonthsTo(e.target.value)} className="w-24" /></Field>
          </div>
        )}
        {(other === 'website' || other === 'claude_enrich') && (
          <Field label="How many" hint={other === 'claude_enrich' ? 'Five companies per Claude call.' : 'Business websites to read (free).'}>
            <Input type="number" min={1} max={other === 'website' ? 200 : 40} value={limit} onChange={(e) => setLimit(e.target.value)} className="w-28" />
          </Field>
        )}
        <FetchButtons busy={busy} label={starting && !active ? 'Starting…' : busy ? 'Fetching…' : 'Fetch'} onStart={startOther} onStop={stop} />
      </div>

      {running.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Unfinished fetches</div>
          {running.map((r) => (
            <div key={r.id} className="space-y-1">
              <FetchCard run={r} />
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={async () => { stopRef.current = false; setStartedAt(null); const end = await loop(r); if (end.status === 'done') toast.success(`Fetch finished: ${end.new_count} new.`); loadHistory(); onChanged?.() }}><RotateCw className="h-4 w-4 mr-1" />Continue</Button>
                <Button size="sm" variant="ghost" onClick={async () => { await apiFetch(`/api/lead-bank/fetch/${r.id}`, { method: 'POST', body: JSON.stringify({ action: 'stop' }) }); loadHistory() }}>Stop</Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">History</div>
        {history.filter((h) => h.status !== 'running').slice(0, 20).map((h) => <FetchCard key={h.id} run={h} />)}
        {history.length === 0 && <p className="text-sm text-muted-foreground">Nothing fetched yet.</p>}
        <p className="text-xs text-muted-foreground">Last fetch {ago(history[0]?.started_at)}.</p>
      </div>
    </div>
  )
}

function FetchButtons({ busy, label, onStart, onStop }: { busy: boolean; label: string; onStart: () => void; onStop: () => void }) {
  return (
    <div className="flex gap-2">
      <Button onClick={onStart} disabled={busy}>
        {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Play className="h-4 w-4 mr-1" />}
        {label}
      </Button>
      {busy && <Button variant="outline" onClick={onStop}><Square className="h-4 w-4 mr-1" />Stop</Button>}
    </div>
  )
}

function SourceInfoCard({ k }: { k: FetchSourceKey }) {
  const i = SOURCE_INFO[k]
  const rows: [string, string][] = [['Data comes from', i.from], ['Account used', i.account], ['Cost', i.cost], ['You get', i.gives], ['Best for', i.bestFor]]
  return (
    <div className="rounded-md border bg-muted/30 p-3 space-y-2 text-sm">
      <p>{i.what}</p>
      <dl className="space-y-1.5">
        {rows.map(([label, text]) => (
          <div key={label} className="sm:flex sm:gap-3">
            <dt className="text-xs font-medium text-muted-foreground sm:w-32 sm:shrink-0 sm:pt-0.5">{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {i.note && <p className="text-xs text-muted-foreground">{i.note}</p>}
    </div>
  )
}

/** The big "is it working?" box under the Fetch button. */
function FetchProgress({ run, looping, startedAt, step }: { run: FetchRun | null; looping: boolean; startedAt: number | null; step?: { n: number; of: number } | null }) {
  const [now, setNow] = useState(() => Date.now())
  const live = !run || (run.status === 'running' && looping)
  useEffect(() => {
    if (!live) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [live])
  const from = run?.started_at ? Date.parse(run.started_at) : startedAt
  const secs = from ? Math.max(0, Math.round(((live ? now : Date.parse(run?.finished_at || '') || now) - from) / 1000)) : 0
  const elapsed = secs >= 60 ? `${Math.floor(secs / 60)} min ${secs % 60} s` : `${secs} s`
  const status = run?.status || 'running'
  const tone = {
    running: 'border-blue-300 bg-blue-50 text-blue-950 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-100',
    done: 'border-green-300 bg-green-50 text-green-950 dark:border-green-800 dark:bg-green-950/40 dark:text-green-100',
    failed: 'border-red-300 bg-red-50 text-red-950 dark:border-red-800 dark:bg-red-950/40 dark:text-red-100',
    stopped: 'border-muted bg-muted/40',
  }[status]
  const title = !run ? 'Starting the fetch…'
    : status === 'done' ? 'Fetch finished'
    : status === 'failed' ? 'Fetch failed'
    : status === 'stopped' ? 'Fetch stopped'
    : looping ? 'Fetching… keep this page open' : 'Fetch paused'
  const apifyWait = run?.status === 'running' && /Apify/.test(run.message || '')
  return (
    <div className={`rounded-md border p-3 space-y-1.5 ${tone}`} role="status" aria-live="polite">
      <div className="flex items-center gap-2 font-medium">
        {status === 'done' ? <CheckCircle2 className="h-4 w-4" /> : status === 'failed' ? <XCircle className="h-4 w-4" /> : status === 'stopped' || !looping && run ? <PauseCircle className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin" />}
        <span>{step ? `Source ${step.n} of ${step.of}${run ? `: ${SOURCE_NAME(run.source)}` : ''} · ` : run ? `${SOURCE_NAME(run.source)} · ` : ''}{title}</span>
        {from && <span className="ml-auto text-xs font-normal tabular-nums opacity-75">{elapsed}</span>}
      </div>
      {run && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
          <span><b>{run.new_count}</b> new</span>
          <span>{run.already_in_bank} already in bank</span>
          {run.existing_customer > 0 && <span>{run.existing_customer} existing customers</span>}
          {run.suppressed > 0 && <span>{run.suppressed} on do-not-contact</span>}
        </div>
      )}
      {run?.status === 'failed' && <div className="text-sm">{run.error || run.message}</div>}
      {run && run.status !== 'failed' && run.message && <div className="text-xs opacity-80">Now: {run.message}</div>}
      {apifyWait && <div className="text-xs opacity-80">Google Maps runs on Apify&apos;s servers and usually takes 1–3 minutes. You can leave; it carries on there, and &quot;Continue&quot; under Unfinished fetches collects the results later.</div>}
      {run?.status === 'done' && run.new_count > 0 && <div className="text-xs opacity-80">The new contacts are in Contacts, and campaigns can hand them out now.</div>}
    </div>
  )
}
