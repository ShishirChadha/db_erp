import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { liveSessionByCode, readJsonLimited } from '@/lib/qc-agent/session'
import { stampClock } from '@/lib/qc-agent/parse'
import { AUTO_FIX_MAX_ROUNDS } from '@/lib/qc-agent/troubleshoot-features'

// POST -- the script's hardware facts (phase 1). Code-authenticated, no login:
// it can only write into its own session row. Re-running the script on the
// same code replaces the facts and restarts the background tests' results.
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const found = await liveSessionByCode(code)
  if ('error' in found) return found.error
  const parsed = await readJsonLimited(req)
  if ('error' in parsed) return parsed.error

  const { row } = found
  // Fresh facts: a command left over from the last run must not run again.
  const { command: _oldCommand, ...interactive } = (row.interactive_results || {}) as Record<string, unknown>
  const update: Record<string, unknown> = {
    hardware_report: stampClock(parsed.body),
    reported_at: new Date().toISOString(),
    status: 'running',
    background_results: null,
    live: null,
    live_at: null,
    interactive_results: interactive,
  }
  // Pen-drive Troubleshoot run again (e.g. after the restart a driver needed):
  // keep what the last round fixed, and allow another round of automatic fixes.
  const opts = row.options || {}
  if (opts.auto_fix && opts.auto_fix_at) {
    const fr = (row.background_results as any)?.fix_run
    const history = [...(opts.fix_history || []), ...(fr?.results?.length ? [{ at: fr.at, results: fr.results }] : [])].slice(-5)
    const more = (opts.auto_fix_rounds || 0) < AUTO_FIX_MAX_ROUNDS
    update.options = { ...opts, fix_history: history, ...(more ? { auto_fix_at: null } : {}) }
  }
  const { error } = await supabaseAdmin
    .from('qc_agent_sessions')
    .update(update)
    .eq('id', found.row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
