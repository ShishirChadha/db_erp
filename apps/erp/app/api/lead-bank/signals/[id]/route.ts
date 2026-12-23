import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { isManagerOrAbove } from '@/lib/auth/session'
import { notify } from '@/lib/notifications'
import { requireLeadsUser, bad } from '@/lib/lead-bank/auth'
import { SIGNAL_STATUSES } from '@/lib/lead-bank/constants'
import { ingestContacts } from '@/lib/lead-bank/server'

async function load(id: string) {
  const { data } = await supabaseAdmin.from('lead_signals').select('id, url, title, platform, status, activity_id, created_by, contact_id').eq('id', id).maybeSingle()
  return data
}

async function isAssignee(activityId: string | null, userId: string): Promise<boolean> {
  if (!activityId) return false
  const { data } = await supabaseAdmin.from('activity_assignees').select('user_id').eq('activity_id', activityId).eq('user_id', userId).maybeSingle()
  return !!data
}

// ---------- PATCH: {status} (assignee or manager) / {assignee_id} (manager) ----------
// Assigning creates (or re-points) an activities row, related_type 'lead_signal':
// the Activity Hub is the one task system, so the signal shows up there with
// the usual notifications.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireLeadsUser(req)
  if (gate.error) return gate.error
  const s = await load(id)
  if (!s) return bad('Not found.', 404)
  const manager = isManagerOrAbove(gate.user)
  const mine = s.created_by === gate.user.id || (await isAssignee(s.activity_id, gate.user.id))
  if (!manager && !mine) return bad('Unauthorized', 403)
  const b = await req.json().catch(() => null)
  if (!b) return bad('Invalid body.')

  const upd: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (b.status !== undefined) {
    if (!(SIGNAL_STATUSES as readonly string[]).includes(b.status)) return bad('Bad status.')
    upd.status = b.status
    if (s.activity_id && ['replied', 'converted', 'ignored'].includes(b.status)) {
      await supabaseAdmin.from('activities').update({ status: b.status === 'replied' ? 'in_progress' : 'done', updated_at: new Date().toISOString() }).eq('id', s.activity_id)
    }
  }

  if (b.assignee_id !== undefined) {
    if (!manager) return bad('Only a manager or the owner can assign.', 403)
    const assignee = String(b.assignee_id || '')
    const { data: person } = await supabaseAdmin.from('profiles').select('id, is_active').eq('id', assignee).maybeSingle()
    if (!person?.is_active) return bad('Pick an active staff member.')
    let activityId = s.activity_id
    if (!activityId) {
      const { data: act, error } = await supabaseAdmin.from('activities').insert({
        user_id: gate.user.id, created_by: gate.user.id,
        title: `Reply to: ${(s.title || s.url).slice(0, 120)}`,
        description: `Someone posted that they may want a laptop. Open the post, reply from the business account, then mark the signal Replied.\n${s.url}`,
        status: 'pending', priority: 'normal', related_type: 'lead_signal', related_id: id,
      }).select('id').single()
      if (error || !act) return bad(error?.message || 'Could not create the task.', 500)
      activityId = act.id
      upd.activity_id = activityId
    } else {
      await supabaseAdmin.from('activity_assignees').delete().eq('activity_id', activityId)
    }
    await supabaseAdmin.from('activity_assignees').insert({ activity_id: activityId, user_id: assignee, assigned_by: gate.user.id })
    if (s.status === 'new') upd.status = 'working'
    await notify({ recipientId: assignee, type: 'task_assigned', actorId: gate.user.id, activityId, title: 'A buying signal was assigned to you', body: (s.title || s.url).slice(0, 160), link: '/dashboard/leads/signals' })
  }

  const { error } = await supabaseAdmin.from('lead_signals').update(upd).eq('id', id)
  if (error) return bad(error.message, 500)
  return NextResponse.json({ success: true })
}

// ---------- POST {action:'to_bank', name, phone?, email?, note?} ----------
// The person shared their number in reply: they become a consented contact,
// straight into the working user's own "Signal leads" Set.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireLeadsUser(req)
  if (gate.error) return gate.error
  const s = await load(id)
  if (!s) return bad('Not found.', 404)
  const manager = isManagerOrAbove(gate.user)
  if (!manager && s.created_by !== gate.user.id && !(await isAssignee(s.activity_id, gate.user.id))) return bad('Unauthorized', 403)
  const b = await req.json().catch(() => null)
  if (b?.action !== 'to_bank') return bad('Unknown action.')
  if (!b.name || !String(b.name).trim()) return bad('Name is required.')
  if (!b.phone && !b.email) return bad('Add the phone number or email they shared.')

  const res = await ingestContacts([{
    name: String(b.name).trim(), phone: b.phone || null, email: b.email || null,
    party_type: b.party_type === 'business' ? 'business' : 'individual', consented: true,
    note: b.note ? String(b.note).slice(0, 280) : `Replied to our message on ${s.platform}`, url: s.url,
  }], 'signal', null)
  if (res.suppressed) return bad('That number/email is on the do-not-contact list.', 409)
  const contactId = res.new_ids[0] || res.dup_ids[0]
  if (!contactId) return bad('That phone number or email is not valid.')

  // The working user's own Set for leads that came from signals.
  const { data: me } = await supabaseAdmin.from('profiles').select('full_name').eq('id', gate.user.id).maybeSingle()
  let { data: set } = await supabaseAdmin.from('lead_sets').select('id').eq('current_assignee_id', gate.user.id).eq('source_type', 'bank').is('campaign_id', null).eq('status', 'active').eq('is_deleted', false).ilike('name', 'Signal leads%').limit(1).maybeSingle()
  if (!set) {
    const { data: created, error } = await supabaseAdmin.from('lead_sets').insert({
      name: `Signal leads · ${me?.full_name || 'staff'}`.slice(0, 120), description: 'People who replied to a buying signal', source_type: 'bank',
      current_assignee_id: gate.user.id, created_by: gate.user.id,
    }).select('id').single()
    if (error || !created) return bad(error?.message || 'Could not create the Set.', 500)
    set = created
    await supabaseAdmin.from('lead_set_assignment_history').insert({ set_id: created.id, assignee_id: gate.user.id, assigned_by: gate.user.id })
  }

  const { data: c } = await supabaseAdmin.from('lead_contacts').select('id, name, phone_display, phone_norm, email_norm, note, bank_status, current_set_id').eq('id', contactId).maybeSingle()
  if (!c) return bad('Could not find the contact just added.', 500)
  if (c.bank_status === 'in_set' && c.current_set_id && c.current_set_id !== set.id) return bad('This person is already on another caller\'s list.', 409)
  const { data: lead, error: leadErr } = await supabaseAdmin.from('leads').insert({
    set_id: set.id, name: c.name, phone: c.phone_display || c.phone_norm, email: c.email_norm, external_identifier: c.note,
    status: 'New', created_by: gate.user.id, contact_id: c.id,
  }).select('id').single()
  if (leadErr) return bad(leadErr.message, 500)
  await supabaseAdmin.from('lead_contacts').update({ bank_status: 'in_set', current_set_id: set.id, in_set_since: new Date().toISOString() }).eq('id', c.id)
  await supabaseAdmin.from('lead_signals').update({ contact_id: c.id, status: 'converted', updated_at: new Date().toISOString() }).eq('id', id)
  return NextResponse.json({ success: true, set_id: set.id, lead_id: lead.id }, { status: 201 })
}
