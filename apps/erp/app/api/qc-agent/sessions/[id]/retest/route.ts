import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { isExpired, SESSION_COLUMNS, AUTO_CHECK_PAGES, canSeeRun, createRun } from '@/lib/qc-agent/session'
import type { SessionRow } from '@/lib/qc-agent/evaluate'
import { platformOf } from '@/lib/qc-agent/parse'
import { CHECKS } from '@/lib/qc-agent/checklist'
import { clearForRetest } from '@/lib/qc-agent/retest'
import { commandBusy } from '@/lib/qc-agent/assistant'

// POST { keys } -- "Test again" (2026-12-19): test only these checks on the
// laptop again, keeping every other result of the run (a fan swapped after QC
// no longer means the whole Auto Check again).
//
// Run still open: its picked results are cleared and the laptop is asked to
// test them (now, or when it reconnects -- running the same line again on a run
// whose background tests finished only reconnects). Run already saved or
// expired: a NEW run for the same unit, with the old run's results copied in;
// the laptop joins it with the new code and tests only the picked checks.
// The save is then an ordinary re-QC of that unit.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, AUTO_CHECK_PAGES)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('id', id).maybeSingle()
  const row = data as SessionRow | null
  if (!row || !canSeeRun(user, row)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.options?.mode === 'troubleshoot') return NextResponse.json({ error: 'Test again is for Auto Check runs. In Troubleshoot, press Check again.' }, { status: 400 })
  if (!row.hardware_report) return NextResponse.json({ error: 'The laptop has not reported yet.' }, { status: 409 })
  if (platformOf(row.hardware_report) !== 'windows') return NextResponse.json({ error: 'Test again works on Windows laptops for now. On a Mac, start a new Auto Test.' }, { status: 400 })

  const body = await req.json().catch(() => ({}))
  const known = new Set(CHECKS.map((c) => c.key))
  const keys: string[] = [...new Set<string>((Array.isArray(body?.keys) ? body.keys : []).map(String))].filter((k) => known.has(k)).slice(0, 60)
  if (!keys.length) return NextResponse.json({ error: 'Pick at least one check to test again.' }, { status: 400 })
  const at = new Date().toISOString()

  // ---- the run is still open: test again inside it
  if (row.status !== 'completed' && !isExpired(row)) {
    // (A laptop that stopped mid-test -- not reporting for a minute -- can be asked again.)
    const reporting = !!row.live_at && Date.now() - Date.parse(row.live_at) < 60_000
    if (reporting && row.background_results?.stage && row.background_results.stage !== 'done') {
      return NextResponse.json({ error: 'The background tests are still running. Test again once they finish.' }, { status: 409 })
    }
    if (commandBusy(row)) return NextResponse.json({ error: 'The laptop is still doing the last request. Try again when it finishes.' }, { status: 409 })
    const next = clearForRetest(keys, row, at)
    const { error } = await supabaseAdmin.from('qc_agent_sessions')
      .update({ interactive_results: next.interactive, background_results: next.background, options: next.options })
      .eq('id', row.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true, id: row.id, code: row.code, new_run: false })
  }

  // ---- saved / expired: a new run for the same unit, seeded with this one's results
  const unitId = row.asset_id || row.options?.asset_id || null
  if (!unitId) return NextResponse.json({ error: 'This check was closed without a unit (check only), so there is nothing to test again. Start a new Auto Check.' }, { status: 409 })
  const { data: unit } = await supabaseAdmin.from('asset_ledger').select('id').eq('id', unitId).maybeSingle()
  if (!unit) return NextResponse.json({ error: 'That unit is no longer in stock.' }, { status: 404 })

  const { review: _review, notice: _n, ask_waiting: _a, picked_unit: _p, ...keep } = (row.options || {}) as Record<string, unknown>
  const options = { ...keep, asset_id: unitId, retest_of: row.id, ...(_review ? { review: _review } : {}) }
  const made = await createRun(user.id, options)
  if ('error' in made) return NextResponse.json({ error: made.error }, { status: 500 })
  const seeded = clearForRetest(keys, {
    interactive_results: { answers: row.interactive_results?.answers, cosmetic: row.interactive_results?.cosmetic, usb_ports_declared: row.interactive_results?.usb_ports_declared, finished: true },
    background_results: { ...(row.background_results || {}), stage: 'done', stage_progress: 100 },
    options: options as any,
  }, at)
  // The old run's last re-read stays on the facts until the laptop re-reads them.
  const { recheck_for: _rf, ...report } = row.hardware_report as unknown as Record<string, unknown>
  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({
    status: 'running',
    hardware_report: report,
    reported_at: at,
    background_results: seeded.background,
    interactive_results: seeded.interactive,
    options: seeded.options,
  }).eq('id', made.row.id)
  if (error) {
    await supabaseAdmin.from('qc_agent_sessions').delete().eq('id', made.row.id)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  return NextResponse.json({ ok: true, id: made.row.id, code: made.row.code, new_run: true })
}
