import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { isManagerOrAbove } from '@/lib/auth/session'
import { requireLeadsUser, bad } from '@/lib/lead-bank/auth'
import { SIGNAL_PLATFORMS, SIGNAL_STATUSES } from '@/lib/lead-bank/constants'
import { assertClaudeBudget, getLeadBankConfig } from '@/lib/lead-bank/server'
import { canonicalUrl } from '@/lib/lead-bank/claude'
import { feedSignals, redditFeedUrls, searchSignalsWithClaude, youtubeSignals, type SignalRow } from '@/lib/lead-bank/signals/sources'
import { expireYoutubeSignals, saveSignals } from '@/lib/lead-bank/signals/store'

export const maxDuration = 120

const SELECT = 'id, url, platform, kind, title, snippet, company, author_handle, keyword, locality_guess, posted_at, found_at, intent_score, reason, status, contact_id, activity_id, expires_at, updated_at'

// ---------- GET: the inbox ----------
// Manager/owner: everything. Employee: only signals assigned to them (an
// activity they are an assignee of) plus ones they added themselves.
export async function GET(req: NextRequest) {
  const gate = await requireLeadsUser(req)
  if (gate.error) return gate.error
  await expireYoutubeSignals()
  const sp = new URL(req.url).searchParams
  let q = supabaseAdmin.from('lead_signals').select(SELECT, { count: 'exact' })
  const status = sp.get('status')
  if (status && (SIGNAL_STATUSES as readonly string[]).includes(status)) q = q.eq('status', status)
  else if (status === 'open') q = q.in('status', ['new', 'working'])
  if (sp.get('platform')) q = q.eq('platform', sp.get('platform')!)

  if (!isManagerOrAbove(gate.user) || sp.get('mine') === '1') {
    const { data: mine } = await supabaseAdmin.from('activity_assignees').select('activity_id, activities!inner ( related_type )').eq('user_id', gate.user.id).eq('activities.related_type', 'lead_signal')
    const ids = (mine || []).map((m: any) => m.activity_id)
    q = ids.length ? q.or(`activity_id.in.(${ids.join(',')}),created_by.eq.${gate.user.id}`) : q.eq('created_by', gate.user.id)
  }
  const { data, error, count } = await q.order('found_at', { ascending: false }).limit(200)
  if (error) return bad(error.message, 500)

  // Who each signal is assigned to (from its activity).
  const actIds = (data || []).map((s) => s.activity_id).filter(Boolean) as string[]
  const assignee = new Map<string, { id: string; name: string | null }>()
  if (actIds.length) {
    const { data: rows } = await supabaseAdmin.from('activity_assignees').select('activity_id, user_id').in('activity_id', actIds)
    const userIds = [...new Set((rows || []).map((r) => r.user_id))]
    const { data: people } = userIds.length ? await supabaseAdmin.from('profiles').select('id, full_name').in('id', userIds) : { data: [] }
    const nameOf = new Map((people || []).map((p: any) => [p.id, p.full_name as string | null]))
    for (const r of rows || []) assignee.set(r.activity_id, { id: r.user_id, name: nameOf.get(r.user_id) ?? null })
  }
  return NextResponse.json({ data: (data || []).map((s) => ({ ...s, assignee: s.activity_id ? assignee.get(s.activity_id) || null : null })), total: count || 0 })
}

