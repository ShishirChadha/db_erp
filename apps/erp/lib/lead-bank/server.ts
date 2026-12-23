// Lead Bank server helpers: settings, the Claude spending cap, ingest.
// Server-only (uses the service-role client).

import { supabaseAdmin } from '@/lib/supabase/service'
import { CLAUDE_PRICES } from '@/lib/assistant/usage'
import { CLAUDE_SOURCES } from './constants'
import { normalizeIndianPhone } from '@db/shared'

export interface LeadBankConfig {
  claude_daily_inr_cap: number
  claude_model: string
  apify_monthly_usd_cap: number
  apify_reserve_usd: number
  apify_actor: string
  cooldown_days: Record<string, number>
  max_no_answer_attempts: number
  employee_daily_draw_cap: number
  employee_daily_call_cap: number
  signal_keywords: string[]
  alert_feeds: string[]
  youtube_keywords: string[]
  reddit_rss_enabled: boolean
  pitch_whatsapp: string
  pitch_email_subject: string
  pitch_email_body: string
  updated_at: string
}

export const CONFIG_COLUMNS = 'claude_daily_inr_cap, claude_model, apify_monthly_usd_cap, apify_reserve_usd, apify_actor, cooldown_days, max_no_answer_attempts, employee_daily_draw_cap, employee_daily_call_cap, signal_keywords, alert_feeds, youtube_keywords, reddit_rss_enabled, pitch_whatsapp, pitch_email_subject, pitch_email_body, updated_at'

export const ALLOWED_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5'] as const

export async function getLeadBankConfig(): Promise<LeadBankConfig> {
  const { data, error } = await supabaseAdmin.from('lead_bank_config').select(CONFIG_COLUMNS).eq('id', true).maybeSingle()
  if (error || !data) throw new Error(error?.message || 'Lead Bank settings are missing (run the lead bank migration).')
  return data as unknown as LeadBankConfig
}

/** Midnight in India, as an ISO timestamp -- caps reset at IST midnight. */
export function istMidnightIso(): string {
  const now = new Date()
  const ist = new Date(now.getTime() + 330 * 60_000)
  ist.setUTCHours(0, 0, 0, 0)
  return new Date(ist.getTime() - 330 * 60_000).toISOString()
}

export const INR_PER_USD = 86
/** Claude web search: $10 per 1,000 searches, on top of tokens. */
export const USD_PER_WEB_SEARCH = 0.01

export function claudeCostInr(model: string, usage: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; server_tool_use?: { web_search_requests?: number | null } | null }): number {
  const p = CLAUDE_PRICES[model] || CLAUDE_PRICES['claude-opus-5-5']
  const usd = ((usage.input_tokens || 0) * p.input + (usage.output_tokens || 0) * p.output + (usage.cache_read_input_tokens || 0) * p.cacheRead) / 1e6
    + (usage.server_tool_use?.web_search_requests || 0) * USD_PER_WEB_SEARCH
  return Math.round(usd * INR_PER_USD * 100) / 100
}

/** Claude money spent today on lead finding (every Claude fetch logs its cost on lead_fetches). */
export async function claudeSpentTodayInr(): Promise<number> {
  const { data } = await supabaseAdmin.from('lead_fetches').select('cost_inr').in('source', [...CLAUDE_SOURCES]).gte('started_at', istMidnightIso())
  return Math.round((data || []).reduce((s, r: any) => s + Number(r.cost_inr || 0), 0) * 100) / 100
}

/** A rough per-call guess, shown before a click and used to refuse a call that would cross the cap. */
export const CLAUDE_CALL_ESTIMATE_INR = 8

