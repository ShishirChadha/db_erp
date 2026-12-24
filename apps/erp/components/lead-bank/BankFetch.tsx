'use client'

// The Fetch panel: pick a source + selectors, press Fetch. Nothing runs by
// itself -- while a fetch is running and this page is open, the page keeps
// asking the server for the next short step, with a Stop button.

import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { StatusBadge } from '@/components/StatusBadge'
import { Loader2, Play, Square, RotateCw, Info } from 'lucide-react'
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
        {run.invalid > 0 && <span className="text-muted-foreground">{run.invalid} without a usable phone/email/id</span>}
      </div>
      {run.message && <div className="text-xs">{run.message}</div>}
      {run.error && run.error !== run.message && <div className="text-xs text-destructive">{run.error}</div>}
    </div>
  )
}

export function BankFetch({ grid, preset, onChanged }: {
  grid: ReturnType<typeof useGrid>
  preset?: { source: FetchSourceKey; locality_ids?: string[]; date_from?: string } | null
  onChanged?: () => void
}) {
  const [source, setSource] = useState<FetchSourceKey>('osm')
  const [localityIds, setLocalityIds] = useState<string[]>([])
  const [categoryIds, setCategoryIds] = useState<string[]>([])
  const [keyword, setKeyword] = useState('')
  const [perSearch, setPerSearch] = useState('20')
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
  const [showInfo, setShowInfo] = useState(false)
  const [allInfo, setAllInfo] = useState(false)

  useEffect(() => {
    if (!preset) return
    setSource(preset.source)
    if (preset.locality_ids) setLocalityIds(preset.locality_ids)
    if (preset.date_from) { setDateFrom(preset.date_from); setDateTo(today()) }
  }, [preset])

  const loadHistory = useCallback(async () => {
    const res = await apiFetch('/api/lead-bank/fetch')
    if (res.ok) setHistory(await res.json())
  }, [])
  useEffect(() => { loadHistory() }, [loadHistory])

  const spec = FETCH_SOURCES.find((s) => s.key === source)!

  const loop = useCallback(async (run: FetchRun) => {
    stopRef.current = false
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
    loadHistory()
    onChanged?.()
  }, [loadHistory, onChanged])

  const start = async () => {
    const params: Record<string, unknown> = {}
    if (spec.needs === 'localities') { params.locality_ids = localityIds; params.category_ids = categoryIds }
    if (source === 'gmaps') { params.keyword = keyword.trim() || null; params.per_search = Number(perSearch) }
    if (source === 'exhibitors' || source === 'hiring' || source === 'linkedin' || source === 'startups' || source === 'associations') { params.keyword = keyword.trim() || null; params.locality_ids = localityIds; params.category_ids = categoryIds }
    if (spec.needs === 'dates') { params.date_from = dateFrom; params.date_to = dateTo; if (source === 'mca') params.states = states; else params.districts = districts }
    if (spec.needs === 'months') { params.months_from = Number(monthsFrom); params.months_to = Number(monthsTo) }
    if (source === 'website' || source === 'claude_enrich') params.limit = Number(limit)
    const res = await apiFetch('/api/lead-bank/fetch', { method: 'POST', body: JSON.stringify({ source, params }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(json.error || 'Could not start.'); return }
    loop(json)
  }

  const stop = async () => {
    stopRef.current = true
    if (active) {
      const res = await apiFetch(`/api/lead-bank/fetch/${active.id}`, { method: 'POST', body: JSON.stringify({ action: 'stop' }) })
      if (res.ok) setActive(await res.json())
    }
    loadHistory()
  }

  const running = history.filter((h) => h.status === 'running' && h.id !== active?.id)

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
      <div className="rounded-md border p-4 space-y-4">
        <Field label="Source">
          <div className="flex items-center gap-2">
            <Select value={source} onValueChange={(v) => setSource(v as FetchSourceKey)}>
              <SelectTrigger className="w-full sm:w-[380px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                {FETCH_SOURCES.map((s) => <SelectItem key={s.key} value={s.key}>{s.label}{s.claude ? ' · Claude ₹' : ' · free'}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button type="button" size="icon" variant={showInfo ? 'secondary' : 'outline'} className="h-8 w-8 shrink-0" aria-label="What is this source?" title="What is this source?" onClick={() => setShowInfo((v) => !v)}>
              <Info className="h-4 w-4" />
            </Button>
          </div>
          <button type="button" className="text-xs text-primary hover:underline" onClick={() => setAllInfo(true)}>All sources explained</button>
        </Field>
        {showInfo && <SourceInfoCard k={source} />}

        {source === 'gmaps' && <p className="text-xs text-muted-foreground">Uses only Apify&apos;s free monthly credit (refuses to start if the run could be billed, and keeps a reserve for GST lookups). The Apify tool reads Google Maps pages, which Google&apos;s terms don&apos;t allow; these are numbers businesses publish themselves.</p>}
        {(source === 'mca' || source === 'udyam') && <p className="text-xs text-muted-foreground">Government registers: names and addresses of businesses registered on those days. No phone numbers: run &quot;Find phone for companies with none&quot; afterwards (Claude), or they wait in the bank.</p>}
        {spec.claude && <p className="text-xs text-muted-foreground">Costs Claude API money per step (about ₹4-8), stopped at the daily limit in Settings. Reads only public pages from search results; never logs in to LinkedIn or any other site. Phones come from each company&apos;s own website.</p>}

        {(spec.needs === 'localities' || ['hiring', 'startups', 'associations', 'exhibitors', 'linkedin'].includes(source)) && (
          <Field label={spec.claude ? 'Localities (none = all of Delhi NCR, max 5)' : 'Localities (max 10)'}>
            <ChipPicker items={grid.localities.filter((l) => l.active)} value={localityIds} onChange={setLocalityIds} max={spec.claude ? 5 : 10}
              label={(l) => `${l.name}${l.city ? `, ${l.city}` : ''}`} />
          </Field>
        )}
        {(['osm', 'gmaps', 'hiring', 'startups', 'associations', 'linkedin', 'exhibitors'] as string[]).includes(source) && (
          <Field
            label={source === 'osm' || source === 'gmaps' ? 'Categories (none = all)' : 'Categories (optional)'}
            hint={source === 'gmaps' && categoryIds.length === 0 && !keyword.trim() ? 'All categories means one Google Maps search per category: uses more free credit. Pick a few, or type a keyword.' : undefined}
          >
            <div className="flex gap-3 text-xs">
              <button type="button" className="text-primary hover:underline" onClick={() => setCategoryIds(grid.categories.filter((c) => c.active).map((c) => c.id))}>Select all</button>
              <button type="button" className="text-primary hover:underline" onClick={() => setCategoryIds([])}>Clear</button>
            </div>
            <ChipPicker items={grid.categories.filter((c) => c.active)} value={categoryIds} onChange={setCategoryIds} label={(c) => c.name} />
          </Field>
        )}
        {(['gmaps', 'hiring', 'startups', 'associations', 'exhibitors', 'linkedin'] as string[]).includes(source) && (
          <Field label="Keyword (optional)" hint={source === 'exhibitors' ? 'e.g. "IT expo", "education fair", "pharma expo"' : 'Replaces the categories\' own search words.'}>
            <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="e.g. coaching institute" />
          </Field>
        )}
        {source === 'gmaps' && (
          <Field label="Places per search" hint="20 places ≈ $0.09 of free credit per search word.">
            <Input type="number" min={5} max={60} value={perSearch} onChange={(e) => setPerSearch(e.target.value)} className="w-28" />
          </Field>
        )}
        {spec.needs === 'dates' && (
          <>
            <div className="flex flex-wrap gap-3">
              <Field label="Registered from"><Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="w-44" /></Field>
              <Field label="to"><Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="w-44" /></Field>
            </div>
            {source === 'mca' ? (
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
        {spec.needs === 'months' && (
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Last bought between (months ago)"><Input type="number" value={monthsFrom} onChange={(e) => setMonthsFrom(e.target.value)} className="w-24" /></Field>
            <Field label="and"><Input type="number" value={monthsTo} onChange={(e) => setMonthsTo(e.target.value)} className="w-24" /></Field>
          </div>
        )}
        {(source === 'website' || source === 'claude_enrich') && (
          <Field label="How many" hint={source === 'claude_enrich' ? 'Five companies per Claude call.' : 'Business websites to read (free).'}>
            <Input type="number" min={1} max={source === 'website' ? 200 : 40} value={limit} onChange={(e) => setLimit(e.target.value)} className="w-28" />
          </Field>
        )}

        <div className="flex gap-2">
          <Button onClick={start} disabled={looping}><Play className="h-4 w-4 mr-1" />Fetch</Button>
          {looping && <Button variant="outline" onClick={stop}><Square className="h-4 w-4 mr-1" />Stop</Button>}
        </div>
      </div>

      {active && (
        <div className="space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-2">This fetch {looping && <Loader2 className="h-3 w-3 animate-spin" />}</div>
          <FetchCard run={active} />
        </div>
      )}

      {running.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Unfinished fetches</div>
          {running.map((r) => (
            <div key={r.id} className="space-y-1">
              <FetchCard run={r} />
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={looping} onClick={() => loop(r)}><RotateCw className="h-4 w-4 mr-1" />Continue</Button>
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
