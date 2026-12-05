import { NextRequest } from 'next/server'
import { createHash } from 'crypto'
import { supabaseAdmin } from '@/lib/supabase/service'
import { hashUsbKey, newUsbKey } from '@/lib/qc-agent/usb-keys'
import { signedBundleBases, getShopWifi, wlanProfileXml } from '@/lib/qc-agent/usb/bundle'
import { buildMacWriter, buildWinWriter, writerError } from '@/lib/qc-agent/usb/writer'
import { writerFilesOrigin } from '@/lib/qc-agent/origin'

// GET /q/pendrive/<ticket>/<mac|win> -- the pen-drive writer script for the line
// "New Entry -> Make Pen Drive" showed. No login: the 10-character ticket is the
// credential, and it works ONCE (2 hours). Using it sets the pen drive's real key
// (only its hash is stored) and puts the raw key in the script, which writes it
// straight onto the pen drive.
const text = (body: string) =>
  new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })

export async function GET(req: NextRequest, { params }: { params: Promise<{ ticket: string; os: string }> }) {
  const { ticket, os: rawOs } = await params
  const os = rawOs === 'mac' ? 'mac' : rawOs === 'win' ? 'win' : null
  if (!os) return new Response('Not found', { status: 404 })
  const t = (ticket || '').toUpperCase()
  if (!/^[A-Z2-9]{10}$/.test(t)) return text(writerError(os, 'This line is not valid. Click New Entry > Make Pen Drive for a new one.'))

  const bases = await signedBundleBases()
  if (!bases) return text(writerError(os, 'The office server is not set up for pen drives yet.'))

  // Use the ticket exactly once: only an unused, unexpired, unrevoked row matches.
  const key = newUsbKey()
  const { data: row } = await supabaseAdmin
    .from('qc_usb_keys')
    .update({ token_hash: hashUsbKey(key), make_ticket_used_at: new Date().toISOString() })
    .eq('make_ticket_hash', createHash('sha256').update(t).digest('hex'))
    .is('make_ticket_used_at', null)
    .is('revoked_at', null)
    .gt('make_ticket_expires_at', new Date().toISOString())
    .select('id, office_kind')
    .maybeSingle()
  if (!row) return text(writerError(os, 'This line was already used or has expired (lines last 2 hours). Click New Entry > Make Pen Drive for a new one.'))

  const wifi = await getShopWifi()
  const input = {
    mode: 'make' as const,
    erp: writerFilesOrigin(req.nextUrl.origin),
    key,
    bases,
    officeKind: (row.office_kind === 'business' ? 'business' : 'home') as 'home' | 'business',
    wifiXml: wifi ? wlanProfileXml(wifi) : null,
  }
  return text(os === 'mac' ? buildMacWriter(input) : buildWinWriter(input))
}
