'use client'

// Troubleshoot -- diagnose and fix a CUSTOMER's laptop or desktop.
// Same script and code as Auto Check, but nothing is stocked in or QC'd, the
// stress tests are off by default, and nothing on the customer's computer
// changes until the technician presses Fix. Start from a repair job
// (?job=<id>) or standalone and attach the run to a job later.

import { StickRefreshNote, type StickRefreshInfo } from '@/components/qc-agent/StickRefreshNote'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { Loader2, RefreshCw, Wifi, WifiOff, Wrench, CheckCircle2, XCircle, AlertTriangle, HelpCircle, Cpu, Power } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api-client'
import { useRole } from '@/lib/auth/useRole'
import RequirePageAccess from '@/components/RequirePageAccess'
import { Checkbox } from '@/components/ui/checkbox'
import { CopyLine, LenovoPanel, WindowsUpdatePanel, type LenovoBox, type WindowsUpdateBox } from '@/components/qc-agent/UpdatePanels'
import { macCommand, publicOrigin, windowsCommand } from '@/lib/qc-agent/origin'
import { FEATURES, featuresFromText, type FeatureKey } from '@/lib/qc-agent/troubleshoot-features'
import type { Card } from '@/lib/qc-agent/troubleshoot'
import { AskBox, SuggestInput, type AskContext } from '@/components/qc-agent/AskBox'
import { INTENT_BY_ID, parseRequest } from '@/lib/qc-agent/intents'

interface Job { id: string; job_number: string; problem_description?: string | null; customer_device_description?: string | null; customer_device_serial?: string | null; customers?: { customer_name?: string | null; phone?: string | null } | null }
interface TView {
  id: string; code: string; command: string; status: string; expired: boolean
  options?: { stick_refresh?: StickRefreshInfo; restart?: { at: string; back_at?: string | null } }
  platform?: 'windows' | 'mac' | null
  script_connected: boolean; reported_at: string | null
  background: { stage: string | null; stage_progress: number | null }
  windows_update?: WindowsUpdateBox | null
  lenovo?: LenovoBox | null
  rechecked_at?: string | null
  recheck_for_at?: string | null
  troubleshoot: {
    repair_job_id: string | null; complaints: string[]; cards: Card[]; saved_to_job_at: string | null
    fix_run: { at: string; state: 'running' | 'done'; progress?: string | null; results: { id: string; result: string }[]; reboot_required?: boolean } | null
  } & AskContext | null
}
interface OpenRun { id: string; code: string; created_at: string; manufacturer: string | null; model: string | null; serial: string | null; repair_job_id: string | null; source?: string | null }

const STATE_UI: Record<Card['state'], { text: string; tone: string; icon: React.ReactNode }> = {
  ok: { text: 'Working', tone: 'border-success/40 bg-success/5 text-success', icon: <CheckCircle2 className="size-4" /> },
  software: { text: 'Software problem', tone: 'border-warning bg-warning/10 text-warning', icon: <Wrench className="size-4" /> },
  hardware: { text: 'Hardware suspected', tone: 'border-destructive/50 bg-destructive/5 text-destructive', icon: <XCircle className="size-4" /> },
  needs_test: { text: 'Needs a test', tone: 'border-primary/40 bg-primary/5 text-primary', icon: <AlertTriangle className="size-4" /> },
  unknown: { text: 'Could not check', tone: 'text-muted-foreground', icon: <HelpCircle className="size-4" /> },
  pending: { text: 'Waiting', tone: 'text-muted-foreground', icon: <Loader2 className="size-4 animate-spin" /> },
}
// Long or disruptive fixes are never part of "Fix all".
const NOT_IN_FIX_ALL = new Set(['network_reset', 'install_windows_updates', 'macos_updates'])

