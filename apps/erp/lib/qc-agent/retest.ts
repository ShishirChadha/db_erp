// "Check again" / "Test again" on the Auto Check review screen (2026-12-19).
//
// Check again re-reads one check's facts on the laptop. Test again does that for
// several checks at once and also re-runs what a re-read can't: the RAM, heat
// and disk tests (in the background) and the hands-on checks (the test page
// opens again on the laptop, showing only those). Every other result of the run
// is kept, so a fan swapped after QC doesn't mean the whole Auto Check again.
import { CHECKS } from './checklist'
import type { InteractiveResults, SessionOptions } from './types'

type Command = NonNullable<InteractiveResults['command']>
type Stage = 'ram' | 'heat' | 'disk'

/** Background tests behind a check. The fan is listened to under the heat test's load. */
const STAGE_OF: Record<string, Stage> = { ram_test: 'ram', heat: 'heat', fan: 'heat', disk_test: 'disk' }
const STAGE_ORDER: Stage[] = ['ram', 'heat', 'disk']
/** Guided checks answered on the review screen itself, not on the laptop's test page. */
const REVIEW_ONLY = new Set(['serial_match'])

export const isGuided = (key: string) => CHECKS.find((c) => c.key === key)?.kind === 'guided'

/** The command for the laptop: re-read the facts, plus what these checks need. */
export function recheckCommand(keys: string[], options: SessionOptions, at: string): Command {
  const has = (k: string) => keys.includes(k)
  const stock = options.mode !== 'troubleshoot' && !options.check_only
  const scan = has('drivers') || has('feature_drivers') || has('windows_updates')
  // "All devices working": install the drivers Windows Update offers (never
  // firmware) and the maker's own, when this check has driver installs on.
  const installDrivers = (has('drivers') || has('feature_drivers')) && options.install_drivers !== false
  // (A run with the heat test off skips it on the laptop too.)
  const stages = STAGE_ORDER.filter((s) => keys.some((k) => STAGE_OF[k] === s))
  return {
    name: 'recheck', at,
    ...(scan ? { scan_updates: true, install_drivers: installDrivers, maker: installDrivers } : {}),
    // "Windows up to date": install the important updates in the background
    // (never a feature update or preview) -- our own stock only.
    ...(has('windows_updates') && stock ? { install_updates: true } : {}),
    ...(has('activation') ? { activate: true } : {}),
    // "Disk not encrypted": turn drive encryption off (stock QC only).
    ...(has('bitlocker') && stock ? { decrypt: true } : {}),
    // "Microsoft 365 installed": install it (edition from the pen drive, else home).
    ...(has('office') ? { install_office: (options.office_kind === 'business' ? 'business' : 'home') as 'home' | 'business' } : {}),
    ...(stages.length ? { stages } : {}),
    ...(keys.some((k) => isGuided(k) && !REVIEW_ONLY.has(k)) ? { open_page: true } : {}),
  }
}

/** The run's results with the picked checks cleared, ready to be tested again. */
export function clearForRetest(keys: string[], row: { interactive_results: InteractiveResults | null; background_results: any; options: SessionOptions | null }, at: string) {
  const pick = new Set(keys)
  const it = row.interactive_results || {}
  const answers = Object.fromEntries(Object.entries(it.answers || {}).filter(([k]) => !pick.has(k)))
  const clearsPage = keys.some((k) => isGuided(k) && !REVIEW_ONLY.has(k))
  const bg = { ...(row.background_results || {}) } as Record<string, unknown>
  for (const k of keys) {
    const s = STAGE_OF[k]
    // The fan is only listened to again; its heat result stays unless the heat test itself was picked.
    if (s && (k !== 'fan' || pick.has('heat'))) delete bg[s]
  }
  const review = (row.options as any)?.review as { decisions?: Record<string, unknown> } | undefined
  const options: SessionOptions = {
    ...(row.options || {}),
    ...(review ? { review: { ...review, decisions: Object.fromEntries(Object.entries(review.decisions || {}).filter(([k]) => !pick.has(k))) } } : {}),
  } as SessionOptions
  const interactive: InteractiveResults = {
    ...it,
    answers,
    finished: clearsPage ? false : it.finished,
    retest: { keys, at },
    command: recheckCommand(keys, row.options || {}, at),
  }
  return { interactive, background: bg, options }
}
