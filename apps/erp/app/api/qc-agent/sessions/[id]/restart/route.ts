import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { isExpired, SESSION_COLUMNS, canSeeRun } from '@/lib/qc-agent/session'
import type { SessionRow } from '@/lib/qc-agent/evaluate'
import { platformOf } from '@/lib/qc-agent/parse'
import { commandBusy } from '@/lib/qc-agent/assistant'

// POST -- restart a Troubleshoot run's computer (owner, 2026-12-29: drivers that
// need a restart shouldn't need someone to restart by hand and type the line
// again). Only when a person presses Restart in the ERP, never by itself. The
// script on the computer first registers a ONE-TIME sign-in task that removes
// itself and runs this run's line again; the live route then turns the
// finished restart into one "Check again" (live/route.ts), so the facts are
// re-read after the restart. Windows only; same access as Fix.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, ['repair_jobs', 'new_entry', 'live_stock', 'stock'])) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('id', id).maybeSingle()
  const row = data as SessionRow | null
  if (!row || !canSeeRun(user, row)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.options?.mode !== 'troubleshoot') return NextResponse.json({ error: 'Restart is for Troubleshoot runs.' }, { status: 400 })
  if (row.status === 'completed' || isExpired(row)) return NextResponse.json({ error: 'This run has ended.' }, { status: 409 })
  if (!row.hardware_report || platformOf(row.hardware_report) !== 'windows') return NextResponse.json({ error: 'Restart from the ERP works on Windows computers only.' }, { status: 400 })
  const connected = !!row.live_at && Date.now() - new Date(row.live_at).getTime() < 20_000
  if (!connected) return NextResponse.json({ error: 'The computer is not connected.' }, { status: 409 })

  const cmd = row.interactive_results?.command
  if (cmd?.name === 'restart' && Date.now() - new Date(cmd.at).getTime() < 10 * 60_000) {
    return NextResponse.json({ error: 'A restart was already asked for.' }, { status: 409 })
  }
  if (commandBusy(row)) return NextResponse.json({ error: 'The computer is still doing the last request. Try again when it finishes.' }, { status: 409 })
  const bg = (row.background_results || {}) as Record<string, any>
  if (bg.fix_run?.state === 'running' && Date.now() - new Date(bg.fix_run.at).getTime() < 30 * 60_000) {
    return NextResponse.json({ error: 'Fixes are still running on the computer.' }, { status: 409 })
  }

  const at = new Date().toISOString()
  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({
    interactive_results: { ...(row.interactive_results || {}), command: { name: 'restart', at } },
    options: { ...(row.options || {}), restart: { at, by: user.id, back_at: null } },
  }).eq('id', row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, at })
}
