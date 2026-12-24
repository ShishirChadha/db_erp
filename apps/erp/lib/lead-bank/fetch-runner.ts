// Runs one Fetch, one short step at a time. There is no background job: the
// Lead Bank page calls `continue` again and again while it is open (each call
// stays well under the route's time limit), with a Stop button. Server-only.
//
// After any step that adds contacts with a website but no phone/email, the
// next steps first read those websites (free) before moving on.

import { supabaseAdmin } from '@/lib/supabase/service'
import {
  assertClaudeBudget, getLeadBankConfig, ingestContacts, loadCategories, loadLocalities, stampLastFetched,
  type IngestResult, type IngestRow, type LeadBankConfig,
} from './server'
import { CLAUDE_SOURCES, FETCH_SOURCES, type FetchSourceKey } from './constants'
import { fetchOsmLocality } from './sources/osm'
import { daysBetween, fetchMcaDay, fetchUdyamDay, dataGovKey } from './sources/datagov'
import { fetchWinback } from './sources/winback'
import { datasetRows, runStatus, startMapsRun } from './sources/apify-maps'
import { discoverCompanies, findCompanyContacts, type DiscoveryKind } from './sources/claude-discovery'
import { readSiteContacts } from './sources/website'

export interface FetchRow {
  id: string; source: string; params: any; status: 'running' | 'done' | 'stopped' | 'failed'; cursor: any
  found: number; new_count: number; already_in_bank: number; suppressed: number; existing_customer: number; invalid: number
  cost_inr: number; external_run_id: string | null; message: string | null; error: string | null
  started_by: string; started_at: string; finished_at: string | null
}
export const FETCH_COLUMNS = 'id, source, params, status, cursor, found, new_count, already_in_bank, suppressed, existing_customer, invalid, cost_inr, external_run_id, message, error, started_by, started_at, finished_at'

const STEP_MS = 45_000
const WEBSITES_PER_STEP = 8
const DISCOVERY_KINDS = new Set(['hiring', 'startups', 'associations', 'exhibitors', 'linkedin'])

interface StepOut { cursor: any; done: boolean; message: string; costInr?: number }

function asArray(v: unknown): string[] { return Array.isArray(v) ? v.map(String).filter(Boolean) : [] }

/** Validates the Fetch panel's choices and builds the first cursor. */
export async function initialCursor(source: FetchSourceKey, params: any): Promise<any> {
  if (!FETCH_SOURCES.some((s) => s.key === source)) throw new Error('Unknown source.')
  const localityIds = asArray(params.locality_ids)
  const categoryIds = asArray(params.category_ids)
  switch (source) {
    case 'osm':
    case 'gmaps': {
      if (localityIds.length === 0) throw new Error('Pick at least one locality.')
      if (localityIds.length > 10) throw new Error('Pick at most 10 localities per fetch.')
      // No categories picked = every active category (loadCategories() below).
      return { i: 0, enrich: [], runs: [] }
    }
    case 'mca':
    case 'udyam': {
      const from = String(params.date_from || '')
      const to = String(params.date_to || from)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) throw new Error('Pick a valid date range.')
      const days = daysBetween(from, to)
      const groups = source === 'mca' ? asArray(params.states) : asArray(params.districts)
      if (groups.length === 0) throw new Error(source === 'mca' ? 'Pick at least one state.' : 'Pick at least one district.')
      return { days, groups, di: 0, gi: 0, offset: 0, enrich: [] }
    }
    case 'customer': {
      const a = Number(params.months_from ?? 18)
      const b = Number(params.months_to ?? 48)
      if (!(a >= 1 && b > a && b <= 120)) throw new Error('Pick a valid months range (for example 18 to 48).')
      return { done: false }
    }
    case 'website':
    case 'claude_enrich':
      return { processed: 0, limit: Math.min(Math.max(Number(params.limit) || 40, 1), source === 'website' ? 200 : 40) }
    default: {
      if (!DISCOVERY_KINDS.has(source)) throw new Error('Unknown source.')
      if (localityIds.length > 5) throw new Error('Pick at most 5 localities per Claude search.')
      return { i: 0, enrich: [] }
    }
  }
}

async function queueWebsites(cursor: any, result: IngestResult) {
  const ids = [...result.new_ids, ...result.dup_ids]
  if (ids.length === 0) return
  const { data } = await supabaseAdmin.from('lead_contacts')
    .select('id').in('id', ids.slice(0, 500)).not('website', 'is', null).is('enriched_at', null)
    .or('phone_norm.is.null,email_norm.is.null')
  cursor.enrich = [...new Set([...(cursor.enrich || []), ...(data || []).map((r) => r.id)])]
}

