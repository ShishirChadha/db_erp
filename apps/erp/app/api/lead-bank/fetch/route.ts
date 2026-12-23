import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager, bad } from '@/lib/lead-bank/auth'
import { FETCH_SOURCES, type FetchSourceKey } from '@/lib/lead-bank/constants'
import { FETCH_COLUMNS, continueFetch, initialCursor, isClaudeSource } from '@/lib/lead-bank/fetch-runner'
import { assertClaudeBudget, getLeadBankConfig } from '@/lib/lead-bank/server'
import { logAuditEvent } from '@/lib/audit-log'

export const maxDuration = 120

// ---------- GET: fetch history (newest first) ----------
export async function GET(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const { data, error } = await supabaseAdmin.from('lead_fetches')
    .select(`${FETCH_COLUMNS}, starter:profiles!lead_fetches_started_by_fkey ( full_name )`)
    .order('started_at', { ascending: false }).limit(40)
  if (error) return bad(error.message, 500)
  return NextResponse.json((data || []).map((f: any) => ({ ...f, started_by_name: f.starter?.full_name || null, starter: undefined })))
}

// ---------- POST: start a fetch (someone pressed Fetch) and run its first step ----------
export async function POST(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const body = await req.json().catch(() => null)
  const source = String(body?.source || '') as FetchSourceKey
  if (!FETCH_SOURCES.some((s) => s.key === source)) return bad('Pick a source.')
  const params = body?.params && typeof body.params === 'object' ? body.params : {}

  let cursor: any
  try {
    cursor = await initialCursor(source, params)
    if (isClaudeSource(source)) await assertClaudeBudget(await getLeadBankConfig())
  } catch (e: any) {
    return bad(String(e?.message || e))
  }

  const { data: running } = await supabaseAdmin.from('lead_fetches').select('id').eq('source', source).eq('status', 'running')
    .gte('started_at', new Date(Date.now() - 6 * 3600_000).toISOString()).limit(1)
  if (running?.length) return bad('A fetch from this source is already running. Continue or stop it first.', 409)

  const { data: f, error } = await supabaseAdmin.from('lead_fetches')
    .insert({ source, params, cursor, started_by: gate.user.id, message: 'Starting…' })
    .select('id').single()
  if (error || !f) return bad(error?.message || 'Could not start.', 500)

  await logAuditEvent({
    actor: { id: gate.user.id, email: gate.user.email, role: gate.user.role },
    actionType: 'create', module: 'leads', tableName: 'lead_fetches', recordId: f.id, recordLabel: source, metadata: { params },
  })

  const row = await continueFetch(f.id)
  return NextResponse.json(row, { status: 201 })
}
