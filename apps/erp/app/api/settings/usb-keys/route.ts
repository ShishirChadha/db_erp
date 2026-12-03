import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, isOwner } from '@/lib/auth/session'
import { logAuditEvent } from '@/lib/audit-log'
import { hashUsbKey, newUsbKey } from '@/lib/qc-agent/usb-keys'

// Owner-only: the shop's Auto Check pen-drive keys (see lib/qc-agent/usb-keys.ts).

// ---------- GET: every key, newest first (never the key itself) ----------
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req)
  if (!isOwner(user)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const { data, error } = await supabaseAdmin
    .from('qc_usb_keys')
    .select('id, label, created_at, revoked_at, last_used_at, runs_started')
    .order('created_at', { ascending: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data || [])
}

// ---------- POST { label }: make a key. The raw key is returned ONCE. ----------
export async function POST(req: NextRequest) {
  const user = await getSessionUser(req)
  if (!isOwner(user)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 60) : ''
  if (!label) return NextResponse.json({ error: 'Give the pen drive a name, e.g. "Pen drive 1".' }, { status: 400 })

  const key = newUsbKey()
  const { data, error } = await supabaseAdmin
    .from('qc_usb_keys')
    .insert({ label, token_hash: hashUsbKey(key), created_by: user.id })
    .select('id, label, created_at, revoked_at, last_used_at, runs_started')
    .single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  await logAuditEvent({
    actor: { id: user.id, email: user.email, role: user.role },
    actionType: 'create', module: 'settings', tableName: 'qc_usb_keys', recordId: data.id,
    recordLabel: `Auto Check pen drive "${label}"`,
  })
  return NextResponse.json({ ...data, key }, { status: 201 })
}