function TroubleshootPage() {
  const router = useRouter()
  const params = useSearchParams()
  const sessionId = params.get('s')
  const jobId = params.get('job')
  const { canEditPage } = useRole()
  const canEditJobs = canEditPage('repair_jobs')

  const [job, setJob] = useState<Job | null>(null)
  const [complaints, setComplaints] = useState<Set<FeatureKey>>(new Set())
  const [stress, setStress] = useState(false)
  const [starting, setStarting] = useState(false)
  const [open, setOpen] = useState<OpenRun[]>([])
  // Typed requests made before the run exists: sent to it right after Start.
  const [pending, setPending] = useState<{ text: string; intent_ids?: string[] }[]>([])
  const [allowScript, setAllowScript] = useState(false)
  const takeRequest = (ids: string[], text: string) => {
    const label = text || ids.map((i) => INTENT_BY_ID[i]?.text).filter(Boolean).join(' + ')
    const run = ids.map((i) => INTENT_BY_ID[i]?.run).find(Boolean)
    if (run === 'auto_check' || run === 'check_only') {
      if (confirm('Auto Check (QC / check without stock entry) is its own run. Open New Entry → Auto Check?')) router.push('/dashboard/entry/auto-check')
      return
    }
    const feats = ids.map((i) => INTENT_BY_ID[i]?.feature).filter(Boolean) as FeatureKey[]
    if (feats.length) setComplaints((s) => new Set([...s, ...feats]))
    // Installs (and unknown words) go to the run once it starts.
    if (!ids.length || ids.some((i) => INTENT_BY_ID[i]?.install)) setPending((p) => [...p, ids.length ? { text: label, intent_ids: ids } : { text: label }])
  }
  const discardRun = async (o: OpenRun) => {
    if (!confirm(`Discard ${o.code}? The computer's troubleshoot run stops. Nothing already fixed is undone.`)) return
    const res = await apiFetch(`/api/qc-agent/sessions/${o.id}`, { method: 'DELETE' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(json.error || 'Could not discard'); return }
    setOpen((list) => list.filter((x) => x.id !== o.id))
    toast.success(`${o.code} discarded.`)
  }
  const [view, setView] = useState<TView | null>(null)
  const [loadErr, setLoadErr] = useState('')

  // ---------- start screen ----------
  useEffect(() => {
    if (sessionId || !jobId) return
    apiFetch(`/api/repair-jobs/${jobId}`).then((r) => (r.ok ? r.json() : null)).then((j) => {
      const data = j?.data ?? j
      if (!data?.id) return
      setJob(data)
      setComplaints(new Set(featuresFromText(data.problem_description)))
    }).catch(() => {})
  }, [sessionId, jobId])
  useEffect(() => {
    if (sessionId) return
    apiFetch('/api/qc-agent/sessions?mode=troubleshoot').then((r) => (r.ok ? r.json() : [])).then((d) => setOpen(Array.isArray(d) ? d : [])).catch(() => {})
  }, [sessionId])

  const start = async () => {
    setStarting(true)
    try {
      const res = await apiFetch('/api/qc-agent/sessions', { method: 'POST', body: JSON.stringify({ mode: 'troubleshoot', complaints: Array.from(complaints), stress, repair_job_id: job?.id || undefined }) })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error || 'Could not start')
      for (const p of pending) {
        await apiFetch(`/api/qc-agent/sessions/${body.id}/ask`, { method: 'POST', body: JSON.stringify({ ...p, allow_script: allowScript }) }).catch(() => null)
      }
      router.replace(`/dashboard/troubleshoot?s=${body.id}`)
    } catch (e: any) { toast.error(e.message) } finally { setStarting(false) }
  }

  // ---------- run view ----------
  const load = useCallback(async () => {
    if (!sessionId) return
    const res = await apiFetch(`/api/qc-agent/sessions/${sessionId}`).catch(() => null)
    if (!res) return
    if (!res.ok) { setLoadErr((await res.json().catch(() => ({}))).error || 'Could not load this run'); return }
    setLoadErr('')
    setView(await res.json())
  }, [sessionId])
  useEffect(() => {
    if (!sessionId) { setView(null); return }
    load()
    const t = setInterval(() => { if (document.visibilityState !== 'hidden') load() }, 3000)
    return () => clearInterval(t)
  }, [sessionId, load])

  if (!sessionId) {
    return (
      <Shell>
        <div className="rounded-md border bg-card p-4 space-y-4">
          {job ? (
            <div className="text-sm rounded border bg-muted/40 p-3">
              <div className="font-semibold">Repair job {job.job_number}{job.customers?.customer_name ? ` · ${job.customers.customer_name}` : ''}</div>
              {job.customer_device_description && <div className="text-muted-foreground">{job.customer_device_description}{job.customer_device_serial ? ` · S/N ${job.customer_device_serial}` : ''}</div>}
              {job.problem_description && <div className="mt-1">Problem: {job.problem_description}</div>}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">For a customer&apos;s laptop or desktop. You can attach this to a repair job afterwards, or start it from the job itself (Repair Jobs → Troubleshoot).</p>
          )}
          <div className="space-y-2">
            <div className="text-sm font-medium">Type what you want <span className="font-normal text-muted-foreground">(suggestions are free; your own words go to the solution bank, then Claude)</span></div>
            <SuggestInput
              onPick={(ids, text) => takeRequest(ids, text)}
              onSubmit={(text) => { const p = parseRequest(text); takeRequest(p.ids, text) }}
            />
            {pending.length > 0 && (
              <div className="rounded border bg-muted/40 p-2 text-sm space-y-1">
                <div className="text-xs text-muted-foreground">Sent to the computer when you press Start:</div>
                {pending.map((p, i) => (
                  <div key={i} className="flex items-center justify-between gap-2">
                    <span>“{p.text}”{!p.intent_ids && <span className="text-xs text-muted-foreground"> (solution bank / Claude)</span>}</span>
                    <button type="button" onClick={() => setPending((l) => l.filter((_, k) => k !== i))} className="text-xs text-destructive hover:underline">Remove</button>
                  </div>
                ))}
                {pending.some((p) => !p.intent_ids) && (
                  <label className="flex items-start gap-2 text-xs pt-1">
                    <Checkbox checked={allowScript} onCheckedChange={(v) => setAllowScript(!!v)} className="mt-0.5" />
                    <span>Claude may also write a PowerShell fix (it runs only after someone approves it)</span>
                  </label>
                )}
              </div>
            )}
          </div>
          <div>
            <div className="text-sm font-medium mb-2">What&apos;s the complaint? <span className="font-normal text-muted-foreground">(pick none to check everything)</span></div>
            <div className="flex flex-wrap gap-2">
              {FEATURES.map((f) => {
                const on = complaints.has(f.key)
                return (
                  <button key={f.key} type="button" onClick={() => setComplaints((s) => { const n = new Set(s); if (on) n.delete(f.key); else n.add(f.key); return n })}
                    className={`rounded-full border px-3 py-1 text-sm ${on ? 'bg-primary text-primary-foreground border-primary' : 'bg-card hover:bg-muted'}`}>
                    {f.label}
                  </button>
                )
              })}
            </div>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={stress} onCheckedChange={(v) => setStress(!!v)} className="mt-0.5" />
            <span>Also run the RAM, heat and disk tests <span className="text-muted-foreground">(about 10 minutes; for crashes, freezing or overheating complaints. Writes 2 GB to the customer&apos;s disk and deletes it.)</span></span>
          </label>
          <button type="button" onClick={start} disabled={starting} className="bg-primary text-primary-foreground px-5 py-2 rounded font-medium disabled:opacity-50">
            {starting && <Loader2 className="inline size-4 animate-spin mr-1" />}Start troubleshooting
          </button>
          <p className="text-xs text-muted-foreground">It only reads the computer. Nothing is changed on it until you press Fix; BIOS updates only when you tick them.</p>
        </div>
        {open.length > 0 && (
          <div className="rounded-md border bg-card p-4 text-sm space-y-2">
            <div className="font-medium">Open troubleshoot runs</div>
            {open.map((o) => (
              <div key={o.id} className="flex items-center gap-2">
                <Link href={`/dashboard/troubleshoot?s=${o.id}`} className="flex-1 flex justify-between rounded border px-3 py-2 hover:bg-muted">
                  <span><span className="font-mono font-bold mr-2">{o.code}</span>{[o.manufacturer, o.model].filter(Boolean).join(' ') || 'Waiting for the computer'}{o.serial ? ` · ${o.serial}` : ''}{o.source === 'usb' && <span className="ml-1 text-xs text-info">(from pen drive — fixes by itself)</span>}</span>
                  <span className="text-muted-foreground">{new Date(o.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                </Link>
                <button type="button" onClick={() => discardRun(o)} className="text-xs text-destructive hover:underline shrink-0">Discard</button>
              </div>
            ))}
          </div>
        )}
      </Shell>
    )
  }

  if (loadErr) return <Shell><div className="rounded-md border border-destructive bg-destructive/5 p-4 text-sm">{loadErr}</div></Shell>
  if (!view) return <Shell><Loader2 className="size-5 animate-spin" /></Shell>
  if (!view.troubleshoot) return <Shell><div className="text-sm">This run is an Auto Check, not a troubleshoot run. <Link className="underline" href={`/dashboard/entry/auto-check?s=${view.id}`}>Open it in Auto Check</Link>.</div></Shell>
  return <Shell><RunView view={view} onRefresh={load} canEditJobs={canEditJobs} /></Shell>
}

function RunView({ view, onRefresh, canEditJobs }: { view: TView; onRefresh: () => Promise<void>; canEditJobs: boolean }) {
  const t = view.troubleshoot!
  const origin = typeof window !== 'undefined' ? window.location.origin : null
  const [busy, setBusy] = useState<string | null>(null)
  const fixRunning = t.fix_run?.state === 'running'
  const ended = view.status === 'completed' || view.expired

  const allFixes = useMemo(() => {
    const ids = new Map<string, string>()
    for (const c of t.cards) if (c.state === 'software' || c.state === 'hardware') for (const f of c.fixes) if (!NOT_IN_FIX_ALL.has(f.id)) ids.set(f.id, f.label)
    return Array.from(ids.entries()).map(([id, label]) => ({ id, label }))
  }, [t.cards])

  const runFix = async (ids: string[], what: string) => {
    if (!ids.length) return
    if (!confirm(`This changes the customer's computer:\n\n• ${what}\n\nGo ahead?`)) return
    setBusy('fix')
    try {
      const res = await apiFetch(`/api/qc-agent/sessions/${view.id}/fix`, { method: 'POST', body: JSON.stringify({ ids }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not send the fix')
      toast.success('Sent to the computer.')
      await onRefresh()
    } catch (e: any) { toast.error(e.message) } finally { setBusy(null) }
  }
  const recheck = async (key: string) => {
    setBusy(`recheck:${key}`)
    try {
      const res = await apiFetch(`/api/qc-agent/sessions/${view.id}/recheck`, { method: 'POST', body: JSON.stringify({ key }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not ask the computer')
      toast.success(key === 'windows_updates' ? 'Searching Windows Update again (1-2 minutes)…' : 'Checking again…')
    } catch (e: any) { toast.error(e.message) } finally { setBusy(null) }
  }

  // Restart from the ERP (Windows): the computer rejoins this run after sign-in
  // and checks again by itself (sessions/[id]/restart, live route).
  const rs = view.options?.restart
  const restarting = !!rs && !rs.back_at && Date.now() - new Date(rs.at).getTime() < 30 * 60_000
  const restart = async () => {
    if (!confirm("Restart the customer's computer now?\n\nAnything unsaved on it is lost. After someone signs in, it reconnects to this run and checks again by itself.")) return
    setBusy('restart')
    try {
      const res = await apiFetch(`/api/qc-agent/sessions/${view.id}/restart`, { method: 'POST' })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not ask the computer')
      toast.success('Restarting in 15 seconds. It reconnects after sign-in.')
      await onRefresh()
    } catch (e: any) { toast.error(e.message) } finally { setBusy(null) }
  }

  const counts = t.cards.reduce((m, c) => ({ ...m, [c.state]: (m[c.state] || 0) + 1 }), {} as Record<string, number>)
  return (
    <div className="space-y-4">
      <StickRefreshNote info={view.options?.stick_refresh} />
      {/* code + connection */}
      <div className="rounded-md border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div><div className="text-xs text-muted-foreground uppercase">Code</div><div className="text-3xl font-mono font-bold tracking-[0.3em]">{view.code}</div></div>
          <span className="flex items-center gap-1 text-sm text-muted-foreground">
            {view.script_connected ? <><Wifi className="size-4 text-success" /> Computer connected</> : <><WifiOff className="size-4 text-warning" /> {view.reported_at ? 'Computer not connected' : 'Waiting for the computer'}</>}
          </span>
          <button type="button" onClick={() => recheck('troubleshoot')} disabled={!view.script_connected || !!busy || ended} className="ml-auto inline-flex items-center gap-1 rounded border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50">
            <RefreshCw className={`size-4 ${busy === 'recheck:troubleshoot' ? 'animate-spin' : ''}`} /> Check again
          </button>
          {view.platform === 'windows' && (
            <button type="button" onClick={restart} disabled={!view.script_connected || !!busy || ended || fixRunning || restarting} className="inline-flex items-center gap-1 rounded border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50">
              <Power className={`size-4 ${busy === 'restart' ? 'animate-pulse' : ''}`} /> Restart
            </button>
          )}
        </div>
        {restarting && !ended && (
          <p className="flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin" /> Restarting. After someone signs in on the computer it reconnects here and checks again by itself.</p>
        )}
        {!view.script_connected && !ended && !restarting && (
          <div className="grid gap-2 sm:grid-cols-2 text-sm">
            <div><div className="font-medium mb-1">Windows: Admin PowerShell (Win + X), then</div><CopyLine text={windowsCommand(origin)} /></div>
            <div><div className="font-medium mb-1">Mac: Terminal, then</div><CopyLine text={macCommand(publicOrigin(origin))} /></div>
            <p className="sm:col-span-2 text-xs text-muted-foreground">Then type the code {view.code}. Running it again later reconnects.</p>
          </div>
        )}
        {ended && <p className="text-sm text-muted-foreground">This run has ended{view.status === 'completed' ? ' (saved to the repair job)' : ' (code expired)'}.</p>}
      </div>

      <AskBox sessionId={view.id} ctx={t} connected={view.script_connected} ended={ended} onRefresh={onRefresh} />

      {(view as any).options?.auto_fix && (
        <p className="text-xs text-muted-foreground">Started from a shop pen drive: the safe fixes run by themselves once the scans finish. Network reset and Windows updates still need you to press Fix.</p>
      )}
      {/* fixes in progress */}
      {t.fix_run && (
        <div className={`rounded-md border p-3 text-sm ${fixRunning ? 'border-primary/40 bg-primary/5' : ''}`}>
          {fixRunning ? <div className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" /> {t.fix_run.progress || 'Fixing on the computer…'}</div> : <div className="font-medium">Last fixes</div>}
          {t.fix_run.results.length > 0 && <ul className="list-disc pl-5 mt-1">{t.fix_run.results.map((r, i) => <li key={i} className={/^(ok|installed)/.test(r.result) ? 'text-success' : 'text-destructive'}>{r.id.replace(/^(\w+):(.{0,40}).*/, '$1 $2').replace(/_/g, ' ')}: {r.result}</li>)}</ul>}
          {t.fix_run.state === 'done' && t.fix_run.reboot_required && <div className="mt-1 font-medium">Restart needed: press Restart above. It reconnects and checks again by itself.</div>}
        </div>
      )}

      {/* summary + fix all */}
      {view.reported_at && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {(['hardware', 'software', 'needs_test', 'ok'] as const).map((s) => counts[s] ? <span key={s} className={`rounded-full border px-2.5 py-0.5 ${STATE_UI[s].tone}`}>{counts[s]} {STATE_UI[s].text.toLowerCase()}</span> : null)}
          {allFixes.length > 0 && (
            <button type="button" disabled={!view.script_connected || fixRunning || !!busy || ended} onClick={() => runFix(allFixes.map((f) => f.id), allFixes.map((f) => f.label).join('\n• '))}
              className="ml-auto inline-flex items-center gap-1 rounded bg-primary text-primary-foreground px-3 py-1.5 font-medium disabled:opacity-50">
              <Wrench className="size-4" /> Fix all software problems ({allFixes.length})
            </button>
          )}
        </div>
      )}

      {/* cards */}
      <div className="grid gap-3 md:grid-cols-2">
        {t.cards.map((c) => {
          const ui = STATE_UI[c.state]
          return (
            <div key={c.key} className={`rounded-md border p-3 text-sm ${c.state === 'ok' ? 'bg-card' : ''} ${ui.tone.split(' ').filter((x) => x.startsWith('border') || x.startsWith('bg')).join(' ')}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold text-foreground">{c.label}</div>
                <span className={`inline-flex items-center gap-1 text-xs font-medium ${ui.tone.split(' ').filter((x) => x.startsWith('text')).join(' ')}`}>{ui.icon}{ui.text}</span>
              </div>
              <div className="mt-1 text-foreground">{c.summary}</div>
              {c.state === 'hardware' && c.part && <div className="mt-1 flex items-center gap-1 font-medium text-destructive"><Cpu className="size-4" /> Suspect: {c.part}</div>}
              {c.evidence.filter(Boolean).length > 0 && <ul className="mt-1 list-disc pl-5 text-xs text-muted-foreground">{c.evidence.filter(Boolean).map((e, i) => <li key={i}>{e}</li>)}</ul>}
              {c.state === 'needs_test' && <div className="mt-1 text-xs">Do the {c.label.toLowerCase()} step on the test page that opened on the computer.</div>}
              {c.fixes.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {c.fixes.map((f) => (
                    <button key={f.id} type="button" disabled={!view.script_connected || fixRunning || !!busy || ended} onClick={() => runFix([f.id], f.label)}
                      className="rounded border bg-card px-2 py-1 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50">
                      <Wrench className="inline size-3 mr-1" />{f.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {view.windows_update && (
        <div className="space-y-2">
          <WindowsUpdatePanel wu={view.windows_update} />
          <button type="button" onClick={() => recheck('windows_updates')} disabled={!view.script_connected || !!busy || ended} className="text-xs underline text-muted-foreground disabled:opacity-50">Search Windows Update again</button>
        </div>
      )}
      {view.lenovo && <LenovoPanel lenovo={view.lenovo} sessionId={view.id} connected={view.script_connected && !ended} onRefresh={onRefresh} />}

      <JobBox view={view} onRefresh={onRefresh} canEditJobs={canEditJobs} />
    </div>
  )
}

// Attach to a repair job (standalone runs) and save the result onto it.
function JobBox({ view, onRefresh, canEditJobs }: { view: TView; onRefresh: () => Promise<void>; canEditJobs: boolean }) {
  const t = view.troubleshoot!
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Job[]>([])
  const [job, setJob] = useState<Job | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!t.repair_job_id) { setJob(null); return }
    apiFetch(`/api/repair-jobs/${t.repair_job_id}`).then((r) => (r.ok ? r.json() : null)).then((j) => setJob(j?.data ?? j)).catch(() => {})
  }, [t.repair_job_id])
  useEffect(() => {
    if (t.repair_job_id || q.trim().length < 2) { setHits([]); return }
    const h = setTimeout(() => {
      apiFetch(`/api/repair-jobs?search=${encodeURIComponent(q.trim())}&page=1&limit=8`).then((r) => (r.ok ? r.json() : null)).then((d) => setHits(d?.data || [])).catch(() => {})
    }, 300)
    return () => clearTimeout(h)
  }, [q, t.repair_job_id])
  if (!canEditJobs) return null

  const attach = async (id: string) => {
    setBusy(true)
    try {
      const res = await apiFetch(`/api/qc-agent/sessions/${view.id}/attach`, { method: 'POST', body: JSON.stringify({ repair_job_id: id }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not attach')
      toast.success(`Attached to ${json.job_number}`)
      await onRefresh()
    } catch (e: any) { toast.error(e.message) } finally { setBusy(false) }
  }
  const save = async (finish: boolean) => {
    if (finish && !confirm('Save the result to the repair job and end this run? The script on the computer will stop.')) return
    setBusy(true)
    try {
      const res = await apiFetch(`/api/qc-agent/sessions/${view.id}/save-to-job`, { method: 'POST', body: JSON.stringify({ finish }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not save')
      toast.success(`Saved to ${json.job_number}`)
      await onRefresh()
    } catch (e: any) { toast.error(e.message) } finally { setBusy(false) }
  }

  return (
    <div className="rounded-md border bg-card p-4 text-sm space-y-2">
      <div className="font-semibold">Repair job</div>
      {t.repair_job_id ? (
        <>
          <div>{job ? <>Job <Link className="underline" href="/dashboard/repair-jobs">{job.job_number}</Link>{job.customers?.customer_name ? ` · ${job.customers.customer_name}` : ''}</> : 'Linked to a repair job.'}</div>
          {t.saved_to_job_at && <div className="text-success">Saved to the job {new Date(t.saved_to_job_at).toLocaleString()}.</div>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || !view.reported_at} onClick={() => save(false)} className="rounded border px-3 py-1.5 hover:bg-muted disabled:opacity-50">Save result to the job</button>
            <button type="button" disabled={busy || !view.reported_at || view.status === 'completed'} onClick={() => save(true)} className="rounded bg-primary text-primary-foreground px-3 py-1.5 font-medium disabled:opacity-50">Save and finish</button>
          </div>
          <p className="text-xs text-muted-foreground">Adds a dated summary to the job&apos;s solution notes (what&apos;s wrong, what was fixed, which part is suspected). Nothing staff wrote is replaced.</p>
        </>
      ) : (
        <>
          <p className="text-muted-foreground">Not linked to a repair job yet. Search by job number, customer or phone:</p>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search repair jobs…" className="w-full h-8 rounded-md border px-2 bg-background" />
          {hits.map((h) => (
            <button key={h.id} type="button" disabled={busy} onClick={() => attach(h.id)} className="block w-full text-left rounded border px-3 py-1.5 hover:bg-muted">
              <span className="font-medium">{h.job_number}</span>{h.customers?.customer_name ? ` · ${h.customers.customer_name}` : ''}{h.problem_description ? ` — ${h.problem_description.slice(0, 60)}` : ''}
            </button>
          ))}
        </>
      )}
    </div>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="max-w-5xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Troubleshoot</h1>
        <Link href="/dashboard/troubleshoot" className="text-sm text-primary underline">+ New troubleshoot</Link>
      </div>
      {children}
    </div>
  )
}

export default function TroubleshootPageGuarded() {
  return (
    <RequirePageAccess pageKey={['repair_jobs', 'new_entry']}>
      <TroubleshootPage />
    </RequirePageAccess>
  )
}
