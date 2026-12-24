// OpenStreetMap businesses around a locality, via the public Overpass API
// (free, open data; used inside the ERP only). Locality coordinates come once
// from Nominatim and are saved on lead_localities.

import { guardedFetch } from '@/lib/net-guard'
import { supabaseAdmin } from '@/lib/supabase/service'
import type { CategoryRow, IngestRow, LocalityRow } from '../server'
import { pincodeIn } from '../server'

// The main public server first; the mirror only when the main one is busy or
// briefly down (it answered 502 on 2026-12-23 and worked a minute later).
// private.coffee and kumi.systems were returning error pages that day, so
// the mirror is mail.ru's (slower, ~17 s, same data).
const OVERPASS_SERVERS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter']
const BUSY = new Set([429, 502, 503, 504])
const NOMINATIM = 'https://nominatim.openstreetmap.org/search'
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII']

export async function ensureCoordinates(loc: LocalityRow): Promise<LocalityRow> {
  if (loc.lat != null && loc.lng != null) return loc
  // A sector range ("Sector 125-127") makes Nominatim guess, and on
  // 2026-12-23 it answered with Sector 18. So the place it returns must carry
  // the locality's first number, and a range is retried as its first sector.
  // OSM also writes some areas in Roman numerals ("Techzone IV", not
  // "Techzone 4", 2026-12-24), so a small number is tried that way too.
  const num = loc.name.match(/\d+/)?.[0] || null
  const roman = num && Number(num) >= 1 && Number(num) <= 12 ? ROMAN[Number(num) - 1] : null
  const first = loc.name.replace(/(\d+)(\s*[-–/&]\s*\d+)+/, '$1')
  const names = [...new Set([loc.name, first, ...(roman ? [first.replace(/\b\d+\b/, roman)] : [])])]
  const numRe = num ? new RegExp(`(^|\\D)${num}(\\D|$)${roman ? `|\\b${roman}\\b` : ''}`) : null
  let hit: { lat: string; lon: string } | null = null
  for (const name of names) {
    const q = [name, loc.city, loc.state, 'India'].filter(Boolean).join(', ')
    const res = await guardedFetch(`${NOMINATIM}?format=json&limit=3&countrycodes=in&q=${encodeURIComponent(q)}`, { timeoutMs: 15000, maxBytes: 200_000 })
    if (res.status !== 200) throw new Error(`Could not find "${q}" on the map (HTTP ${res.status}).`)
    const hits = JSON.parse(res.body) as { lat: string; lon: string; display_name: string }[]
    hit = hits.find((h) => !numRe || numRe.test(h.display_name)) || null
    if (hit) break
  }
  if (!hit) throw new Error(`Could not find "${loc.name}" on the map. Set its latitude/longitude in Fetch leads → Manage areas & categories.`)
  const lat = Number(hit.lat)
  const lng = Number(hit.lon)
  await supabaseAdmin.from('lead_localities').update({ lat, lng }).eq('id', loc.id)
  return { ...loc, lat, lng }
}

function overpassQuery(loc: LocalityRow, categories: CategoryRow[]): string {
  const around = `(around:${Math.min(Math.max(loc.radius_m || 2500, 300), 6000)},${loc.lat},${loc.lng})`
  const parts: string[] = []
  for (const c of categories) for (const [k, v] of c.osm_tags || []) {
    const key = String(k).replace(/"/g, '')
    const val = String(v).replace(/"/g, '')
    parts.push(`nwr["${key}"~"${val}"]["name"]${around};`)
  }
  return `[out:json][timeout:50];(${parts.join('')});out tags center;`
}

function categoryFor(tags: Record<string, string>, categories: CategoryRow[]): CategoryRow | null {
  for (const c of categories) for (const [k, v] of c.osm_tags || []) {
    if (tags[k] != null) { try { if (new RegExp(v).test(tags[k])) return c } catch { /* bad regex in a category: skip */ } }
  }
  return null
}

function firstPhone(tags: Record<string, string>): string | null {
  const raw = tags.phone || tags['contact:phone'] || tags['contact:mobile'] || tags.mobile || ''
  return raw.split(/[;,/]/)[0]?.trim() || null
}

export async function fetchOsmLocality(loc: LocalityRow, categories: CategoryRow[]): Promise<IngestRow[]> {
  const located = await ensureCoordinates(loc)
  const query = encodeURIComponent(overpassQuery(located, categories))
  let res: Awaited<ReturnType<typeof guardedFetch>> | null = null
  for (const server of OVERPASS_SERVERS) {
    res = await guardedFetch(`${server}?data=${query}`, { timeoutMs: 45000, maxBytes: 8_000_000 }).catch(() => null)
    // An Overpass error (overloaded, broken mirror) comes back as a 200 HTML page.
    if (res && res.status === 200 && !/json/i.test(res.contentType)) res = { ...res, status: 503 }
    if (res && !BUSY.has(res.status)) break
  }
  // "busy" keeps the fetch resumable (fetch-runner): the person presses Continue later.
  if (!res || BUSY.has(res.status)) throw new Error('OpenStreetMap is busy right now. Wait a minute and press Continue.')
  if (res.status !== 200) throw new Error(`OpenStreetMap answered HTTP ${res.status}.`)
  const els = (JSON.parse(res.body).elements || []) as { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[]
  const rows: IngestRow[] = []
  for (const e of els) {
    const t = e.tags || {}
    if (!t.name) continue
    const cat = categoryFor(t, categories)
    const address = [t['addr:housenumber'], t['addr:street'], t['addr:suburb'] || t['addr:neighbourhood'], t['addr:city']].filter(Boolean).join(', ') || null
    rows.push({
      name: t.name,
      phone: firstPhone(t),
      email: (t.email || t['contact:email'] || '').split(';')[0] || null,
      website: t.website || t['contact:website'] || t.url || null,
      address,
      pincode: t['addr:postcode'] || pincodeIn(address),
      city: t['addr:city'] || located.city,
      locality_id: located.id,
      category_id: cat?.id || null,
      party_type: 'business',
      place_key: `osm:${e.type}/${e.id}`,
      lat: e.lat ?? e.center?.lat ?? null,
      lng: e.lon ?? e.center?.lon ?? null,
      url: `https://www.openstreetmap.org/${e.type}/${e.id}`,
      raw: { tags: Object.fromEntries(Object.entries(t).filter(([k]) => /^(office|amenity|shop|healthcare|tourism|craft|operator|opening_hours)$/.test(k))) },
    })
  }
  return rows
}
