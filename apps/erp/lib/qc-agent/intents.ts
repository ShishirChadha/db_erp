// The typed request box (Troubleshoot page + the pen drive's "type what you
// want"): the sentences it suggests while you type, and how a typed request is
// read WITHOUT any AI -- picked or matched requests cost nothing. Only words
// none of these match go to the solution bank, then Claude
// (lib/qc-agent/assistant.ts). Browser-safe; the pen drive gets the same list
// baked into its menu script (launcher.ts).

import { FEATURES, type FeatureKey } from './troubleshoot-features'

export type IntentKind = 'run' | 'install' | 'complaint'
export type InstallKey = 'chrome' | 'office' | 'updates' | 'drivers' | 'activate'
/** Office Deployment Tool app ids we let a person choose between. */
export const OFFICE_APPS = ['Word', 'Excel', 'PowerPoint', 'Outlook', 'OneNote', 'Access', 'Publisher', 'Teams'] as const
export type OfficeApp = (typeof OFFICE_APPS)[number]

export interface Intent {
  id: string
  kind: IntentKind
  /** The suggestion as shown (ASCII: it is also printed on the laptop). */
  text: string
  /** Words that mean this request. Also used as a PowerShell -match regex, so keep it .NET-compatible. */
  words: string
  install?: InstallKey
  officeApps?: OfficeApp[]
  feature?: FeatureKey
  run?: 'auto_check' | 'check_only' | 'troubleshoot'
}

// How a complaint reads as a sentence (what staff actually type).
const COMPLAINT_TEXT: Record<FeatureKey, string> = {
  camera: 'Camera not working',
  speakers: 'No sound / speakers not working',
  microphone: 'Microphone not working',
  wifi: 'Wi-Fi not working / no internet',
  bluetooth: 'Bluetooth not working',
  keyboard: 'Keyboard or some keys not working',
  touchpad: 'Touchpad not working',
  display: 'Display / brightness problem',
  battery: 'Battery not charging / low backup',
  usb: 'USB port not working',
  storage: 'Laptop is slow / hangs',
  fingerprint: 'Fingerprint not working',
  card_reader: 'Card reader not working',
  lan: 'LAN port not working',
  windows: 'Windows not activated / update problem',
}
const officeWords = 'office|ms ?office|microsoft 365|m365|o365|word|excel|power ?point|ppt|outlook|onenote'

export const INTENTS: Intent[] = [
  { id: 'auto_check', kind: 'run', run: 'auto_check', text: 'Do Auto Check (QC + stock entry)', words: 'auto ?check|\\bqc\\b|stock (entry|in)|quality check' },
  { id: 'check_only', kind: 'run', run: 'check_only', text: 'Just check this laptop (no stock entry)', words: 'just check|check only|only check|test (this|the) (laptop|computer|pc)|health check' },
  { id: 'troubleshoot', kind: 'run', run: 'troubleshoot', text: 'Find what is wrong (check everything)', words: 'diagnos|what is wrong|whats wrong|find (the )?(problem|fault)|check everything|troubleshoot' },
  { id: 'install_chrome', kind: 'install', install: 'chrome', text: 'Install Google Chrome', words: 'chrome|browser' },
  { id: 'install_office', kind: 'install', install: 'office', text: 'Install Microsoft 365 (Word, Excel, PowerPoint, Outlook)', words: officeWords },
  { id: 'install_office_excel', kind: 'install', install: 'office', officeApps: ['Excel'], text: 'Install Office: Excel only', words: 'excel' },
  { id: 'install_office_word_excel', kind: 'install', install: 'office', officeApps: ['Word', 'Excel'], text: 'Install Office: Word and Excel only', words: 'word.*excel|excel.*word' },
  { id: 'install_office_wep', kind: 'install', install: 'office', officeApps: ['Word', 'Excel', 'PowerPoint'], text: 'Install Office: Word, Excel and PowerPoint only', words: 'power ?point|ppt' },
  { id: 'install_updates', kind: 'install', install: 'updates', text: 'Install Windows updates', words: 'windows update|updates?\\b|update windows' },
  { id: 'install_drivers', kind: 'install', install: 'drivers', text: 'Install missing drivers', words: 'drivers?\\b' },
  { id: 'activate', kind: 'install', install: 'activate', text: 'Activate Windows', words: 'activat|licen[cs]e|genuine|not activated' },
  ...FEATURES.map((f): Intent => ({
    id: `problem_${f.key}`,
    kind: 'complaint',
    feature: f.key,
    text: COMPLAINT_TEXT[f.key],
    words: f.words.source,
  })),
]


