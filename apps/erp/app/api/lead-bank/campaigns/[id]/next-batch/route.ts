import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { isManagerOrAbove } from '@/lib/auth/session'
import { notify } from '@/lib/notifications'
import { requireLeadsUser, bad } from '@/lib/lead-bank/auth'
import { isLeadWorked } from '@/lib/leads'

// ---------- POST: "Get next N" ----------
// An employee draws for themselves from a campaign they belong to, once at
// least 80% of what they already hold from it is worked. A manager can draw
// for any member (assignee_id) at any time. draw_lead_batch first returns
// the caller's untouched old leads to the bank, then hands out the best-
// scored available contacts; two parallel draws never share a number.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const gate = await requireLeadsUser(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => ({}))

  const { data: camp } = await supabaseAdmin.from('lead_campaigns').select('id, name, member_ids, batch_size, active').eq('id', id).maybeSingle()
  if (!camp || !camp.active) return bad('This campaign is not active.', 404)

  const manager = isManagerOrAbove(gate.user)
  const assignee = manager && b?.assignee_id ? String(b.assignee_id) : gate.user.id
  if (!(camp.member_ids || []).includes(assignee)) {
    return bad(manager ? 'That person is not a member of this campaign. Add them in the campaign first.' : 'You are not a member of this campaign.', 403)
  }

  if (!manager) {
    const { data: sets } = await supabaseAdmin.from('lead_sets').select('id').eq('campaign_id', id).eq('current_assignee_id', assignee).eq('status', 'active').eq('is_deleted', false)
    const setIds = (sets || []).map((s) => s.id)
    if (setIds.length) {
      const { data: rows } = await supabaseAdmin.from('leads').select('status, activity_id').in('set_id', setIds).eq('is_deleted', false)
      const total = (rows || []).length
      const worked = (rows || []).filter((r) => isLeadWorked(r as any)).length
      if (total > 0 && worked / total < 0.8) {
        return bad(`Work through your current list first: ${worked} of ${total} done (80% needed before the next batch).`, 409)
      }
    }
  }

  const limit = Math.max(1, Math.min(200, Number(b?.limit) || camp.batch_size || 25))
  const { data, error } = await supabaseAdmin.rpc('draw_lead_batch', { p_campaign: id, p_assignee: assignee, p_limit: limit, p_actor: gate.user.id })
  if (error) return bad(error.message, 500)
  const r = data as { set_id: string; added: number; released: number; cap_reached: boolean }

  if (assignee !== gate.user.id && r.added > 0) {
    await notify({ recipientId: assignee, type: 'task_assigned', actorId: gate.user.id, title: `${r.added} new leads from "${camp.name}"`, link: `/dashboard/leads?set=${r.set_id}` })
  }
  return NextResponse.json(r)
}