/** Read a batch of business websites; returns what changed. */
async function readWebsites(fetchId: string, ids: string[]): Promise<{ rows: IngestRow[]; checked: number }> {
  const { data } = await supabaseAdmin.from('lead_contacts')
    .select('id, name, website, place_key, phone_norm, email_norm').in('id', ids).is('erased_at', null)
  const contacts = data || []
  const rows: IngestRow[] = []
  await Promise.all(contacts.map(async (c) => {
    if (!c.website) return
    const found = await readSiteContacts(c.website)
    const phone = !c.phone_norm ? found.phones[0] : null
    const email = !c.email_norm ? found.emails[0] : null
    if (!phone && !email) return
    let key = c.place_key
    if (!key) {
      // Older imports have no place key; give them one from their own id so the
      // ingest's "fill only blank fields" path updates this exact contact.
      key = `contact:${c.id}`
      await supabaseAdmin.from('lead_contacts').update({ place_key: key }).eq('id', c.id).is('place_key', null)
    }
    rows.push({ name: c.name, place_key: key, phone, email, url: found.pages[0] || c.website })
  }))
  await supabaseAdmin.from('lead_contacts').update({ enriched_at: new Date().toISOString() }).in('id', contacts.map((c) => c.id))
  return { rows, checked: contacts.length }
}

