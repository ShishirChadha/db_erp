import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager } from '@/lib/lead-bank/auth'
import { claudeSpentTodayInr, getLeadBankConfig, istMidnightIso } from '@/lib/lead-bank/server'
import { apifyUsage } from '@/lib/lead-bank/sources/apify-maps'
import { dataGovKey } from '@/lib/lead-bank/sources/datagov'

async function countWhere(build: (q: any) => any): Promise<number> {
  const { count } = await build(supabaseAdmin.from('lead_contacts').select('id', { count: 'exact', head: true }))
  return count || 0
}

// ---------- GET: everything the Overview pane shows ----------
// Counts are live (never stored). "What to fetch next" is a suggestion list;
// every row in it is a button a person presses -- nothing is fetched by itself.
export async function GET(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error

  const nowIso = new Date().toISOString()
  const [total, available, coolingReady, inSet, resting, converted, suppressed, noContact, withWebsiteUnread] = await Promise.all([
    countWhere((q) => q.is('erased_at', null)),
    countWhere((q) => q.eq('bank_status', 'available').not('phone_norm', 'is', null)),
    countWhere((q) => q.eq('bank_status', 'cooling').lte('cooldown_until', nowIso).not('phone_norm', 'is', null)),
    countWhere((q) => q.eq('bank_status', 'in_set')),
    countWhere((q) => q.eq('bank_status', 'cooling').gt('cooldown_until', nowIso)),
    countWhere((q) => q.eq('bank_status', 'converted')),
    countWhere((q) => q.eq('bank_status', 'suppressed')),
    countWhere((q) => q.is('phone_norm', null).is('email_norm', null).is('erased_at', null)),
    countWhere((q) => q.not('website', 'is', null).is('enriched_at', null).or('phone_norm.is.null,email_norm.is.null')),
  ])

  // Campaign levels: available now + how fast its callers draw (last 7 days).
  const { data: campaigns } = await supabaseAdmin.from('lead_campaigns').select('id, name, filters, member_ids, batch_size, active').eq('active', true).order('created_at', { ascending: false })
  const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString()
  const campaignLevels = await Promise.all((campaigns || []).map(async (c) => {
    const [{ data: avail }, { data: sets }] = await Promise.all([
      supabaseAdmin.rpc('lead_campaign_available_count', { p_filters: c.filters }),
      supabaseAdmin.from('lead_sets').select('id').eq('campaign_id', c.id),
    ])
    let drawnWeek = 0
    const setIds = (sets || []).map((s) => s.id)
    if (setIds.length) {
      const { count } = await supabaseAdmin.from('leads').select('id', { count: 'exact', head: true }).in('set_id', setIds).gte('created_at', weekAgo)
      drawnWeek = count || 0
    }
    const perDay = drawnWeek / 7
    return { id: c.id, name: c.name, members: (c.member_ids || []).length, available: Number(avail || 0), drawn_last_7_days: drawnWeek, days_left: perDay > 0 ? Math.floor(Number(avail || 0) / perDay) : null }
  }))

  // Least recently fetched localities, per free map source.
  const { data: locs } = await supabaseAdmin.from('lead_localities').select('id, name, city, last_fetched').eq('active', true)
  const stale = (src: string) => (locs || [])
    .map((l: any) => ({ id: l.id, name: `${l.name}${l.city ? `, ${l.city}` : ''}`, last: l.last_fetched?.[src] || null }))
    .sort((a, b) => (a.last || '').localeCompare(b.last || ''))
    .slice(0, 4)

  // Newest registration day already fetched from each register.
  const lastRegisterDay = async (source: string) => {
    const { data } = await supabaseAdmin.from('lead_fetches').select('params, status').eq('source', source).eq('status', 'done').order('started_at', { ascending: false }).limit(20)
    return (data || []).map((f: any) => f.params?.date_to || f.params?.date_from).filter(Boolean).sort().pop() || null
  }
  const [mcaLast, udyamLast] = await Promise.all([lastRegisterDay('mca'), lastRegisterDay('udyam')])

  // Conversion by source: how many drawn leads ended Interested / Bought.
  const { data: touchRows } = await supabaseAdmin.from('lead_touches').select('outcome, contact:lead_contacts ( source )').gte('created_at', new Date(Date.now() - 90 * 86400_000).toISOString()).limit(20000)
  const bySource = new Map<string, { touches: number; interested: number; converted: number }>()
  for (const t of touchRows || []) {
    const s = (t as any).contact?.source || 'unknown'
    const r = bySource.get(s) || { touches: 0, interested: 0, converted: 0 }
    r.touches++
    if (t.outcome === 'interested') r.interested++
    if (t.outcome === 'converted') r.converted++
    bySource.set(s, r)
  }

  const cfg = await getLeadBankConfig()
  const spent = await claudeSpentTodayInr()
  let apify: { plan: string; usedUsd: number; limitUsd: number } | null = null
  try { apify = await apifyUsage() } catch { apify = null }
  const { count: callsToday } = await supabaseAdmin.from('lead_touches').select('id', { count: 'exact', head: true }).eq('channel', 'call').gte('created_at', istMidnightIso())

  return NextResponse.json({
    counts: { total, ready_to_call: available + coolingReady, in_set: inSet, resting, converted, suppressed, no_contact_yet: noContact, websites_unread: withWebsiteUnread },
    campaigns: campaignLevels,
    suggestions: {
      osm: stale('osm'),
      gmaps: stale('gmaps'),
      mca_last_day: mcaLast,
      udyam_last_day: udyamLast,
    },
    conversion: [...bySource.entries()].map(([source, r]) => ({ source, ...r })).sort((a, b) => b.touches - a.touches),
    budget: { claude_spent_today: spent, claude_cap: Number(cfg.claude_daily_inr_cap), claude_model: cfg.claude_model, apify },
    keys: { data_gov_sample: dataGovKey().sample, youtube: !!process.env.YOUTUBE_API_KEY, anthropic: !!process.env.ANTHROPIC_API_KEY, apify: !!process.env.APIFY_API_TOKEN },
    calls_today: callsToday || 0,
  })
}
