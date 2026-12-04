import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { liveSessionByCode, readJsonLimited } from '@/lib/qc-agent/session'
import { qcFixCards, proposedFixes } from '@/lib/qc-agent/troubleshoot'
import { isAutoSafeFix, FEATURE_BY_KEY } from '@/lib/qc-agent/troubleshoot-features'
import { deviceKind, platformOf } from '@/lib/qc-agent/parse'

// POST { feature } -- "Try to fix" on the laptop's own Auto Check test page
// (code-gated, like the page's answers). The person at the laptop asked for it,
// so -- like a pen-drive troubleshoot run -- the server runs the SAFE fixes its
// own diagnosis proposes for that one feature (drivers, re-enable, restart a
// service, privacy permission, Wi-Fi on; never network reset, Windows updates
// or BIOS). Nothing else can be requested from here.
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const found = await liveSessionByCode(code)
  if ('error' in found) return found.error
  const parsed = await readJsonLimited(req)
  if ('error' in parsed) return parsed.error
  const { row } = found
  const feature = String(parsed.body.feature || '')
  if (!(feature in FEATURE_BY_KEY)) return NextResponse.json({ error: 'Unknown feature' }, { status: 400 })
  if (row.options?.mode === 'troubleshoot') return NextResponse.json({ error: 'Troubleshoot runs fix from their own screen.' }, { status: 400 })
  if (!row.hardware_report || platformOf(row.hardware_report) !== 'windows') return NextResponse.json({ error: 'Try to fix works on Windows laptops.' }, { status: 400 })
  const running = row.background_results?.fix_run
  if (running?.state === 'running' && Date.now() - new Date(running.at).getTime() < 30 * 60_000) {
    return NextResponse.json({ error: 'A fix is already running on this laptop.' }, { status: 409 })
  }
  const cards = qcFixCards({ report: row.hardware_report, background: row.background_results, interactive: row.interactive_results, live: row.live, platform: 'windows', device: deviceKind(row.hardware_report) })
  const card = cards.find((c) => c.key === feature)
  if (!card) return NextResponse.json({ ids: [], message: 'No problem found with this right now. Test it again.' })
  const ids = [...proposedFixes([card])].filter(isAutoSafeFix).slice(0, 30)
  if (!ids.length) {
    return NextResponse.json({ ids: [], message: card.state === 'hardware' ? `Hardware suspected: ${card.part || card.summary}` : card.summary })
  }
  const at = new Date().toISOString()
  const interactive = { ...(row.interactive_results || {}), command: { name: 'fix' as const, at, ids } }
  const bg = { ...(row.background_results || {}), fix_run: { at, state: 'running', progress: `Fixing ${card.label}…`, results: [] } }
  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ interactive_results: interactive, background_results: bg }).eq('id', row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ids, message: `Fixing ${card.label}…` })
}
