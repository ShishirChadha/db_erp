import { NextRequest, NextResponse } from 'next/server'
import { liveSessionByCode } from '@/lib/qc-agent/session'
import { deviceKind, isAllInOne, parseBrand, parseModel, platformOf } from '@/lib/qc-agent/parse'
import { macModel } from '@/lib/qc-agent/mac-models'
import { diagnose, qcFixCards } from '@/lib/qc-agent/troubleshoot'
import { isAutoSafeFix, FEATURE_BY_KEY } from '@/lib/qc-agent/troubleshoot-features'

// GET -- what the no-login /qc-test page on the laptop needs: which steps
// apply to this machine, what's plugged in right now, background progress,
// and the answers saved so far. Code-only. Nothing cost- or vendor-related
// exists in this row to leak.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const found = await liveSessionByCode(code)
  if ('error' in found) return found.error
  const { row } = found
  const r = row.hardware_report
  const brand = r ? parseBrand(r.system?.manufacturer) : ''
  const platform = platformOf(r)
  const known = macModel(r?.mac?.model_identifier)
  const liveAgeMs = row.live_at ? Date.now() - new Date(row.live_at).getTime() : null
  const opts = row.options || {}
  // Troubleshoot: the same cards the ERP shows, so the laptop itself can show
  // what was found and fixed (a pen-drive run fixes by itself).
  const troubleshoot = opts.mode === 'troubleshoot' && r
    ? {
        cards: diagnose({ report: r, background: row.background_results, interactive: row.interactive_results, live: row.live, complaints: opts.complaints, platform }),
        auto_fix: !!opts.auto_fix,
        auto_fix_at: opts.auto_fix_at || null,
        auto_fix_ids: opts.auto_fix_ids || [],
        fix_run: row.background_results?.fix_run || null,
        fix_history: opts.fix_history || [],
      }
    : null

  return NextResponse.json({
    code: row.code,
    reported: !!r,
    script_connected: liveAgeMs != null && liveAgeMs < 20_000,
    // Only what the page needs -- not the pen drive's key id or other internals.
    options: { heat_test: opts.heat_test, mode: opts.mode, complaints: opts.complaints, check_only: !!opts.check_only, source: opts.source },
    troubleshoot,
    // Auto Check: features a hands-on test (or the diagnosis) found a problem
    // with, for the laptop page's "Try to fix" -- only fixes safe to run by
    // themselves are offered there.
    qc_fix: opts.mode !== 'troubleshoot' && r && platform === 'windows'
      ? {
          cards: qcFixCards({ report: r, background: row.background_results, interactive: row.interactive_results, live: row.live, platform, device: deviceKind(r) })
            // The laptop page offers it only where a hands-on test was marked Problem.
            .filter((c) => (FEATURE_BY_KEY[c.key]?.answers || []).some((a) => (row.interactive_results?.answers as any)?.[a]?.result === 'fail'))
            .map((c) => ({ key: c.key, label: c.label, state: c.state, summary: c.summary, part: c.part ?? null, can_fix: c.fixes.some((f) => isAutoSafeFix(f.id)) })),
          fix_run: row.background_results?.fix_run ?? null,
        }
      : null,
    machine: r
      ? {
          device: deviceKind(r),
          // All-in-one: screen, speakers, mic tests like a laptop (no keyboard / trackpad / hinges).
          aio: isAllInOne(r),
          platform,
          // null = model not in the table: ask, don't assume.
          has_touch_bar: platform === 'mac' ? (known ? !!known.touchBar : null) : false,
          has_touch_id: platform === 'mac' ? (known ? !!known.touchId : null) : false,
          name: `${brand} ${parseModel(r, brand)}`.trim(),
          serial: r.bios?.serial || '',
          touch: !!r.touch,
          has_camera: (r.cameras || []).length > 0,
          has_battery: !!r.battery?.present,
          has_lan: (r.net || []).some((n) => n.media === 'ethernet'),
          // Only ask about the BIOS password by hand when Windows couldn't tell us.
          // Macs have no BIOS prompt to ask about (the firmware password is its own check).
          bios_password_known: platform === 'mac' || r.bios_password?.set === true || r.bios_password?.set === false,
        }
      : null,
    background: {
      stage: row.background_results?.stage ?? null,
      stage_progress: row.background_results?.stage_progress ?? null,
    },
    live: row.live || null,
    interactive: row.interactive_results || {},
  })
}