export const INTENT_BY_ID = Object.fromEntries(INTENTS.map((i) => [i.id, i])) as Record<string, Intent>

export const FILLER_WORDS = new Set(['the', 'a', 'an', 'is', 'are', 'not', 'please', 'pls', 'plz', 'and', 'or', 'only', 'it', 'this', 'my', 'me', 'to', 'of', 'in', 'on', 'for', 'with', 'do', 'does', 'kar', 'karo', 'hai', 'nahi', 'nhi', 'ho', 'raha', 'rha', 'kya', 'laptop', 'computer', 'pc', 'fix', 'working', 'work'])
export const significantWords = (s: string) =>
  String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !FILLER_WORDS.has(w))

const rx = (i: Intent) => new RegExp(i.words, 'i')

/**
 * Suggestions while typing: best first. A regex hit counts most, shared words
 * next. When the text asks for several installs at once, a combined line
 * ("Install Google Chrome + Install Windows updates") comes first.
 */
export function suggest(text: string, max = 6): { ids: string[]; text: string }[] {
  const t = String(text || '').trim()
  if (t.length < 2) return []
  const tw = new Set(significantWords(t))
  const scored = INTENTS.map((i) => {
    let s = rx(i).test(t) ? 3 : 0
    for (const w of significantWords(i.text)) if (tw.has(w) || [...tw].some((x) => x.length >= 3 && w.startsWith(x))) s += 1
    return { i, s }
  }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s)
  const out: { ids: string[]; text: string }[] = []
  const parsed = parseRequest(t)
  if (parsed.ids.length > 1) out.push({ ids: parsed.ids, text: parsed.ids.map((id) => INTENT_BY_ID[id].text).join(' + ') })
  for (const { i } of scored) {
    if (out.length >= max) break
    if (!out.some((o) => o.ids.length === 1 && o.ids[0] === i.id)) out.push({ ids: [i.id], text: i.text })
  }
  return out
}

/** Office apps named in the text ("excel only", "word and excel"), or null for the full set. */
export function officeAppsFrom(text: string): OfficeApp[] | null {
  const t = String(text || '').toLowerCase()
  const named = OFFICE_APPS.filter((a) => (a === 'PowerPoint' ? /power ?point|\bppt\b/.test(t) : new RegExp(`\\b${a.toLowerCase()}\\b`).test(t)))
  return named.length ? named : null
}

/**
 * A typed request read by rules alone. `ids` = the intents it clearly asks for
 * (several when it says "chrome, office and windows update"); empty = unknown
 * words, which go to the solution bank / Claude.
 */
export function parseRequest(text: string): { ids: string[]; officeApps: OfficeApp[] | null } {
  const t = String(text || '')
  const ids: string[] = []
  const apps = officeAppsFrom(t)
  // Office: one office intent, the app list carries the "only" part.
  if (new RegExp(officeWords, 'i').test(t)) ids.push('install_office')
  for (const i of INTENTS) {
    if (i.install === 'office') continue
    if (rx(i).test(t)) ids.push(i.id)
  }
  // "windows update" also matches the Windows complaint -- an install request wins.
  if (ids.includes('install_updates') || ids.includes('activate')) {
    const k = ids.indexOf('problem_windows'); if (k >= 0) ids.splice(k, 1)
  }
  // "camera not working" also matches "check"-ish words; a complaint wins over a generic run.
  if (ids.some((id) => INTENT_BY_ID[id].kind === 'complaint')) {
    const k = ids.indexOf('troubleshoot'); if (k >= 0) ids.splice(k, 1)
  }
  return { ids: [...new Set(ids)], officeApps: ids.includes('install_office') ? apps : null }
}

/** What a set of picked / parsed intents asks for, grouped. */
export function planFor(ids: string[], officeApps: OfficeApp[] | null = null) {
  const list = ids.map((id) => INTENT_BY_ID[id]).filter(Boolean)
  const installs = new Set<InstallKey>()
  let apps: OfficeApp[] | null = officeApps
  for (const i of list) {
    if (i.install) installs.add(i.install)
    if (i.officeApps) apps = [...new Set([...(apps || []), ...i.officeApps])] as OfficeApp[]
  }
  return {
    installs: [...installs],
    officeApps: installs.has('office') ? apps : null,
    complaints: list.filter((i) => i.feature).map((i) => i.feature!) as FeatureKey[],
    run: list.find((i) => i.run)?.run ?? null,
  }
}