async function step(f: FetchRow, cfg: LeadBankConfig): Promise<StepOut> {
  const cursor = { ...(f.cursor || {}) }
  const p = f.params || {}

  // 1. Websites waiting from an earlier step.
  if (Array.isArray(cursor.enrich) && cursor.enrich.length > 0) {
    const batch = cursor.enrich.slice(0, WEBSITES_PER_STEP)
    cursor.enrich = cursor.enrich.slice(WEBSITES_PER_STEP)
    const { rows, checked } = await readWebsites(f.id, batch)
    // No fetch id: these fill in contacts already in the bank, and counting
    // them would show up as "already in bank" on the fetch's result card.
    if (rows.length) await ingestContacts(rows, 'website', null)
    return { cursor, done: false, message: `Read ${checked} business websites (${cursor.enrich.length} left), found details on ${rows.length}.` }
  }

  const localities = await loadLocalities()
  const pickedLocalities = asArray(p.locality_ids).map((id) => localities.find((l) => l.id === id)).filter(Boolean) as typeof localities
  const categories = await loadCategories(asArray(p.category_ids).length ? asArray(p.category_ids) : undefined)
  const allCategories = asArray(p.category_ids).length ? await loadCategories() : categories

  switch (f.source as FetchSourceKey) {
    case 'osm': {
      const loc = pickedLocalities[cursor.i]
      if (!loc) return { cursor, done: true, message: 'Done.' }
      const rows = await fetchOsmLocality(loc, categories)
      const { res, skipped } = await ingestReachable(rows, 'osm', f.id)
      await queueWebsites(cursor, res)
      await stampLastFetched('lead_localities', [loc], 'osm')
      if (cursor.i === 0) await stampLastFetched('lead_categories', categories, 'osm')
      cursor.i += 1
      return { cursor, done: cursor.i >= pickedLocalities.length && cursor.enrich.length === 0, message: `${loc.name}: ${rows.length} businesses on the map, ${res.new} new, ${res.already_in_bank} already in bank${skippedNote(skipped)}.` }
    }

    case 'gmaps': {
      const perSearch = Math.min(Math.max(Number(p.per_search) || 20, 5), 60)
      cursor.runs = cursor.runs || []
      const pending = cursor.runs.find((r: any) => !r.ingested)
      if (pending) {
        const st = await runStatus(pending.run_id)
        if (st.status === 'RUNNING' || st.status === 'READY') return { cursor, done: false, message: `Google Maps search for ${pending.name} is still running on Apify…` }
        pending.ingested = true
        pending.status = st.status
        if (st.status !== 'SUCCEEDED') {
          const why = `Google Maps search for ${pending.name} ${st.status === 'FAILED' ? 'failed' : `ended as ${st.status}`} on Apify${st.statusMessage ? `: ${st.statusMessage}` : '.'}`
          // Nothing came back from any area: a failed fetch, not a "done" with 0.
          const last = cursor.i >= pickedLocalities.length
          if (last && !cursor.runs.some((r: any) => r.status === 'SUCCEEDED')) throw new Error(why)
          return { cursor, done: last && cursor.enrich.length === 0, message: why }
        }
        const loc = localities.find((l) => l.id === pending.locality_id)!
        const rows = await datasetRows(pending.dataset_id, loc, categories)
        const { res, skipped } = await ingestReachable(rows, 'gmaps', f.id)
        await queueWebsites(cursor, res)
        await stampLastFetched('lead_localities', [loc], 'gmaps')
        return { cursor, done: cursor.i >= pickedLocalities.length && cursor.enrich.length === 0, message: `${loc.name}: ${rows.length} places, ${res.new} new, ${res.already_in_bank} already in bank${skippedNote(skipped)} (Apify used $${st.usageUsd.toFixed(3)}).` }
      }
      const loc = pickedLocalities[cursor.i]
      if (!loc) return { cursor, done: true, message: 'Done.' }
      const run = await startMapsRun(cfg, loc, categories, p.keyword ? String(p.keyword).slice(0, 80) : null, perSearch)
      cursor.runs.push({ locality_id: loc.id, name: loc.name, run_id: run.runId, dataset_id: run.datasetId, ingested: false })
      cursor.i += 1
      await supabaseAdmin.from('lead_fetches').update({ external_run_id: run.runId }).eq('id', f.id)
      return { cursor, done: false, message: `Started a Google Maps search for ${loc.name} on Apify (about $${run.estUsd.toFixed(2)} of free credit).` }
    }

    case 'mca':
    case 'udyam': {
      const deadline = Date.now() + STEP_MS
      let found = 0
      let added = 0
      const { pageSize, sample } = dataGovKey()
      while (Date.now() < deadline && cursor.di < cursor.days.length) {
        const day = cursor.days[cursor.di]
        const group = cursor.groups[cursor.gi]
        const res = f.source === 'mca'
          ? await fetchMcaDay(group, day, cursor.offset, allCategories, localities)
          : await fetchUdyamDay(group, day, cursor.offset, allCategories, localities)
        found += res.got
        if (res.rows.length) {
          const ing = await ingestContacts(res.rows, f.source, f.id)
          added += ing.new
        }
        cursor.offset += res.got
        if (res.got < pageSize || cursor.offset >= res.total) {
          cursor.offset = 0
          cursor.gi += 1
          if (cursor.gi >= cursor.groups.length) { cursor.gi = 0; cursor.di += 1 }
        }
      }
      const done = cursor.di >= cursor.days.length
      const where = cursor.days[Math.min(cursor.di, cursor.days.length - 1)]
      return { cursor, done, message: `${found} registrations read, ${added} new${done ? '' : ` (now at ${where})`}.${sample ? ' Using the public sample key (10 rows per call): add a free DATA_GOV_IN_API_KEY to go 50× faster.' : ''} These have no phone yet: use "Find phone for companies with none".` }
    }

    case 'customer': {
      const rows = await fetchWinback(Number(p.months_from ?? 18), Number(p.months_to ?? 48), localities)
      const res = await ingestContacts(rows, 'customer', f.id)
      return { cursor: { done: true }, done: true, message: `${rows.length} past customers in that window: ${res.new} new to the bank, ${res.already_in_bank} already there (now marked as customers).` }
    }

    case 'website': {
      const left = cursor.limit - cursor.processed
      if (left <= 0) return { cursor, done: true, message: 'Done.' }
      const { data } = await supabaseAdmin.from('lead_contacts').select('id')
        .not('website', 'is', null).is('enriched_at', null).is('erased_at', null)
        .or('phone_norm.is.null,email_norm.is.null').order('first_seen_at', { ascending: false }).limit(Math.min(WEBSITES_PER_STEP, left))
      const ids = (data || []).map((r) => r.id)
      if (ids.length === 0) return { cursor, done: true, message: 'No business websites left to read.' }
      const { rows, checked } = await readWebsites(f.id, ids)
      // No fetch id: these fill in contacts already in the bank, and counting
    // them would show up as "already in bank" on the fetch's result card.
    if (rows.length) await ingestContacts(rows, 'website', null)
      cursor.processed += checked
      return { cursor, done: cursor.processed >= cursor.limit, message: `Read ${cursor.processed} of up to ${cursor.limit} websites, found details on ${rows.length} in this batch.` }
    }

    case 'claude_enrich': {
      const left = cursor.limit - cursor.processed
      if (left <= 0) return { cursor, done: true, message: 'Done.' }
      await assertClaudeBudget(cfg)
      const { data } = await supabaseAdmin.from('lead_contacts').select('id, name, address, city, place_key')
        .is('phone_norm', null).is('email_norm', null).is('claude_enriched_at', null).is('erased_at', null)
        .not('place_key', 'is', null).eq('bank_status', 'available')
        .order('registered_on', { ascending: false, nullsFirst: false }).limit(Math.min(5, left))
      const companies = data || []
      if (companies.length === 0) return { cursor, done: true, message: 'No companies without a phone or email left.' }
      const { rows, costInr } = await findCompanyContacts(cfg.claude_model, companies)
      const res = rows.length ? await ingestContacts(rows, 'website', f.id) : null
      await supabaseAdmin.from('lead_contacts').update({ claude_enriched_at: new Date().toISOString() }).in('id', companies.map((c) => c.id))
      if (res) await queueWebsites(cursor, res)
      cursor.processed += companies.length
      return { cursor, done: cursor.processed >= cursor.limit && !(cursor.enrich?.length), costInr, message: `Looked up ${companies.length} companies, found details for ${rows.length} (₹${costInr.toFixed(2)}).` }
    }

    default: {
      if (!DISCOVERY_KINDS.has(f.source)) throw new Error('Unknown source.')
      await assertClaudeBudget(cfg)
      const loc = pickedLocalities.length ? pickedLocalities[cursor.i] : (cursor.i === 0 ? null : undefined)
      if (loc === undefined) return { cursor, done: true, message: 'Done.' }
      const { rows, costInr, dropped } = await discoverCompanies({ kind: f.source as DiscoveryKind, model: cfg.claude_model, locality: loc, categories: asArray(p.category_ids).length ? categories : [], keyword: p.keyword ? String(p.keyword).slice(0, 120) : null })
      const res = await ingestContacts(rows, f.source, f.id)
      await queueWebsites(cursor, res)
      cursor.i += 1
      const more = pickedLocalities.length ? cursor.i < pickedLocalities.length : false
      return { cursor, done: !more && cursor.enrich.length === 0, costInr, message: `${loc ? loc.name : 'Delhi NCR'}: Claude found ${rows.length} companies (${res.new} new, ${res.already_in_bank} already in bank${dropped ? `, ${dropped} without a real source link dropped` : ''}) · ₹${costInr.toFixed(2)}.` }
    }
  }
}

