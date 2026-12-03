// Troubleshoot: the complaints a technician can pick, which hands-on steps of
// the laptop's test page belong to each, and the ONLY fixes the script will
// run on a customer's computer. Browser-safe (no server imports): the
// troubleshoot page, the test page, the rules and the routes all share it.

export type FeatureKey =
  | 'camera' | 'speakers' | 'microphone' | 'wifi' | 'bluetooth' | 'keyboard' | 'touchpad'
  | 'display' | 'battery' | 'usb' | 'storage' | 'fingerprint' | 'card_reader' | 'lan' | 'windows'

export interface FeatureDef {
  key: FeatureKey
  label: string
  /** Test-page step ids (app/qc-test/[code]/page.tsx) that check it by hand. */
  steps: string[]
  /** Guided answer keys on the test page that confirm it works. */
  answers: string[]
  /** Words in a repair job's problem text that point to this feature. */
  words: RegExp
}

export const FEATURES: FeatureDef[] = [
  { key: 'camera', label: 'Camera', steps: ['camera'], answers: ['camera'], words: /camera|webcam|cam\b|video call/i },
  { key: 'speakers', label: 'Speakers / sound', steps: ['audio', 'jack'], answers: ['speakers', 'audio_jack'], words: /speaker|sound|audio|no volume|headphone|earphone|jack/i },
  { key: 'microphone', label: 'Microphone', steps: ['audio'], answers: ['microphone'], words: /mic\b|microphone|voice/i },
  { key: 'wifi', label: 'Wi-Fi', steps: [], answers: [], words: /wi-?fi|wireless|internet|wlan|network/i },
  { key: 'bluetooth', label: 'Bluetooth', steps: [], answers: [], words: /bluetooth|\bbt\b/i },
  { key: 'keyboard', label: 'Keyboard / Fn keys', steps: ['keyboard'], answers: ['keyboard', 'fn_keys', 'stuck_keys', 'kb_backlight'], words: /keyboard|key(s)?\b|fn\b|typing/i },
  { key: 'touchpad', label: 'Touchpad', steps: ['trackpad'], answers: ['trackpad'], words: /touch ?pad|trackpad|mouse pad|cursor|scroll/i },
  { key: 'display', label: 'Display / brightness', steps: ['screen', 'display'], answers: ['brightness', 'screen_dots', 'display_out'], words: /display|screen|brightness|monitor|hdmi|flicker/i },
  { key: 'battery', label: 'Battery / charging', steps: ['charger'], answers: ['charging'], words: /battery|charg|backup|power/i },
  { key: 'usb', label: 'USB ports', steps: ['usb'], answers: ['usb_ports'], words: /usb|port|pen ?drive/i },
  { key: 'storage', label: 'Storage / slow', steps: [], answers: [], words: /slow|hang|ssd|hdd|hard ?disk|storage|boot/i },
  { key: 'fingerprint', label: 'Fingerprint', steps: [], answers: [], words: /finger ?print|biometric/i },
  { key: 'card_reader', label: 'Card reader', steps: [], answers: [], words: /card reader|sd card|memory card/i },
  { key: 'lan', label: 'LAN port', steps: ['lan'], answers: ['ethernet'], words: /\blan\b|ethernet|rj45|cable internet/i },
  { key: 'windows', label: 'Windows updates / activation', steps: [], answers: [], words: /windows|update|activat|licen/i },
]

export const FEATURE_BY_KEY = Object.fromEntries(FEATURES.map((f) => [f.key, f])) as Record<FeatureKey, FeatureDef>

/** Complaints suggested by a repair job's problem description. */
export function featuresFromText(text: string | null | undefined): FeatureKey[] {
  const t = String(text || '')
  return FEATURES.filter((f) => f.words.test(t)).map((f) => f.key)
}

/** Test-page steps for the chosen complaints (empty list = all of them). */
export function stepsFor(complaints: string[] | undefined): Set<string> | null {
  if (!complaints || !complaints.length) return null
  const out = new Set<string>()
  for (const c of complaints) for (const s of FEATURE_BY_KEY[c as FeatureKey]?.steps || []) out.add(s)
  return out
}

// ---- the fix whitelist ----
// A fix id is "<kind>" or "<kind>:<argument>". The script refuses anything
// else, and the server only sends fixes the diagnosis itself proposed.
export const FIX_SERVICES = ['Audiosrv', 'AudioEndpointBuilder', 'bthserv', 'WlanSvc', 'FrameServer'] as const
export type FixKind =
  | 'enable_device' | 'reinstall_device' | 'privacy_allow' | 'restart_service'
  | 'wifi_on' | 'network_reset' | 'install_drivers' | 'install_windows_updates' | 'vendor'
  // Mac
  | 'restart_camera' | 'restart_audio' | 'restart_bluetooth' | 'mac_wifi_on' | 'macos_updates'

const FIX_RE = /^(enable_device|reinstall_device):[A-Za-z0-9\\&_.{}#\-]{3,200}$|^privacy_allow:(camera|microphone)$|^restart_service:(Audiosrv|AudioEndpointBuilder|bthserv|WlanSvc|FrameServer)$|^(wifi_on|network_reset|install_drivers|install_windows_updates|restart_camera|restart_audio|restart_bluetooth|mac_wifi_on|macos_updates)$|^vendor:[A-Za-z0-9_.\-]{2,60}$/

export function isAllowedFix(id: string): boolean {
  return FIX_RE.test(id)
}

/** Fixes that need a restart before they take effect. */
// Fixes a pen-drive Troubleshoot run applies BY ITSELF (the person at the laptop
// chose the problem). Everything else -- network reset, Windows / macOS update
// installs, and any BIOS/firmware (never offered as a fix at all) -- still
// needs someone to press Fix in the ERP.
const NEVER_AUTO = new Set(['network_reset', 'install_windows_updates', 'macos_updates'])
export function isAutoSafeFix(id: string): boolean {
  return isAllowedFix(id) && !NEVER_AUTO.has(id)
}
/** How many times re-running the line may trigger another round of automatic fixes. */
export const AUTO_FIX_MAX_ROUNDS = 3

export const FIX_NEEDS_RESTART = new Set<FixKind>(['network_reset'])