export async function assertClaudeBudget(cfg: LeadBankConfig): Promise<{ spent: number; cap: number }> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('Claude is not set up on this server (ANTHROPIC_API_KEY).')
  const spent = await claudeSpentTodayInr()
  const cap = Number(cfg.claude_daily_inr_cap)
  if (spent + CLAUDE_CALL_ESTIMATE_INR > cap) {
    throw new Error(`Today's Claude limit for lead finding is used up (₹${spent.toFixed(0)} of ₹${cap.toFixed(0)}). Raise it in Lead Bank settings, or try again tomorrow.`)
  }
  return { spent, cap }
}

// --------------------------------------------------------------- ingest
export interface IngestRow {
  name: string
  phone?: string | null
  email?: string | null
  website?: string | null
  address?: string | null
  pincode?: string | null
  city?: string | null
  locality_id?: string | null
  category_id?: string | null
  party_type?: 'business' | 'individual'
  place_key?: string | null
  lat?: number | null
  lng?: number | null
  contact_person?: string | null
  size_est?: 'micro' | 'small' | 'medium' | 'large' | null
  size_basis?: string | null
  paid_up_capital?: number | null
  registered_on?: string | null
  note?: string | null
  consented?: boolean
  existing_customer_id?: string | null
  url?: string | null
  raw?: Record<string, unknown> | null
}

export interface IngestResult {
  new: number
  already_in_bank: number
  suppressed: number
  existing_customer: number
  invalid: number
  new_ids: string[]
  dup_ids: string[]
}

/** The only way contacts enter the bank (dedupe + suppression happen in the database). */
export async function ingestContacts(rows: IngestRow[], source: string, fetchId: string | null): Promise<IngestResult> {
  const out: IngestResult = { new: 0, already_in_bank: 0, suppressed: 0, existing_customer: 0, invalid: 0, new_ids: [], dup_ids: [] }
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).map((r) => ({ ...r, website: normaliseWebsite(r.website) }))
    const { data, error } = await supabaseAdmin.rpc('ingest_lead_contacts', { p_rows: chunk, p_source: source, p_fetch: fetchId })
    if (error) throw new Error(error.message)
    const d = data as IngestResult
    out.new += d.new; out.already_in_bank += d.already_in_bank; out.suppressed += d.suppressed
    out.existing_customer += d.existing_customer; out.invalid += d.invalid
    out.new_ids.push(...(d.new_ids || [])); out.dup_ids.push(...(d.dup_ids || []))
  }
  return out
}

export function normaliseWebsite(input: string | null | undefined): string | null {
  const raw = String(input ?? '').trim()
  if (!raw) return null
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    if (!u.hostname.includes('.')) return null
    return `https://${u.hostname.toLowerCase()}${u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '')}`
  } catch {
    return null
  }
}

export function domainOf(url: string | null | undefined): string | null {
  try { return url ? new URL(url).hostname.replace(/^www\./, '').toLowerCase() : null } catch { return null }
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80)
}

// --------------------------------------------------------------- lookups
export interface LocalityRow { id: string; name: string; city: string | null; state: string | null; pincodes: string[]; lat: number | null; lng: number | null; radius_m: number; last_fetched: Record<string, string> }
export interface CategoryRow { id: string; key: string; name: string; osm_tags: [string, string][]; nic_prefixes: string[]; search_terms: string[]; weight: number; last_fetched: Record<string, string> }

export async function loadLocalities(ids?: string[]): Promise<LocalityRow[]> {
  let q = supabaseAdmin.from('lead_localities').select('id, name, city, state, pincodes, lat, lng, radius_m, last_fetched').eq('active', true)
  if (ids?.length) q = q.in('id', ids)
  const { data } = await q.order('city').order('name')
  return (data || []) as LocalityRow[]
}

export async function loadCategories(ids?: string[]): Promise<CategoryRow[]> {
  let q = supabaseAdmin.from('lead_categories').select('id, key, name, osm_tags, nic_prefixes, search_terms, weight, last_fetched').eq('active', true)
  if (ids?.length) q = q.in('id', ids)
  const { data } = await q.order('sort_order')
  return (data || []) as CategoryRow[]
}

