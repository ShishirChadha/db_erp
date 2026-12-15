import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { liveSessionByCode, readJsonLimited } from '@/lib/qc-agent/session'

// POST { ask_id, state: 'running' | 'done', ok?, output?, restore_point?, error? }
// -- the laptop reporting an approved PowerShell fix (code-gated, like /fix).
// Accepted only while that script is the computer's pending command; it only
// writes the request's result, nothing else.
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined)

export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const found = await liveSessionByCode(code)
  if ('error' in found) return found.error
  const parsed = await readJsonLimited(req)
  if ('error' in parsed) return parsed.error
  const { row } = found
  const cmd = row.interactive_results?.command
  const askId = str(parsed.body.ask_id, 60)
  if (cmd?.name !== 'ai_script' || !askId || cmd.ask_id !== askId) return NextResponse.json({ error: 'No script was asked for.' }, { status: 409 })

  const done = parsed.body.state === 'done'
  const patch = done
    ? { script_state: parsed.body.ok ? 'done' : 'failed', script_result: { ok: !!parsed.body.ok, output: str(parsed.body.output, 6000) ?? '', restore_point: str(parsed.body.restore_point, 200), error: str(parsed.body.error, 500), finished_at: new Date().toISOString() } }
    : { script_state: 'running', script_result: { restore_point: str(parsed.body.restore_point, 200) } }
  const { error } = await supabaseAdmin.from('troubleshoot_asks').update(patch).eq('id', askId).eq('session_id', row.id).in('script_state', ['approved', 'running'])
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
