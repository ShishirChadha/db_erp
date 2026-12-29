import { NextRequest, NextResponse, after } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { liveSessionByCode, readJsonLimited } from '@/lib/qc-agent/session'
import type { LiveSnapshot, BackgroundResults } from '@/lib/qc-agent/types'
import { diagnose, proposedFixes } from '@/lib/qc-agent/troubleshoot'
import { isAutoSafeFix } from '@/lib/qc-agent/troubleshoot-features'
import { platformOf } from '@/lib/qc-agent/parse'
import { recordInstalledDrivers } from '@/lib/qc-agent/driver-library'
import { processAsk } from '@/lib/qc-agent/assistant'

export const maxDuration = 90

// POST -- the script's heartbeat every ~3 s while the laptop is being tested:
// what is plugged in right now + the background tests' progress. Answers with
// any pending request from the test page (brightness sweep). Code-only.
//
// Only the script writes `live` and `background_results`, so the sticky
// merge below (ports seen so far, LAN seen up, most monitors seen) can't race
// the test page, which only writes interactive_results.

const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : undefined)

export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const found = await liveSessionByCode(code)
  if ('error' in found) return found.error
  const parsed = await readJsonLimited(req)
  if ('error' in parsed) return parsed.error
  const { row } = found
  const inc = (parsed.body.live || {}) as LiveSnapshot
  const prev = (row.live || {}) as LiveSnapshot

  const usb = Array.isArray(inc.usb)
    ? inc.usb.slice(0, 30).map((u) => ({ id: str(u?.id) || '', name: str(u?.name), path: str(u?.path) }))
    : []
  const seen = [...(prev.usb_seen || [])]
  for (const u of usb) {
    if (u.path && !seen.some((s) => s.path === u.path)) seen.push({ path: u.path, name: u.name })
  }
  const live: LiveSnapshot = {
    usb,
    monitors_active: typeof inc.monitors_active === 'number' ? inc.monitors_active : null,
    ethernet_up: typeof inc.ethernet_up === 'boolean' ? inc.ethernet_up : null,
    on_ac: typeof inc.on_ac === 'boolean' ? inc.on_ac : null,
    battery_percent: typeof inc.battery_percent === 'number' ? inc.battery_percent : null,
    office: inc.office && typeof inc.office === 'object' ? { installed: inc.office.installed === true, installing: inc.office.installing === true } : null,
    updates_installing: inc.updates_installing === true,
    usb_seen: seen.slice(0, 20),
    ethernet_seen_up: !!prev.ethernet_seen_up || inc.ethernet_up === true,
    monitors_max: Math.max(prev.monitors_max || 0, typeof inc.monitors_active === 'number' ? inc.monitors_active : 0),
  }

  const update: Record<string, unknown> = { live, live_at: new Date().toISOString() }
  // The laptop's background file doesn't carry the Lenovo install status (that
  // arrives on /lenovo), so keep it across live updates. Laid over the results
  // so far: "Test again" re-runs only some tests, and the rest stay. (A full run
  // starts from nothing -- /report clears them -- and its file only grows.)
  if (parsed.body.background && typeof parsed.body.background === 'object') {
    const prevBg = (row.background_results || {}) as Record<string, unknown>
    update.background_results = { ...prevBg, ...parsed.body.background, ...(prevBg.lenovo_install ? { lenovo_install: prevBg.lenovo_install } : {}), ...(prevBg.fix_run ? { fix_run: prevBg.fix_run } : {}) }
  }

  // A command the script already finished (its re-read came back with
  // recheck_for = that command) is not handed out again -- otherwise a script
  // that reconnects would repeat it (e.g. run the fixes twice).
  const cmd = row.interactive_results?.command
  const cmdDone = !!cmd && (row.hardware_report as any)?.recheck_for === cmd.at
  let command: unknown = cmdDone ? null : cmd ?? null

  // An install / fix is handed to ONE script session. The laptop restarting in
  // the middle (a BIOS update restarts it by itself) starts a new session, which
  // must not run it again -- a second BIOS flash and restart. That install is
  // closed as interrupted instead; Check again shows what is installed now.
  const runId = typeof parsed.body.run === 'string' ? parsed.body.run.slice(0, 40) : null
  if (cmd && !cmdDone && runId && (cmd.name === 'lenovo_install' || cmd.name === 'fix' || cmd.name === 'ai_script' || cmd.name === 'restart')) {
    if (!cmd.taken_by) {
      update.interactive_results = { ...(row.interactive_results || {}), command: { ...cmd, taken_by: runId } }
    } else if (cmd.taken_by !== runId && cmd.name === 'restart') {
      // Back on this run after the restart a person asked for (a new script
      // session, started by the one-time rejoin task): re-read the facts once.
      // The restart itself is never handed out again.
      const again = { name: 'recheck' as const, at: new Date().toISOString() }
      update.interactive_results = { ...(row.interactive_results || {}), command: again }
      const o = (row.options || {}) as NonNullable<typeof row.options>
      update.options = { ...o, restart: { ...(o.restart || { at: cmd.at }), back_at: again.at } }
      command = again
    } else if (cmd.taken_by !== runId) {
      command = null
      // An approved script is never run a second time after a restart.
      if (cmd.name === 'ai_script' && cmd.ask_id) {
        update.interactive_results = { ...(row.interactive_results || {}), command: null }
        await supabaseAdmin.from('troubleshoot_asks')
          .update({ script_state: 'failed', script_result: { ok: false, error: 'The computer restarted or reconnected before the script reported back. It was not run again; check the computer, then press Check again.' } })
          .eq('id', cmd.ask_id).in('script_state', ['approved', 'running'])
      }
      const key = cmd.name === 'fix' ? 'fix_run' : 'lenovo_install'
      const bgNow = (update.background_results ?? row.background_results ?? {}) as Record<string, any>
      const cur = cmd.name === 'ai_script' ? null : bgNow[key]
      if (cur && cur.at === cmd.at && cur.state === 'running') {
        update.background_results = {
          ...bgNow,
          [key]: { ...cur, state: 'done', interrupted: true, progress: null, finished_at: new Date().toISOString(),
            error: 'The computer restarted before this reported back (a BIOS update restarts it by itself). Press Check again to see what is installed now.' },
        }
      }
    }
  }

  // Pen-drive Troubleshoot: once the scans on the laptop are done, apply the
  // safe fixes the server's own diagnosis proposes, by itself -- the person at
  // the laptop chose the problem. One round per run of the line.
  const opts = row.options || {}
  const newBg = (update.background_results ?? row.background_results) as BackgroundResults | null
  if (opts.auto_fix && opts.mode === 'troubleshoot' && !opts.auto_fix_at && newBg?.stage === 'done' && (!cmd || cmdDone)) {
    const cards = diagnose({ report: row.hardware_report, background: newBg, interactive: row.interactive_results, live, complaints: opts.complaints, platform: platformOf(row.hardware_report) })
    const ids = [...proposedFixes(cards)].filter(isAutoSafeFix).slice(0, 30)
    const at = new Date().toISOString()
    update.options = { ...opts, auto_fix_at: at, auto_fix_ids: ids, auto_fix_rounds: (opts.auto_fix_rounds || 0) + 1 }
    if (ids.length) {
      command = { name: 'fix', at, ids }
      update.interactive_results = { ...(row.interactive_results || {}), command }
      update.background_results = { ...(newBg as object), fix_run: { at, state: 'running', progress: 'Fixing by itself…', results: [] } }
    }
  }

  // A typed request with unknown words waits for the scans; once they are done
  // the bank / Claude look at it after this answer (Claude takes 5-20 s).
  const scansDone = newBg?.stage === 'done' || platformOf(row.hardware_report) === 'mac'
  let wake: string[] = []
  if (opts.ask_waiting && scansDone && row.hardware_report) {
    update.options = { ...((update.options as object) || opts), ask_waiting: false }
    const { data: claimed } = await supabaseAdmin.from('troubleshoot_asks')
      .update({ status: 'thinking' }).eq('session_id', row.id).eq('status', 'waiting_scan').select('id')
    wake = (claimed || []).map((a: any) => a.id)
  }

  const { error } = await supabaseAdmin.from('qc_agent_sessions').update(update).eq('id', row.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (wake.length) after(async () => { for (const a of wake) await processAsk(a) })

  // Maker drivers the background step just installed OK -> the driver library
  // (only when its results first appear, not on every 3-second heartbeat).
  const newLen = (parsed.body.background as any)?.lenovo
  const oldLen = (row.background_results as any)?.lenovo
  if (Array.isArray(newLen?.results) && newLen.results.length && JSON.stringify(newLen.results) !== JSON.stringify(oldLen?.results || [])) {
    await recordInstalledDrivers(newLen.vendor, newLen.mt, newLen.model, newLen.results).catch(() => 0)
  }

  return NextResponse.json({
    command,
    page_finished: !!row.interactive_results?.finished,
    stop: false,
    // The latest typed-request answer, printed once in the laptop's window.
    notice: opts.notice ?? null,
  })
}
