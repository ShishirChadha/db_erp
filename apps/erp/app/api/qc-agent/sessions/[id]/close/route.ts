import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { AUTO_CHECK_PAGES, canSeeRun, isExpired } from '@/lib/qc-agent/session'

// POST { action } for a "Check only" run (a pen drive's option 2):
//   'close'    -- finished looking: close the run with no stock entry. The code
//                 dies (the laptop's script stops), the results stay viewable.
//   'to_entry' -- it turned out to be one to stock in: make it a normal run,
//                 so the usual Stock in + Save QC appears.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, AUTO_CHECK_PAGES)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await req.json().catch(() => ({}))
  const action = body?.action
  if (action !== 'close' && action !== 'to_entry') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })

  const { data: row } = await supabaseAdmin.from('qc_agent_sessions').select('id, created_by, status, expires_at, options').eq('id', id).maybeSingle()
  if (!row || !canSeeRun(user, row)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!(row.options as any)?.check_only) return NextResponse.json({ error: 'Only a "Check only" run can be closed this way.' }, { status: 400 })
  if (row.status === 'completed') return NextResponse.json({ error: 'This check is already closed.' }, { status: 409 })

  if (action === 'close') {
    const { error } = await supabaseAdmin.from('qc_agent_sessions')
      .update({ status: 'completed', completed_at: new Date().toISOString() }).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }
  if (isExpired(row as any)) return NextResponse.json({ error: 'This check has expired. Run the line again on the laptop and choose 1.' }, { status: 409 })
  if (!hasPageAccess(user, 'new_entry')) return NextResponse.json({ error: 'Stocking in needs New Entry access.' }, { status: 403 })
  const { error } = await supabaseAdmin.from('qc_agent_sessions')
    .update({ options: { ...(row.options as object), check_only: false, usb_purpose: 'entry' } }).eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
