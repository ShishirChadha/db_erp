import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager, bad } from '@/lib/lead-bank/auth'
import { cleanFilters } from '@/lib/lead-bank/filters'

// ---------- PATCH: edit a campaign (or pause it with active:false) ----------
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  if (!b) return bad('Invalid body.')
  const upd: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (b.name !== undefined) { if (!String(b.name).trim()) return bad('Name the campaign.'); upd.name = String(b.name).trim().slice(0, 100) }
  if (b.description !== undefined) upd.description = b.description ? String(b.description).trim().slice(0, 300) : null
  if (b.filters !== undefined) upd.filters = cleanFilters(b.filters)
  if (b.member_ids !== undefined) {
    const members = Array.isArray(b.member_ids) ? b.member_ids.map(String) : []
    if (members.length) {
      const { data: ok } = await supabaseAdmin.from('profiles').select('id').in('id', members).eq('is_active', true)
      if ((ok || []).length !== members.length) return bad('One of the chosen staff is not an active user.')
    }
    upd.member_ids = members
  }
  if (b.batch_size !== undefined) upd.batch_size = Math.max(1, Math.min(200, Number(b.batch_size) || 25))
  if (b.release_after_days !== undefined) upd.release_after_days = Math.max(1, Math.min(90, Number(b.release_after_days) || 7))
  if (b.active !== undefined) upd.active = !!b.active
  const { data, error } = await supabaseAdmin.from('lead_campaigns').update(upd).eq('id', id).select('*').maybeSingle()
  if (error) return bad(error.message, 500)
  if (!data) return bad('Not found.', 404)
  return NextResponse.json(data)
}
