import { buildDriversScript } from '@/lib/qc-agent/script'

// GET /q/drivers -- the drivers step on its own (Windows Update drivers, then
// the maker's catalog drivers; never firmware/BIOS), for a pen-drive install
// where Auto Check was unticked. Public and fixed: it reads nothing from the
// ERP, writes nothing to it, and leaves nothing on the laptop.
export function GET() {
  return new Response(buildDriversScript(), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })
}
