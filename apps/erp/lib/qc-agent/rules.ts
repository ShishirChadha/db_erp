// Pass/fail rules for every Auto Check item, in one place so the thresholds
// are easy to find and tune. Pure: facts in, verdicts out.
//
// Verdict states:
//   pass / fail / na -- decided (by the script, or by a guided answer)
//   warn             -- something looks off; the engineer must decide
//   unknown          -- couldn't be checked (no admin rights, class missing);
//                       the engineer must decide
//   pending          -- a background test is still running
//   missing          -- a guided check nobody has answered yet
// Only pass/fail/na can be saved; everything else blocks the save button.

import type { BackgroundResults, HardwareReport, InteractiveResults, LiveSnapshot, SessionOptions } from './types'
import { CHECKS, checksFor, type CheckDef, type DeviceKind, type Platform } from './checklist'
import { macModel } from './mac-models'
import { VENDOR_LABEL } from './vendors'
import { batteryHealth, batteryUnits, internalDisks, internalMonitor, isAllInOne, isPlaceholderSerial, parseCpu } from './parse'
import { diagnose } from './troubleshoot'
import type { FeatureKey } from './troubleshoot-features'

export type VerdictState = 'pass' | 'fail' | 'na' | 'warn' | 'unknown' | 'pending' | 'missing'

export interface Verdict {
  key: string
  label: string
  area: string
  kind: CheckDef['kind']
  state: VerdictState
  note: string
  naLabel?: string
  /** A hard fail: overriding it to pass needs a written reason. */
  hard?: boolean
}

export const THRESHOLDS = {
  batteryGood: 70,       // >= this: pass
  batteryFail: 60,       // < this: fail (replace battery); in between: warn + lower grade
  batteryCyclesWarn: 1000,
  diskWearFail: 80,      // % of rated SSD life used
  diskTempWarn: 70,      // °C
  heatSustainedPass: 90, // % of base clock held over the last minute under full load
  heatSustainedFail: 75,
  heatTempWarn: 97,      // °C, where the laptop reports it
  ssdMinReadMbps: 150,
  ssdMinWriteMbps: 50,
  hddMinReadMbps: 40,
  ramMinTestedMb: 1024,
  panelNewerYears: 2,    // panel made this many years after the CPU launched -> likely replaced
  clockWarnMinutes: 10,  // machine clock this far from the ERP's: warn (time zone / sync off)
  clockFailHours: 24,    // this far: fail (wrong BIOS date / CMOS battery)
}

// SSD makers that laptop brands actually fit at the factory, plus the big
// retail brands. Anything else gets a "check this disk's quality" warning.
const KNOWN_DISK_BRANDS = /samsung|sk ?hynix|hynix|kioxia|toshiba|micron|crucial|western digital|wdc|\bwd\b|sandisk|intel|lite-?on|ssstc|kingston|seagate|hgst|hitachi|union memory|ymtc|phison|adata|transcend|biwin|foresee|longsys|lexar|pny|corsair|sabrent|solidigm|bc\d{3}|pm\d{3,4}|mzvl|mz-|sdbp|thnsn|kbg|kxg|hfm|hfs|ct\d{3}|st\d{3,4}|nvme ca|ca\d-|ssd mz|lenovo|dell|hp\b|apple/i

const GENERIC_BATTERY_MAKER = /^(|oem|generic|default|unknown|li-?ion|lion|battery|x+|\d+|na|n\/a|smp-?oem)$/i

const v = (def: CheckDef, state: VerdictState, note = '', hard = false): Verdict => ({
  key: def.key, label: def.label, area: def.area, kind: def.kind, state, note, naLabel: def.naLabel, hard: hard || undefined,
})

export interface RuleInput {
  report: HardwareReport | null
  background: BackgroundResults | null
  interactive: InteractiveResults | null
  live: LiveSnapshot | null
  options: SessionOptions
  device: DeviceKind
  /** Default windows (the original script). */
  platform?: Platform
}

// ---------- Mac-only rules ----------

function activationLock(def: CheckDef, r: HardwareReport): Verdict {
  const m = r.mac || {}
  if (m.activation_lock === 'enabled') {
    return v(def, 'fail', "Activation Lock is ON. The previous owner must remove this Mac from their Apple ID (Find My), or Apple unlocks it with proof of purchase. Don't sell it locked.", true)
  }
  if (m.activation_lock === 'disabled') return v(def, 'pass', 'Activation Lock is off.')
  if (m.find_my_token === true) return v(def, 'fail', 'Find My Mac is on (an iCloud token is stored in the firmware). Sign out of iCloud / remove it from Find My first.', true)
  if (m.find_my_token === false) return v(def, 'pass', 'No Find My token in the firmware (this Mac has no Activation Lock chip).')
  return v(def, 'unknown', 'Could not read the Activation Lock state. Check System Settings → Apple ID is signed out and Find My is off.')
}

function firmwarePassword(def: CheckDef, r: HardwareReport): Verdict {
  const m = r.mac || {}
  if (!m.intel) return v(def, 'na', 'Apple Silicon Macs have no firmware password.')
  if (m.firmware_password === true) return v(def, 'fail', 'A firmware password is set. Remove it (Recovery → Startup Security Utility) before sale.', true)
  if (m.firmware_password === false) return v(def, 'pass', 'No firmware password.')
  return v(def, 'unknown', "Needs the Mac's password to check. Or restart holding Option: a padlock means a firmware password is set.")
}

function fileVault(def: CheckDef, r: HardwareReport): Verdict {
  const fv = r.mac?.filevault
  if (fv === true) return v(def, 'fail', 'FileVault is ON. Turn it off (System Settings → Privacy & Security → FileVault) before sale.', true)
  if (fv === false) return v(def, 'pass', 'FileVault is off.')
  return v(def, 'unknown', 'FileVault state not readable.')
}

function macCompanyLock(def: CheckDef, r: HardwareReport, answers: InteractiveResults['answers']): Verdict {
  const m = r.mac || {}
  const reasons: string[] = []
  if (m.dep) reasons.push('enrolled through Apple Business Manager (DEP)')
  if (m.mdm) reasons.push('enrolled in a company MDM')
  if (m.dep_assigned) reasons.push('a company Remote Management setup is waiting for this Mac (it will lock again after the next reinstall)')
  const oobe = answers?.oobe_company
  if (oobe?.result === 'fail') reasons.push('macOS setup showed a Remote Management screen')
  if (reasons.length) return v(def, 'fail', `Company-locked: ${reasons.join('; ')}. The company must release it from Apple Business Manager.`, true)
  if (!oobe) return v(def, 'missing', 'Answer on the Mac: did macOS setup show a "Remote Management" screen?')
  return v(def, 'pass', m.dep_assigned === false
    ? 'No DEP/MDM enrollment and no Remote Management waiting for this Mac.'
    : 'No DEP/MDM enrollment. (Pre-assigned Remote Management needs the Mac password to check; setup showed none.)')
}

