import { NextRequest } from 'next/server'
import { buildDeployCmd, buildDbstartCmd, WINPESHL_INI } from '@/lib/qc-agent/usb/deploy'
import { buildFirstLogonScript } from '@/lib/qc-agent/usb/firstlogon'
import { UNATTEND_XML, CHROME_ASSOC_XML, officeXml, type OfficeKind } from '@/lib/qc-agent/usb/config-files'
import { publicOrigin } from '@/lib/qc-agent/origin'
import { buildGoScript, buildLineTxt, START_CMD } from '@/lib/qc-agent/launcher'
import { buildBootCheckScript } from '@/lib/qc-agent/usb/bootcheck'
import { buildFixCmd } from '@/lib/qc-agent/usb/fix-cmd'

// GET /q/usb-files/<name> -- the small files the pen-drive writer
// (/q/pendrive/<ticket>/<os>) copies onto each pen drive. Public and fixed:
// none of them holds a secret (the key and Wi-Fi come inside the one-time
// writer script instead).
const text = (body: string) =>
  new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })

export async function GET(req: NextRequest, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  const base = publicOrigin(req.nextUrl.origin)
  switch (name) {
    case 'deploy.cmd': return text(buildDeployCmd())
    // Baked into boot.wim by the office server's bundle build (scripts/pendrive/build-bundle.sh).
    case 'dbstart.cmd': return text(buildDbstartCmd())
    case 'winpeshl.ini': return text(WINPESHL_INI)
    // The pen drive's "DB Auto Check.cmd" (right-click > Run as administrator)
    // and the menu script it starts -- the same as the typed /q/go line.
    case 'go.ps1': return text(buildGoScript(base))
    case 'start.cmd': return text(START_CMD)
    case 'line.txt': return text(buildLineTxt(base))
    case 'firstlogon.ps1': return text(buildFirstLogonScript(base))
    // Read-only check for a laptop that won't start from the pen drive (lib/qc-agent/usb/bootcheck.ts).
    case 'boot-check.ps1': return text(buildBootCheckScript())
    // Repair menu for a Windows that won't start (lib/qc-agent/usb/fix-cmd.ts).
    case 'fix.cmd': return text(buildFixCmd())
    case 'unattend.xml': return text(UNATTEND_XML)
    case 'chrome-assoc.xml': return text(CHROME_ASSOC_XML)
    case 'office.xml': {
      const kind: OfficeKind = req.nextUrl.searchParams.get('kind') === 'business' ? 'business' : 'home'
      // ?apps=Excel,Word -> just those apps (the typed request "excel only").
      const apps = (req.nextUrl.searchParams.get('apps') || '').split(',').map((a) => a.trim()).filter((a) => /^[A-Za-z]{2,12}$/.test(a))
      return text(officeXml(kind, apps))
    }
    default: return new Response('Not found', { status: 404 })
  }
}
