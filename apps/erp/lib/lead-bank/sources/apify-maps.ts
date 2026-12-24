// Google Maps businesses through Apify, inside the account's FREE monthly
// credit only. Before starting a run we read the account's plan and usage
// and refuse if the account is not on the free plan, or if the run could
// push this month's usage past (cap - reserve). The reserve keeps credit for
// the GST-number lookups that already use this Apify account.
//
// Note for the owner: the Apify actor reads Google Maps pages, which Google's
// own terms don't allow; that risk sits with the actor's maker, and this is
// business contact data that the businesses publish themselves.

import type { CategoryRow, IngestRow, LeadBankConfig, LocalityRow } from '../server'
import { pincodeIn } from '../server'
import { ensureCoordinates } from './osm'

/** compass/crawler-google-places charges about $0.004 per place plus a small start fee. */
const USD_PER_PLACE = 0.0045
const USD_PER_RUN = 0.01

// Apify's REST API directly: the apify-client package can't be bundled by
// Turbopack ("Cannot find module as expression is too dynamic", 2026-12-24).
async function apify<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const token = process.env.APIFY_API_TOKEN
  if (!token) throw new Error('Apify is not set up on this server (APIFY_API_TOKEN).')
  const res = await fetch(`https://api.apify.com/v2${path}`, {
    method: init?.method || 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init?.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(30000),
  })
  const text = await res.text()
  if (!res.ok) {
    let msg = text.slice(0, 200)
    try { msg = JSON.parse(text)?.error?.message || msg } catch { /* not JSON */ }
    throw new Error(`Apify answered HTTP ${res.status}: ${msg}`)
  }
  return JSON.parse(text) as T
}

export async function apifyUsage(): Promise<{ plan: string; usedUsd: number; limitUsd: number }> {
  const token = process.env.APIFY_API_TOKEN
  if (!token) throw new Error('Apify is not set up on this server (APIFY_API_TOKEN).')
  const [limitsRes, meRes] = await Promise.all([
    fetch(`https://api.apify.com/v2/users/me/limits`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) }),
    fetch(`https://api.apify.com/v2/users/me`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) }),
  ])
  if (!limitsRes.ok || !meRes.ok) throw new Error('Could not read the Apify account usage.')
  const limits = (await limitsRes.json()).data
  const me = (await meRes.json()).data
  return {
    plan: String(me?.plan?.id || 'unknown'),
    usedUsd: Number(limits?.current?.monthlyUsageUsd || 0),
    limitUsd: Number(limits?.limits?.maxMonthlyUsageUsd || 0),
  }
}

export async function startMapsRun(cfg: LeadBankConfig, loc: LocalityRow, categories: CategoryRow[], keyword: string | null, perSearch: number): Promise<{ runId: string; datasetId: string; estUsd: number }> {
  const terms = keyword ? [keyword] : [...new Set(categories.map((c) => c.search_terms?.[0]).filter(Boolean) as string[])]
  if (terms.length === 0) throw new Error('Pick at least one category or type a keyword.')
  const estUsd = USD_PER_RUN + terms.length * perSearch * USD_PER_PLACE
  const located = await ensureCoordinates(loc)

  const usage = await apifyUsage()
  if (usage.plan !== 'FREE') throw new Error(`The Apify account is on the "${usage.plan}" plan, not FREE. Lead Bank only uses Apify's free credit, so it won't start a run that could be billed.`)
  const room = Math.min(Number(cfg.apify_monthly_usd_cap), usage.limitUsd || 5) - Number(cfg.apify_reserve_usd) - usage.usedUsd
  if (estUsd > room) throw new Error(`Not enough free Apify credit left this month ($${Math.max(0, room).toFixed(2)} after keeping $${Number(cfg.apify_reserve_usd).toFixed(2)} for GST lookups; this run needs about $${estUsd.toFixed(2)}). Pick fewer categories or lower "per search".`)

  // Actor ids are "user/name" in the console and "user~name" in API paths.
  const { data: run } = await apify<{ data: { id: string; defaultDatasetId: string } }>(`/acts/${encodeURIComponent(cfg.apify_actor.replace('/', '~'))}/runs`, { method: 'POST', body: {
    searchStringsArray: terms,
    // The map point and radius the ERP already has, not the name: the actor's
    // own name lookup failed on "Techzone 4" (OSM calls it "Techzone IV").
    customGeolocation: { type: 'Point', coordinates: [located.lng, located.lat], radiusKm: Math.min(Math.max((located.radius_m || 2500) / 1000, 0.5), 6) },
    maxCrawledPlacesPerSearch: perSearch,
    language: 'en',
    skipClosedPlaces: true,
    scrapePlaceDetailPage: false,
    maxReviews: 0,
    maxImages: 0,
    maxQuestions: 0,
  } })
  return { runId: run.id, datasetId: run.defaultDatasetId, estUsd }
}

export async function runStatus(runId: string): Promise<{ status: string; usageUsd: number; statusMessage: string | null }> {
  const { data: run } = await apify<{ data: { status?: string; usageTotalUsd?: number; statusMessage?: string } }>(`/actor-runs/${encodeURIComponent(runId)}`)
  return { status: run?.status || 'UNKNOWN', usageUsd: Number(run?.usageTotalUsd || 0), statusMessage: run?.statusMessage?.slice(0, 300) || null }
}

export async function datasetRows(datasetId: string, loc: LocalityRow, categories: CategoryRow[]): Promise<IngestRow[]> {
  const items = await apify<unknown[]>(`/datasets/${encodeURIComponent(datasetId)}/items?clean=true&format=json&limit=2000`)
  const rows: IngestRow[] = []
  for (const it of items as any[]) {
    if (!it?.title || it.permanentlyClosed) continue
    const catText = [it.categoryName, ...(it.categories || [])].filter(Boolean).join(' ').toLowerCase()
    const cat = categories.find((c) => (c.search_terms || []).some((t) => catText.includes(t.toLowerCase().split(' ')[0]))) || (categories.length === 1 ? categories[0] : null)
    rows.push({
      name: it.title,
      phone: it.phoneUnformatted || it.phone || null,
      website: it.website || null,
      address: it.address || null,
      pincode: it.postalCode || pincodeIn(it.address),
      city: it.city || loc.city,
      locality_id: loc.id,
      category_id: cat?.id || null,
      party_type: 'business',
      place_key: it.placeId ? `gmaps:${it.placeId}` : null,
      lat: it.location?.lat ?? null,
      lng: it.location?.lng ?? null,
      note: [it.categoryName, it.reviewsCount ? `${it.reviewsCount} Google reviews` : null].filter(Boolean).join(' · ') || null,
      url: it.url || null,
      raw: { category: it.categoryName, rating: it.totalScore, reviews: it.reviewsCount },
    })
  }
  return rows
}
