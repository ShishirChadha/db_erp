'use client'

import { Loader2, CheckCircle2, Wrench, Cpu, HelpCircle, ClipboardCheck } from 'lucide-react'
import type { Card } from '@/lib/qc-agent/troubleshoot'
import { isAutoSafeFix } from '@/lib/qc-agent/troubleshoot-features'

// The troubleshoot result on the customer's / laptop's own screen (/qc-test).
// A pen-drive run fixes the safe things by itself; this shows what it found,
// what it fixed, what is hardware, and what still needs the technician.

export interface TroubleshootBox {
  cards: Card[]
  auto_fix: boolean
  auto_fix_at: string | null
  auto_fix_ids: string[]
  fix_run: { at: string; state: 'running' | 'done'; progress?: string | null; results: { id: string; result: string }[]; reboot_required?: boolean } | null
  fix_history: { at: string; results: { id: string; result: string }[] }[]
}

const fixName = (id: string) => id.replace(/^vendor:.*/, 'maker driver').replace(/^(\w+):(.{0,40}).*/, '$1 $2').replace(/_/g, ' ')
const good = (r: string) => /^(ok|installed)/.test(r)

const UI: Record<Card['state'], { icon: React.ReactNode; text: string; tone: string }> = {
  ok: { icon: <CheckCircle2 className="size-5" />, text: 'Working', tone: 'border-success bg-success/10' },
  software: { icon: <Wrench className="size-5" />, text: 'Software problem', tone: 'border-warning bg-warning/10' },
  hardware: { icon: <Cpu className="size-5" />, text: 'Hardware suspected', tone: 'border-destructive bg-destructive/10' },
  needs_test: { icon: <ClipboardCheck className="size-5" />, text: 'Needs a test below', tone: 'border-info bg-info/10' },
  unknown: { icon: <HelpCircle className="size-5" />, text: "Couldn't check", tone: 'border-muted' },
  pending: { icon: <Loader2 className="size-5 animate-spin" />, text: 'Still checking…', tone: 'border-muted' },
}

export function TroubleshootResult({ t, scansDone }: { t: TroubleshootBox; scansDone: boolean }) {
  const run = t.fix_run
  const running = run?.state === 'running'
  const earlier = t.fix_history.flatMap((h) => h.results).filter((r) => good(r.result))
  return (
    <div className="rounded-xl border bg-card p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-bold">Troubleshoot result</h2>
        {!scansDone && <span className="text-sm text-muted-foreground flex items-center gap-1"><Loader2 className="size-4 animate-spin" /> Checking drivers and updates…</span>}
      </div>

      {t.auto_fix && scansDone && !t.auto_fix_at && <div className="text-sm text-muted-foreground">Deciding what to fix…</div>}
      {running && (
        <div className="rounded-lg border border-info bg-info/10 p-3 text-sm flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" /> <b>Fixing by itself:</b> {run?.progress || 'working…'} Keep this laptop on and connected.
        </div>
      )}
      {run && run.state === 'done' && run.results.length > 0 && (
        <div className="rounded-lg border p-3 text-sm">
          <div className="font-semibold mb-1">What it did</div>
          <ul className="space-y-0.5">
            {run.results.map((r, i) => <li key={i} className={good(r.result) ? 'text-success' : 'text-destructive'}>{good(r.result) ? '✓' : '✗'} {fixName(r.id)} — {r.result}</li>)}
          </ul>
          {(run.reboot_required || run.results.some((r) => /restart|reboot/i.test(r.result))) && (
            <div className="mt-2 font-semibold">
              Restart the laptop now. Then open Terminal (Admin), type the same line again and choose the same option — it checks again by itself.
            </div>
          )}
        </div>
      )}
      {t.auto_fix && t.auto_fix_at && !run && t.auto_fix_ids.length === 0 && (
        <div className="text-sm text-muted-foreground">Nothing it can safely fix by itself was found.</div>
      )}
      {earlier.length > 0 && <div className="text-xs text-muted-foreground">Fixed earlier: {earlier.map((r) => fixName(r.id)).join(', ')}.</div>}

      <div className="space-y-2">
        {t.cards.map((c) => {
          const ui = UI[c.state]
          const leftForTech = c.fixes.filter((f) => !t.auto_fix || !isAutoSafeFix(f.id))
          return (
            <div key={c.key} className={`rounded-lg border p-3 ${ui.tone}`}>
              <div className="flex items-center gap-2 font-semibold">{ui.icon} {c.label}: {ui.text}</div>
              <div className="text-sm mt-1">{c.summary}</div>
              {c.state === 'hardware' && c.part && <div className="text-sm mt-1 font-medium">Suspect: {c.part}</div>}
              {c.state === 'software' && leftForTech.length > 0 && (
                <div className="text-sm mt-1 text-muted-foreground">Needs the technician&apos;s OK in the ERP: {leftForTech.map((f) => f.label).join('; ')}</div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