/** NIC 2008 code -> category, by the longest matching prefix. */
export function categoryForNic(categories: CategoryRow[], nic: string | null | undefined): CategoryRow | null {
  const code = String(nic || '').replace(/\D/g, '')
  if (!code) return null
  let best: CategoryRow | null = null
  let bestLen = 0
  for (const c of categories) for (const p of c.nic_prefixes || []) {
    if (code.startsWith(p) && p.length > bestLen) { best = c; bestLen = p.length }
  }
  return best
}

/** Pincode -> locality (owner-maintained pincode lists). */
export function localityForPincode(localities: LocalityRow[], pincode: string | null | undefined): LocalityRow | null {
  if (!pincode) return null
  return localities.find((l) => (l.pincodes || []).includes(pincode)) || null
}

export function pincodeIn(text: string | null | undefined): string | null {
  const m = String(text || '').match(/\b([1-8]\d{5})\b/)
  return m ? m[1] : null
}

/** Paid-up capital (rupees) -> a rough size, labelled as an estimate everywhere. */
export function sizeFromPaidUp(paidUp: number | null): 'micro' | 'small' | 'medium' | 'large' | null {
  if (paidUp == null || !Number.isFinite(paidUp) || paidUp <= 0) return null
  if (paidUp < 1_000_000) return 'micro'
  if (paidUp < 10_000_000) return 'small'
  if (paidUp < 100_000_000) return 'medium'
  return 'large'
}

export async function stampLastFetched(table: 'lead_localities' | 'lead_categories', rows: { id: string; last_fetched: Record<string, string> }[], source: string) {
  const at = new Date().toISOString()
  await Promise.all(rows.map((r) => supabaseAdmin.from(table).update({ last_fetched: { ...(r.last_fetched || {}), [source]: at } }).eq('id', r.id)))
}

// --------------------------------------------------------------- Lead Set rows -> bank
/**
 * Leads typed or uploaded straight into a Lead Set (not drawn from a
 * campaign) still join the bank, so the number is known everywhere ("one
 * number lives once"). Each lead gets its contact_id; a contact that was free
 * in the bank is now held by this Set, so no campaign hands it to anyone else.
 * Returns how many were already elsewhere, to warn the person.
 */
export async function linkLeadsToBank(setId: string, leads: { id: string; name: string; phone: string | null; email: string | null; address: string | null }[], source: string): Promise<{ suppressed: number; already_in_bank: number; with_other_caller: number }> {
  const withPhone = leads.filter((l) => l.phone && normalizeIndianPhone(l.phone))
  if (withPhone.length === 0) return { suppressed: 0, already_in_bank: 0, with_other_caller: 0 }
  const res = await ingestContacts(withPhone.map((l) => ({ name: l.name, phone: l.phone, email: l.email, address: l.address })), source, null)
  const norms = [...new Set(withPhone.map((l) => normalizeIndianPhone(l.phone)!))]
  const { data: contacts } = await supabaseAdmin.from('lead_contacts').select('id, phone_norm, bank_status, current_set_id').in('phone_norm', norms)
  const byNorm = new Map((contacts || []).map((c) => [c.phone_norm as string, c]))
  let withOther = 0
  await Promise.all(withPhone.map(async (l) => {
    const c = byNorm.get(normalizeIndianPhone(l.phone)!)
    if (!c) return
    await supabaseAdmin.from('leads').update({ contact_id: c.id }).eq('id', l.id)
    if (c.bank_status === 'in_set' && c.current_set_id && c.current_set_id !== setId) withOther++
  }))
  const free = (contacts || []).filter((c) => c.bank_status === 'available').map((c) => c.id)
  if (free.length) {
    await supabaseAdmin.from('lead_contacts').update({ bank_status: 'in_set', current_set_id: setId, in_set_since: new Date().toISOString() })
      .in('id', free).eq('bank_status', 'available')
  }
  return { suppressed: res.suppressed, already_in_bank: res.already_in_bank, with_other_caller: withOther }
}
