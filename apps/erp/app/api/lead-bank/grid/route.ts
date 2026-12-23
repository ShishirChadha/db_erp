import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager, bad } from '@/lib/lead-bank/auth'

// Localities + categories: the grid every Fetch and campaign is made of.

// ---------- GET: both lists (inactive ones too, for the editor) ----------
export async function GET(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const [{ data: localities }, { data: categories }] = await Promise.all([
    supabaseAdmin.from('lead_localities').select('*').order('city').order('name'),
    supabaseAdmin.from('lead_categories').select('*').order('sort_order'),
  ])
  return NextResponse.json({ localities: localities || [], categories: categories || [] })
}

function cleanList(v: unknown, max = 20): string[] {
  const list = Array.isArray(v) ? v : String(v || '').split(',')
  return list.map((s) => String(s).trim()).filter(Boolean).slice(0, max)
}

// ---------- POST {kind:'locality'|'category', id?, ...fields}: add or edit one ----------
export async function POST(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  if (!b) return bad('Invalid body.')

  if (b.kind === 'locality') {
    const row: Record<string, unknown> = {}
    if (b.name !== undefined) { if (!String(b.name).trim()) return bad('Name is required.'); row.name = String(b.name).trim().slice(0, 80) }
    if (b.city !== undefined) row.city = b.city ? String(b.city).trim().slice(0, 60) : null
    if (b.state !== undefined) row.state = b.state ? String(b.state).trim().slice(0, 60) : null
    if (b.pincodes !== undefined) {
      const pins = cleanList(b.pincodes, 30)
      if (pins.some((p) => !/^[1-8]\d{5}$/.test(p))) return bad('Pincodes must be 6 digits, separated by commas.')
      row.pincodes = pins
    }
    for (const k of ['lat', 'lng'] as const) if (b[k] !== undefined) {
      const n = b[k] === '' || b[k] === null ? null : Number(b[k])
      if (n !== null && !Number.isFinite(n)) return bad('Latitude/longitude must be numbers.')
      row[k] = n
    }
    if (b.radius_m !== undefined) row.radius_m = Math.max(300, Math.min(6000, Number(b.radius_m) || 2500))
    if (b.active !== undefined) row.active = !!b.active
    const q = b.id ? supabaseAdmin.from('lead_localities').update(row).eq('id', b.id) : supabaseAdmin.from('lead_localities').insert(row)
    const { data, error } = await q.select('*').maybeSingle()
    if (error) return bad(error.code === '23505' ? 'That locality already exists.' : error.message, 400)
    return NextResponse.json(data)
  }

  if (b.kind === 'category') {
    const row: Record<string, unknown> = {}
    if (b.name !== undefined) { if (!String(b.name).trim()) return bad('Name is required.'); row.name = String(b.name).trim().slice(0, 80) }
    if (b.search_terms !== undefined) row.search_terms = cleanList(b.search_terms)
    if (b.nic_prefixes !== undefined) {
      const nic = cleanList(b.nic_prefixes, 40)
      if (nic.some((n) => !/^\d{2,5}$/.test(n))) return bad('NIC codes are 2-5 digits.')
      row.nic_prefixes = nic
    }
    if (b.osm_tags !== undefined) {
      const tags = Array.isArray(b.osm_tags) ? b.osm_tags : []
      for (const t of tags) {
        if (!Array.isArray(t) || t.length !== 2 || !/^[a-z_:]+$/.test(String(t[0]))) return bad('OpenStreetMap tags look like ["office","^(it|software)$"].')
        try { new RegExp(String(t[1])) } catch { return bad(`"${t[1]}" is not a valid pattern.`) }
      }
      row.osm_tags = tags
    }
    if (b.weight !== undefined) row.weight = Math.max(0, Math.min(3, Number(b.weight) || 1))
    if (b.active !== undefined) row.active = !!b.active
    if (!b.id) {
      if (!row.name) return bad('Name is required.')
      row.key = String(row.name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) + '_' + Date.now().toString(36).slice(-4)
      row.sort_order = 100
    }
    const q = b.id ? supabaseAdmin.from('lead_categories').update(row).eq('id', b.id) : supabaseAdmin.from('lead_categories').insert(row)
    const { data, error } = await q.select('*').maybeSingle()
    if (error) return bad(error.message, 400)
    return NextResponse.json(data)
  }
  return bad('kind must be locality or category.')
}
