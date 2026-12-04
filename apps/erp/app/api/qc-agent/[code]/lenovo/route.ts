import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { liveSessionByCode, readJsonLimited } from '@/lib/qc-agent/session'
import { recordInstalledDrivers } from '@/lib/qc-agent/driver-library'

// POST -- progress / result of a Lenovo install the engineer chose on the ERP
// screen (code-gated, like /live). Accepted only while that install is the
// pending command. Merged into background_results.lenovo_install so the
// finished RAM / heat / disk results are never touched.
const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : undefined)
const results = (v: unknown) => (Array.isArray(v) ? v.slice(0, 60).map((r: any) => ({ id: str(r?.id, 60) || '', title: str(r?.title) || '', result: str(r?.result) || '' })) : [])

export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const found = await liveSessionByCode(code)
  if ('error' in found) return found.error
  const parsed = await readJsonLimited(req)
  if ('error' in parsed) return parsed.error
  const { row } = found
  const cmd = row.interactive_results?.command
  if (cmd?.name !== 'lenovo_install') return NextResponse.json({ error: 'No Lenovo install was asked for.' }, { status: 409 })

  const body = parsed.body
  const fin = body.final && typeof body.final === 'object' ? body.final : null
  const install = fin
    ? { at: cmd.at, state: fin.state === 'bios' ? 'bios' : 'done', results: results(fin.results), reboot_required: !!fin.reboot_required, error: str(fin.error) ?? null, finished_at: new Date().toISOString() }
    : { at: cmd.at, state: 'running', progress: str(body.progress) ?? null, results: results(body.results) }

  // Drivers the engineer's install got in OK -> the driver library for this model.
  if (fin) {
    const scan = (row.background_results as any)?.lenovo
    await recordInstalledDrivers(scan?.vendor, scan?.mt, scan?.model, fin.results).catch(() => 0)
  }
  const bg = { ...(row.background_results || {}), lenovo_install: install }
  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ background_results: bg }).eq('id', row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
