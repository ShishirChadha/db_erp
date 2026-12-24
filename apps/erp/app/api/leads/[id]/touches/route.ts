import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getLeadSetOrNull, isCurrentHolderOrManager } from '@/lib/leads'
import { requireLeadsUser, bad } from '@/lib/lead-bank/auth'
import { isManagerOrAbove } from '@/lib/auth/session'
import { TOUCH_CHANNELS, TOUCH_OUTCOMES, callerNote } from '@/lib/lead-bank/constants'
import { getLeadBankConfig, istMidnightIso } from '@/lib/lead-bank/server'

async function loadLead(id: string) {
  const { data: lead } = await supabaseAdmin.from('leads')
    .select('id, set_id, name, phone, email, contact_id').eq('id', id).eq('is_deleted', false).maybeSingle()
  if (!lead) return null
  const set = await getLeadSetOrNull(lead.set_id)
  return set ? { lead, set } : null
}

async function callsToday(userId: string): Promise<number> {
  const { count } = await supabaseAdmin.from('lead_touches').select('id', { count: 'exact', head: true })
    .eq('created_by', userId).eq('channel', 'call').gte('created_at', istMidnightIso())
  return count || 0
}

// ---------- GET: this lead's touches, where its number came from, pitch templates ----------
// Visible to whoever holds the Set (or a manager). Where a lead came from
// (source, the page we found it on, its website link) is for managers and
// the owner only (owner, 2026-12-24): a caller gets the lead, not our
// sources. Nothing cost-related is ever sent.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireLeadsUser(req)
  if (gate.error) return gate.error
  const found = await loadLead(id)
  if (!found) return bad('Lead not found.', 404)
  if (!isCurrentHolderOrManager(gate.user, found.set)) return bad('Unauthorized', 403)

  const [{ data: touches }, cfg, today] = await Promise.all([
    supabaseAdmin.from('lead_touches').select('id, channel, outcome, note, created_at, created_by, author:profiles!lead_touches_created_by_fkey ( full_name )')
      .eq('lead_id', id).order('created_at', { ascending: false }).limit(50),
    getLeadBankConfig().catch(() => null),
    callsToday(gate.user.id),
  ])

  let contact: any = null
  if (found.lead.contact_id) {
    const { data: c } = await supabaseAdmin.from('lead_contacts')
      .select('id, source, note, website, party_type, phone_kind, attempts, last_outcome, size_est, size_basis, size_band_actual, existing_customer_id, consented, locality:lead_localities ( name, city ), category:lead_categories ( name )')
      .eq('id', found.lead.contact_id).maybeSingle()
    const { data: sources } = await supabaseAdmin.from('lead_contact_sources')
      .select('source, url, seen_at').eq('contact_id', found.lead.contact_id).order('seen_at', { ascending: true }).limit(10)
    const full = isManagerOrAbove(gate.user)
    contact = !c ? null : full
      ? { ...c, bought_before: c.source === 'customer', sources: (sources || []).filter((s) => !s.url || /^https?:\/\//.test(s.url)) }
      : { ...c, source: null, website: null, sources: [], bought_before: c.source === 'customer', note: callerNote(c.note) }
  }

  const { data: me } = await supabaseAdmin.from('profiles').select('full_name').eq('id', gate.user.id).maybeSingle()
  return NextResponse.json({
    touches: (touches || []).map((t: any) => ({ ...t, author_name: t.author?.full_name || null, author: undefined })),
    contact,
    show_source: isManagerOrAbove(gate.user),
    pitch: cfg ? { whatsapp: cfg.pitch_whatsapp, email_subject: cfg.pitch_email_subject, email_body: cfg.pitch_email_body } : null,
    staff_name: me?.full_name || null,
    calls_today: today,
    call_cap: cfg?.employee_daily_call_cap ?? null,
  })
}

// ---------- POST: record one call / WhatsApp / email and its outcome ----------
// The trigger (trg_lead_touch_rollup) moves the lead's status and the bank
// contact's cooldown / suppression; nothing here writes those directly.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireLeadsUser(req)
  if (gate.error) return gate.error
  const found = await loadLead(id)
  if (!found) return bad('Lead not found.', 404)
  if (!isCurrentHolderOrManager(gate.user, found.set)) return bad('Unauthorized', 403)

  const body = await req.json().catch(() => null)
  const channel = String(body?.channel || '')
  const outcome = String(body?.outcome || '')
  if (!(TOUCH_CHANNELS as readonly string[]).includes(channel)) return bad('Pick how you contacted them.')
  if (!(TOUCH_OUTCOMES as readonly string[]).includes(outcome)) return bad('Pick what happened.')
  const note = body?.note ? String(body.note).trim().slice(0, 1000) : null

  const { data: touch, error } = await supabaseAdmin.from('lead_touches').insert({
    lead_id: id, contact_id: found.lead.contact_id, channel, outcome, note, created_by: gate.user.id,
  }).select('id, channel, outcome, note, created_at').single()
  if (error || !touch) return bad(error?.message || 'Could not save.', 500)

  const [{ data: lead }, today, cfg] = await Promise.all([
    supabaseAdmin.from('leads').select('status').eq('id', id).maybeSingle(),
    callsToday(gate.user.id),
    getLeadBankConfig().catch(() => null),
  ])
  return NextResponse.json({ success: true, touch, status: lead?.status, calls_today: today, call_cap: cfg?.employee_daily_call_cap ?? null }, { status: 201 })
}
