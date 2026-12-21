import { NextRequest } from 'next/server'
import { liveSessionByCode } from '@/lib/qc-agent/session'
import { buildAgentScript } from '@/lib/qc-agent/script'
import { buildMacScript } from '@/lib/qc-agent/mac-script'
import { buildCleanupPs } from '@/lib/qc-agent/cleanup'
import { supabaseAdmin } from '@/lib/supabase/service'
import { normalizeCode } from '@/lib/qc-agent/session'

// GET /q/ABC123 -- the Auto Check PowerShell script, for
//   irm https://erp.digitalbluez.com/q/ABC123 | iex
// Kept at a short top-level path because the engineer types it by hand on the
// laptop being checked. No login: the code is the credential, and the script
// it returns can only write into that code's own session row.
//
// Errors come back as a PowerShell one-liner too, so `| iex` prints a readable
// message instead of a parse error.

const psText = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })

export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  const found = await liveSessionByCode(code)
  // ?check=1 -- the launcher (/q/go) asking "is this code good?" before running.
  const check = req.nextUrl.searchParams.get('check') === '1'
  if ('error' in found) {
    const status = found.error.status
    const msg = status === 410
      ? 'This Auto Check code has expired or was already used. Run the copy-this-line command again (or the pen drive) to rejoin or start a new check.'
      : 'Unknown Auto Check code. Check the 6 letters on your ERP screen and try again.'
    if (check) return psText(msg)
    // 200 so irm hands the text to iex instead of throwing.
    if (status === 410 && req.nextUrl.searchParams.get('os') !== 'mac') {
      // A SAVED run (e.g. the "rejoin after restart" task, or the desktop
      // shortcut, after the laptop was off at save time): clean up for the
      // customer. An expired one only stops the rejoin task.
      const c = normalizeCode(code)
      const { data: gone } = c ? await supabaseAdmin.from('qc_agent_sessions').select('status').eq('code', c).maybeSingle() : { data: null }
      if (gone?.status === 'completed') {
        return psText(`Write-Host 'This Auto Check is saved in the ERP.' -ForegroundColor Green\r\n& {\r\n${buildCleanupPs()}\r\n}\r\n`)
      }
      return psText(`Write-Host '${msg}' -ForegroundColor Red\r\ntry { Unregister-ScheduledTask -TaskName 'DB Auto Check' -Confirm:$false -ErrorAction Stop } catch {}\r\n`)
    }
    return psText(`Write-Host '${msg}' -ForegroundColor Red\r\n`)
  }
  const { row } = found
  if (check) return psText('OK')
  // ?os=mac -- the bash script for a Mac (fetched by /mac). ?quick=1 shortens the
  // background tests for local development only; never honoured in production.
  // Run again after the script stopped (window closed, laptop slept): if the
  // background tests already finished, only reconnect the live link -- a new
  // hardware report would wipe those results.
  // A pen-drive Troubleshoot run always starts fresh, so a re-run after the
  // restart a fix needed diagnoses the laptop again.
  // A run that had "Test again" also only reconnects (even if the laptop stopped
  // mid-retest): its other results stay; Test again can be pressed once more.
  const reconnect = ((row.background_results as { stage?: string } | null)?.stage === 'done' || (!!row.interactive_results?.retest && !!row.hardware_report)) && !row.options?.auto_fix
  if (req.nextUrl.searchParams.get('os') === 'mac') {
    return psText(buildMacScript({
      base: req.nextUrl.origin,
      code: row.code,
      heatTest: row.options?.heat_test !== false,
      reconnect,
      mode: row.options?.mode === 'troubleshoot' ? 'troubleshoot' : 'qc',
      stress: row.options?.mode === 'troubleshoot' ? row.options?.stress === true : true,
      quick: process.env.NODE_ENV !== 'production' && req.nextUrl.searchParams.get('quick') === '1',
    }))
  }
  return psText(buildAgentScript({
    base: req.nextUrl.origin,
    code: row.code,
    heatTest: row.options?.heat_test !== false,
    installDrivers: row.options?.mode !== 'troubleshoot' && row.options?.install_drivers === true,
    reconnect,
    mode: row.options?.mode === 'troubleshoot' ? 'troubleshoot' : 'qc',
    stress: row.options?.mode === 'troubleshoot' ? row.options?.stress === true : true,
    // Our own stock only: never a customer's (Troubleshoot) or a vendor's (check only) laptop.
    decrypt: row.options?.mode !== 'troubleshoot' && !row.options?.check_only,
    // Same: Chrome is installed only on our own stock.
    installChrome: row.options?.mode !== 'troubleshoot' && !row.options?.check_only,
    // Then Microsoft 365 when it's missing (owner, 2026-12-21) -- same rule, and
    // not once the review marked it N/A (sold without Office).
    officeKind: row.options?.mode !== 'troubleshoot' && !row.options?.check_only && (row.options as any)?.review?.decisions?.office?.result !== 'na'
      ? (row.options?.office_kind === 'business' ? 'business' : 'home')
      : null,
  }))
}
