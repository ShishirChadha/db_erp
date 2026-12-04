import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { isExpired, SESSION_COLUMNS, AUTO_CHECK_PAGES, canSeeRun } from '@/lib/qc-agent/session'
import type { SessionRow } from '@/lib/qc-agent/evaluate'

// POST -- "Check again" on the review screen. Asks the script on the laptop to
// re-read its hardware facts (activation, battery, BIOS, drivers, locks...)
// through the same command slot the brightness sweep uses; the script answers
// on /api/qc-agent/<code>/recheck within a few seconds. Nothing is decided here.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, AUTO_CHECK_PAGES)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('id', id).maybeSingle()
  const row = data as SessionRow | null
  if (!row || !canSeeRun(user, row)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.status === 'completed') return NextResponse.json({ error: 'This check is already saved.' }, { status: 409 })
  if (isExpired(row)) return NextResponse.json({ error: 'This code has expired.' }, { status: 409 })

  const body = await req.json().catch(() => ({}))
  // Windows Update / drivers: also search Windows Update again (1-2 minutes, no installs).
  const scanUpdates = ['windows_updates', 'drivers', 'feature_drivers'].includes(String(body?.key || ''))
  const at = new Date().toISOString()
  // "All devices working": also install the drivers Windows Update offers
  // (never firmware), when this check has driver installs switched on.
  const installDrivers = (body?.key === 'drivers' || body?.key === 'feature_drivers') && row.options?.install_drivers !== false
  // ...and then the maker's own catalog (Lenovo / HP / Dell drivers), and
  // "Windows activated" tries activation with the key in the BIOS.
  const command = scanUpdates
    ? { name: 'recheck' as const, at, scan_updates: true, install_drivers: installDrivers, maker: installDrivers }
    : {
        name: 'recheck' as const, at,
        ...(body?.key === 'activation' ? { activate: true } : {}),
        // "Disk not encrypted": turn drive encryption off (stock QC only).
        ...(body?.key === 'bitlocker' && row.options?.mode !== 'troubleshoot' && !row.options?.check_only ? { decrypt: true } : {}),
        // "Microsoft 365 installed": install it (edition from the pen drive, else home).
        ...(body?.key === 'office' ? { install_office: (row.options?.office_kind === 'business' ? 'business' : 'home') as 'home' | 'business' } : {}),
      }
  const interactive = { ...(row.interactive_results || {}), command }
  const { error } = await supabaseAdmin.from('qc_agent_sessions').update({ interactive_results: interactive }).eq('id', row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, at })
}
