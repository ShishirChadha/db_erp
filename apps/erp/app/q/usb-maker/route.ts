import { NextRequest } from 'next/server'
import { buildMakerScript } from '@/lib/qc-agent/usb/maker'
import { publicOrigin } from '@/lib/qc-agent/origin'

// GET /q/usb-maker -- the PowerShell that makes a DB install pen drive on a
// shop Windows PC:  irm https://erp.digitalbluez.com/q/usb-maker | iex
// (see lib/qc-agent/usb/maker.ts). No secret in it: it asks for the key.
export function GET(req: NextRequest) {
  return new Response(buildMakerScript(publicOrigin(req.nextUrl.origin)), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}
