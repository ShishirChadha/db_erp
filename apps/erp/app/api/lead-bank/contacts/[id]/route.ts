import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager, bad } from '@/lib/lead-bank/auth'
import { logAuditEvent } from '@/lib/audit-log'

// ---------- GET: one contact with where it was found and every touch ----------
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const [{ data: contact }, { data: sources }, { data: leads }] = await Promise.all([
    supabaseAdmin.from('lead_contacts').select('*, locality:lead_localities ( id, name, city ), category:lead_categories ( id, name )').eq('id', id).maybeSingle(),
    supabaseAdmin.from('lead_contact_sources').select('id, source, url, seen_at').eq('contact_id', id).order('seen_at', { ascending: false }).limit(30),
    supabaseAdmin.from('leads').select('id, set_id, status, created_at, is_deleted, set:lead_sets ( name, current_assignee:profiles!lead_sets_current_assignee_id_fkey ( full_name ) )').eq('contact_id', id).order('created_at', { ascending: false }),
  ])
  if (!contact) return bad('Not found.', 404)
  const leadIds = (leads || []).map((l) => l.id)
  const { data: touches } = leadIds.length
    ? await supabaseAdmin.from('lead_touches').select('id, channel, outcome, note, created_at, author:profiles!lead_touches_created_by_fkey ( full_name )').in('lead_id', leadIds).order('created_at', { ascending: false }).limit(100)
    : { data: [] }
  return NextResponse.json({ contact, sources: sources || [], leads: leads || [], touches: touches || [] })
}

// ---------- PATCH: correct classification / the real size band after a call ----------
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  if (!b) return bad('Invalid body.')
  const upd: Record<string, unknown> = {}
  if (b.name !== undefined) { if (!String(b.name).trim()) return bad('Name cannot be empty.'); upd.name = String(b.name).trim().slice(0, 200) }
  for (const k of ['contact_person', 'website', 'address', 'pincode', 'city', 'note', 'size_band_actual'] as const) {
    if (b[k] !== undefined) upd[k] = b[k] ? String(b[k]).trim().slice(0, 300) : null
  }
  for (const k of ['locality_id', 'category_id'] as const) if (b[k] !== undefined) upd[k] = b[k] || null
  if (b.party_type !== undefined) { if (!['business', 'individual'].includes(b.party_type)) return bad('Bad type.'); upd.party_type = b.party_type }
  if (b.size_est !== undefined) { if (b.size_est && !['micro', 'small', 'medium', 'large'].includes(b.size_est)) return bad('Bad size.'); upd.size_est = b.size_est || null }
  if (Object.keys(upd).length === 0) return bad('Nothing to change.')
  const { error } = await supabaseAdmin.from('lead_contacts').update(upd).eq('id', id).is('erased_at', null)
  if (error) return bad(error.message, 500)
  return NextResponse.json({ success: true })
}

// ---------- POST {action: 'erase'}: someone asked us to delete their data ----------
// Wipes name/number/email/address everywhere (bank + their Lead Set rows) and
// keeps only the hashed number/email in the suppression list, so they are
// never fetched or called again.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  if (b?.action !== 'erase') return bad('Unknown action.')
  const { data: c } = await supabaseAdmin.from('lead_contacts').select('id, name').eq('id', id).maybeSingle()
  if (!c) return bad('Not found.', 404)
  const { error } = await supabaseAdmin.rpc('erase_lead_contact', { p_id: id, p_actor: gate.user.id })
  if (error) return bad(error.message, 500)
  await logAuditEvent({
    actor: { id: gate.user.id, email: gate.user.email, role: gate.user.role },
    actionType: 'update', module: 'leads', tableName: 'lead_contacts', recordId: id, recordLabel: 'erased on request',
    reason: b.reason ? String(b.reason).slice(0, 300) : 'Erase on request',
  })
  return NextResponse.json({ success: true })
}
