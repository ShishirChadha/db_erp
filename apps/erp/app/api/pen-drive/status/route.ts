import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess, isOwner } from '@/lib/auth/session'
import { logAuditEvent } from '@/lib/audit-log'
import { readBundleInfo, getShopWifi } from '@/lib/qc-agent/usb/bundle'

// GET -- what the Make Pen Drive page shows: the Windows files on the office
// server and the shop Wi-Fi name (never its password).
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, 'new_entry')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const [bundle, wifi] = await Promise.all([readBundleInfo(), getShopWifi()])
  return NextResponse.json({ bundle, wifi_ssid: wifi?.ssid || null, can_edit_wifi: isOwner(user) })
}

// PUT { ssid, password } -- owner: the shop Wi-Fi every new pen drive carries,
// so each laptop gets internet by itself. Empty ssid = none.
export async function PUT(req: NextRequest) {
  const user = await getSessionUser(req)
  if (!isOwner(user)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const ssid = typeof body?.ssid === 'string' ? body.ssid.trim().slice(0, 32) : ''
  const password = typeof body?.password === 'string' ? body.password.slice(0, 63) : ''
  if (password && password.length < 8) return NextResponse.json({ error: 'A Wi-Fi password has at least 8 characters.' }, { status: 400 })
  const { error } = ssid
    ? await supabaseAdmin.from('app_settings').upsert({ key: 'pendrive_wifi', value: JSON.stringify({ ssid, password }), updated_at: new Date().toISOString(), updated_by: user.id }, { onConflict: 'key' })
    : await supabaseAdmin.from('app_settings').delete().eq('key', 'pendrive_wifi')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  await logAuditEvent({
    actor: { id: user.id, email: user.email, role: user.role },
    actionType: 'update', module: 'settings', tableName: 'app_settings', recordLabel: 'Pen drive shop Wi-Fi', metadata: { ssid },
  })
  return NextResponse.json({ ok: true })
}