function macDiskHealth(def: CheckDef, r: HardwareReport): Verdict {
  const disks = internalDisks(r)
  if (!disks.length) return v(def, 'fail', 'No internal disk found.', true)
  const s = r.mac?.smart_status
  const name = `${disks[0].name || 'SSD'} (${disks[0].bus_type || 'internal'})`
  if (!s) return v(def, 'unknown', `${name}: S.M.A.R.T. status not reported.`)
  if (/verified/i.test(s)) return v(def, 'pass', `${name}: S.M.A.R.T. Verified. (A Mac doesn't report SSD wear % without extra tools — the read/write test below checks the data.)`)
  return v(def, 'fail', `${name}: S.M.A.R.T. status "${s}". The SSD is failing.`, true)
}

function macStability(def: CheckDef, r: HardwareReport): Verdict {
  const n = r.mac?.panics_90d
  if (n == null) return v(def, 'unknown', 'Crash reports could not be read.')
  if (n > 0) return v(def, 'warn', `${n} kernel panic(s) (the Mac restarted after a crash) in the last 90 days. OK only if it happened during setup; otherwise suspect RAM, SSD or the logic board.`)
  return v(def, 'pass', 'No kernel panics in the last 90 days.')
}

const PRESSURE_RANK: Record<string, number> = { nominal: 0, fair: 0, moderate: 1, serious: 2, heavy: 2, critical: 3, trapping: 3, sleeping: 3 }

function macSiliconHeat(def: CheckDef, bg: BackgroundResults): Verdict {
  const samples = bg.heat?.samples || []
  const levels = samples.map((s) => (s.pressure || '').toLowerCase()).filter((p) => p in PRESSURE_RANK)
  if (!levels.length) return v(def, 'unknown', "Apple Silicon heat needs the Mac's password (powermetrics). Feel the base and listen to the fan instead.")
  const worst = levels.reduce((a, b) => (PRESSURE_RANK[b] > PRESSURE_RANK[a] ? b : a))
  const util = samples.reduce((a, s) => a + (s.util ?? 0), 0) / Math.max(1, samples.length)
  const summary = `Worst thermal pressure in 3 minutes at full load: ${worst}`
  if (util < 80) return v(def, 'unknown', `The load didn't reach full CPU use. ${summary}`)
  if (PRESSURE_RANK[worst] >= 3) return v(def, 'fail', `${summary} — overheats and throttles hard. Check the fan / vents.`, true)
  if (PRESSURE_RANK[worst] === 2) return v(def, 'warn', `${summary}. Normal for a fanless MacBook Air under long load; suspicious on a Pro.`)
  return v(def, 'pass', summary)
}

// ---------- individual auto rules ----------

function biosPassword(def: CheckDef, r: HardwareReport): Verdict {
  const bp = r.bios_password
  if (bp?.set === true) return v(def, 'fail', `BIOS password is set (${bp.source}${bp.detail ? `: ${bp.detail}` : ''}). Remove it before sale.`, true)
  if (bp?.set === false) return v(def, 'pass', `Checked through ${bp.source} firmware.`)
  return v(def, 'unknown', 'This brand doesn\'t report it to Windows — confirm the BIOS opens without a password prompt.')
}

function companyLock(def: CheckDef, r: HardwareReport, answers: InteractiveResults['answers']): Verdict {
  const j = r.join || {}
  const reasons: string[] = []
  if (j.azure_ad) reasons.push('joined to a company Azure AD')
  if (j.enterprise) reasons.push('enterprise-joined')
  if (j.domain) reasons.push('joined to a company domain')
  if ((j.mdm_enrollments || 0) > 0) reasons.push(`${j.mdm_enrollments} MDM enrollment(s)`)
  if (j.autopilot_tenant) reasons.push(`registered to company "${j.autopilot_tenant}" (Autopilot)`)
  const oobe = answers?.oobe_company
  if (oobe?.result === 'fail') reasons.push('Windows setup showed a company sign-in')
  if (reasons.length) return v(def, 'fail', `Company-locked: ${reasons.join('; ')}.`, true)
  if (j.workplace) return v(def, 'warn', 'A work/school account is added (workplace join). Remove it before sale.')
  if (!oobe) return v(def, 'missing', 'Answer on the laptop: did Windows setup show a company sign-in?')
  return v(def, 'pass', 'Not joined to any company, no MDM, no Autopilot record.')
}

function computrace(def: CheckDef, r: HardwareReport): Verdict {
  const c = r.computrace || {}
  if (c.windows_agent) return v(def, 'fail', 'Computrace / Absolute agent (rpcnet) found in Windows — the laptop may be tracked or locked by its old owner.', true)
  const state = (c.bios_state || '').toLowerCase()
  if (state && /activ|enable/.test(state) && !/disable|deactiv|inactive|not activated/.test(state)) {
    return v(def, 'warn', `Firmware tracking module reports "${c.bios_state}". Check it is not activated.`)
  }
  if (c.wpbt_binary) return v(def, 'warn', 'Firmware installs a program into Windows at boot (wpbbin.exe). Usually a maker utility — check it is not Computrace.')
  return v(def, 'pass', c.bios_state ? `Firmware module: ${c.bios_state}.` : 'No tracking agent found.')
}

