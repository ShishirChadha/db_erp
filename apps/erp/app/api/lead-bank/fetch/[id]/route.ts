import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager, bad } from '@/lib/lead-bank/auth'
import { FETCH_COLUMNS, continueFetch, isClaudeSource } from '@/lib/lead-bank/fetch-runner'
import { assertClaudeBudget, getLeadBankConfig } from '@/lib/lead-bank/server'

export const maxDuration = 120

// ---------- POST {action: 'continue' | 'stop'} ----------
// 'continue' runs one more short step; the Lead Bank page keeps calling it
// while the fetch is running and the page is open. Nothing runs by itself.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const body = await req.json().catch(() => null)
  const action = String(body?.action || 'continue')

  const { data: f } = await supabaseAdmin.from('lead_fetches').select(FETCH_COLUMNS).eq('id', id).maybeSingle()
  if (!f) return bad('Fetch not found.', 404)

  if (action === 'stop') {
    if (f.status === 'running') {
      await supabaseAdmin.from('lead_fetches').update({ status: 'stopped', finished_at: new Date().toISOString(), message: `${f.message || ''} Stopped.`.trim() }).eq('id', id)
    }
    const { data: after } = await supabaseAdmin.from('lead_fetches').select(FETCH_COLUMNS).eq('id', id).maybeSingle()
    return NextResponse.json(after)
  }
  if (action !== 'continue') return bad('Unknown action.')
  if (f.status !== 'running') return NextResponse.json(f)
  if (isClaudeSource(f.source)) {
    try { await assertClaudeBudget(await getLeadBankConfig()) } catch (e: any) {
      await supabaseAdmin.from('lead_fetches').update({ message: String(e?.message || e) }).eq('id', id)
      return bad(String(e?.message || e), 402)
    }
  }
  return NextResponse.json(await continueFetch(id))
}
