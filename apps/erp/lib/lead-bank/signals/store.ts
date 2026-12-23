// Saving Intent Signals and the YouTube 30-day rule. Server-only.
import { supabaseAdmin } from '@/lib/supabase/service'
import type { SignalRow } from './sources'

/** Inserts new signals (a URL already in the inbox is skipped). Returns how many were new. */
export async function saveSignals(rows: SignalRow[], fetchId: string | null, userId: string): Promise<number> {
  if (rows.length === 0) return 0
  const unique = [...new Map(rows.map((r) => [r.url, r])).values()]
  const { data: existing } = await supabaseAdmin.from('lead_signals').select('url').in('url', unique.map((r) => r.url))
  const have = new Set((existing || []).map((r) => r.url))
  const fresh = unique.filter((r) => !have.has(r.url))
  if (fresh.length === 0) return 0
  const { error } = await supabaseAdmin.from('lead_signals').upsert(
    fresh.map((r) => ({ ...r, fetch_id: fetchId, created_by: userId })),
    { onConflict: 'url', ignoreDuplicates: true },
  )
  if (error) throw new Error(error.message)
  return fresh.length
}

/**
 * YouTube API policy: comment text may not be kept beyond 30 days. Run at
 * read time (opening Signals, or any YouTube search) -- there is no schedule.
 * A signal someone already turned into a contact keeps only its link.
 */
export async function expireYoutubeSignals(): Promise<void> {
  const now = new Date().toISOString()
  await supabaseAdmin.from('lead_signals').delete().lt('expires_at', now).is('contact_id', null).in('status', ['new', 'ignored'])
  await supabaseAdmin.from('lead_signals').update({ snippet: null, author_handle: null, title: 'YouTube comment (text removed after 30 days)', expires_at: null }).lt('expires_at', now)
}
