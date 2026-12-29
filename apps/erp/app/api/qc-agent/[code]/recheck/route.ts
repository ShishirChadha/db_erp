import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { liveSessionByCode, readJsonLimited } from '@/lib/qc-agent/session'
import { cleanSerial, stampClock } from '@/lib/qc-agent/parse'
import { recordInstalledDrivers } from '@/lib/qc-agent/driver-library'

// POST -- fresh hardware facts after a "Check again" from the ERP (code-gated,
// like /report). Unlike /report it replaces ONLY hardware_report: the finished
// RAM / heat / disk results, the live link and the test page's answers stay.
// Accepted only while a re-check is actually pending, and only for the same
// machine (serial), so it can't swap in another laptop's facts.
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const found = await liveSessionByCode(code)
  if ('error' in found) return found.error
  const parsed = await readJsonLimited(req)
  if ('error' in parsed) return parsed.error
  const { row } = found

  const cmd = row.interactive_results?.command
  // A re-check, or the re-read that follows a Lenovo install / fixes / an approved script.
  if (cmd?.name !== 'recheck' && cmd?.name !== 'lenovo_install' && cmd?.name !== 'fix' && cmd?.name !== 'ai_script') return NextResponse.json({ error: 'No re-check was asked for.' }, { status: 409 })

  const oldSerial = cleanSerial(row.hardware_report?.bios?.serial)
  const newSerial = cleanSerial(parsed.body?.bios?.serial)
  if (oldSerial && newSerial && oldSerial !== newSerial) {
    return NextResponse.json({ error: 'This is a different machine from the one this check started on.' }, { status: 409 })
  }

  // A "Check again" on the driver rows also re-ran the maker's catalog: that
  // result replaces the background one (the engineer's own install is kept),
  // and drivers it installed OK go into the driver library.
  const { maker_scan: makerScan, ...report } = parsed.body as Record<string, any>
  const update: Record<string, unknown> = { hardware_report: { ...stampClock(report), rechecked_at: new Date().toISOString(), recheck_for: cmd.at } }
  if (makerScan && typeof makerScan === 'object' && !Array.isArray(makerScan)) {
    update.background_results = { ...(row.background_results || {}), lenovo: makerScan }
    await recordInstalledDrivers(makerScan.vendor, makerScan.mt, makerScan.model, makerScan.results).catch(() => 0)
  }
  const { error } = await supabaseAdmin
    .from('qc_agent_sessions')
    .update(update)
    .eq('id', row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
