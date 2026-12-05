import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { AUTO_CHECK_PAGES, canSeeRun } from '@/lib/qc-agent/session'

// POST { decisions, sticker_serial, different_unit? } -- the engineer's Pass / Fail / N/A / Skip
// clicks and notes on the Auto Check review screen, saved as they go (into
// options.review), so a page reload or a laptop reconnect never loses them.
// Nothing here is QC yet: the unit's QC is still written only by the final Save.
const RESULTS = new Set(['pass', 'fail', 'na', 'skip'])
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined)

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, AUTO_CHECK_PAGES)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const { data: row } = await supabaseAdmin.from('qc_agent_sessions').select('id, created_by, status, options').eq('id', id).maybeSingle()
  if (!row || !canSeeRun(user, row)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.status === 'completed') return NextResponse.json({ error: 'This check is already saved.' }, { status: 409 })

  const body = await req.json().catch(() => ({}))
  const decisions: Record<string, { result: string; note?: string; reason?: string }> = {}
  for (const [k, d] of Object.entries((body?.decisions && typeof body.decisions === 'object' ? body.decisions : {}) as Record<string, any>).slice(0, 150)) {
    if (typeof k !== 'string' || k.length > 160 || !d || !RESULTS.has(d.result)) continue
    decisions[k] = { result: d.result, ...(str(d.note, 300) ? { note: str(d.note, 300) } : {}), ...(str(d.reason, 300) ? { reason: str(d.reason, 300) } : {}) }
  }
  // different_unit: "a different machine with the same BIOS serial" (Evaluation.shared_serial).
  const review = { decisions, sticker_serial: str(body?.sticker_serial, 40) ?? '', different_unit: typeof body?.different_unit === 'boolean' ? body.different_unit : null, saved_at: new Date().toISOString() }
  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ options: { ...(row.options as object), review } }).eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, saved_at: review.saved_at })
}
