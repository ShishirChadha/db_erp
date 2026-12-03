import { NextRequest } from 'next/server'
import { buildDeployScript } from '@/lib/qc-agent/usb/deploy'
import { buildFirstLogonScript } from '@/lib/qc-agent/usb/firstlogon'
import { UNATTEND_XML, CHROME_ASSOC_XML, STARTNET_CMD, officeXml, type OfficeKind } from '@/lib/qc-agent/usb/config-files'
import { publicOrigin } from '@/lib/qc-agent/origin'

// GET /q/usb-files/<name> -- the files the pen-drive maker (/q/usb-maker)
// copies onto a pen drive. Public and fixed: none of them holds a secret (the
// pen drive's key is pasted into the maker on the shop PC and written straight
// to the stick; it never passes through here).
const text = (body: string) =>
  new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })

export async function GET(req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  const base = publicOrigin(req.nextUrl.origin)
  switch (name) {
    case 'deploy.ps1': return text(buildDeployScript())
    case 'firstlogon.ps1': return text(buildFirstLogonScript(base))
    case 'unattend.xml': return text(UNATTEND_XML)
    case 'chrome-assoc.xml': return text(CHROME_ASSOC_XML)
    case 'startnet.cmd': return text(STARTNET_CMD)
    case 'office.xml': {
      const kind: OfficeKind = req.nextUrl.searchParams.get('kind') === 'business' ? 'business' : 'home'
      return text(officeXml(kind))
    }
    default: return new Response('Not found', { status: 404 })
  }
}