function bitlocker(def: CheckDef, r: HardwareReport): Verdict {
  const b = r.bitlocker
  if (!b || b.protection_on == null) return v(def, 'unknown', 'Not readable without admin rights.')
  if (/decryptioninprogress/i.test(b.volume_status || '')) return v(def, 'pending', `Encryption is being turned off (${b.percent ?? '?'}% still encrypted) — it finishes by itself; press Check again in a few minutes.`)
  if (b.protection_on) return v(def, 'fail', `BitLocker is ON (${b.volume_status || 'protected'}). Press Check again to turn it off (it finishes by itself), or record our recovery key before sale.`, true)
  if (b.volume_status && !/fullydecrypted/i.test(b.volume_status)) {
    return v(def, 'warn', `Drive encryption state: ${b.volume_status} (${b.percent ?? '?'}%).${b.off_error ? ` Turning it off failed: ${b.off_error}.` : ` Usually Windows' automatic device encryption — press Check again to turn it off.`}`)
  }
  return v(def, 'pass', 'Drive is not encrypted.')
}

function activation(def: CheckDef, r: HardwareReport): Verdict {
  const a = r.activation || {}
  const edition = [r.os?.caption, r.os?.display_version].filter(Boolean).join(' ')
  if (a.licensed === true) return v(def, 'pass', `${edition || 'Windows'} — activated${a.oem_key_in_bios ? ' (key in BIOS)' : ''}.`)
  if (a.licensed === false) {
    return a.oem_key_in_bios
      ? v(def, 'fail', 'Not activated, though a Windows key is built into the BIOS — connect to the internet and activate.', true)
      : v(def, 'warn', 'Not activated and no key in the BIOS — needs a licence before sale.')
  }
  return v(def, 'unknown', 'Activation state not readable.')
}

function diskHealth(def: CheckDef, r: HardwareReport): Verdict {
  const disks = internalDisks(r)
  if (!disks.length) return v(def, 'fail', 'No internal disk found.', true)
  const notes: string[] = []
  let state: VerdictState = 'pass'
  let hard = false
  let countersRead = false
  for (const d of disks) {
    const label = `${d.name || 'Disk'} (${d.media_type || '?'}, ${d.bus_type || '?'})`
    const bits: string[] = []
    if (d.health && !/healthy/i.test(d.health)) { state = 'fail'; hard = true; bits.push(`health "${d.health}"`) }
    if (d.wear != null) {
      countersRead = true
      bits.push(`${d.wear}% life used`)
      if (d.wear >= THRESHOLDS.diskWearFail) { state = 'fail'; hard = true }
    }
    const unc = (d.read_errors_uncorrected || 0) + (d.write_errors_uncorrected || 0)
    if (d.read_errors_uncorrected != null || d.write_errors_uncorrected != null) countersRead = true
    if (unc > 0) { state = 'fail'; hard = true; bits.push(`${unc} uncorrected read/write errors`) }
    if (d.temperature != null && d.temperature >= THRESHOLDS.diskTempWarn) { if (state === 'pass') state = 'warn'; bits.push(`${d.temperature}°C`) }
    if (d.power_on_hours != null) bits.push(`${d.power_on_hours} h used`)
    notes.push(`${label}: ${bits.join(', ') || 'healthy'}`)
  }
  if (state === 'pass' && !countersRead) {
    return v(def, 'unknown', `${notes.join(' · ')}. Wear and error counters need an Admin PowerShell — run again as admin, or decide by hand.`)
  }
  return v(def, state, notes.join(' · '), hard)
}

function diskTest(def: CheckDef, r: HardwareReport, bg: BackgroundResults | null): Verdict {
  const d = bg?.disk
  if (!d) return v(def, 'pending', 'Runs after the RAM and heat tests.')
  if (d.error) return v(def, 'unknown', `Disk test could not run: ${d.error}`)
  if (d.skipped_reason) return v(def, 'unknown', `Disk test skipped: ${d.skipped_reason}`)
  const speed = `${d.mb ?? '?'} MB written and read back · write ${d.write_mbps ?? '?'} MB/s · read ${d.read_mbps ?? '?'} MB/s`
  if ((d.mismatches || 0) > 0 || (d.io_errors || 0) > 0) {
    return v(def, 'fail', `${d.mismatches || 0} blocks read back wrong, ${d.io_errors || 0} I/O errors. ${speed}`, true)
  }
  const sys = internalDisks(r)[0]
  const hdd = /hdd/i.test(sys?.media_type || '')
  const slow = hdd
    ? (d.read_mbps ?? 999) < THRESHOLDS.hddMinReadMbps
    : (d.read_mbps ?? 999) < THRESHOLDS.ssdMinReadMbps || (d.write_mbps ?? 999) < THRESHOLDS.ssdMinWriteMbps
  if (slow) return v(def, 'warn', `Data verified, but the disk is slow for its type. ${speed}`)
  if (d.cache_flushed === false) return v(def, 'warn', `Data verified, but without the Mac's password the read-back may have come from memory, not the SSD. ${speed}`)
  return v(def, 'pass', `Data verified. ${speed}`)
}

const DISK_PROVIDERS = /^(disk|stor|iastor|nvme|stornvme|storahci|ntfs|volmgr|partmgr|amd_sata|amdsata)/i

function diskEvents(def: CheckDef, r: HardwareReport): Verdict {
  const ev = (r.events || []).filter((e) => [7, 51, 129, 153].includes(e.id) && DISK_PROVIDERS.test(e.provider || 'disk'))
  if (!ev.length) return v(def, 'pass', 'No disk errors in the system log since Windows was installed.')
  const bad = ev.filter((e) => e.id === 7)
  const summary = Object.entries(ev.reduce<Record<string, number>>((acc, e) => { acc[`event ${e.id}`] = (acc[`event ${e.id}`] || 0) + 1; return acc }, {}))
    .map(([k, n]) => `${k} ×${n}`).join(', ')
  if (bad.length) return v(def, 'fail', `Bad blocks reported (${summary}).`, true)
  return v(def, 'warn', `Disk retries / resets logged (${summary}). Can be a loose cable or failing disk.`)
}

function ramTest(def: CheckDef, bg: BackgroundResults | null): Verdict {
  const t = bg?.ram
  if (!t) return v(def, 'pending', 'Running in the background (about 4 minutes).')
  if (t.error) return v(def, 'unknown', `RAM test could not run: ${t.error}`)
  const summary = `${((t.tested_mb || 0) / 1024).toFixed(1)} GB tested × ${t.passes ?? 0} passes in ${Math.round((t.seconds || 0) / 60)} min`
  if ((t.errors || 0) > 0) return v(def, 'fail', `${t.errors} memory errors. ${summary}`, true)
  if ((t.tested_mb || 0) < THRESHOLDS.ramMinTestedMb) return v(def, 'warn', `Only a small part of the RAM could be tested. ${summary}`)
  return v(def, 'pass', `0 errors. ${summary}. (Catches most bad RAM; a boot-time MemTest86 run is deeper.)`)
}

export function analyseHeat(bg: BackgroundResults | null) {
  const h = bg?.heat
  if (!h || h.skipped) return null
  const samples = (h.samples || []).filter((s) => s.perf != null)
  if (samples.length < 4) return { sustained: null, loadOk: false, maxTemp: null as number | null, early: null as number | null }
  const end = samples[samples.length - 1].t
  const last = samples.filter((s) => s.t >= end - 60)
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)
  const sustained = Math.round(avg(last.map((s) => s.perf as number)))
  const early = Math.round(avg(samples.slice(0, 3).map((s) => s.perf as number)))
  const util = avg(samples.map((s) => s.util ?? 0))
  const temps = samples.map((s) => s.temp_c).filter((t): t is number => t != null && t > 0)
  return { sustained, early, loadOk: util >= 80, maxTemp: temps.length ? Math.max(...temps) : null }
}

function heat(def: CheckDef, bg: BackgroundResults | null, options: SessionOptions, r?: HardwareReport): Verdict {
  if (options.heat_test === false || bg?.heat?.skipped) return v(def, 'na', 'Heat test switched off for this run.')
  if (!bg?.heat || (bg.stage && ['ram', 'heat'].includes(bg.stage))) return v(def, 'pending', 'Runs after the RAM test (3 minutes at full load).')
  if (bg.heat.error) return v(def, 'unknown', `Heat test could not run: ${bg.heat.error}`)
  if (r?.platform === 'mac' && r.mac?.chip) return macSiliconHeat(def, bg)
  const a = analyseHeat(bg)
  if (!a || a.sustained == null) return v(def, 'unknown', 'The speed counter is not available on this machine — feel the base and listen to the fan instead.')
  const temp = a.maxTemp ? ` · peak ${Math.round(a.maxTemp)}°C` : ''
  const ac = bg.heat.on_ac === false ? ' · ran on battery (speed is often capped on battery — run it plugged in)' : ''
  const what = r?.platform === 'mac' ? 'of full speed allowed by macOS' : 'of base speed'
  const summary = `Held ${a.sustained}% ${what} for the last minute (started at ${a.early}%)${temp}${ac}`
  if (!a.loadOk) return v(def, 'unknown', `The load didn't reach full CPU use. ${summary}`)
  if (a.sustained < THRESHOLDS.heatSustainedFail) return v(def, 'fail', `Slows down badly when hot — clean the fan and re-paste. ${summary}`, true)
  if (a.sustained < THRESHOLDS.heatSustainedPass || (a.maxTemp != null && a.maxTemp >= THRESHOLDS.heatTempWarn) || bg.heat.on_ac === false) {
    return v(def, 'warn', summary)
  }
  return v(def, 'pass', summary)
}

