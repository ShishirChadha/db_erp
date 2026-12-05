import { NextRequest } from 'next/server'
import { signedBundleBases, getShopWifi, wlanProfileXml, verifyUpdateToken } from '@/lib/qc-agent/usb/bundle'
import { buildMacWriter, buildWinWriter, writerError } from '@/lib/qc-agent/usb/writer'
import { writerFilesOrigin } from '@/lib/qc-agent/origin'

// GET /q/pendrive-update/<token>/<mac|win> -- the "Update a pen drive" script:
// refreshes the small files on a DB pen drive (keeping its key) and only the
// big files that differ from the newest copy. The token is signed, 2 hours.
const text = (body: string) =>
  new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string; os: string }> }) {
  const { token, os: rawOs } = await params
  const os = rawOs === 'mac' ? 'mac' : rawOs === 'win' ? 'win' : null
  if (!os) return new Response('Not found', { status: 404 })
  const v = await verifyUpdateToken(token)
  if ('error' in v) return text(writerError(os, v.error))
  const bases = await signedBundleBases()
  if (!bases) return text(writerError(os, 'The office server is not set up for pen drives yet.'))
  const wifi = await getShopWifi()
  const input = { mode: 'update' as const, erp: writerFilesOrigin(req.nextUrl.origin), key: '', bases, officeKind: v.office, wifiXml: wifi ? wlanProfileXml(wifi) : null }
  return text(os === 'mac' ? buildMacWriter(input) : buildWinWriter(input))
}
