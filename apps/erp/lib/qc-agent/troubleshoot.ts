// Troubleshoot diagnosis: one card per feature for a customer's computer.
// Pure rules over the same HardwareReport Auto Check collects (plus devices,
// privacy switches and services), the Windows Update / maker-catalog results
// and the test page's answers. Each card says whether the feature is fine, a
// software problem (with ONLY whitelisted fixes), a suspected hardware fault
// (and which part), or needs a hands-on test on the laptop.

import type { BackgroundResults, HardwareReport, InteractiveResults, LiveSnapshot } from './types'
import { batteryHealth } from './parse'
import { FEATURES, type FeatureKey } from './troubleshoot-features'

export type CardState = 'ok' | 'software' | 'hardware' | 'needs_test' | 'unknown' | 'pending'
export interface Fix { id: string; label: string }
export interface Card {
  key: FeatureKey
  label: string
  state: CardState
  summary: string
  evidence: string[]
  fixes: Fix[]
  /** The part to suspect when the state is 'hardware'. */
  part?: string
}

export interface TroubleshootInput {
  report: HardwareReport | null
  background: BackgroundResults | null
  interactive: InteractiveResults | null
  live: LiveSnapshot | null
  complaints?: string[]
  platform?: 'windows' | 'mac'
}

type Dev = NonNullable<HardwareReport['devices']>[number]

// Device Manager codes: what they usually mean for us.
const CODE_TEXT: Record<number, string> = {
  1: 'not set up correctly', 3: 'driver may be damaged', 10: 'cannot start', 12: 'not enough resources',
  14: 'needs a restart', 18: 'drivers need reinstalling', 19: 'registry problem', 21: 'being removed',
  22: 'switched off (disabled)', 24: 'not present or not working', 28: 'no driver installed',
  31: 'driver failed to load', 32: 'driver service disabled', 37: 'driver failed to start',
  39: 'driver missing or damaged', 43: 'the device reported a fault', 45: 'not connected', 52: 'driver not signed',
}
const DRIVER_CODES = new Set([1, 3, 10, 18, 19, 24, 28, 31, 32, 37, 39, 52])

// Which driver packages belong to which feature (titles from Windows Update and maker catalogs).
const DRIVER_WORDS: Partial<Record<FeatureKey, RegExp>> = {
  camera: /camera|webcam/i,
  speakers: /audio|sound|realtek hd|conexant|high definition/i,
  microphone: /audio|sound|realtek hd|conexant|microphone/i,
  wifi: /wireless lan|wlan|wi-?fi|802\.11|wireless\b/i,
  bluetooth: /bluetooth/i,
  keyboard: /hotkey|keyboard|base utility|hotkeypack/i,
  touchpad: /touch ?pad|ultranav|synaptics|elan|precision|i2c/i,
  display: /graphics|display|vga|video\b/i,
  battery: /power and battery|power management|battery/i,
  usb: /usb|chipset|thunderbolt/i,
  fingerprint: /fingerprint|biometric|validity|synaptics fp/i,
  card_reader: /card ?reader|multicard|sd host|rtsx/i,
  lan: /ethernet|lan driver|giga ?lan|gbe|network adapter/i,
}

const devName = (d: Dev) => d.name || 'Unknown device'
const codeText = (d: Dev) => `${devName(d)}: ${CODE_TEXT[d.code || 0] || `error code ${d.code}`}`

export function diagnose(input: TroubleshootInput): Card[] {
  const r = input.report
  const keys = (input.complaints && input.complaints.length ? input.complaints : FEATURES.map((f) => f.key)) as FeatureKey[]
  if (!r) return keys.map((k) => card(k, 'pending', 'Waiting for the computer to report.'))
  const mac = input.platform === 'mac'
  return keys.map((k) => (mac ? macCard(k, input) : winCard(k, input)))
}

function card(key: FeatureKey, state: CardState, summary: string, extra: Partial<Card> = {}): Card {
  const f = FEATURES.find((x) => x.key === key)!
  return { key, label: f.label, state, summary, evidence: [], fixes: [], ...extra }
}