// Windows logs ONE unexpected shutdown twice: Kernel-Power 41 and EventLog 6008,
// seconds apart. Count events within 2 minutes of each other as one. Times are the
// laptop's own clock ("2026-12-09T17:29:16"), returned oldest first.
function unexpectedShutdowns(events: { time?: string }[]): string[] {
  const times = events.map((e) => e.time || '').filter(Boolean).sort()
  const ms = (t: string) => Date.parse(t.slice(0, 19) + 'Z')
  const out: string[] = []
  for (const t of times) {
    const last = out[out.length - 1]
    if (last && Math.abs(ms(t) - ms(last)) <= 120_000) continue
    out.push(t)
  }
  return out.length ? out : events.map(() => '')
}

/** "9 Dec 5:29 pm" from the laptop's own clock string, no time-zone shift. */
function shortWhen(t: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(t)
  if (!m) return 'time unknown'
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1]
  const h = Number(m[4])
  return `${Number(m[3])} ${mon} ${h % 12 || 12}:${m[5]} ${h < 12 ? 'am' : 'pm'}`
}

function stability(def: CheckDef, r: HardwareReport): Verdict {
  const ev = r.events || []
  const whea = ev.filter((e) => /whea/i.test(e.provider || ''))
  const bugcheck = ev.filter((e) => e.id === 1001 && /bugcheck|wer-systemerrorreporting/i.test(e.provider || ''))
  const power = ev.filter((e) => (e.id === 41 && /kernel-power/i.test(e.provider || '')) || (e.id === 6008 && /eventlog/i.test(e.provider || '')))
  if (whea.length) return v(def, 'fail', `${whea.length} hardware error(s) reported by the CPU/chipset (WHEA). Usually RAM, CPU or board trouble.`, true)
  if (bugcheck.length) return v(def, 'warn', `${bugcheck.length} blue-screen crash(es) since install. OK only if caused by a driver during setup.`)
  if (power.length) {
    const offs = unexpectedShutdowns(power)
    const installDay = (r.os?.install_date || '').slice(0, 10)
    const onInstallDay = !!installDay && offs.every((t) => t.slice(0, 10) === installDay)
    const when = offs.slice(0, 3).map(shortWhen).join(', ') + (offs.length > 3 ? '…' : '')
    const what = offs.length === 1 ? '1 unexpected shutdown' : `${offs.length} unexpected shutdowns`
    if (onInstallDay) {
      return v(def, 'warn', `${what} (${when}), on the day Windows was installed: usually forced off during setup, or the battery running flat while unplugged. Fine if so; otherwise suspect power or heat.`)
    }
    return v(def, 'warn', `${what} (${when}). Fine if it was forced off or the battery ran flat; otherwise suspect power or heat.`)
  }
  return v(def, 'pass', 'No crashes, unexpected shutdowns or hardware errors since install.')
}

// The machine's clock against the ERP's (offset stamped on arrival, stampClock),
// and a Windows installed while the clock was ahead (2026-12-29: a Precision
// installed "on 9/10/2097" made ANSYS refuse to start, "System clock has been
// set back": Windows' own files carry the future date, so only a reinstall
// with the right BIOS date clears it).
const INDIA_TZ = /^(india standard time|asia\/(kolkata|calcutta))$/i

function span(sec: number): string {
  const m = Math.round(sec / 60), h = Math.round(sec / 3600), d = Math.round(sec / 86400)
  if (d >= 730) return `${Math.round(d / 365)} years`
  if (d >= 2) return `${d} days`
  if (h >= 2) return `${h} hours`
  return `${m} minute${m === 1 ? '' : 's'}`
}

/** Windows' install date as a time. Windows keeps it as 32-bit seconds since
 *  1970 and the script's reading wraps past 2038: the 2097 Precision read
 *  "1961-08-04". No Windows we sell was installed before 2000, so an earlier
 *  date is read as the wrapped-around later one. */
export function windowsInstallTime(r: HardwareReport): number | null {
  const inst = r.os?.install_date || ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inst)) return null
  const t = Date.parse(`${inst}T00:00:00Z`)
  if (!Number.isFinite(t)) return null
  return Number(inst.slice(0, 4)) < 2000 ? t + 2 ** 32 * 1000 : t
}

