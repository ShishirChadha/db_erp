import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess, isManagerOrAbove } from '@/lib/auth/session'
import { isExpired, SESSION_COLUMNS, AUTO_CHECK_PAGES } from '@/lib/qc-agent/session'
import type { SessionRow } from '@/lib/qc-agent/evaluate'

// POST { ids } -- install the chosen Lenovo packages on the laptop (drivers,
// utilities, and the BIOS when ticked). Only packages Lenovo's catalog said are
// available for THIS laptop can be chosen; the script on the laptop re-checks
// hardware/BIOS fit, the download checksum, and for a BIOS: charger in,
// battery >= 30%, BitLocker paused.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, AUTO_CHECK_PAGES)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('id', id).maybeSingle()
  const row = data as SessionRow | null
  if (!row || (row.created_by !== user.id && !isManagerOrAbove(user))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.status === 'completed') return NextResponse.json({ error: 'This check is already saved.' }, { status: 409 })
  if (isExpired(row)) return NextResponse.json({ error: 'This code has expired.' }, { status: 409 })

  const body = await req.json().catch(() => ({}))
  const want: string[] = Array.isArray(body?.ids) ? body.ids.map(String) : []
  const available = new Set(((row.background_results as any)?.lenovo?.packages || []).filter((p: any) => p.status === 'available').map((p: any) => String(p.id)))
  const ids = want.filter((x) => available.has(x)).slice(0, 30)
  if (!ids.length) return NextResponse.json({ error: 'Nothing to install — pick at least one available update.' }, { status: 400 })
  const running = (row.background_results as any)?.lenovo_install
  if (running?.state === 'running' && Date.now() - new Date(running.at).getTime() < 30 * 60_000) {
    return NextResponse.json({ error: 'An install is already running on the laptop.' }, { status: 409 })
  }

  const at = new Date().toISOString()
  const interactive = { ...(row.interactive_results || {}), command: { name: 'lenovo_install' as const, at, ids } }
  const bg = { ...(row.background_results || {}), lenovo_install: { at, state: 'running', progress: 'Waiting for the laptop…', results: [] } }
  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ interactive_results: interactive, background_results: bg }).eq('id', row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, at, ids })
}
