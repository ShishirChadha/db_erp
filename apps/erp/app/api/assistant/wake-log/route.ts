import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth/session'
import { isDbMaster } from '@/lib/assistant/settings'
import { supabaseAdmin } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

// "Hey DB" diagnostics (2026-11-30): what each device's wake listener heard and
// what state it is in, so "she never wakes on the laptop" can be read here
// instead of only inside that browser tab. One app_settings row, the latest
// snapshot per device kind; the owner's own short phrases only (<= 6 words).
const KEY = 'assistant_wake_log'
const DEVICES = ['Mac', 'Windows', 'Android', 'iPhone', 'Other']
const KINDS = ['heard', 'woke', 'error', 'paused']

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req)
  if (!user || !(await isDbMaster(user))) return NextResponse.json({ error: 'DB is private to her owner.' }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const device = DEVICES.includes(body.device) ? body.device : 'Other'
  const entries = (Array.isArray(body.entries) ? body.entries : []).slice(0, 25)
    .filter((e: any) => KINDS.includes(e?.kind) && Number.isFinite(e?.at))
    .map((e: any) => ({ at: new Date(e.at).toISOString(), kind: e.kind, text: String(e.text ?? '').slice(0, 120) }))
  const snapshot = {
    saved_at: new Date().toISOString(),
    browser: String(body.browser ?? '').slice(0, 160),
    state: String(body.state ?? '').slice(0, 80),
    state_since: Number.isFinite(body.state_at) && body.state_at > 0 ? new Date(body.state_at).toISOString() : null,
    tab_visible: !!body.visible,
    entries,
  }
  const { data } = await supabaseAdmin.from('app_settings').select('value').eq('key', KEY).maybeSingle()
  let all: Record<string, unknown> = {}
  try { all = data?.value ? JSON.parse(data.value) : {} } catch { all = {} }
  all[device] = snapshot
  await supabaseAdmin.from('app_settings')
    .upsert({ key: KEY, value: JSON.stringify(all), updated_at: snapshot.saved_at, updated_by: user.id }, { onConflict: 'key' })
  return NextResponse.json({ ok: true })
}
