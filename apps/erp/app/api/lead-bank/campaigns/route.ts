import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { isManagerOrAbove } from '@/lib/auth/session'
import { requireBankManager, requireLeadsUser, bad } from '@/lib/lead-bank/auth'
import { cleanFilters } from '@/lib/lead-bank/filters'

// ---------- GET: managers see every campaign with live counts; an employee
// sees only the campaigns they are a member of (name + batch size, no counts) ----------
export async function GET(req: NextRequest) {
  const gate = await requireLeadsUser(req)
  if (gate.error) return gate.error
  if (!isManagerOrAbove(gate.user) || new URL(req.url).searchParams.get('mine') === '1') {
    const { data } = await supabaseAdmin.from('lead_campaigns').select('id, name, description, batch_size').eq('active', true).contains('member_ids', [gate.user.id]).order('name')
    return NextResponse.json(data || [])
  }
  const { data, error } = await supabaseAdmin.from('lead_campaigns').select('*').order('active', { ascending: false }).order('created_at', { ascending: false })
  if (error) return bad(error.message, 500)
  const withCounts = await Promise.all((data || []).map(async (c) => {
    const { data: n } = await supabaseAdmin.rpc('lead_campaign_available_count', { p_filters: c.filters })
    return { ...c, available: Number(n || 0) }
  }))
  return NextResponse.json(withCounts)
}

// ---------- POST: create a campaign ----------
export async function POST(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  if (!b?.name || !String(b.name).trim()) return bad('Name the campaign.')
  const members = Array.isArray(b.member_ids) ? b.member_ids.map(String) : []
  if (members.length) {
    const { data: ok } = await supabaseAdmin.from('profiles').select('id').in('id', members).eq('is_active', true)
    if ((ok || []).length !== members.length) return bad('One of the chosen staff is not an active user.')
  }
  const { data, error } = await supabaseAdmin.from('lead_campaigns').insert({
    name: String(b.name).trim().slice(0, 100),
    description: b.description ? String(b.description).trim().slice(0, 300) : null,
    filters: cleanFilters(b.filters),
    member_ids: members,
    batch_size: Math.max(1, Math.min(200, Number(b.batch_size) || 25)),
    release_after_days: Math.max(1, Math.min(90, Number(b.release_after_days) || 7)),
    created_by: gate.user.id,
  }).select('*').single()
  if (error) return bad(error.message, 500)
  return NextResponse.json(data, { status: 201 })
}