function clock(def: CheckDef, r: HardwareReport, platform: Platform): Verdict {
  const c = r.clock
  const now = c?.server_at ? new Date(c.server_at) : new Date()
  const installed = platform === 'windows' ? windowsInstallTime(r) : null
  const dayFmt = { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' } as const
  if (installed != null && installed - now.getTime() > 36 * 3600_000) {
    const shown = new Date(installed).toLocaleDateString('en-IN', dayFmt)
    return v(def, 'fail', `Windows says it was installed on ${shown}, a date still to come: the clock was wrong when Windows was installed, so its own files carry future dates. Licensed software (ANSYS, Autodesk and others using FlexNet) then refuses to start with "System clock has been set back". Set the right date in the BIOS, then reinstall Windows.`, true)
  }
  // Windows' own log has entries from the future: the clock was wrong for a
  // while after Windows went on, and files written then carry those dates.
  const future = (r.events || []).filter((e) => { const t = Date.parse(`${(e.time || '').slice(0, 19)}Z`); return Number.isFinite(t) && t - now.getTime() > 36 * 3600_000 })
  if (future.length) {
    const first = future.map((e) => e.time || '').sort()[0]
    return v(def, 'warn', `${future.length} entr${future.length === 1 ? 'y' : 'ies'} in Windows' log are dated in the future (from ${new Date(`${first.slice(0, 19)}Z`).toLocaleDateString('en-IN', dayFmt)}): the clock was wrong for a while. Files saved then keep that date, and licensed software (ANSYS and others using FlexNet) may refuse to start. A Windows reinstall with the right BIOS date clears it.`)
  }
  if (typeof c?.offset_s !== 'number') return v(def, 'unknown', 'The clock was not read (older script). Press Check again.')
  const settings = platform === 'mac' ? 'System Settings > General > Date & Time' : 'Settings > Time & language (Set time automatically on)'
  const off = Math.abs(c.offset_s)
  const way = c.offset_s > 0 ? 'behind' : 'ahead'
  if (off > THRESHOLDS.clockFailHours * 3600) {
    const reads = new Date(now.getTime() - c.offset_s * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    return v(def, 'fail', `The clock is ${span(off)} ${way} (it reads ${reads}). Set the right date and time in the BIOS and in ${settings}, then Check again. If it goes wrong again after the power is off, replace the CMOS battery.`)
  }
  if (off > THRESHOLDS.clockWarnMinutes * 60) {
    return v(def, 'warn', `The clock is ${span(off)} ${way}. Usually the wrong time zone or time sync switched off: fix it in ${settings}, then Check again.`)
  }
  if (c.tz && !INDIA_TZ.test(c.tz)) return v(def, 'warn', `Clock correct, but the time zone is ${c.tz}, not India. Fix it in ${settings} unless the customer wants it.`)
  return v(def, 'pass', `Clock correct${c.tz ? `, time zone ${c.tz}` : ''}.`)
}

function drivers(def: CheckDef, r: HardwareReport, bg: BackgroundResults | null, options: SessionOptions, device: DeviceKind): Verdict {
  // A "Check again" that searched / installed is newer than the background stage.
  const d: NonNullable<BackgroundResults['drivers']> | undefined = (r.rechecked_at && r.windows_update_scan) ? r.windows_update_scan : bg?.drivers
  // The Windows Update install is still to come: wait for it rather than judge the old list.
  if (options.install_drivers && !d && r.is_admin && bg?.stage !== 'done') return v(def, 'pending', 'Missing drivers are installed from Windows Update after the disk test.')
  const ran = !!d && !d.skipped_reason
  // After a "Check again" the re-read facts are newer than the install's own re-scan.
  const fresh = ran && !r.rechecked_at
  const bad = fresh ? (d!.remaining || []) : (r.problem_devices || [])
  const basic = fresh ? !!d!.basic_display_after : !!r.display?.basic_adapter
  const installedOk = (d?.installed || []).filter((x) => x.ok).map((x) => x.title)
  const installedBad = (d?.installed || []).filter((x) => !x.ok).map((x) => x.title)
  const pre: string[] = []
  if (installedOk.length) pre.push(`Installed from Windows Update: ${installedOk.slice(0, 5).join('; ')}${installedOk.length > 5 ? '…' : ''}.`)
  if (installedBad.length) pre.push(`Failed to install: ${installedBad.slice(0, 3).join('; ')}.`)
  if (ran && !d!.found?.length && !d!.error) pre.push('Windows Update has no missing drivers for this laptop.')
  if (d?.error) pre.push(`Windows Update could not be searched: ${d.error}.`)
  if (d?.skipped_reason) pre.push(`Driver install skipped: ${d.skipped_reason}.`)
  if (d?.install_skipped && d.found?.length) pre.push(`${d.found.length} driver(s) available on Windows Update, not installed (${d.install_skipped}).`)
  if (d?.firmware?.length) pre.push(`BIOS/firmware update available, NOT installed automatically: ${d.firmware.map((f) => f.title).join('; ')}. Install it yourself only with the charger plugged in.`)
  // The maker's own catalog (Lenovo / HP / Dell: hotkeys, power & battery, graphics...).
  const len = bg?.lenovo
  const maker = VENDOR_LABEL[len?.vendor || 'lenovo'] || 'the maker'
  const lenOk = [...(len?.results || []), ...(bg?.lenovo_install?.results || [])].filter((x) => x.result === 'ok')
  const lenBad = [...(len?.results || []), ...(bg?.lenovo_install?.results || [])].filter((x) => x.result !== 'ok' && !x.result.startsWith('flashing'))
  const lenLeft = (len?.packages || []).filter((p) => p.kind === 'driver' && p.status === 'available' && !lenOk.some((o) => o.id === p.id))
  if (lenOk.length) pre.push(`Installed from ${maker}: ${lenOk.map((x) => x.title).slice(0, 5).join('; ')}${lenOk.length > 5 ? '…' : ''}.`)
  if (lenBad.length) pre.push(`${maker} install problems: ${lenBad.map((x) => `${x.title} (${x.result})`).slice(0, 3).join('; ')}.`)
  if (bg?.lenovo_install?.reboot_required) pre.push(`${maker} updates need a restart.`)
  const lead = pre.length ? pre.join(' ') + ' ' : ''
  // A laptop that died mid-install must not block the save forever.
  const lenRunning = bg?.lenovo_install?.state === 'running' && Date.now() - Date.parse(bg.lenovo_install.at) < 30 * 60_000
  if (lenRunning) return v(def, 'pending', `${lead}Installing maker updates on the laptop…`)
  // "All devices working" is about Device Manager (2026-12-19): every device has a
  // working driver, a real display driver, brightness control. A restart still
  // waiting after an install, or maker extras that didn't install (their
  // installers often refuse a model the catalog lists), no longer block it --
  // each Check again re-installed and asked for a restart again, so it never passed.
  const restart = !!(d?.reboot_required || r.windows_update?.reboot_pending || bg?.lenovo_install?.reboot_required)
  const restartNote = restart ? ' Restart once before packing, to finish the installs.' : ''
  if (basic) return v(def, 'warn', `${lead}No display driver (Microsoft Basic Display Adapter): brightness and external screens won't work properly.${restart ? ' Restart first (a graphics driver may be waiting for it), then Check again.' : " Install the graphics driver from the maker's site and re-check."}`)
  const brightness = fresh ? d!.brightness_control_after : r.display?.brightness_control
  if (device === 'laptop' && brightness === false) {
    return v(def, 'warn', `${lead}Windows has no brightness control for the built-in screen, so Fn + brightness won't work. Usually a restart after a graphics-driver install fixes it; otherwise the maker's hotkey/graphics driver is missing. Restart, then Check again.`)
  }
  const leftNote = lenLeft.length ? ` ${lenLeft.length} more ${maker} driver(s) on offer (${lenLeft.map((p) => p.title).slice(0, 3).join('; ')}${lenLeft.length > 3 ? '…' : ''}) — optional; the Maker updates box below installs them.` : ''
  if (!bad.length) return v(def, 'pass', `${lead}Every device in Device Manager is working.${leftNote}${restartNote}`)
  if (restart && bad.every((x) => x.code === 14)) return v(def, 'warn', `${lead}${bad.length} device(s) wait for a restart to start working. Restart the laptop, run the same line again (it reconnects), then press Check again.`)
  const list = bad.slice(0, 6).map((d) => `${d.name || 'Unknown device'}${d.code ? ` (code ${d.code})` : ''}`).join('; ')
  const core = bad.some((d) => /processor|display|system|memory/i.test(d.class || ''))
  return v(def, 'warn', `${lead}${bad.length} device(s) not working: ${list}${bad.length > 6 ? '…' : ''}. ${core ? 'Includes a core device — check carefully. ' : ''}Install drivers and re-check, or mark fail.`)
}

// Feature by feature (the same diagnosis Troubleshoot uses): does sound,
// graphics/brightness, Wi-Fi, Bluetooth, camera, touchpad and the Fn keys have a
// working driver? A fresh Windows often lacks some until Windows Update and the
// maker's catalog have run, so this waits for those installs first.
const LAPTOP_FEATURES: FeatureKey[] = ['display', 'speakers', 'microphone', 'wifi', 'bluetooth', 'camera', 'touchpad', 'keyboard']
const DESKTOP_FEATURES: FeatureKey[] = ['display', 'speakers', 'wifi', 'bluetooth']
function featureDrivers(def: CheckDef, input: RuleInput, r: HardwareReport): Verdict {
  const bg = input.background
  if (!r.devices) return v(def, 'unknown', 'This run did not list the devices (old script). Run Auto Check again.')
  if (input.options.install_drivers && r.is_admin && bg?.stage !== 'done') return v(def, 'pending', 'Checked after the driver installs (Windows Update, then the maker\'s own drivers).')
  if (bg?.lenovo_install?.state === 'running' && Date.now() - Date.parse(bg.lenovo_install.at) < 30 * 60_000) return v(def, 'pending', 'Maker drivers are installing on the laptop…')
  const desktop = input.device !== 'laptop'
  const cards = diagnose({ report: r, background: bg, interactive: input.interactive, live: input.live, complaints: desktop ? DESKTOP_FEATURES : LAPTOP_FEATURES, platform: 'windows' })
  // A desktop without Wi-Fi / Bluetooth simply doesn't have them.
  const notFitted = (c: (typeof cards)[number]) => desktop && (c.key === 'wifi' || c.key === 'bluetooth') && c.state === 'hardware'
  const sw = cards.filter((c) => c.state === 'software')
  const hw = cards.filter((c) => c.state === 'hardware' && !notFitted(c))
  const unk = cards.filter((c) => c.state === 'unknown')
  const ok = cards.filter((c) => c.state === 'ok' || c.state === 'needs_test').map((c) => c.label)
  const restart = !!r.windows_update?.reboot_pending || !!bg?.lenovo_install?.reboot_required || !!bg?.drivers?.reboot_required
  const parts: string[] = []
  if (sw.length) parts.push(`Driver missing or not working — ${sw.map((c) => `${c.label}: ${c.summary}`).join(' · ')}`)
  if (hw.length) parts.push(`Not found — ${hw.map((c) => `${c.label}: ${c.summary}`).join(' · ')}`)
  if (unk.length) parts.push(`Couldn't tell — ${unk.map((c) => c.label).join(', ')}`)
  if (ok.length) parts.push(`OK: ${ok.join(', ')}`)
  if (!sw.length && !hw.length && !unk.length) return v(def, 'pass', `Every main feature has a working driver (${ok.join(', ')}).`)
  const fix = sw.length
    ? (restart ? ' Restart the laptop to finish the installs, then reconnect and press Check again.' : ' Install them from the Maker updates / Windows Update boxes below (or run Troubleshoot), then Check again.')
    : ''
  return v(def, 'warn', parts.join('. ') + '.' + fix)
}

// Microsoft 365 (installed by the pen drive's first sign-in, or by Check again).
function office(def: CheckDef, r: HardwareReport, live: LiveSnapshot | null): Verdict {
  // The report is read once at the start (and on Check again); the laptop says
  // every few seconds whether Office is still installing, so follow that too --
  // otherwise "installing" stays on screen after it finished.
  const now = live?.office
  const o = now && r.office && !r.office.installed
    ? { ...r.office, installed: now.installed, installing: now.installed ? false : now.installing, error: now.installing ? null : r.office.error }
    : r.office
  if (!o) return v(def, 'unknown', 'This run did not look for Microsoft 365 (older script). Press Check again to look — and install it if missing.')
  if (o.installed) return v(def, 'pass', `Installed${o.version ? ` (version ${o.version})` : ''}${o.products ? ` — ${o.products}` : ''}. Not activated until the customer signs in.`)
  if (o.installing) return v(def, 'pending', 'Microsoft 365 is installing in the background (10–20 minutes)…')
  return v(def, 'warn', `Not installed.${o.error ? ` Office installer said: ${o.error}.` : ''} Auto Check starts the install by itself after Chrome; if it didn't finish, press Check again to try again (10–20 minutes, laptop online), or mark N/A if it is sold without Microsoft 365.`)
}

// Updates that don't make Windows "out of date" (2026-12-19): Defender's virus
// definitions (new several times a day; Windows fetches them by itself), the
// malware removal tool, optional previews, and feature updates (a new version
// of Windows, hours to install) -- except on a Windows 10 older than 22H2, which
// gets no security updates at all.
const WIN10_LAST_BUILD = 19045
const isNoiseUpdate = (u: { title: string; categories?: string }) =>
  /Security Intelligence Update|Definition Update|Malicious Software Removal Tool|\bPreview\b|Feature update to Windows|Upgrade to Windows/i.test(u.title)
  || /Definition Updates|Upgrades/i.test(u.categories || '')
const isFeatureUpdate = (u: { title: string; categories?: string }) => /Feature update to Windows|Upgrade to Windows/i.test(u.title) || /\bUpgrades\b/i.test(u.categories || '')

function windowsUpdates(def: CheckDef, r: HardwareReport, bg: BackgroundResults | null, live: LiveSnapshot | null): Verdict {
  if (live?.updates_installing) return v(def, 'pending', 'Installing Windows updates on the laptop in the background (30–60 minutes; keep it on the charger and online)…')
  // A "Check again" search is newer than the background one.
  const scan = (r.rechecked_at && r.windows_update_scan) || bg?.drivers
  const restart = !!r.windows_update?.reboot_pending || (!r.rechecked_at && !!bg?.drivers?.reboot_required)
  const restartNote = restart ? ' Restart once before packing, to finish installing.' : ''
  const build = Number(r.os?.build || 0)
  const oldWin10 = /Windows 10/i.test(r.os?.caption || '') && build > 0 && build < WIN10_LAST_BUILD
  const oldNote = oldWin10 ? `Windows 10 build ${build} is an old version that gets no security updates. Install version 22H2 (Settings → Windows Update → Feature update, about 1 hour), or reinstall from the pen drive.` : ''
  if (!scan) {
    if (!r.is_admin) return v(def, 'unknown', 'Needs an Admin PowerShell to search Windows Update. Decide by hand: Settings → Windows Update.')
    if (oldWin10) return v(def, 'warn', oldNote)
    if (bg?.stage === 'done') return v(def, 'unknown', `Windows Update was not searched in this run. Press Check again to search now.${restartNote}`)
    return v(def, 'pending', 'Windows Update is searched after the disk test.')
  }
  if ((scan as any).skipped_reason) return v(def, 'unknown', `Windows Update not searched: ${(scan as any).skipped_reason}.`)
  // Checks started before 2026-12-01 saved no `searched` flag: a result without an error was a search.
  const searched = scan.searched ?? !scan.error
  if (scan.error || !searched) return v(def, 'unknown', `Windows Update could not be searched${scan.error ? `: ${scan.error}` : ''}. Check the internet, then Check again.`)
  // An install's result lists what it found before installing: what installed OK is no longer pending.
  const done = new Set((scan.installed || []).filter((i) => i.ok).map((i) => i.title))
  const sw = (scan.software || []).filter((u) => !done.has(u.title))
  const counted = sw.filter((u) => !isNoiseUpdate(u))
  const ignored = sw.filter((u) => isNoiseUpdate(u) && !isFeatureUpdate(u))
  const security = counted.filter((u) => /security/i.test(`${u.categories} ${u.title}`) || !!u.severity)
  const other = counted.filter((u) => !security.includes(u))
  const bits: string[] = []
  if (oldWin10) bits.push(oldNote.replace(/\.$/, ''))
  if (security.length) bits.push(`${security.length} security update(s): ${security.slice(0, 3).map((u) => u.title).join('; ')}${security.length > 3 ? '…' : ''}`)
  if (other.length) bits.push(`${other.length} other update(s): ${other.slice(0, 3).map((u) => u.title).join('; ')}${other.length > 3 ? '…' : ''}`)
  const fw = scan.firmware?.length ? ` BIOS/firmware available (not installed automatically): ${scan.firmware.map((f) => f.title).join('; ')}.` : ''
  const skipped = ignored.length ? ` Not counted: ${ignored.length} optional update(s) (virus definitions, previews, removal tool).` : ''
  if (!bits.length) return v(def, 'pass', `No important Windows updates waiting.${restartNote}${skipped}${fw}`)
  return v(def, 'warn', `${bits.join(' · ')}.${restartNote} Press Check again to install them on the laptop in the background${oldWin10 ? ' (the version upgrade is done by hand)' : ''}, or mark it as you see fit.${fw}`)
}

function originalParts(def: CheckDef, r: HardwareReport): Verdict {
  const risks: string[] = []
  const info: string[] = []
  if (isPlaceholderSerial(r.bios?.serial)) risks.push('the BIOS has no real serial number (typical of a replacement motherboard)')

  const cpu = parseCpu(r.cpu?.[0]?.name)
  const panel = internalMonitor(r)
  if (panel?.year && cpu.launchYear && panel.year - cpu.launchYear > THRESHOLDS.panelNewerYears) {
    risks.push(`the screen panel (${panel.maker_code || '?'} ${panel.product_code || ''}) was made in ${panel.year}, years after this model came out — screen likely replaced`)
  }

  const b = r.battery
  if (b?.present) {
    if (GENERIC_BATTERY_MAKER.test((b.manufacturer || '').trim())) risks.push(`battery maker is "${b.manufacturer || 'blank'}" — possibly a non-original battery`)
    if (b.cycles != null && b.cycles <= 5 && cpu.launchYear && new Date().getFullYear() - cpu.launchYear >= 3) {
      info.push('battery looks new (≤5 cycles on an older model) — probably replaced')
    }
  }

  for (const d of internalDisks(r)) {
    if (d.name && !KNOWN_DISK_BRANDS.test(d.name)) risks.push(`SSD "${d.name}" is not a brand makers fit at the factory — check its quality`)
  }

  const sticks = r.memory || []
  const makers = new Set(sticks.map((s) => (s.manufacturer || '').trim().toLowerCase()).filter(Boolean))
  const parts = new Set(sticks.map((s) => (s.part_number || '').trim().toLowerCase()).filter(Boolean))
  if (sticks.length > 1 && (makers.size > 1 || parts.size > 1)) info.push('RAM sticks differ (upgraded or replaced)')

  const note = [...risks, ...info].join('; ')
  if (risks.length) return v(def, 'warn', `${note[0].toUpperCase()}${note.slice(1)}. A script can't prove a repair — look closer and decide.`)
  return v(def, 'pass', info.length ? `${info.join('; ')}. No risky signs.` : 'No signs of replaced parts that a script can detect.')
}

function batteryHealthRule(def: CheckDef, r: HardwareReport): Verdict {
  const b = r.battery
  if (!b?.present) return v(def, 'fail', 'No battery detected.', true)
  const condition = r.mac?.battery_condition
  if (condition && /service|replace|poor|check/i.test(condition)) {
    return v(def, 'fail', `macOS says the battery needs service ("${condition}")${b.cycles != null ? ` · ${b.cycles} cycles` : ''}. Replace the battery.`, true)
  }
  const pct = batteryHealth(r)
  if (pct == null) return v(def, 'unknown', `Battery capacity not reported by Windows${b.problems ? ` (${b.problems})` : ''}. ${r.windows_update?.reboot_pending ? 'A restart is waiting to finish installing updates/drivers — restart, then re-check. ' : ''}Otherwise fix the battery driver or check it with another tool, then press Check again.`)
  const units = batteryUnits(r)
  const bits = units.length > 1
    ? [units.map((u) => `${u.label}: ${u.pct}%${u.cycles != null ? `, ${u.cycles} cycles` : ''}`).join(' · '), `judged on the main battery, ${units[0].label} (${pct}%)`]
    : [`${pct}% of original capacity`]
  if (units.length <= 1 && b.cycles != null) bits.push(`${b.cycles} cycles`)
  const maxCycles = units.length > 1 ? Math.max(...units.map((u) => u.cycles ?? 0)) : b.cycles
  if (b.manufacturer) bits.push(b.manufacturer)
  if (condition) bits.push(`macOS: ${condition}`)
  // Windows error 433 (device not connected) from the battery driver: a battery
  // slot with no battery in it, e.g. a ThinkPad's removable rear battery missing.
  if (/battery driver: no battery tag 433/.test(b.problems || '')) bits.push('a second battery slot reports NO battery (check the removable battery is fitted)')
  const note = bits.join(' · ')
  // Two batteries (ThinkPad built-in + removable, owner 2026-12-19): the main one
  // (Battery 1, the first Windows lists) at 60%+ passes -- the second only adds
  // backup on top. A second battery under 60% is still flagged: replace or remove it.
  if (units.length > 1) {
    const [main, ...extra] = units
    const weakExtra = extra.filter((u) => u.pct < THRESHOLDS.batteryFail)
    if (pct < THRESHOLDS.batteryFail) return v(def, 'fail', `${note}. Replace ${main.label}.`, true)
    if (weakExtra.length) return v(def, 'warn', `${note}. ${weakExtra.map((u) => `${u.label} is weak (${u.pct}%)`).join(', ')}: replace it, or sell the laptop without it.`)
    if (maxCycles != null && maxCycles >= THRESHOLDS.batteryCyclesWarn) return v(def, 'warn', `${note}. Very high cycle count.`)
    return v(def, 'pass', note)
  }
  const weakest = 'the battery'
  if (pct < THRESHOLDS.batteryFail) return v(def, 'fail', `${note}. Replace ${weakest}.`, true)
  if (pct < THRESHOLDS.batteryGood) return v(def, 'warn', `${note}. Usable but weak — grade is lowered one step.`)
  if (maxCycles != null && maxCycles >= THRESHOLDS.batteryCyclesWarn) return v(def, 'warn', `${note}. Very high cycle count.`)
  return v(def, 'pass', note)
}

function wifi(def: CheckDef, r: HardwareReport, device: DeviceKind): Verdict {
  const adapters = (r.net || []).filter((n) => n.media === 'wifi')
  if (!adapters.length) return device === 'laptop' ? v(def, 'fail', 'No Wi-Fi adapter found.', true) : v(def, 'na', 'No Wi-Fi card in this desktop.')
  const off = adapters.every((a) => /disabled|not present/i.test(a.status || ''))
  if (off) return v(def, 'unknown', `Wi-Fi adapter is ${adapters[0].status}. Switch it on and re-check.`)
  // Connected to a network = the adapter and antenna work.
  if (r.wifi_connected) {
    const sig = r.wifi_connected_signal ?? r.wifi_best_signal
    return v(def, 'pass', `Connected to Wi-Fi${r.wifi_ssid ? ` "${r.wifi_ssid}"` : ''}${sig != null ? `, signal ${sig}%` : ''}${r.wifi_networks ? `; sees ${r.wifi_networks} network(s)` : ''}.`)
  }
  const n = r.wifi_networks
  if (r.wifi_location_blocked && !n) return v(def, 'unknown', 'Windows only lists nearby Wi-Fi networks when Location is on. Connect to a Wi-Fi (or turn Location on), then press Check again.')
  if (n == null) return v(def, 'unknown', 'Could not scan for networks.')
  if (n === 0) return v(def, 'warn', 'Adapter works but sees no networks — check the antenna.')
  return v(def, 'pass', `${adapters[0].description || 'Wi-Fi'} sees ${n} network(s)${r.wifi_best_signal != null ? `, best signal ${r.wifi_best_signal}%` : ''}.`)
}

function bluetooth(def: CheckDef, r: HardwareReport, device: DeviceKind): Verdict {
  const bt = r.bluetooth || []
  if (!bt.length) return device === 'laptop' ? v(def, 'warn', 'No Bluetooth found — check whether this model has it.') : v(def, 'na', 'No Bluetooth in this desktop.')
  const ok = bt.some((b) => /^ok$/i.test(b.status || ''))
  return ok ? v(def, 'pass', bt[0].name || 'Bluetooth radio working.') : v(def, 'warn', `Bluetooth present but status "${bt[0].status}".`)
}

// ---------- guided items ----------

function guided(def: CheckDef, input: RuleInput): Verdict {
  const answers = input.interactive?.answers || {}
  const a = answers[def.key]
  const r = input.report

  // Facts that make a guided check not apply, or decide it automatically.
  if (def.key === 'touch' && !r?.touch) return v(def, 'na', 'No touch screen on this unit.')
  // A desktop (not all-in-one) with no camera found: it simply has none.
  if (def.key === 'camera' && !a && input.device === 'desktop' && r && !isAllInOne(r) && !(r.cameras || []).length) return v(def, 'na', 'No camera on this desktop.')
  if ((def.key === 'touch_bar' || def.key === 'touch_id') && !a) {
    const known = macModel(r?.mac?.model_identifier)
    if (known && def.key === 'touch_bar' && !known.touchBar) return v(def, 'na', 'This model has no Touch Bar.')
    if (known && def.key === 'touch_id' && !known.touchId) return v(def, 'na', 'This model has no Touch ID.')
  }
  if (def.key === 'camera' && !(r?.cameras || []).length && !a) {
    return input.device === 'laptop'
      ? v(def, 'warn', 'No camera found by the system. If this model has one, it is faulty or unplugged.')
      : v(def, 'na', 'No camera on this desktop.')
  }
  if (def.key === 'ethernet' && !a) {
    const hasLan = (r?.net || []).some((n) => n.media === 'ethernet')
    if (!hasLan) return v(def, 'na', 'No LAN port found.')
    if (input.live?.ethernet_seen_up) return v(def, 'pass', 'Cable plugged in — link came up.')
  }
  if (def.key === 'display_out' && !a && (input.live?.monitors_max || 0) >= 2) {
    return v(def, 'pass', 'External monitor detected.')
  }
  if (def.key === 'usb_ports' && !a) {
    const declared = input.interactive?.usb_ports_declared
    const seen = input.live?.usb_seen?.length || 0
    if (declared && seen >= declared) return v(def, 'pass', `${seen} of ${declared} ports detected a device.`)
    if (declared) return v(def, 'missing', `${seen} of ${declared} ports tested so far.`)
  }
  if (def.key === 'serial_match' && !a) return v(def, 'missing', 'Type the serial from the bottom sticker on the review screen.')
  if (a) return v(def, a.result, a.note || '')
  return v(def, 'missing', 'Not answered yet.')
}

// ---------- entry point ----------

export function evaluateChecks(input: RuleInput): Verdict[] {
  const r = input.report
  const mac = input.platform === 'mac'
  // A desktop gets screen / speaker / mic checks only as an all-in-one, and the
  // monitor screen tests only when the test page said a monitor is sold with it.
  const desk = { aio: !!r && isAllInOne(r), monitor: (input.interactive?.answers as any)?.desktop_monitor?.result === 'pass' }
  return checksFor(input.device, input.platform || 'windows', desk).map((def): Verdict => {
    if (def.kind === 'guided') return guided(def, input)
    if (!r) return v(def, 'pending', 'Waiting for the script.')
    const answers = input.interactive?.answers
    if (mac) {
      switch (def.key) {
        case 'activation_lock': return activationLock(def, r)
        case 'firmware_password': return firmwarePassword(def, r)
        case 'filevault': return fileVault(def, r)
        case 'company_lock': return macCompanyLock(def, r, answers)
        case 'disk_health': return macDiskHealth(def, r)
        case 'stability': return macStability(def, r)
        case 'clock': return clock(def, r, 'mac')
      }
    }
    switch (def.key) {
      case 'bios_password': {
        const out = biosPassword(def, r)
        const prompt = answers?.bios_prompt
        if (out.state === 'unknown' && prompt) {
          return prompt.result === 'fail'
            ? v(def, 'fail', 'Engineer saw a BIOS/boot password prompt.', true)
            : v(def, 'pass', 'Engineer confirmed: no BIOS/boot password prompt.')
        }
        return out
      }
      case 'company_lock': return companyLock(def, r, answers)
      case 'computrace': return computrace(def, r)
      case 'bitlocker': return bitlocker(def, r)
      case 'activation': return activation(def, r)
      case 'disk_health': return diskHealth(def, r)
      case 'disk_test': return diskTest(def, r, input.background)
      case 'disk_events': return diskEvents(def, r)
      case 'ram_test': return ramTest(def, input.background)
      case 'heat': return heat(def, input.background, input.options, r)
      case 'stability': return stability(def, r)
      case 'clock': return clock(def, r, 'windows')
      case 'drivers': return drivers(def, r, input.background, input.options, input.device)
      case 'feature_drivers': return featureDrivers(def, input, r)
      case 'windows_updates': return windowsUpdates(def, r, input.background, input.live)
      case 'office': return office(def, r, input.live)
      case 'original_parts': return originalParts(def, r)
      case 'battery_health': return batteryHealthRule(def, r)
      case 'wifi': return wifi(def, r, input.device)
      case 'bluetooth': return bluetooth(def, r, input.device)
      default: return v(def, 'unknown', '')
    }
  })
}

// A check key's definition, for callers outside this file.
export const checkDef = (key: string) => CHECKS.find((c) => c.key === key)
