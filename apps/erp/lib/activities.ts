import { supabaseAdmin } from './supabase/service'
import type { SessionUser } from './auth/session'

export const ACTIVITY_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export const ACTIVITY_STATUSES = ['pending', 'in_progress', 'done', 'cancelled'] as const
export const ACTIVITY_RELATED_TYPES = [
  'customer', 'sale', 'purchase_order', 'asset', 'repair_job', 'invoice', 'vendor',
  'recurring_expense', 'marketing_asset', 'rental_agreement', 'leave_request', 'lead', 'lead_signal',
] as const

// Fixed palette rather than free-text emoji -- keeps reactions lightweight and
// consistent, matches the "don't over-engineer" guidance for this feature.
export const ALLOWED_REACTIONS = ['👍', '❤️', '🎉', '👀', '🚀', '✅'] as const

// Activity Hub tags are a mandated pick-list, not free text -- backed by the
// generic custom_options table (category 'activity_tags') like every other
// owner-curated dropdown in the app, except only the owner can add a new value
// here (enforced in /api/custom-options's POST) rather than any signed-in user.
export const ACTIVITY_TAG_CATEGORY = 'activity_tags'

export async function areValidTags(tags: string[]): Promise<boolean> {
  if (tags.length === 0) return true
  const { data } = await supabaseAdmin
    .from('custom_options').select('value')
    .eq('category', ACTIVITY_TAG_CATEGORY).eq('is_active', true)
  const allowed = new Set((data || []).map((o) => o.value))
  return tags.every((t) => allowed.has(t))
}

export interface DescriptionTable {
  columns: string[]
  rows: string[][]
}

// A small ad hoc table pasted (or built) directly under a task's Description --
// e.g. serial numbers + models pasted from Excel, with a "Status" column added
// afterward. `null` means no table. Anything else must be this exact shape
// (every row the same width as columns) or it's rejected -- this is jsonb with
// no DB-level CHECK constraint, so the API layer is the only shape guarantee.
export function normalizeDescriptionTable(value: unknown): DescriptionTable | null | 'invalid' {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object') return 'invalid'
  const v = value as { columns?: unknown; rows?: unknown }
  if (!Array.isArray(v.columns) || !v.columns.every((c) => typeof c === 'string')) return 'invalid'
  if (!Array.isArray(v.rows) || !v.rows.every((r) => Array.isArray(r) && r.length === (v.columns as unknown[]).length && r.every((c) => typeof c === 'string'))) {
    return 'invalid'
  }
  if (v.columns.length === 0) return null
  return { columns: v.columns as string[], rows: v.rows as string[][] }
}

// PostgREST `.or()` filter string expressing "created by me OR assigned to me
// OR watching it". Owners pass no filter at all (see call sites) since they
// see every task. Watching is a lighter-weight "CC" relationship (see
// activity_watchers) -- it grants visibility only, never "this is my work".
export async function buildOwnVisibilityFilter(userId: string): Promise<string> {
  const [{ data: assigneeRows }, { data: watcherRows }] = await Promise.all([
    supabaseAdmin.from('activity_assignees').select('activity_id').eq('user_id', userId),
    supabaseAdmin.from('activity_watchers').select('activity_id').eq('user_id', userId),
  ])
  const visibleIds = [
    ...(assigneeRows || []).map((r) => r.activity_id),
    ...(watcherRows || []).map((r) => r.activity_id),
  ]
  return visibleIds.length > 0
    ? `created_by.eq.${userId},id.in.(${visibleIds.join(',')})`
    : `created_by.eq.${userId}`
}

export async function canSeeActivity(
  sessionUser: SessionUser,
  activityId: string,
  createdBy: string
): Promise<boolean> {
  if (sessionUser.role === 'owner') return true
  if (createdBy === sessionUser.id) return true
  const [{ data: assignee }, { data: watcher }] = await Promise.all([
    supabaseAdmin.from('activity_assignees').select('id')
      .eq('activity_id', activityId).eq('user_id', sessionUser.id).maybeSingle(),
    supabaseAdmin.from('activity_watchers').select('id')
      .eq('activity_id', activityId).eq('user_id', sessionUser.id).maybeSingle(),
  ])
  return !!assignee || !!watcher
}

export async function getProfileMap(ids: string[]): Promise<Map<string, { full_name: string | null; email?: string }>> {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)))
  if (uniqueIds.length === 0) return new Map()
  const { data } = await supabaseAdmin.from('profiles').select('id, full_name').in('id', uniqueIds)
  return new Map((data || []).map((p) => [p.id, { full_name: p.full_name }]))
}

// Assignees and watchers alike must be active users who could actually open
// the Activity Hub -- otherwise a task could be "assigned"/"watched" by
// someone who can never see it.
export async function areValidUsers(userIds: string[]): Promise<boolean> {
  if (userIds.length === 0) return true
  const { data } = await supabaseAdmin
    .from('profiles').select('id, role, allowed_pages, is_active').in('id', userIds)
  if (!data || data.length !== userIds.length) return false
  return data.every((p) => p.is_active && (p.role === 'owner' || (p.allowed_pages || []).includes('activities')))
}

// Retained as an alias -- "assignee" is the more familiar name at most call sites.
export const areValidAssignees = areValidUsers

async function groupByActivity(table: 'activity_assignees' | 'activity_watchers', activityIds: string[]) {
  if (activityIds.length === 0) return new Map<string, string[]>()
  const { data } = await supabaseAdmin.from(table).select('activity_id, user_id').in('activity_id', activityIds)
  const map = new Map<string, string[]>()
  for (const row of data || []) {
    const list = map.get(row.activity_id) || []
    list.push(row.user_id)
    map.set(row.activity_id, list)
  }
  return map
}

export function getAssigneesForActivities(activityIds: string[]) {
  return groupByActivity('activity_assignees', activityIds)
}

export function getWatchersForActivities(activityIds: string[]) {
  return groupByActivity('activity_watchers', activityIds)
}

// {total, done} per activity -- used for the list view's "2/4" checklist badge
// without fetching every item's full text.
export async function getChecklistCountsForActivities(activityIds: string[]) {
  const map = new Map<string, { total: number; done: number }>()
  if (activityIds.length === 0) return map
  const { data } = await supabaseAdmin
    .from('activity_checklist_items').select('activity_id, is_done').in('activity_id', activityIds)
  for (const row of data || []) {
    const counts = map.get(row.activity_id) || { total: 0, done: 0 }
    counts.total += 1
    if (row.is_done) counts.done += 1
    map.set(row.activity_id, counts)
  }
  return map
}