// ---------- POST: find signals (button) or add one by hand ----------
// {source:'claude', platforms[], keywords[], locality, days}  -- manager, Claude ₹ per click
// {source:'youtube', keywords[], days}                         -- manager, free API quota
// {source:'feeds'}                                             -- manager, free
// {source:'manual', url, title?, note?}                        -- anyone on the Leads page
export async function POST(req: NextRequest) {
  const gate = await requireLeadsUser(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  const source = String(b?.source || '')

  if (source === 'manual') {
    let url: string
    try { url = canonicalUrl(new URL(String(b?.url || '')).toString()) } catch { return bad('Paste the full link to the post (https://…).') }
    if (!/^https:\/\//.test(url)) return bad('Paste the full link to the post (https://…).')
    const host = new URL(url).hostname.replace(/^www\./, '')
    const platform = SIGNAL_PLATFORMS.find((p) => p.domains.some((d) => host === d || host.endsWith(`.${d}`)))?.key || (/youtube\.com|youtu\.be/.test(host) ? 'youtube' : host)
    const n = await saveSignals([{
      url, platform, kind: 'manual', title: b?.title ? String(b.title).slice(0, 300) : null, snippet: b?.note ? String(b.note).slice(0, 600) : null,
      author_handle: b?.author ? String(b.author).slice(0, 120) : null, keyword: null, locality_guess: b?.locality ? String(b.locality).slice(0, 120) : null,
      posted_at: null, intent_score: 70, reason: 'Added by hand', expires_at: null,
    }], null, gate.user.id)
    return n ? NextResponse.json({ added: 1 }, { status: 201 }) : bad('That link is already in the inbox.', 409)
  }

  if (!isManagerOrAbove(gate.user)) return bad('Only a manager or the owner can run a search.', 403)
  const cfg = await getLeadBankConfig()
  const keywords = (Array.isArray(b?.keywords) && b.keywords.length ? b.keywords : cfg.signal_keywords).map((k: unknown) => String(k).trim()).filter(Boolean).slice(0, 8)
  const days = [7, 14, 30, 60].includes(Number(b?.days)) ? Number(b.days) : 30

  const { data: f } = await supabaseAdmin.from('lead_fetches').insert({
    source: source === 'claude' ? 'signals_claude' : `signals_${source}`, params: { ...b }, status: 'running', started_by: gate.user.id, message: 'Searching…',
  }).select('id').single()
  const finish = (patch: Record<string, unknown>) => f && supabaseAdmin.from('lead_fetches').update({ finished_at: new Date().toISOString(), ...patch }).eq('id', f.id)

  try {
    let rows: SignalRow[] = []
    let cost = 0
    let note = ''
    if (source === 'claude') {
      await assertClaudeBudget(cfg)
      const platforms = Array.isArray(b?.platforms) ? b.platforms.map(String) : []
      const r = await searchSignalsWithClaude({ model: cfg.claude_model, platforms, keywords, locality: String(b?.locality || '').slice(0, 120), days })
      rows = r.rows; cost = r.costInr
      note = r.dropped ? ` (${r.dropped} without a real link dropped)` : ''
    } else if (source === 'youtube') {
      await expireYoutubeSignals()
      const ytKeywords = (Array.isArray(b?.keywords) && b.keywords.length ? b.keywords : cfg.youtube_keywords).map((k: unknown) => String(k).trim()).filter(Boolean).slice(0, 4)
      for (const k of ytKeywords) rows.push(...(await youtubeSignals(k, days)).rows)
    } else if (source === 'feeds') {
      const feeds = cfg.alert_feeds.map((u) => ({ url: u, keyword: null as string | null }))
      if (cfg.reddit_rss_enabled) feeds.push(...redditFeedUrls(keywords))
      if (feeds.length === 0) throw new Error('No feeds set up yet. Paste Google Alerts RSS links in Lead Bank settings.')
      for (const feed of feeds) {
        try { rows.push(...(await feedSignals(feed.url, feed.keyword))) } catch { /* one dead feed doesn't stop the rest */ }
      }
    } else {
      throw new Error('Unknown source.')
    }
    const added = await saveSignals(rows, f?.id || null, gate.user.id)
    const msg = `${rows.length} posts found, ${added} new in the inbox${note}.`
    await finish({ status: 'done', found: rows.length, new_count: added, already_in_bank: rows.length - added, cost_inr: cost, message: msg })
    return NextResponse.json({ found: rows.length, added, cost_inr: cost, message: msg })
  } catch (e: any) {
    const msg = String(e?.message || e).slice(0, 500)
    await finish({ status: 'failed', error: msg, message: msg })
    return bad(msg, /limit/.test(msg) ? 402 : 400)
  }
}
