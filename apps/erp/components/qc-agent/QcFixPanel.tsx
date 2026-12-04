'use client'

import { useState } from 'react'
import { Loader2, Wrench, Cpu, AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api-client'
import type { Card } from '@/lib/qc-agent/troubleshoot'

// "Try to fix" inside an Auto Check run (owner, 2026-12-04): when a hands-on
// test fails (mic, speakers, camera...) or the diagnosis finds a driver /
// setting problem, fix it right there -- the same diagnosis and fix whitelist
// as Troubleshoot. Two views:
//   LaptopFixPanel -- the laptop's own test page (safe fixes only, by itself)
//   ReviewFixPanel -- the ERP review screen (every proposed fix, per button)

export interface FixRunBox { at: string; state: 'running' | 'done'; progress?: string | null; results: { id: string; result: string }[]; reboot_required?: boolean }
const good = (r: string) => /^(ok|installed)/.test(r)
const fixName = (id: string) => id.replace(/^vendor:.*/, 'maker driver').replace(/^(\w+):(.{0,40}).*/, '$1 $2').replace(/_/g, ' ')

function RunStatus({ run }: { run: FixRunBox | null }) {
  if (!run) return null
  if (run.state === 'running') {
    return <div className="rounded-lg border border-info bg-info/10 p-3 text-sm flex items-center gap-2"><Loader2 className="size-4 animate-spin" /> {run.progress || 'Fixing…'} Keep the laptop on and connected.</div>
  }
  if (!run.results.length) return null
  return (
    <div className="rounded-lg border p-3 text-sm">
      <div className="font-semibold mb-1">Last fix</div>
      <ul className="space-y-0.5">{run.results.map((r, i) => <li key={i} className={good(r.result) ? 'text-success' : 'text-destructive'}>{good(r.result) ? '✓' : '✗'} {fixName(r.id)} — {r.result}</li>)}</ul>
      {(run.reboot_required || run.results.some((r) => /restart|reboot/i.test(r.result))) && <div className="mt-1 font-medium">Restart the laptop to finish, then rejoin Auto Check and test again.</div>}
    </div>
  )
}

export interface LaptopFixCard { key: string; label: string; state: string; summary: string; part: string | null; can_fix: boolean }

export function LaptopFixPanel({ code, cards, run, onRetest }: { code: string; cards: LaptopFixCard[]; run: FixRunBox | null; onRetest: (key: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<Record<string, string>>({})
  if (!cards.length && !run) return null
  const tryFix = async (key: string) => {
    setBusy(key)
    try {
      const res = await fetch(`/api/qc-agent/${code}/try-fix`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feature: key }) })
      const json = await res.json().catch(() => ({}))
      setMsg((m) => ({ ...m, [key]: json.error || json.message || '' }))
    } finally {
      setBusy(null)
    }
  }
  const running = run?.state === 'running'
  return (
    <div className="rounded-xl border border-warning bg-card p-4 space-y-3">
      <div className="flex items-center gap-2 font-semibold"><AlertTriangle className="size-5 text-warning" /> Problems found — try to fix them here</div>
      <RunStatus run={run} />
      {cards.map((c) => (
        <div key={c.key} className="rounded-lg border p-3 text-sm space-y-2">
          <div className="font-semibold flex items-center gap-2">{c.state === 'hardware' ? <Cpu className="size-4" /> : <Wrench className="size-4" />} {c.label}</div>
          <div>{c.summary}{c.state === 'hardware' && c.part ? <> <b>Suspect: {c.part}.</b></> : null}</div>
          {msg[c.key] && <div className="text-muted-foreground">{msg[c.key]}</div>}
          <div className="flex flex-wrap gap-2">
            {c.can_fix && (
              <button type="button" disabled={!!busy || running} onClick={() => tryFix(c.key)} className="rounded-lg bg-primary text-primary-foreground px-4 py-2 font-semibold disabled:opacity-50">
                {busy === c.key ? <Loader2 className="inline size-4 animate-spin mr-1" /> : null}Try to fix
              </button>
            )}
            <button type="button" onClick={() => onRetest(c.key)} className="rounded-lg border bg-card px-4 py-2 font-semibold">Test it again</button>
          </div>
        </div>
      ))}
    </div>
  )
}

export function ReviewFixPanel({ sessionId, cards, run, connected, onRefresh }: { sessionId: string; cards: Card[]; run: FixRunBox | null; connected: boolean; onRefresh: () => Promise<void> | void }) {
  const [busy, setBusy] = useState(false)
  if (!cards.length && !run) return null
  const send = async (ids: string[]) => {
    if (!ids.length) return
    setBusy(true)
    try {
      const res = await apiFetch(`/api/qc-agent/sessions/${sessionId}/fix`, { method: 'POST', body: JSON.stringify({ ids }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not start the fix')
      toast.success('Fix sent to the laptop.')
      await onRefresh()
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setBusy(false)
    }
  }
  const running = run?.state === 'running'
  const SAFE = /^(install_drivers|vendor:|enable_device:|reinstall_device:|privacy_allow:|restart_service:|wifi_on$)/
  const allSafe = [...new Set(cards.flatMap((c) => c.fixes.map((f) => f.id)).filter((id) => SAFE.test(id)))]
  return (
    <div className="rounded-md border border-warning bg-card p-4 space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold flex items-center gap-2"><Wrench className="size-4" /> Problems found — fix them here</div>
        {allSafe.length > 0 && (
          <button type="button" disabled={busy || running || !connected} onClick={() => send(allSafe)} className="rounded border px-3 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50">
            Fix all safe ones ({allSafe.length})
          </button>
        )}
      </div>
      {!connected && <div className="text-xs text-warning">The laptop is not connected — rejoin it first.</div>}
      <RunStatus run={run} />
      {cards.map((c) => (
        <div key={c.key} className="rounded border p-3 space-y-1.5">
          <div className="font-medium flex items-center gap-2">{c.state === 'hardware' ? <Cpu className="size-4" /> : <Wrench className="size-4" />} {c.label}{c.state === 'hardware' ? ' — hardware suspected' : c.state === 'software' ? ' — software problem' : ''}</div>
          <div>{c.summary}{c.state === 'hardware' && c.part ? <> <b>Suspect: {c.part}.</b></> : null}</div>
          {c.fixes.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {c.fixes.map((f) => (
                <button key={f.id} type="button" disabled={busy || running || !connected} onClick={() => send([f.id])} className="rounded border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50">{f.label}</button>
              ))}
            </div>
          )}
        </div>
      ))}
      <div className="text-xs text-muted-foreground">After a fix, redo that step on the laptop's test page (or press Check again), then save.</div>
    </div>
  )
}
