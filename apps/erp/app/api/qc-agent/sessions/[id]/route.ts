import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess, isOwner, canEditPage } from '@/lib/auth/session'
import { ASK_COLUMNS, aiCallsToday, AI_DAILY_LIMIT } from '@/lib/qc-agent/assistant'
import { agentCommand, isExpired, SESSION_COLUMNS, AUTO_CHECK_PAGES, canSeeRun } from '@/lib/qc-agent/session'
import { evaluateSession, type SessionRow } from '@/lib/qc-agent/evaluate'
import { diagnose, qcFixCards } from '@/lib/qc-agent/troubleshoot'
import { platformOf, deviceKind } from '@/lib/qc-agent/parse'
import { supportLink } from '@/lib/qc-agent/vendors'

// What Windows Update found / installed, for the review screen's box. A
// "Check again" search is newer than the background one.
function windowsUpdateSummary(row: SessionRow) {
  const r = (row.hardware_report || {}) as any
  const scan = (r.rechecked_at && r.windows_update_scan) || row.background_results?.drivers
  if (!scan) return null
  return {
    from: r.rechecked_at && r.windows_update_scan ? 'check_again' : 'background',
    skipped_reason: scan.skipped_reason ?? null,
    error: scan.error ?? null,
    installed: scan.installed || [],
    available_drivers: (scan.found || []).filter((f: any) => !(scan.installed || []).some((i: any) => i.ok && i.title === f.title)),
    software: scan.software || [],
    firmware: scan.firmware || [],
    restart_needed: !!scan.reboot_required || !!r.windows_update?.reboot_pending,
  }
}

// Lenovo catalog result for the review screen: what fits this laptop, what
// is already current, and what an install did (background or chosen).
function lenovoSummary(row: SessionRow) {
  const bg = (row.background_results || {}) as any
  const scan = bg.lenovo
  if (!scan || scan.error === 'not a Lenovo') return null
  // No maker catalog (ASUS, Acer...): Windows Update only, plus the maker's support page.
  if (scan.vendor === 'other') {
    const man = (row.hardware_report as any)?.system?.manufacturer
    return { vendor: 'other', manufacturer: man ?? null, support: supportLink(man), mt: null, error: null, bios: scan.bios ?? null, packages: [], background_results: [], install: null }
  }
  const ok = new Set<string>([...(scan.results || []), ...(bg.lenovo_install?.results || [])].filter((r: any) => r.result === 'ok').map((r: any) => r.id))
  return {
    vendor: scan.vendor || 'lenovo',
    mt: scan.mt ?? null,
    error: scan.error ?? null,
    bios: scan.bios ?? null,
    packages: (scan.packages || [])
      .filter((p: any) => p.status !== 'not_applicable')
      .map((p: any) => ({ ...p, status: ok.has(p.id) ? 'installed' : p.status })),
    background_results: scan.results || [],
    install: bg.lenovo_install || null,
  }
}

// ---------- GET: progress + everything the review screen needs ----------
// Polled every few seconds by /dashboard/entry/auto-check while a run is open.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, AUTO_CHECK_PAGES)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data, error } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('id', id).maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const row = data as SessionRow
  if (!canSeeRun(user, row)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const isTs = row.options?.mode === 'troubleshoot'
  const [evaluation, asksRes, aiToday] = await Promise.all([
    evaluateSession(row),
    isTs ? supabaseAdmin.from('troubleshoot_asks').select(ASK_COLUMNS).eq('session_id', row.id).order('created_at', { ascending: true }).limit(50) : Promise.resolve({ data: [] as any[] }),
    isTs ? aiCallsToday() : Promise.resolve(0),
  ])
  const liveAgeMs = row.live_at ? Date.now() - new Date(row.live_at).getTime() : null

  return NextResponse.json({
    id: row.id,
    code: row.code,
    command: agentCommand(req.nextUrl.origin, row.code),
    status: row.status,
    expired: isExpired(row),
    expires_at: row.expires_at,
    options: row.options || {},
    reported_at: row.reported_at,
    rechecked_at: (row.hardware_report as any)?.rechecked_at ?? null,
    recheck_for_at: (row.hardware_report as any)?.recheck_for ?? null,
    windows_update: windowsUpdateSummary(row),
    lenovo: lenovoSummary(row),
    mode: row.options?.mode === 'troubleshoot' ? 'troubleshoot' : 'qc',
    troubleshoot: row.options?.mode === 'troubleshoot'
      ? {
          repair_job_id: row.options?.repair_job_id ?? null,
          complaints: row.options?.complaints || [],
          cards: diagnose({ report: row.hardware_report, background: row.background_results, interactive: row.interactive_results, live: row.live, complaints: row.options?.complaints, platform: platformOf(row.hardware_report) }),
          fix_run: row.background_results?.fix_run ?? null,
          saved_to_job_at: (row.options as any)?.saved_to_job_at ?? null,
          // Typed requests on this run (bank / Claude answers, scripts) -- lib/qc-agent/assistant.ts
          asks: asksRes.data || [],
          can_approve_scripts: isOwner(user) || canEditPage(user, 'repair_jobs'),
          is_owner: isOwner(user),
          ai_left_today: Math.max(0, AI_DAILY_LIMIT - aiToday),
        }
      : null,
    // Auto Check: features to offer "Try to fix" for, and the fix in progress.
    qc_fix: row.options?.mode !== 'troubleshoot' && row.hardware_report && platformOf(row.hardware_report) === 'windows'
      ? {
          cards: qcFixCards({ report: row.hardware_report, background: row.background_results, interactive: row.interactive_results, live: row.live, platform: 'windows', device: deviceKind(row.hardware_report) }),
          fix_run: row.background_results?.fix_run ?? null,
        }
      : null,
    script_connected: liveAgeMs != null && liveAgeMs < 20_000,
    background: {
      stage: row.background_results?.stage ?? null,
      stage_progress: row.background_results?.stage_progress ?? null,
    },
    page_finished: !!row.interactive_results?.finished,
    retest: row.interactive_results?.retest || null,
    platform: row.hardware_report ? platformOf(row.hardware_report) : null,
    asset_id: row.asset_id,
    evaluation,
    ...(req.nextUrl.searchParams.get('raw') === '1'
      ? { raw: { hardware_report: row.hardware_report, background_results: row.background_results, live: row.live, interactive_results: row.interactive_results } }
      : {}),
  })
}

// ---------- DELETE: discard an unfinished check ("start fresh") ----------
// Nothing in a run is stock or QC until Save, so discarding just ends it: the
// code stops working (the laptop's script stops), it leaves "Unfinished
// checks", and the pen drive starts a new run next time. The row is kept
// (expired, marked discarded) rather than deleted.
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, AUTO_CHECK_PAGES)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const { data: row } = await supabaseAdmin.from('qc_agent_sessions').select('id, created_by, status, options').eq('id', id).maybeSingle()
  if (!row || !canSeeRun(user, row as any)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.status === 'completed') return NextResponse.json({ error: 'This check is already saved — it can’t be discarded.' }, { status: 409 })
  const now = new Date().toISOString()
  const { error } = await supabaseAdmin.from('qc_agent_sessions')
    .update({ expires_at: now, options: { ...(row.options as object), discarded_at: now, discarded_by: user.id } })
    .eq('id', id).neq('status', 'completed')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
