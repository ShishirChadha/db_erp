import { NextRequest, NextResponse } from 'next/server'
import { createHash } from 'crypto'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager, requireBankOwner, bad } from '@/lib/lead-bank/auth'
import { normalizeIndianPhone } from '@db/shared'

const REASONS = ['opted_out', 'wrong_number', 'dnd', 'competitor', 'staff', 'erased', 'other']
const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex')

// ---------- GET: the do-not-contact list (hashes only; the number itself is not kept) ----------
export async function GET(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const sp = new URL(req.url).searchParams
  const check = sp.get('check')?.trim()
  if (check) {
    const n = normalizeIndianPhone(check)
    const e = check.includes('@') ? check.toLowerCase() : null
    const { data } = await supabaseAdmin.from('lead_suppressions').select('id, reason, created_at')
      .or([n ? `phone_hash.eq.${sha(n)}` : '', e ? `email_hash.eq.${sha(e)}` : ''].filter(Boolean).join(',') || 'id.is.null')
    return NextResponse.json({ suppressed: (data || []).length > 0, rows: data || [] })
  }
  const { data, error, count } = await supabaseAdmin.from('lead_suppressions')
    .select('id, reason, note, created_at, phone_hash, email_hash, by:profiles!lead_suppressions_added_by_fkey ( full_name )', { count: 'exact' })
    .order('created_at', { ascending: false }).limit(200)
  if (error) return bad(error.message, 500)
  return NextResponse.json({
    total: count || 0,
    data: (data || []).map((r: any) => ({ id: r.id, reason: r.reason, note: r.note, created_at: r.created_at, by: r.by?.full_name || null, kind: r.phone_hash ? 'phone' : 'email' })),
  })
}

// ---------- POST {phone?, email?, reason, note}: never contact this number/email ----------
export async function POST(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  const reason = REASONS.includes(b?.reason) ? b.reason : 'opted_out'
  const phone = normalizeIndianPhone(b?.phone)
  const email = b?.email && String(b.email).includes('@') ? String(b.email).trim().toLowerCase() : null
  if (!phone && !email) return bad('Type a valid phone number or email.')
  const note = b?.note ? String(b.note).slice(0, 300) : null
  // Plain inserts: the hash indexes are partial (where … is not null), which
  // an upsert's onConflict can't target. A duplicate (23505) means it is
  // already on the list, which is fine.
  for (const row of [phone ? { phone_hash: sha(phone) } : null, email ? { email_hash: sha(email) } : null]) {
    if (!row) continue
    const { error } = await supabaseAdmin.from('lead_suppressions').insert({ ...row, reason, note, added_by: gate.user.id })
    if (error && error.code !== '23505') return bad(error.message, 500)
  }
  // A contact already in the bank with that number/email stops being handed out now.
  let q = supabaseAdmin.from('lead_contacts').update({ bank_status: 'suppressed' }).neq('bank_status', 'suppressed')
  q = phone && email ? q.or(`phone_norm.eq.${phone},email_norm.eq.${email}`) : phone ? q.eq('phone_norm', phone) : q.eq('email_norm', email!)
  await q
  return NextResponse.json({ success: true }, { status: 201 })
}

// ---------- DELETE ?id=: owner only -- allow contacting again ----------
export async function DELETE(req: NextRequest) {
  const gate = await requireBankOwner(req)
  if (gate.error) return gate.error
  const id = new URL(req.url).searchParams.get('id')
  if (!id) return bad('id is required.')
  const { error } = await supabaseAdmin.from('lead_suppressions').delete().eq('id', id).neq('reason', 'erased')
  if (error) return bad(error.message, 500)
  return NextResponse.json({ success: true })
}
