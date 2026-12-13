import { NextRequest } from 'next/server'
import { buildDriversScript } from '@/lib/qc-agent/script'

// GET /q/drivers -- the drivers step on its own (Windows Update drivers, then
// the maker's catalog drivers; never firmware/BIOS), for a pen-drive install
// where Auto Check was unticked. ?updates=1 also installs Windows' own updates,
// ?drivers=0 skips the drivers (pen drive "set up without Auto Check",
// 2026-12-13). Public and fixed: it reads nothing from the ERP, writes nothing
// to it, and leaves nothing on the laptop.
export function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams
  const script = buildDriversScript({ drivers: q.get('drivers') !== '0', updates: q.get('updates') === '1' })
  return new Response(script, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
}