// ---------------- Windows ----------------

function winCard(key: FeatureKey, input: TroubleshootInput): Card {
  const r = input.report!
  const bg = input.background
  const answers = input.interactive?.answers || {}
  const devices = r.devices || []
  const cls = (re: RegExp, name?: RegExp) => devices.filter((d) => re.test(d.class || '') && (!name || name.test(d.name || '')))
  const svc = (n: string) => r.services?.[n]
  const svcDown = (n: string) => { const s = svc(n); return !!s && !/running/i.test(s.status || '') }

  // Driver offers for this feature: Windows Update drivers not yet installed, maker drivers available.
  const words = DRIVER_WORDS[key]
  const offers: Fix[] = []
  if (words) {
    const wu = (bg?.drivers?.found || []).filter((u) => words.test(u.title) && !(bg?.drivers?.installed || []).some((i) => i.ok && i.title === u.title))
    if (wu.length) offers.push({ id: 'install_drivers', label: `Install driver from Windows Update (${wu[0].title})` })
    for (const p of bg?.lenovo?.packages || []) {
      if (p.kind === 'driver' && p.status === 'available' && words.test(`${p.title} ${p.category || ''}`)) offers.push({ id: `vendor:${p.id}`, label: `Install ${p.title} v${p.version} (maker)` })
    }
  }
  // Maker packages by title, for features whose fix lives in another category
  // (brightness keys: the hotkey / base utility, filed under keyboard).
  const makerOffers = (re: RegExp): Fix[] => (bg?.lenovo?.packages || [])
    .filter((p) => p.kind === 'driver' && p.status === 'available' && re.test(`${p.title} ${p.category || ''}`))
    .map((p) => ({ id: `vendor:${p.id}`, label: `Install ${p.title} v${p.version} (maker)` }))
  const evidence: string[] = []
  const fixes: Fix[] = []
  const add = (f: Fix) => { if (!fixes.some((x) => x.id === f.id)) fixes.push(f) }

  // Shared logic for "a device that should exist": missing -> hardware/BIOS,
  // disabled -> enable, driver code -> reinstall + offers, 43 -> reinstall then hardware.
  const deviceCheck = (list: Dev[], part: string, what: string): Card | null => {
    if (!list.length) {
      offers.forEach(add)
      return card(key, 'hardware', `No ${what} found on this computer at all.`, {
        part, evidence: [`Windows lists no ${what} device. It may be switched off in the BIOS, by a privacy switch or Fn key, or the ${part} is faulty or unplugged.`], fixes,
      })
    }
    const disabled = list.filter((d) => d.code === 22)
    disabled.forEach((d) => { evidence.push(codeText(d)); if (d.id) add({ id: `enable_device:${d.id}`, label: `Switch on ${devName(d)}` }) })
    const drv = list.filter((d) => DRIVER_CODES.has(d.code || 0))
    drv.forEach((d) => { evidence.push(codeText(d)); if (d.id) add({ id: `reinstall_device:${d.id}`, label: `Reinstall ${devName(d)}` }) })
    const fault = list.filter((d) => d.code === 43)
    fault.forEach((d) => { evidence.push(codeText(d)); if (d.id) add({ id: `reinstall_device:${d.id}`, label: `Reinstall ${devName(d)} (if it still fails, it's hardware)` }) })
    if (disabled.length || drv.length) { offers.forEach(add); return card(key, 'software', `The ${what} is there but ${disabled.length ? 'switched off' : 'its driver is not working'}.`, { evidence, fixes }) }
    if (fault.length) { offers.forEach(add); return card(key, 'hardware', `The ${what} reports a fault (code 43).`, { part, evidence: [...evidence, 'Try the reinstall first; if code 43 stays, the part or its cable is faulty.'], fixes }) }
    return null
  }
  // After the device checks pass: the hands-on test decides.
  const byTest = (answerKey: string, part: string, okText: string): Card => {
    const a = answers[answerKey]
    offers.forEach(add)
    if (a?.result === 'pass') return card(key, 'ok', okText, { evidence, fixes: [] })
    if (a?.result === 'fail') return card(key, 'hardware', `Device and driver look healthy, but the test on the laptop failed.`, { part, evidence: [...evidence, a.note ? `Technician: ${a.note}` : 'Failed the hands-on test.'], fixes })
    return card(key, 'needs_test', 'Device and driver look healthy. Do the test on the laptop to confirm.', { evidence, fixes })
  }

  switch (key) {
    case 'camera': {
      const cams = cls(/^(Camera|Image)$/).filter((d) => !/virtual|obs|droidcam|snap camera/i.test(d.name || ''))
      const bad = deviceCheck(cams, 'camera module or its cable', 'camera')
      if (bad) return bad
      const p = r.privacy?.camera
      if (/deny/i.test(p?.machine || '') || /deny/i.test(p?.user || '')) {
        add({ id: 'privacy_allow:camera', label: 'Allow camera access (Windows privacy settings)' })
        return card(key, 'software', 'Windows privacy settings block the camera.', { evidence: [...evidence, `Camera access: ${p?.machine === 'Deny' ? 'off for the whole computer' : 'off for this user'}.`], fixes })
      }
      if (/disabled/i.test(svc('FrameServer')?.start || '')) {
        add({ id: 'restart_service:FrameServer', label: 'Switch on the Windows camera service' })
        return card(key, 'software', 'The Windows camera service is switched off.', { evidence, fixes })
      }
      return byTest('camera', 'camera module or its cable', 'Camera works.')
    }
    case 'speakers':
    case 'microphone': {
      const cards = cls(/^MEDIA$/, /audio|sound|realtek|conexant|idt|high definition|sst/i)
      const bad = deviceCheck(cards, 'audio board', 'sound card')
      if (bad) return bad
      for (const n of ['Audiosrv', 'AudioEndpointBuilder']) if (svcDown(n)) add({ id: `restart_service:${n}`, label: `Restart ${n === 'Audiosrv' ? 'Windows Audio' : 'Windows Audio Endpoint Builder'}` })
      if (fixes.length) return card(key, 'software', 'The Windows audio service is not running.', { evidence, fixes })
      const ends = cls(/^AudioEndpoint$/)
      const want = key === 'speakers' ? /speaker|headphone|output/i : /microphone|mic\b|input|array/i
      if (ends.length && !ends.some((d) => want.test(d.name || ''))) {
        offers.forEach(add)
        return card(key, 'software', `No ${key === 'speakers' ? 'speaker' : 'microphone'} shows in Windows: usually the audio driver.`, { evidence: [...evidence, `Audio devices: ${ends.map(devName).slice(0, 4).join('; ')}`], fixes })
      }
      if (key === 'microphone') {
        const p = r.privacy?.microphone
        if (/deny/i.test(p?.machine || '') || /deny/i.test(p?.user || '')) {
          add({ id: 'privacy_allow:microphone', label: 'Allow microphone access (Windows privacy settings)' })
          return card(key, 'software', 'Windows privacy settings block the microphone.', { evidence, fixes })
        }
        return byTest('microphone', 'microphone or its cable', 'Microphone works.')
      }
      if (answers.audio_jack?.result === 'fail' && answers.speakers?.result === 'pass') return card(key, 'hardware', 'Speakers work but the earphone jack does not.', { part: 'audio jack', evidence, fixes: [] })
      return byTest('speakers', 'speakers (or the audio board)', 'Speakers work.')
    }
    case 'wifi': {
      const wifiDevs = cls(/^Net$/, /wireless|wi-?fi|802\.11|wlan|centrino|killer|ax2|ac \d/i)
      const bad = deviceCheck(wifiDevs, 'Wi-Fi card or its antenna cables', 'Wi-Fi card')
      if (bad) return bad
      const adapters = (r.net || []).filter((n) => n.media === 'wifi')
      if (adapters.some((a) => /disabled/i.test(a.status || ''))) { add({ id: 'wifi_on', label: 'Switch the Wi-Fi adapter on' }); return card(key, 'software', 'The Wi-Fi adapter is switched off in Windows.', { evidence, fixes }) }
      if (r.wifi_radio === 'hardware_off') return card(key, 'software', 'Wi-Fi is switched off by a key or switch on the laptop (airplane / Fn key).', { evidence: [...evidence, 'Press the airplane or Wi-Fi key (or slide the switch), then Check again.'], fixes })
      if (r.wifi_radio === 'software_off') return card(key, 'software', 'Wi-Fi radio is off in Windows (airplane mode).', { evidence: [...evidence, 'Turn off airplane mode from the taskbar, then Check again.'], fixes: [{ id: 'wifi_on', label: 'Switch the Wi-Fi adapter on' }] })
      if (svcDown('WlanSvc')) { add({ id: 'restart_service:WlanSvc', label: 'Restart the Wi-Fi service' }); return card(key, 'software', 'The Windows Wi-Fi service is not running.', { evidence, fixes }) }
      if (r.wifi_connected) return card(key, 'ok', `Wi-Fi works: connected${r.wifi_ssid ? ` to "${r.wifi_ssid}"` : ''}.`, { evidence, fixes: [{ id: 'network_reset', label: 'Reset network settings anyway (needs a restart)' }] })
      if (r.wifi_location_blocked && !r.wifi_networks) return card(key, 'unknown', 'Windows hides the Wi-Fi network list while Location is off. Connect to a Wi-Fi, then Check again.', { evidence, fixes })
      if (r.wifi_networks === 0) return card(key, 'hardware', 'Wi-Fi works but sees no networks at all.', { part: 'Wi-Fi antenna cables (or the card)', evidence: [...evidence, 'Check near a router first; if still none, open and check the antenna cables.'], fixes: [{ id: 'network_reset', label: 'Reset network settings (needs a restart)' }] })
      if (r.wifi_networks != null) return card(key, 'ok', `Wi-Fi works: ${r.wifi_networks} network(s) in range.`, { evidence, fixes: [{ id: 'network_reset', label: 'Reset network settings anyway (needs a restart)' }] })
      return card(key, 'unknown', 'Could not scan for networks.', { evidence, fixes })
    }
    case 'bluetooth': {
      const bt = cls(/^Bluetooth$/).filter((d) => !/enumerator|le generic|rfcomm|protocol|device \(/i.test(d.name || ''))
      const bad = deviceCheck(bt, 'Bluetooth (usually on the Wi-Fi card)', 'Bluetooth radio')
      if (bad) return bad
      if (svcDown('bthserv')) { add({ id: 'restart_service:bthserv', label: 'Restart the Bluetooth service' }); return card(key, 'software', 'The Windows Bluetooth service is not running.', { evidence, fixes }) }
      if ((r.bluetooth || []).some((b) => /off/i.test(b.status || ''))) return card(key, 'software', 'Bluetooth is switched off in Windows. Turn it on from the taskbar.', { evidence, fixes })
      return card(key, 'ok', 'Bluetooth radio is working. Pair a phone or earbuds to confirm.', { evidence, fixes: offers })
    }
    case 'keyboard': {
      const kb = cls(/^Keyboard$/)
      const bad = deviceCheck(kb, 'keyboard or its ribbon cable', 'keyboard')
      if (bad) return bad
      if (answers.fn_keys?.result === 'fail' || r.display?.brightness_control === false) {
        offers.forEach(add)
        if (fixes.length) return card(key, 'software', 'Fn keys need the maker\'s hotkey utility.', { evidence: [...evidence, answers.fn_keys?.result === 'fail' ? 'Fn keys failed on the test page.' : 'Windows has no brightness control, so Fn + brightness cannot work.'], fixes })
      }
      return byTest('keyboard', 'keyboard (or its ribbon cable)', 'Every key works.')
    }
    case 'touchpad': {
      const tp = cls(/^(Mouse|HIDClass)$/, /touch ?pad|synaptics|elan|alps|precision|i2c hid|trackpad/i)
      const bad = deviceCheck(tp, 'touchpad or its cable', 'touchpad')
      if (bad) return bad
      return byTest('trackpad', 'touchpad (or its cable)', 'Touchpad works.')
    }
    case 'display': {
      if (r.display?.basic_adapter) { offers.forEach(add); add({ id: 'install_drivers', label: 'Install the graphics driver from Windows Update' }); return card(key, 'software', 'No graphics driver (Microsoft Basic Display Adapter).', { evidence: ['Brightness, external screens and video playback need the real driver.'], fixes }) }
      const gpu = cls(/^Display$/)
      const bad = deviceCheck(gpu, 'motherboard (graphics)', 'graphics adapter')
      if (bad) return bad
      if (r.display?.brightness_control === false && (r.monitors || []).some((m) => m.internal)) {
        offers.forEach(add)
        makerOffers(/hotkey|base utility|hotkeypack|system interface|hp hotkey/i).forEach(add)
        return card(key, 'software', 'Windows has no brightness control for the built-in screen.', { evidence: [...evidence, 'Usually the graphics driver or the maker\'s hotkey/power utility; a restart after installing often fixes it.'], fixes })
      }
      if (answers.screen_dots?.result === 'fail') return card(key, 'hardware', 'Dead pixels, lines or marks on the screen.', { part: 'screen panel', evidence: [answers.screen_dots.note || 'Seen on the colour test.'], fixes: [] })
      if (answers.display_out?.result === 'fail') return card(key, 'hardware', 'The external screen did not work.', { part: 'HDMI / display port (or the cable used)', evidence: ['Try another cable and screen first.'], fixes: offers })
      return byTest('brightness', 'screen backlight or inverter', 'Screen and brightness work.')
    }
    case 'battery': {
      if (!r.battery?.present) return card(key, 'hardware', 'No battery detected.', { part: 'battery (or its connector)', evidence: ['A laptop with no battery reported: dead, unplugged inside, or missing.'], fixes: [] })
      const pct = batteryHealth(r)
      if (pct != null && pct < 60) return card(key, 'hardware', `Battery is worn: ${pct}% of its original capacity.`, { part: 'battery', evidence: [`${r.battery.cycles ?? '?'} cycles.`], fixes: [] })
      if (answers.charging?.result === 'fail') return card(key, 'hardware', 'Does not charge with the charger plugged in.', { part: 'charger, DC jack or charging board (try a known-good charger first)', evidence, fixes: offers })
      if (pct == null) { offers.forEach(add); return card(key, 'unknown', 'Windows does not report the battery capacity.', { evidence: [r.battery.problems || ''], fixes }) }
      return card(key, answers.charging?.result === 'pass' ? 'ok' : 'needs_test', `Battery health ${pct}%.${answers.charging?.result === 'pass' ? ' Charges normally.' : ' Plug and unplug the charger on the test page to confirm charging.'}`, { evidence, fixes: offers })
    }
    case 'usb': {
      const usb = cls(/^USB$/)
      const ctrlBad = usb.filter((d) => DRIVER_CODES.has(d.code || 0) || d.code === 22)
      if (ctrlBad.length) {
        ctrlBad.forEach((d) => { evidence.push(codeText(d)); if (d.id) add(d.code === 22 ? { id: `enable_device:${d.id}`, label: `Switch on ${devName(d)}` } : { id: `reinstall_device:${d.id}`, label: `Reinstall ${devName(d)}` }) })
        offers.forEach(add)
        return card(key, 'software', 'A USB controller or hub driver is not working.', { evidence, fixes })
      }
      const failed = usb.filter((d) => d.code === 43)
      if (failed.length) return card(key, 'hardware', 'A USB device failed to start ("device descriptor request failed").', { part: 'that USB port (or the device plugged in)', evidence: failed.map(codeText), fixes: failed.filter((d) => d.id).map((d) => ({ id: `reinstall_device:${d.id}`, label: `Reinstall ${devName(d)}` })) })
      return byTest('usb_ports', 'the USB port that failed (often the port\'s solder joints)', 'Every USB port works.')
    }
    case 'storage': {
      const ev = (r.events || []).filter((e) => [7, 51, 153, 129].includes(e.id))
      const disk = (r.disks || []).find((d) => /ssd|hdd|nvme|sata/i.test(`${d.media_type} ${d.bus_type}`)) || (r.disks || [])[0]
      if (disk && /unhealthy|warning|fail|pred/i.test(disk.health || '')) return card(key, 'hardware', `The drive reports itself as "${disk.health}".`, { part: 'SSD / hard disk (back up the data now)', evidence: [disk.name || ''], fixes: [] })
      if (ev.length >= 3) return card(key, 'hardware', `${ev.length} disk errors logged by Windows in the last 90 days.`, { part: 'SSD / hard disk or its connector (back up the data now)', evidence: ['Errors 7/51/153/129 in the System log.'], fixes: [] })
      if (disk?.wear != null && disk.wear >= 90) return card(key, 'hardware', `The SSD is nearly worn out (${disk.wear}% of its life used).`, { part: 'SSD', evidence: [], fixes: [] })
      return card(key, 'ok', 'The drive looks healthy. If it feels slow, check free space and startup programs.', { evidence: disk ? [`${disk.name || 'Drive'}: ${disk.health || 'health not reported'}${disk.wear != null ? `, ${disk.wear}% life used` : ''}`] : [], fixes: [] })
    }
    case 'fingerprint': {
      const fp = cls(/^Biometric$/)
      const bad = deviceCheck(fp, 'fingerprint reader or its cable', 'fingerprint reader')
      if (bad) return bad.state === 'hardware' && !fp.length ? { ...bad, summary: 'No fingerprint reader found (this model may not have one).' } : bad
      return card(key, 'ok', 'Fingerprint reader is working. Set up Windows Hello fingerprint to confirm.', { evidence, fixes: offers })
    }
    case 'card_reader': {
      const cr = devices.filter((d) => /^SDHost$/.test(d.class || '') || /card ?reader|rtsx|sd host|o2micro/i.test(d.name || ''))
      const bad = deviceCheck(cr, 'card reader (or its cable)', 'card reader')
      if (bad) return bad.state === 'hardware' && !cr.length ? { ...bad, summary: 'No card reader found (this model may not have one).' } : bad
      return card(key, 'ok', 'Card reader is working. Insert a card to confirm.', { evidence, fixes: offers })
    }
    case 'lan': {
      const lan = cls(/^Net$/, /ethernet|gbe|gigabit|lan\b|realtek pcie|i21\d|82579/i)
      const bad = deviceCheck(lan, 'LAN port or network chip', 'wired network adapter')
      if (bad) return bad.state === 'hardware' && !lan.length ? { ...bad, summary: 'No wired network adapter found (this model may not have a LAN port).' } : bad
      if (input.live?.ethernet_seen_up) return card(key, 'ok', 'LAN works: the link came up with a cable.', { evidence, fixes: [] })
      return byTest('ethernet', 'LAN port (try another cable first)', 'LAN works.')
    }
    case 'windows': {
      const sw = bg?.drivers?.software || []
      if (r.activation?.licensed === false) evidence.push('Windows is not activated.')
      if (sw.length) { evidence.push(`${sw.length} Windows update(s) pending: ${sw.slice(0, 3).map((u) => u.title).join('; ')}`); add({ id: 'install_windows_updates', label: `Install ${sw.length} Windows update(s) (can take 20-60 minutes)` }) }
      if (r.windows_update?.reboot_pending) evidence.push('A restart is waiting to finish installing updates.')
      if (bg?.drivers?.found?.length) add({ id: 'install_drivers', label: 'Install missing drivers from Windows Update' })
      if (!evidence.length) return card(key, 'ok', 'Windows is activated and up to date.', { evidence, fixes })
      return card(key, 'software', 'Windows needs attention.', { evidence, fixes })
    }
  }
  return card(key, 'unknown', 'Not checked.')
}

// ---------------- Mac ----------------
// Apple ships no separate drivers: software fixes are service restarts and
// macOS updates; hardware is called when the device is missing or its test fails.
function macCard(key: FeatureKey, input: TroubleshootInput): Card {
  const r = input.report!
  const answers = input.interactive?.answers || {}
  const test = (answerKey: string, part: string, okText: string, restart?: Fix): Card => {
    const a = answers[answerKey]
    const fixes = restart ? [restart] : []
    if (a?.result === 'pass') return card(key, 'ok', okText)
    if (a?.result === 'fail') return card(key, 'hardware', 'The test on the Mac failed.', { part, evidence: [a.note || ''], fixes, summary: restart ? 'The test failed. Try the restart fix first; if it still fails, it\'s hardware.' : 'The test on the Mac failed.' })
    return card(key, 'needs_test', 'Do the test on the Mac to confirm.', { fixes })
  }
  switch (key) {
    case 'camera':
      if (!(r.cameras || []).length) return card(key, 'hardware', 'No built-in camera found.', { part: 'camera module or its cable', evidence: ['macOS lists no FaceTime camera.'], fixes: [{ id: 'restart_camera', label: 'Restart the camera service' }] })
      return test('camera', 'camera module or its cable', 'Camera works.', { id: 'restart_camera', label: 'Restart the camera service' })
    case 'speakers': return test('speakers', 'speakers', 'Speakers work.', { id: 'restart_audio', label: 'Restart the sound service' })
    case 'microphone': return test('microphone', 'microphone', 'Microphone works.', { id: 'restart_audio', label: 'Restart the sound service' })
    case 'wifi': {
      const w = (r.net || []).find((n) => n.media === 'wifi')
      if (!w) return card(key, 'hardware', 'No Wi-Fi hardware found.', { part: 'Wi-Fi card / logic board' })
      if (/disabled/i.test(w.status || '')) return card(key, 'software', 'Wi-Fi is switched off.', { fixes: [{ id: 'mac_wifi_on', label: 'Switch Wi-Fi on' }] })
      if (r.wifi_networks === 0) return card(key, 'hardware', 'Wi-Fi is on but sees no networks.', { part: 'Wi-Fi antenna (display hinge cables)' })
      return card(key, 'ok', `Wi-Fi works${r.wifi_networks != null ? `: ${r.wifi_networks} network(s) in range` : ''}.`)
    }
    case 'bluetooth':
      if (!(r.bluetooth || []).length) return card(key, 'hardware', 'No Bluetooth hardware found.', { part: 'Bluetooth / Wi-Fi card' })
      if ((r.bluetooth || []).some((b) => /off/i.test(b.status || ''))) return card(key, 'software', 'Bluetooth is switched off.', { evidence: ['Turn it on in Control Centre.'], fixes: [{ id: 'restart_bluetooth', label: 'Restart Bluetooth' }] })
      return card(key, 'ok', 'Bluetooth works. Pair a device to confirm.', { fixes: [{ id: 'restart_bluetooth', label: 'Restart Bluetooth' }] })
    case 'keyboard': return test('keyboard', 'keyboard (top case)', 'Every key works.')
    case 'touchpad': return test('trackpad', 'trackpad or its cable', 'Trackpad works.')
    case 'display':
      if (answers.screen_dots?.result === 'fail') return card(key, 'hardware', 'Marks or dead pixels on the screen.', { part: 'display assembly' })
      return test('brightness', 'display backlight / flex cable', 'Screen and brightness work.')
    case 'battery': {
      const pct = batteryHealth(r)
      const cond = r.mac?.battery_condition || ''
      if (/service|replace|poor/i.test(cond) || (pct != null && pct < 60)) return card(key, 'hardware', `Battery needs replacing${pct != null ? ` (${pct}%)` : ''}${cond ? `: macOS says "${cond}"` : ''}.`, { part: 'battery' })
      if (answers.charging?.result === 'fail') return card(key, 'hardware', 'Does not charge.', { part: 'charger, USB-C/MagSafe port or charging board (try a known-good charger first)' })
      return card(key, answers.charging?.result === 'pass' ? 'ok' : 'needs_test', `Battery health ${pct ?? '?'}%${cond ? ` (${cond})` : ''}.`)
    }
    case 'usb': return test('usb_ports', 'that port (USB-C/Thunderbolt board)', 'Every port works.')
    case 'storage': {
      const s = r.mac?.smart_status || ''
      if (s && !/verified/i.test(s)) return card(key, 'hardware', `The SSD reports "${s}".`, { part: 'SSD / logic board (back up now)' })
      return card(key, 'ok', `The SSD reports ${s || 'no problem'}.`)
    }
    case 'windows': return card(key, 'unknown', 'Use "macOS updates" to list and install updates.', { fixes: [{ id: 'macos_updates', label: 'Install macOS updates (can take a long time)' }] })
    default: return card(key, 'unknown', 'Not available on a Mac.')
  }
}

/** Every fix id a set of cards proposes: the only ids the server will send. */
export function proposedFixes(cards: Card[]): Set<string> {
  return new Set(cards.flatMap((c) => c.fixes.map((f) => f.id)))
}

// ---- the summary written onto a repair job ----
const STATE_WORD: Record<CardState, string> = { ok: 'OK', software: 'Software problem', hardware: 'HARDWARE', needs_test: 'Not tested', unknown: 'Could not check', pending: 'Pending' }

/** The dated text "Save to repair job" appends to the job's solution notes. */
export function jobSummary(opts: { code: string; device: string; serial?: string | null; cards: Card[]; fixResults?: { id: string; result: string }[]; when?: Date }): string {
  const when = (opts.when || new Date()).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
  const fixed = (opts.fixResults || []).filter((x) => x.result.startsWith('ok') || x.result.startsWith('installed'))
  return [
    `Troubleshoot ${opts.code} (${when}) — ${opts.device}${opts.serial ? `, S/N ${opts.serial}` : ''}`,
    ...opts.cards.map((c) => `• ${c.label}: ${STATE_WORD[c.state] || c.state} — ${c.summary}${c.state === 'hardware' && c.part ? ` Suspect: ${c.part}.` : ''}`),
    ...(fixed.length ? [`Fixed on the computer: ${fixed.map((f) => f.id.replace(/^(\w+):.*/, '$1').replace(/_/g, ' ')).join(', ')}.`] : []),
  ].join('\n')
}

// ---- "Try to fix" inside an Auto Check (QC) run ----
const QC_FIX_LAPTOP: FeatureKey[] = ['microphone', 'speakers', 'camera', 'wifi', 'bluetooth', 'display', 'keyboard', 'touchpad', 'usb', 'lan']
const QC_FIX_DESKTOP: FeatureKey[] = ['microphone', 'speakers', 'wifi', 'bluetooth', 'display', 'usb', 'lan']

/**
 * The features an Auto Check run should offer "Try to fix" for: a hands-on test
 * marked Problem, or a driver / setting problem the diagnosis found (on a
 * laptop also a missing device). The same diagnosis and fix whitelist as
 * Troubleshoot, so QC and Troubleshoot judge a feature the same way.
 */
export function qcFixCards(input: Omit<TroubleshootInput, 'complaints'> & { device: string }): Card[] {
  const laptop = input.device === 'laptop'
  const cards = diagnose({ ...input, complaints: laptop ? QC_FIX_LAPTOP : QC_FIX_DESKTOP })
  const answers = (input.interactive?.answers || {}) as Record<string, { result?: string } | undefined>
  const failed = (c: Card) => (FEATURES.find((f) => f.key === c.key)?.answers || []).some((a) => answers[a]?.result === 'fail')
  return cards.filter((c) => failed(c) || c.state === 'software' || (laptop && c.state === 'hardware'))
}

