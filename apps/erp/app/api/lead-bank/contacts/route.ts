import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { parsePagination } from '@/lib/pagination'
import { requireBankManager, bad } from '@/lib/lead-bank/auth'
import { ingestContacts } from '@/lib/lead-bank/server'
import { normalizeIndianPhone } from '@db/shared'

const SELECT = `id, name, contact_person, phone_display, phone_norm, phone_kind, email_norm, website, address, pincode, city,
  party_type, size_est, size_band_actual, source, note, bank_status, cooldown_until, attempts, last_outcome, last_contacted_at,
  score, first_seen_at, existing_customer_id, current_set_id,
  locality:lead_localities ( id, name ), category:lead_categories ( id, name ), current_set:lead_sets!lead_contacts_current_set_id_fkey ( id, name )`

// ---------- GET: the bank, searchable and paginated (no export, by design) ----------
export async function GET(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const sp = new URL(req.url).searchParams
  const pagination = parsePagination(sp) || { from: 0, to: 49 }

  let q = supabaseAdmin.from('lead_contacts').select(SELECT, { count: 'exact' }).is('erased_at', null)
  const search = sp.get('q')?.trim()
  if (search) {
    const digits = normalizeIndianPhone(search)
    q = digits ? q.eq('phone_norm', digits) : q.or(`name.ilike.%${search.replace(/[%,()]/g, ' ')}%,email_norm.ilike.%${search.replace(/[%,()]/g, ' ')}%`)
  }
  const status = sp.get('status')
  if (status === 'ready') q = q.or(`bank_status.eq.available,and(bank_status.eq.cooling,cooldown_until.lte.${new Date().toISOString()})`)
  else if (status) q = q.eq('bank_status', status)
  if (sp.get('source')) q = q.eq('source', sp.get('source')!)
  if (sp.get('locality_id')) q = q.eq('locality_id', sp.get('locality_id')!)
  if (sp.get('category_id')) q = q.eq('category_id', sp.get('category_id')!)
  if (sp.get('party_type')) q = q.eq('party_type', sp.get('party_type')!)
  const has = sp.get('has')
  if (has === 'phone') q = q.not('phone_norm', 'is', null)
  if (has === 'mobile') q = q.eq('phone_kind', 'mobile')
  if (has === 'email') q = q.not('email_norm', 'is', null)
  if (has === 'none') q = q.is('phone_norm', null).is('email_norm', null)
  if (sp.get('customers') === '1') q = q.not('existing_customer_id', 'is', null)

  // Date column first, newest first (app-wide list rule).
  q = q.order('first_seen_at', { ascending: false }).order('id', { ascending: false }).range(pagination.from, pagination.to)
  const { data, error, count } = await q
  if (error) return bad(error.message, 500)
  return NextResponse.json({ data: data || [], total: count || 0 })
}

// ---------- POST: add one contact by hand (goes through the same dedupe) ----------
export async function POST(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  if (!b?.name || !String(b.name).trim()) return bad('Name is required.')
  if (!b.phone && !b.email) return bad('A phone number or an email is required.')
  const res = await ingestContacts([{
    name: String(b.name).trim(), phone: b.phone || null, email: b.email || null, website: b.website || null,
    address: b.address || null, pincode: b.pincode || null, city: b.city || null,
    locality_id: b.locality_id || null, category_id: b.category_id || null,
    party_type: b.party_type === 'individual' ? 'individual' : 'business', note: b.note || null,
    consented: !!b.consented, url: b.url || null,
  }], 'manual', null)
  return NextResponse.json(res, { status: res.new || res.existing_customer ? 201 : 200 })
}
