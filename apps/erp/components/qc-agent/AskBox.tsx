'use client'

// The typed request box on a troubleshoot run (2026-12-15): suggests matching
// sentences while you type -- picking one costs nothing -- or sends your own
// words to the solution bank, then Claude. Each request shows its answer: saved
// solutions, Claude's diagnosis / steps / fixes, a PowerShell fix waiting for
// approval, and "Did it fix it?" (which is what fills the solution bank).
// Server side: app/api/qc-agent/sessions/[id]/ask*, lib/qc-agent/assistant.ts.

import { useMemo, useState } from 'react'
import { Loader2, Send, Sparkles, BookOpen, Wrench, ShieldAlert, ThumbsUp, ThumbsDown, Trash2, Cpu } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api-client'
import { Checkbox } from '@/components/ui/checkbox'
import { suggest } from '@/lib/qc-agent/intents'
import type { AskRow, BankHit } from '@/lib/qc-agent/assistant'

export interface AskContext {
  asks: AskRow[]
  can_approve_scripts: boolean
  is_owner: boolean
  ai_left_today: number
}

/** Text box + suggestion list. Shared by the run view and the start screen. */
export function SuggestInput({ onPick, onSubmit, disabled, busy, placeholder }: {
  onPick: (ids: string[], text: string) => void
  onSubmit: (text: string) => void
  disabled?: boolean
  busy?: boolean
  placeholder?: string
}) {
  const [text, setText] = useState('')
  const [focus, setFocus] = useState(false)
  const list = useMemo(() => suggest(text), [text])
  const send = () => { const t = text.trim(); if (!t) return; onSubmit(t); setText('') }
  return (
    <div className="relative">
      <div className="flex gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocus(true)}
          onBlur={() => setTimeout(() => setFocus(false), 150)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); send() } }}
          disabled={disabled}
          placeholder={placeholder || 'e.g. camera not working · install chrome and excel only · laptop very slow after update'}
          className="flex-1 h-9 rounded border bg-card px-3 text-sm disabled:opacity-50"
        />
        <button type="button" onClick={send} disabled={disabled || busy || !text.trim()} className="inline-flex items-center gap-1 rounded bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} Send
        </button>
      </div>
      {focus && list.length > 0 && (
        <div className="absolute z-20 mt-1 w-full rounded-md border bg-popover shadow-md">
          <div className="px-3 pt-2 text-xs text-muted-foreground">Pick one (free), or press Send for your own words</div>
          {list.map((s) => (
            <button key={s.ids.join('+')} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onPick(s.ids, text.trim()); setText(''); setFocus(false) }}
              className="block w-full px-3 py-2 text-left text-sm hover:bg-muted">
              {s.text}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

async function sha256Hex(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function AskBox({ sessionId, ctx, connected, ended, onRefresh }: {
  sessionId: string
  ctx: AskContext
  connected: boolean
  ended: boolean
  onRefresh: () => Promise<void>
}) {
  const [allowScript, setAllowScript] = useState(false)
  const [busy, setBusy] = useState(false)
  const send = async (payload: { text: string; intent_ids?: string[] }) => {
    setBusy(true)
    try {
      const res = await apiFetch(`/api/qc-agent/sessions/${sessionId}/ask`, { method: 'POST', body: JSON.stringify({ ...payload, allow_script: allowScript }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not send')
      for (const m of json.messages || []) toast.success(m)
      await onRefresh()
    } catch (e: any) { toast.error(e.message) } finally { setBusy(false) }
  }
  const asks = [...ctx.asks].reverse()
  return (
    <div className="rounded-md border bg-card p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="font-medium">What do you want to do on this computer?</div>
        <div className="text-xs text-muted-foreground">Claude answers left today: {ctx.ai_left_today}</div>
      </div>
      <SuggestInput disabled={ended} busy={busy} onPick={(ids, text) => send({ text, intent_ids: ids })} onSubmit={(text) => send({ text })} />
      <label className="flex items-start gap-2 text-sm">
        <Checkbox checked={allowScript} onCheckedChange={(v) => setAllowScript(!!v)} className="mt-0.5" />
        <span>If Claude is asked, it may also write a PowerShell fix <span className="text-muted-foreground">(nothing runs until {ctx.can_approve_scripts ? 'you read and approve' : 'the owner or a repair-jobs editor reads and approves'} it)</span></span>
      </label>
      {!connected && !ended && <p className="text-xs text-muted-foreground">The computer is not connected right now: installs wait until it reconnects; new words are looked up once its scans finish.</p>}
      {asks.length > 0 && <div className="space-y-3 pt-1">{asks.map((a) => <AskCard key={a.id} ask={a} sessionId={sessionId} ctx={ctx} connected={connected} ended={ended} allowScript={allowScript} onRefresh={onRefresh} />)}</div>}
    </div>
  )
}

function AskCard({ ask, sessionId, ctx, connected, ended, allowScript, onRefresh }: {
  ask: AskRow; sessionId: string; ctx: AskContext; connected: boolean; ended: boolean; allowScript: boolean; onRefresh: () => Promise<void>
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [readIt, setReadIt] = useState(false)
  const act = async (key: string, body: Record<string, unknown>, okMsg?: string) => {
    setBusy(key)
    try {
      const res = await apiFetch(`/api/qc-agent/sessions/${sessionId}/ask/${ask.id}`, { method: 'POST', body: JSON.stringify(body) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Failed')
      if (okMsg) toast.success(okMsg)
      await onRefresh()
    } catch (e: any) { toast.error(e.message) } finally { setBusy(null) }
  }
  const runFixes = async (ids: string[], labels: string[], solutionId?: string) => {
    if (!ids.length) return
    if (!confirm(`This changes the customer's computer:\n\n• ${labels.join('\n• ')}\n\nGo ahead?`)) return
    setBusy('fix')
    try {
      if (solutionId && ask.solution_id !== solutionId) {
        await apiFetch(`/api/qc-agent/sessions/${sessionId}/ask/${ask.id}`, { method: 'POST', body: JSON.stringify({ action: 'use_solution', solution_id: solutionId }) })
      }
      const res = await apiFetch(`/api/qc-agent/sessions/${sessionId}/fix`, { method: 'POST', body: JSON.stringify({ ids }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not send the fixes')
      toast.success('Sent to the computer.')
      await onRefresh()
    } catch (e: any) { toast.error(e.message) } finally { setBusy(null) }
  }
  const approve = async () => {
    if (!ask.script) return
    await act('approve', { action: 'approve_script', sha: await sha256Hex(ask.script) }, 'Approved. It runs on the computer now.')
  }

  const a = ask.answer
  const onlyInstalls = ask.intents.length > 0 && !ask.complaints.length
  const didSomething = !!a || !!ask.bank_hits?.length || ask.complaints.length > 0
  const scriptBusy = ask.script_state === 'approved' || ask.script_state === 'running'
  return (
    <div className="rounded border p-3 text-sm space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div><span className="text-xs text-muted-foreground mr-2">{new Date(ask.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{ask.source === 'usb' ? ' · pen drive' : ''}</span><span className="font-medium">“{ask.text}”</span></div>
        {ask.ai_cost_inr != null && <span className="text-xs text-muted-foreground">Claude · ₹{Number(ask.ai_cost_inr).toFixed(2)}</span>}
      </div>

      {ask.status === 'waiting_scan' && <div className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Waiting for the computer&apos;s scans, then it is looked up.</div>}
      {ask.status === 'thinking' && <div className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Looking in the solution bank, then asking Claude… (up to 30 seconds)</div>}
      {ask.status === 'failed' && <div className="text-destructive">{ask.error}</div>}
      {onlyInstalls && ask.status === 'answered' && <div className="text-muted-foreground">Sent to the computer. Its progress shows in the boxes below.</div>}

      {/* saved solutions */}
      {(ask.bank_hits || []).map((h: BankHit) => (
        <div key={h.id} className={`rounded border p-2 space-y-1 ${ask.solution_id === h.id ? 'border-primary/50 bg-primary/5' : 'bg-muted/30'}`}>
          <div className="flex flex-wrap items-center gap-2">
            <BookOpen className="size-4 text-primary" />
            <span className="font-medium">Saved solution</span>
            <span className="text-xs text-muted-foreground">worked {h.worked}×{h.failed ? `, failed ${h.failed}×` : ''} · first for “{h.problem_text}”{h.model ? ` · ${[h.manufacturer, h.model].filter(Boolean).join(' ')}` : ''}</span>
            {ctx.is_owner && <button type="button" onClick={() => confirm('Remove this solution from the bank?') && act('forget', { action: 'forget_solution', solution_id: h.id }, 'Removed from the bank.')} className="ml-auto text-xs text-destructive inline-flex items-center gap-1"><Trash2 className="size-3" /> Remove</button>}
          </div>
          {h.diagnosis && <div>{h.diagnosis}</div>}
          {h.hardware_part && <div className="flex items-center gap-1 font-medium text-destructive"><Cpu className="size-4" /> Part: {h.hardware_part}</div>}
          {h.steps.length > 0 && <ol className="list-decimal pl-5">{h.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
          <div className="flex flex-wrap gap-2 pt-1">
            {h.kind === 'fixes' && h.fix_ids.length > 0 && (
              <button type="button" disabled={!connected || ended || !!busy} onClick={() => runFixes(h.fix_ids, h.fix_labels, h.id)} className="inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50">
                <Wrench className="size-3" /> Run: {h.fix_labels.join(', ')}
              </button>
            )}
            {h.kind === 'script' && ask.solution_id !== h.id && (
              <button type="button" disabled={ended || !!busy} onClick={() => act('use', { action: 'use_solution', solution_id: h.id })} className="rounded border px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50">Use this saved script (needs approval)</button>
            )}
            {h.kind === 'advice' && ask.solution_id !== h.id && (
              <button type="button" disabled={!!busy} onClick={() => act('use', { action: 'use_solution', solution_id: h.id })} className="rounded border px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50">I&apos;m following this</button>
            )}
          </div>
        </div>
      ))}

      {/* Claude */}
      {a && (
        <div className="rounded border border-info/40 bg-info/5 p-2 space-y-1">
          <div className="flex items-center gap-2"><Sparkles className="size-4 text-info" /><span className="font-medium">Claude</span><span className="text-xs text-muted-foreground">{a.cause.replace('_', ' ')}</span></div>
          <div>{a.diagnosis}</div>
          {a.hardware_part && <div className="flex items-center gap-1 font-medium text-destructive"><Cpu className="size-4" /> Part: {a.hardware_part}</div>}
          {a.steps.length > 0 && <ol className="list-decimal pl-5">{a.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
          {a.fix_ids.length > 0 && (
            <button type="button" disabled={!connected || ended || !!busy} onClick={() => runFixes(a.fix_ids, a.fix_ids.map((x) => x.replace(/^(\w+):(.{0,40}).*/, '$1 $2').replace(/_/g, ' ')))} className="mt-1 inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50">
              <Wrench className="size-3" /> Run the fixes Claude picked ({a.fix_ids.length})
            </button>
          )}
        </div>
      )}
      {!a && ask.status !== 'thinking' && ask.status !== 'waiting_scan' && !onlyInstalls && !ended && (
        <button type="button" disabled={!!busy || ctx.ai_left_today <= 0} onClick={() => act('ai', { action: 'ask_ai', allow_script: allowScript })} className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50">
          {busy === 'ai' ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />} {ask.bank_hits?.length ? 'None of these — ask Claude' : 'Ask Claude'}
        </button>
      )}

      {/* PowerShell fix */}
      {ask.script && (
        <div className="rounded border border-warning bg-warning/5 p-2 space-y-2">
          <div className="flex items-center gap-2 font-medium"><ShieldAlert className="size-4 text-warning" /> PowerShell fix {a?.script ? `· ${a.script.risk} risk${a.script.restart_needed ? ' · restart needed after' : ''}` : '(saved)'}</div>
          {a?.script && <div>{a.script.purpose}</div>}
          {a?.script?.changes?.length ? <div><div className="text-xs font-medium">What it changes:</div><ul className="list-disc pl-5">{a.script.changes.map((c, i) => <li key={i}>{c}</li>)}</ul></div> : null}
          <pre className="max-h-72 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">{ask.script}</pre>
          {ask.script_state === 'proposed' && (ctx.can_approve_scripts ? (
            <div className="space-y-2">
              <label className="flex items-start gap-2"><Checkbox checked={readIt} onCheckedChange={(v) => setReadIt(!!v)} className="mt-0.5" /><span>I have read this script and want it to run on this computer as Administrator. <span className="text-muted-foreground">A restore point is made first when System Protection is on.</span></span></label>
              <div className="flex gap-2">
                <button type="button" disabled={!readIt || !connected || ended || !!busy} onClick={approve} className="rounded bg-warning px-3 py-1.5 text-xs font-semibold text-warning-foreground disabled:opacity-50">{busy === 'approve' && <Loader2 className="inline size-3 animate-spin mr-1" />}Approve and run</button>
                <button type="button" disabled={!!busy} onClick={() => act('reject', { action: 'reject_script' })} className="rounded border px-3 py-1.5 text-xs">Don&apos;t run it</button>
              </div>
            </div>
          ) : <div className="text-xs text-muted-foreground">Waiting for the owner or someone who can edit Repair Jobs to read and approve it.</div>)}
          {scriptBusy && <div className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" /> {ask.script_state === 'approved' ? 'Waiting for the computer…' : 'Running on the computer…'}{ask.script_result?.restore_point ? ` (restore point ${ask.script_result.restore_point})` : ''}</div>}
          {(ask.script_state === 'done' || ask.script_state === 'failed') && ask.script_result && (
            <div className="space-y-1">
              <div className={ask.script_result.ok ? 'text-success font-medium' : 'text-destructive font-medium'}>{ask.script_result.ok ? 'Ran.' : 'Did not run / failed.'} {ask.script_result.error || ''}{ask.script_result.restore_point ? ` Restore point: ${ask.script_result.restore_point}.` : ''}</div>
              {ask.script_result.output && <pre className="max-h-60 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">{ask.script_result.output}</pre>}
              {!ended && ctx.ai_left_today > 0 && !ctx.asks.some((x) => x.follow_up_of === ask.id) && (
                <button type="button" disabled={!!busy} onClick={() => act('follow', { action: 'follow_up' }, 'Sent to Claude with the output.')} className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50">
                  {busy === 'follow' ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />} Ask Claude what to do next (sends this output)
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* did it work? -> the solution bank */}
      {didSomething && !onlyInstalls && ask.status === 'answered' && (
        ask.outcome ? (
          <div className="text-xs text-muted-foreground">{ask.outcome === 'worked' ? (ask.saved_solution_id ? 'Fixed — saved in the solution bank for next time.' : 'Fixed.') : 'Not fixed — noted.'}</div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-xs text-muted-foreground">After trying it, did it fix the problem?</span>
            <button type="button" disabled={!!busy} onClick={() => act('yes', { action: 'outcome', worked: true }, 'Saved to the solution bank.')} className="inline-flex items-center gap-1 rounded border border-success/50 px-2 py-0.5 text-xs text-success hover:bg-success/10"><ThumbsUp className="size-3" /> Yes, fixed</button>
            <button type="button" disabled={!!busy} onClick={() => act('no', { action: 'outcome', worked: false })} className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs hover:bg-muted"><ThumbsDown className="size-3" /> No</button>
          </div>
        )
      )}
    </div>
  )
}
