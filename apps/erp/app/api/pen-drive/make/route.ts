import { NextRequest, NextResponse } from 'next/server'
import { createHash, randomBytes, randomInt } from 'crypto'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { logAuditEvent } from '@/lib/audit-log'
import { CODE_ALPHABET } from '@/lib/qc-agent/session'
import { publicOrigin, writerFilesOrigin } from '@/lib/qc-agent/origin'
import { signUpdateToken } from '@/lib/qc-agent/usb/bundle'

// POST { office: 'home' | 'business' } -- "New Entry -> Make Pen Drive".
// Makes a pen-drive key row and a one-time MAKE TICKET (2 hours). The lines it
// returns carry only the ticket; /q/pendrive/<ticket>/<os> consumes it and
// hands out the script with the real key. Revoking the key is owner-only
// (Settings -> Auto Check Pen Drives).
export async function POST(req: NextRequest) {
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, 'new_entry')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const office = body?.office === 'business' ? 'business' : 'home'
  const erp = publicOrigin(req.nextUrl.origin)
  // A Mac line made on the dev server runs on that same Mac: point it at the dev
  // server so the pen drive gets the unpushed files. Windows lines stay public.
  const macBase = writerFilesOrigin(req.nextUrl.origin)

  // "Update a pen drive": no new key, just a signed 2-hour line.
  if (body?.mode === 'update') {
    const tok = await signUpdateToken(office)
    if (!tok) return NextResponse.json({ error: 'The office server is not set up for pen drives yet.' }, { status: 503 })
    return NextResponse.json({
      mode: 'update', expires_in_minutes: 120,
      mac: `curl -fsSL ${macBase}/q/pendrive-update/${tok}/mac | bash`,
      windows: `irm ${erp}/q/pendrive-update/${tok}/win | iex`,
    })
  }

  let ticket = ''
  for (let i = 0; i < 10; i++) ticket += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  const sha = (s: string) => createHash('sha256').update(s).digest('hex')
  // e.g. "Pen drive 04 Dec 2:34 pm (admin)" -- the time tells drives made the same day apart.
  const now = new Date()
  const day = now.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' })
  const time = now.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s+/g, ' ')
  const label = `Pen drive ${day} ${time} (${(user.email || 'staff').split('@')[0]})`.slice(0, 60)
  const { data, error } = await supabaseAdmin.from('qc_usb_keys').insert({
    label,
    // A placeholder nobody knows; the real key's hash is set when the ticket is used.
    token_hash: sha(randomBytes(32).toString('hex')),
    created_by: user.id,
    make_ticket_hash: sha(ticket),
    make_ticket_expires_at: new Date(Date.now() + 2 * 3600_000).toISOString(),
    office_kind: office,
  }).select('id, label').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  await logAuditEvent({
    actor: { id: user.id, email: user.email, role: user.role },
    actionType: 'create', module: 'settings', tableName: 'qc_usb_keys', recordId: data.id,
    recordLabel: `Auto Check pen drive "${data.label}" (Make Pen Drive)`,
  })
  return NextResponse.json({
    mode: 'make',
    label: data.label,
    expires_in_minutes: 120,
    mac: `curl -fsSL ${macBase}/q/pendrive/${ticket}/mac | bash`,
    windows: `irm ${erp}/q/pendrive/${ticket}/win | iex`,
  }, { status: 201 })
}
