import { NextRequest, NextResponse, after } from 'next/server'
import { createHash } from 'crypto'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess, isOwner, canEditPage } from '@/lib/auth/session'
import { isExpired, SESSION_COLUMNS, canSeeRun } from '@/lib/qc-agent/session'
import type { SessionRow } from '@/lib/qc-agent/evaluate'
import { platformOf } from '@/lib/qc-agent/parse'
import { ASK_COLUMNS, checkAiScript, commandBusy, processAsk, recordOutcome, type AskRow } from '@/lib/qc-agent/assistant'

export const maxDuration = 90

const PAGES = ['repair_jobs', 'new_entry', 'live_stock', 'stock']

/**
 * POST { action, ... } on one typed request:
 *   ask_ai            -- ask Claude even though the bank had something
 *   use_solution      { solution_id } -- take a saved solution (fixes are then run
 *                       through the normal /fix route; a saved script needs approval again)
 *   approve_script    -- run Claude's / the saved PowerShell on the computer. Owner or
 *                       the repair-jobs edit right only; re-checked by checkAiScript.
 *   reject_script
 *   outcome           { worked } -- "Did it fix it?" (saves to / counts against the bank)
 *   forget_solution   { solution_id } -- owner: remove a wrong solution from the bank
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string; askId: string }> }) {
  const { id, askId } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, PAGES)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('id', id).maybeSingle()
  const row = data as SessionRow | null
  if (!row || !canSeeRun(user, row)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data: askData } = await supabaseAdmin.from('troubleshoot_asks').select(ASK_COLUMNS).eq('id', askId).eq('session_id', row.id).maybeSingle()
  const ask = askData as AskRow | null
  if (!ask) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = await req.json().catch(() => ({}))
  const action = String(body?.action || '')
  const ended = row.status === 'completed' || isExpired(row)
  const setAsk = async (patch: Record<string, unknown>) => {
    const { data: a, error } = await supabaseAdmin.from('troubleshoot_asks').update(patch).eq('id', ask.id).select(ASK_COLUMNS).single()
    if (error) throw new Error(error.message)
    return a
  }

  try {
    if (action === 'ask_ai') {
      if (ended) return NextResponse.json({ error: 'This run has ended.' }, { status: 409 })
      if (!row.hardware_report) return NextResponse.json({ error: 'Wait until the computer has reported.' }, { status: 409 })
      if (ask.status === 'thinking') return NextResponse.json({ error: 'Already asking Claude.' }, { status: 409 })
      if (ask.answer) return NextResponse.json({ error: 'Claude already answered this one. Type a new request to ask again.' }, { status: 409 })
      const a = await setAsk({ status: 'thinking', error: null, allow_script: body?.allow_script === undefined ? ask.allow_script : !!body.allow_script })
      after(() => processAsk(ask.id, { forceAi: true }))
      return NextResponse.json({ ask: a })
    }

    // After a script ran (a read-only check, or a fix that didn't fully work):
    // a new request that sends Claude its output, to decide the next step.
    if (action === 'follow_up') {
      if (ended) return NextResponse.json({ error: 'This run has ended.' }, { status: 409 })
      if (!ask.script_result || (ask.script_state !== 'done' && ask.script_state !== 'failed')) return NextResponse.json({ error: 'Run the script first.' }, { status: 409 })
      const { data: next, error } = await supabaseAdmin.from('troubleshoot_asks').insert({
        session_id: row.id, created_by: user.id, source: 'erp', text: `Follow-up: ${ask.text}`.slice(0, 500), complaints: ask.complaints,
        allow_script: true, status: 'thinking', follow_up_of: ask.id,
      }).select(ASK_COLUMNS).single()
      if (error) throw new Error(error.message)
      after(() => processAsk(next.id))
      return NextResponse.json({ ask: next })
    }

    if (action === 'use_solution') {
      const sid = String(body?.solution_id || '')
      if (!(ask.bank_hits || []).some((h) => h.id === sid)) return NextResponse.json({ error: 'That solution is not one offered for this request.' }, { status: 400 })
      const { data: s } = await supabaseAdmin.from('troubleshoot_solutions').select('id, kind, script').eq('id', sid).maybeSingle()
      if (!s) return NextResponse.json({ error: 'That solution was removed from the bank.' }, { status: 404 })
      const patch: Record<string, unknown> = { solution_id: s.id }
      if (s.kind === 'script' && s.script) {
        const problems = checkAiScript(s.script)
        patch.script = s.script
        patch.script_state = problems.length ? 'failed' : 'proposed'
        patch.script_result = problems.length ? { ok: false, error: `Not allowed to run: ${problems.join('; ')}.` } : null
      }
      return NextResponse.json({ ask: await setAsk(patch) })
    }

    if (action === 'approve_script' || action === 'reject_script') {
      if (!isOwner(user) && !canEditPage(user, 'repair_jobs')) {
        return NextResponse.json({ error: 'Only the owner or someone who can edit Repair Jobs can approve a script.' }, { status: 403 })
      }
      if (ask.script_state !== 'proposed' || !ask.script) return NextResponse.json({ error: 'There is no script waiting for approval.' }, { status: 409 })
      if (action === 'reject_script') return NextResponse.json({ ask: await setAsk({ script_state: 'failed', script_result: { ok: false, error: 'Not approved.' } }) })
      if (ended) return NextResponse.json({ error: 'This run has ended.' }, { status: 409 })
      if (platformOf(row.hardware_report) !== 'windows') return NextResponse.json({ error: 'Scripts run on Windows computers only.' }, { status: 400 })
      // The text approved is exactly the text that runs (the page sends back its hash).
      const sha = createHash('sha256').update(ask.script).digest('hex')
      if (body?.sha !== sha) return NextResponse.json({ error: 'The script changed since you read it. Reload and read it again.' }, { status: 409 })
      const problems = checkAiScript(ask.script)
      if (problems.length) return NextResponse.json({ error: `Not allowed to run: ${problems.join('; ')}.` }, { status: 400 })
      if (commandBusy(row)) {
        return NextResponse.json({ error: 'The computer is still doing the last request. Try again when it finishes.' }, { status: 409 })
      }
      const at = new Date().toISOString()
      const { error } = await supabaseAdmin.from('qc_agent_sessions').update({
        interactive_results: { ...(row.interactive_results || {}), command: { name: 'ai_script', at, ask_id: ask.id, script: ask.script } },
      }).eq('id', row.id)
      if (error) throw new Error(error.message)
      return NextResponse.json({ ask: await setAsk({ script_state: 'approved', script_approved_by: user.id, script_approved_at: at, script_result: null }) })
    }

    if (action === 'outcome') {
      if (ask.outcome) return NextResponse.json({ error: 'Already answered.' }, { status: 409 })
      const worked = !!body?.worked
      const saved = await recordOutcome(ask, row, worked, user.id)
      return NextResponse.json({ ask: await setAsk({ outcome: worked ? 'worked' : 'not_worked', outcome_by: user.id, outcome_at: new Date().toISOString(), saved_solution_id: worked ? saved : null }) })
    }

    if (action === 'forget_solution') {
      if (!isOwner(user)) return NextResponse.json({ error: 'Only the owner can remove a saved solution.' }, { status: 403 })
      const sid = String(body?.solution_id || '')
      if (!(ask.bank_hits || []).some((h) => h.id === sid) && ask.saved_solution_id !== sid) return NextResponse.json({ error: 'Not a solution of this request.' }, { status: 400 })
      const { error } = await supabaseAdmin.from('troubleshoot_solutions').delete().eq('id', sid)
      if (error) throw new Error(error.message)
      return NextResponse.json({ ask: await setAsk({ bank_hits: (ask.bank_hits || []).filter((h) => h.id !== sid) }) })
    }

    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
  } catch (e: any) {
    return NextResponse.json({ error: e.message || 'Failed' }, { status: 500 })
  }
}
