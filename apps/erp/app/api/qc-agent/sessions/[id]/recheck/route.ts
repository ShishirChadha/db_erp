import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { isExpired, SESSION_COLUMNS, AUTO_CHECK_PAGES, canSeeRun } from '@/lib/qc-agent/session'
import type { SessionRow } from '@/lib/qc-agent/evaluate'
import { recheckCommand } from '@/lib/qc-agent/retest'

// POST -- "Check again" on the review screen. Asks the script on the laptop to
// re-read its hardware facts (activation, battery, BIOS, drivers, locks...)
// through the same command slot the brightness sweep uses; the script answers
// on /api/qc-agent/<code>/recheck within a few seconds. Nothing is decided here.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, AUTO_CHECK_PAGES)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('id', id).maybeSingle()
  const row = data as SessionRow | null
  if (!row || !canSeeRun(user, row)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.status === 'completed') return NextResponse.json({ error: 'This check is already saved.' }, { status: 409 })
  if (isExpired(row)) return NextResponse.json({ error: 'This code has expired.' }, { status: 409 })

  const body = await req.json().catch(() => ({}))
  const at = new Date().toISOString()
  // Re-read the facts plus what this one check needs (search / install drivers,
  // Windows updates, activation, encryption off, Microsoft 365: lib/qc-agent/retest.ts).
  // Re-running a test or the test page is "Test again", not this.
  const { stages: _s, open_page: _o, ...command } = recheckCommand([String(body?.key || '')], row.options || {}, at)
  const interactive = { ...(row.interactive_results || {}), command }
  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ interactive_results: interactive }).eq('id', row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, at })
}
