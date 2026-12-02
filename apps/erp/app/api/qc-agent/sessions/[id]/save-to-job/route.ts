import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, canEditPage, isManagerOrAbove } from '@/lib/auth/session'
import { logAuditEvent } from '@/lib/audit-log'
import { SESSION_COLUMNS } from '@/lib/qc-agent/session'
import type { SessionRow } from '@/lib/qc-agent/evaluate'
import { diagnose, jobSummary } from '@/lib/qc-agent/troubleshoot'
import { parseBrand, parseModel, platformOf } from '@/lib/qc-agent/parse'

// POST { finish?: boolean } -- write the Troubleshoot result onto its repair
// job: a dated summary APPENDED to solution_description (never replacing what
// staff wrote), the complaints into problem_description and the serial into
// customer_device_serial only when those are blank. finish=true also ends the
// run, so the script on the customer's computer stops.

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canEditPage(user, 'repair_jobs')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('id', id).maybeSingle()
  const row = data as SessionRow | null
  if (!row || (row.created_by !== user.id && !isManagerOrAbove(user))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.options?.mode !== 'troubleshoot') return NextResponse.json({ error: 'Only Troubleshoot runs save to repair jobs.' }, { status: 400 })
  const jobId = row.options?.repair_job_id
  if (!jobId) return NextResponse.json({ error: 'Attach this run to a repair job first.' }, { status: 400 })
  const r = row.hardware_report
  if (!r) return NextResponse.json({ error: 'The computer has not reported yet.' }, { status: 400 })

  const { data: job } = await supabaseAdmin.from('repair_jobs').select('id, job_number, problem_description, solution_description, customer_device_serial').eq('id', jobId).maybeSingle()
  if (!job) return NextResponse.json({ error: 'Repair job not found' }, { status: 404 })

  const cards = diagnose({ report: r, background: row.background_results, interactive: row.interactive_results, live: row.live, complaints: row.options?.complaints, platform: platformOf(r) })
  const brand = parseBrand(r.system?.manufacturer)
  const summary = jobSummary({ code: row.code, device: `${brand} ${parseModel(r, brand)}`.trim(), serial: r.bios?.serial, cards, fixResults: row.background_results?.fix_run?.results })
  const update: Record<string, unknown> = {
    solution_description: job.solution_description ? `${job.solution_description}\n\n${summary}` : summary,
  }
  if (!job.problem_description && cards.length) update.problem_description = `Complaint: ${cards.map((c) => c.label).join(', ')}`
  if (!job.customer_device_serial && r.bios?.serial) update.customer_device_serial = r.bios.serial
  const { error } = await supabaseAdmin.from('repair_jobs').update(update).eq('id', job.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const body = await req.json().catch(() => ({}))
  const savedAt = new Date().toISOString()
  const sessionUpdate: Record<string, unknown> = { options: { ...(row.options as object), saved_to_job_at: savedAt } }
  if (body?.finish === true) Object.assign(sessionUpdate, { status: 'completed', completed_at: savedAt })
  await supabaseAdmin.from('qc_agent_sessions').update(sessionUpdate).eq('id', row.id)

  await logAuditEvent({
    actor: { id: user.id, email: user.email, role: user.role }, actionType: 'update', module: 'repair_jobs', tableName: 'repair_jobs',
    recordId: job.id, recordLabel: job.job_number, reason: `Troubleshoot ${row.code} saved to the job`, metadata: { session_id: row.id, summary },
  })
  return NextResponse.json({ ok: true, job_number: job.job_number, summary, finished: body?.finish === true })
}
