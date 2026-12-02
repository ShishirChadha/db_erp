import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess, isManagerOrAbove } from '@/lib/auth/session'
import { isExpired, SESSION_COLUMNS } from '@/lib/qc-agent/session'
import type { SessionRow } from '@/lib/qc-agent/evaluate'
import { diagnose, proposedFixes } from '@/lib/qc-agent/troubleshoot'
import { isAllowedFix } from '@/lib/qc-agent/troubleshoot-features'
import { platformOf } from '@/lib/qc-agent/parse'

// POST { ids } -- run Troubleshoot fixes on the customer's computer. Only ids
// the server's own diagnosis proposes right now AND the fix whitelist allows
// are sent; the script on the computer checks the whitelist again.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, ['repair_jobs', 'new_entry'])) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('id', id).maybeSingle()
  const row = data as SessionRow | null
  if (!row || (row.created_by !== user.id && !isManagerOrAbove(user))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.options?.mode !== 'troubleshoot') return NextResponse.json({ error: 'Fixes are for Troubleshoot runs only.' }, { status: 400 })
  if (row.status === 'completed' || isExpired(row)) return NextResponse.json({ error: 'This run has ended.' }, { status: 409 })

  const running = row.background_results?.fix_run
  if (running?.state === 'running' && Date.now() - new Date(running.at).getTime() < 30 * 60_000) {
    return NextResponse.json({ error: 'Fixes are already running on the computer.' }, { status: 409 })
  }
  const cards = diagnose({ report: row.hardware_report, background: row.background_results, interactive: row.interactive_results, live: row.live, complaints: row.options?.complaints, platform: platformOf(row.hardware_report) })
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