// A map place with no phone, no email and no website can't be called, written
// to or looked up, so it isn't saved (owner, 2026-12-24: "Gyanoudya Inter
// college" sat in the bank with nothing to act on). One with a website is
// kept: the website reader looks for its number. Registers (MCA/Udyam) are
// phone-less by nature and keep going through ingestContacts unfiltered,
// because "Find phone for companies with none" exists for them. Skipped
// places still count as found, and as "skipped" (the invalid column).
async function ingestReachable(rows: IngestRow[], source: string, fetchId: string) {
  const keep = rows.filter((r) => r.phone || r.email || r.website)
  const skipped = rows.length - keep.length
  const res = await ingestContacts(keep, source, fetchId)
  if (skipped > 0) {
    const { data: cur } = await supabaseAdmin.from('lead_fetches').select('found, invalid').eq('id', fetchId).maybeSingle()
    if (cur) await supabaseAdmin.from('lead_fetches').update({ found: cur.found + skipped, invalid: cur.invalid + skipped }).eq('id', fetchId)
  }
  return { res, skipped }
}

const skippedNote = (n: number) => (n > 0 ? `, ${n} skipped (no phone, email or website)` : '')

/** One step of a running fetch. Never throws: a failure is saved on the fetch row. */
export async function continueFetch(id: string): Promise<FetchRow> {
  const { data: f } = await supabaseAdmin.from('lead_fetches').select(FETCH_COLUMNS).eq('id', id).maybeSingle()
  if (!f) throw new Error('Fetch not found.')
  if (f.status !== 'running') return f as FetchRow
  try {
    const cfg = await getLeadBankConfig()
    const out = await step(f as FetchRow, cfg)
    const { data: fresh } = await supabaseAdmin.from('lead_fetches').select('status, cost_inr').eq('id', id).maybeSingle()
    const stopped = fresh?.status === 'stopped'
    await supabaseAdmin.from('lead_fetches').update({
      cursor: out.cursor,
      message: out.message,
      cost_inr: Number(fresh?.cost_inr || 0) + (out.costInr || 0),
      ...(out.done && !stopped ? { status: 'done', finished_at: new Date().toISOString() } : {}),
    }).eq('id', id)
  } catch (e: any) {
    const msg = String(e?.message || e).slice(0, 500)
    // Budget / busy-server errors leave the fetch resumable by pressing Continue later.
    const resumable = /busy|limit for lead finding|still running/i.test(msg)
    await supabaseAdmin.from('lead_fetches').update(resumable
      ? { message: msg }
      : { status: 'failed', error: msg, message: msg, finished_at: new Date().toISOString() }).eq('id', id)
  }
  const { data: after } = await supabaseAdmin.from('lead_fetches').select(FETCH_COLUMNS).eq('id', id).maybeSingle()
  return after as FetchRow
}

export function isClaudeSource(source: string): boolean {
  return CLAUDE_SOURCES.has(source)
}
