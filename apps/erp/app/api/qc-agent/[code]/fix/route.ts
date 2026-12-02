import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { liveSessionByCode, readJsonLimited } from '@/lib/qc-agent/session'

// POST -- progress / result of Troubleshoot fixes the technician pressed
// (code-gated, like /live). Accepted only while a fix is the pending command.
// Merged into background_results.fix_run; nothing else is touched.
const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : undefined)
const results = (v: unknown) => (Array.isArray(v) ? v.slice(0, 60).map((r: any) => ({ id: str(r?.id, 240) || '', result: str(r?.result) || '' })) : [])

export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const found = await liveSessionByCode(code)
  if ('error' in found) return found.error
  const parsed = await readJsonLimited(req)
  if ('error' in parsed) return parsed.error
  const { row } = found
  const cmd = row.interactive_results?.command
  if (cmd?.name !== 'fix') return NextResponse.json({ error: 'No fix was asked for.' }, { status: 409 })

  const fin = parsed.body.final && typeof parsed.body.final === 'object' ? parsed.body.final : null
  const fixRun = fin
    ? { at: cmd.at, state: 'done', results: results(fin.results), reboot_required: !!fin.reboot_required, finished_at: new Date().toISOString() }
    : { at: cmd.at, state: 'running', progress: str(parsed.body.progress) ?? null, results: results(parsed.body.results) }
  const bg = { ...(row.background_results || {}), fix_run: fixRun }
  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ background_results: bg }).eq('id', row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
