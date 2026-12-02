import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, canEditPage, isManagerOrAbove } from '@/lib/auth/session'

// POST { repair_job_id } -- link a standalone Troubleshoot run to a repair job
// later (the customer's job). Needs the repair_jobs edit grant.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canEditPage(user, 'repair_jobs')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data: row } = await supabaseAdmin.from('qc_agent_sessions').select('id, created_by, options').eq('id', id).maybeSingle()
  if (!row || (row.created_by !== user.id && !isManagerOrAbove(user))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if ((row.options as any)?.mode !== 'troubleshoot') return NextResponse.json({ error: 'Only Troubleshoot runs attach to repair jobs.' }, { status: 400 })

  const body = await req.json().catch(() => ({}))
  const jobId = typeof body?.repair_job_id === 'string' ? body.repair_job_id : ''
  const { data: job } = jobId ? await supabaseAdmin.from('repair_jobs').select('id, job_number').eq('id', jobId).maybeSingle() : { data: null }
  if (!job) return NextResponse.json({ error: 'Repair job not found' }, { status: 404 })

  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ options: { ...(row.options as object), repair_job_id: job.id } }).eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, repair_job_id: job.id, job_number: job.job_number })
}
