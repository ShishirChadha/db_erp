import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { AUTO_CHECK_PAGES, canSeeRun } from '@/lib/qc-agent/session'
import { RE_QC_STATUSES } from '@/lib/qc-agent/checklist'

// POST { decisions, sticker_serial, different_unit?, asset_id? } -- the engineer's Pass / Fail / N/A / Skip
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
  const opts = (row.options || {}) as Record<string, any>

  // "Already entered without a serial? It's this one" (Evaluation.serial_less_units):
  // binds the run to that unit, exactly like Auto Test from its page, so Save re-QCs it
  // and fills its serial instead of stocking the machine in a second time.
  // asset_id: null undoes a pick (never a binding made from the unit's own page).
  if (body && 'asset_id' in body) {
    if (body.asset_id === null) {
      if (!opts.picked_unit) return NextResponse.json({ error: 'This check was started from the unit itself.' }, { status: 400 })
      const { asset_id: _a, picked_unit: _p, ...rest } = opts
      const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ options: rest }).eq('id', id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }
    if (typeof body.asset_id !== 'string') return NextResponse.json({ error: 'Bad unit' }, { status: 400 })
    if (opts.asset_id && !opts.picked_unit) return NextResponse.json({ error: 'This check was started from a unit already.' }, { status: 400 })
    // Re-QC of a unit in stock needs the same grant as Auto Test from its page.
    if (!hasPageAccess(user, ['live_stock', 'stock'])) return NextResponse.json({ error: 'Your account cannot QC units already in stock.' }, { status: 403 })
    const { data: unit } = await supabaseAdmin.from('asset_ledger').select('id, status, serial_number, is_deleted').eq('id', body.asset_id).maybeSingle()
    if (!unit || unit.is_deleted) return NextResponse.json({ error: 'Unit not found' }, { status: 404 })
    if (unit.serial_number) return NextResponse.json({ error: 'That unit already has a serial.' }, { status: 400 })
    if (!RE_QC_STATUSES.includes(unit.status)) return NextResponse.json({ error: `That unit is "${unit.status.replace(/_/g, ' ')}" — it isn't with us.` }, { status: 400 })
    const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ options: { ...opts, asset_id: unit.id, picked_unit: true } }).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  const decisions: Record<string, { result: string; note?: string; reason?: string }> = {}
  for (const [k, d] of Object.entries((body?.decisions && typeof body.decisions === 'object' ? body.decisions : {}) as Record<string, any>).slice(0, 150)) {
    if (typeof k !== 'string' || k.length > 160 || !d || !RESULTS.has(d.result)) continue
    decisions[k] = { result: d.result, ...(str(d.note, 300) ? { note: str(d.note, 300) } : {}), ...(str(d.reason, 300) ? { reason: str(d.reason, 300) } : {}) }
  }
  // different_unit: "a different machine with the same BIOS serial" (Evaluation.shared_serial).
  const review = { decisions, sticker_serial: str(body?.sticker_serial, 40) ?? '', different_unit: typeof body?.different_unit === 'boolean' ? body.different_unit : null, saved_at: new Date().toISOString() }
  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ options: { ...opts, review } }).eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, saved_at: review.saved_at })
}
