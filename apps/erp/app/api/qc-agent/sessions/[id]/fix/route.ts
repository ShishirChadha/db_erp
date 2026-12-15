import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { isExpired, SESSION_COLUMNS, canSeeRun } from '@/lib/qc-agent/session'
import type { SessionRow } from '@/lib/qc-agent/evaluate'
import { diagnose, proposedFixes, qcFixCards } from '@/lib/qc-agent/troubleshoot'
import { isAllowedFix } from '@/lib/qc-agent/troubleshoot-features'
import { deviceKind, platformOf } from '@/lib/qc-agent/parse'
import { commandBusy } from '@/lib/qc-agent/assistant'

// POST { ids } -- run Troubleshoot fixes on the customer's computer. Only ids
// the server's own diagnosis proposes right now AND the fix whitelist allows
// are sent; the script on the computer checks the whitelist again.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, ['repair_jobs', 'new_entry', 'live_stock', 'stock'])) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('id', id).maybeSingle()
  const row = data as SessionRow | null
  if (!row || !canSeeRun(user, row)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.status === 'completed' || isExpired(row)) return NextResponse.json({ error: 'This run has ended.' }, { status: 409 })

  if (row.interactive_results?.command?.name === 'ai_script' && commandBusy(row)) {
    return NextResponse.json({ error: 'An approved script is running on the computer. Try again when it finishes.' }, { status: 409 })
  }
  const running = row.background_results?.fix_run
  if (running?.state === 'running' && Date.now() - new Date(running.at).getTime() < 30 * 60_000) {
    return NextResponse.json({ error: 'Fixes are already running on the computer.' }, { status: 409 })
  }
  // Troubleshoot: the chosen complaints. Auto Check (QC): the features "Try to
  // fix" is offered for (failed hands-on test or driver/setting problem).
  const input = { report: row.hardware_report, background: row.background_results, interactive: row.interactive_results, live: row.live, platform: platformOf(row.hardware_report) }
  const cards = row.options?.mode === 'troubleshoot'
    ? diagnose({ ...input, complaints: row.options?.complaints })
    : qcFixCards({ ...input, device: row.hardware_report ? deviceKind(row.hardware_report) : "laptop" })
  const allowed = proposedFixes(cards)
  const body = await req.json().catch(() => ({}))
  const ids = (Array.isArray(body?.ids) ? body.ids : []).map(String).filter((x: string) => allowed.has(x) && isAllowedFix(x)).slice(0, 30)
  if (!ids.length) return NextResponse.json({ error: 'None of those fixes apply any more — press Check again.' }, { status: 400 })

  const at = new Date().toISOString()
  const interactive = { ...(row.interactive_results || {}), command: { name: 'fix' as const, at, ids } }
  const bg = { ...(row.background_results || {}), fix_run: { at, state: 'running', progress: 'Waiting for the computer…', results: [] } }
  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ interactive_results: interactive, background_results: bg }).eq('id', row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, at, ids })
}
