// Raw Windows facts -> the ERP's own spec vocabulary ("i5", "8th", "16GB",
// "512GB", "14 inch"). Pure functions, no I/O, so they are easy to check
// against sample script output (lib/qc-agent/fixtures).
//
// Matching against the owner's dropdown lists (custom_options) happens later,
// in evaluate.ts -- this file only produces the best plain reading of the
// hardware.

import type { HardwareReport, HwDisk } from './types'
import type { DeviceKind, Platform } from './checklist'
import { macModel, MACOS_NAMES } from './mac-models'

/** The machine's clock against the ERP's, stamped as a report arrives
 *  (/report and /recheck): offset_s = ERP time - machine time, in seconds.
 *  Leaves a report without a readable clock as it is. */
export function stampClock<T>(report: T, at: Date = new Date()): T {
  const r = report as any
  const utc = r && typeof r === 'object' && r.clock && typeof r.clock === 'object' ? r.clock.utc : null
  const t = typeof utc === 'string' ? Date.parse(utc) : NaN
  if (!Number.isFinite(t)) return report
  return { ...r, clock: { ...r.clock, offset_s: Math.round((at.getTime() - t) / 1000), server_at: at.toISOString() } }
}

export const platformOf = (r: HardwareReport | null | undefined): Platform => (r?.platform === 'mac' ? 'mac' : 'windows')

const clean = (s: string | undefined | null) =>
  (s || '').replace(/\((R|TM|C)\)/gi, '').replace(/\s+/g, ' ').trim()

// Firmware placeholder strings that mean "nobody programmed a value" --
// typical of a replacement motherboard.
const PLACEHOLDER_RE = /^(|default string|to be filled by o\.?e\.?m\.?|system serial number|not applicable|none|n\/a|0+|1234567890?|0123456789|chassis serial number|invalid|unknown|x+)$/i

export function isPlaceholderSerial(serial: string | undefined | null): boolean {
  return PLACEHOLDER_RE.test((serial || '').trim())
}

export function cleanSerial(serial: string | undefined | null): string {
  return (serial || '').trim().toUpperCase().replace(/\s+/g, '')
}

// ---- Machine identity when BIOS serials repeat ----
// Some batches come with the same serial flashed into every BIOS (owner,
// 2026-12-05: ThinkCentre M910q desktops all reading PC0NCL63). The network
// cards' burned-in addresses (MACs) still differ per machine, so they tell the
// units apart -- for the pen drive's "same laptop again?" lookup and for the
// serial a duplicate gets saved under (BIOS serial + "-" + last 6 of a MAC).

/** One MAC as 12 upper-case hex characters, or '' when unusable. */
export function normalizeMac(raw: unknown): string {
  const m = String(raw ?? '').toUpperCase().replace(/[^0-9A-F]/g, '')
  return m.length === 12 && !/^(0{12}|F{12})$/.test(m) ? m : ''
}

/** A comma list of MACs (as the pen-drive scripts send it), cleaned, de-duplicated and sorted. */
export function normalizeMacList(raw: unknown): string {
  return [...new Set(String(raw ?? '').split(/[,;\s]+/).map(normalizeMac).filter(Boolean))].sort().join(',')
}

/** The machine's own network cards' MACs: Wi-Fi card first (its MAC is on the card
 *  itself; an onboard Ethernet MAC sits in the BIOS chip and is copied along when a
 *  batch is flashed from one image), then Ethernet. No USB / Bluetooth / virtual. */
export function hardwareMacs(r: HardwareReport): string[] {
  const own = (r.net || []).filter((n) => (n.media === 'ethernet' || n.media === 'wifi') && !/usb|bluetooth|virtual/i.test(n.description || ''))
  own.sort((a, b) => (a.media === 'wifi' ? 0 : 1) - (b.media === 'wifi' ? 0 : 1))
  return [...new Set(own.map((n) => normalizeMac(n.mac)).filter(Boolean))]
}

/** "PC0NCL63-A1B2C3" -> true when the part after the BIOS serial is the tail of one of these MACs. */
export function isMacSuffixedSerial(saved: string | null | undefined, bios: string, macs: string[]): boolean {
  const s = cleanSerial(saved)
  if (!bios || !s.startsWith(bios + '-')) return false
  const tail = s.slice(bios.length + 1)
  return tail.length >= 4 && macs.some((m) => m.endsWith(tail))
}

// ---- Brand ----

const BRAND_RULES: [RegExp, string][] = [
  [/lenovo/i, 'Lenovo'],
  [/hewlett|^hp\b|^hp$/i, 'HP'],
  [/dell/i, 'Dell'],
  [/acer/i, 'Acer'],
  [/asus/i, 'Asus'],
  [/microsoft/i, 'Microsoft'],
  [/apple/i, 'Apple'],
  [/samsung/i, 'Samsung'],
  [/msi|micro-star/i, 'MSI'],
  [/toshiba|dynabook/i, 'Toshiba'],
  [/fujitsu/i, 'Fujitsu'],
  [/panasonic/i, 'Panasonic'],
  [/lg electronics/i, 'LG'],
  [/huawei/i, 'Huawei'],
  [/xiaomi|timi/i, 'Xiaomi'],
  [/infinix/i, 'Infinix'],
  [/avita/i, 'Avita'],
]

export function parseBrand(manufacturer: string | undefined): string {
  const m = clean(manufacturer)
  for (const [re, brand] of BRAND_RULES) if (re.test(m)) return brand
  // "Dell Inc." style suffixes on anything we don't know.
  return m.replace(/\b(inc|corp|corporation|co|ltd|limited|llc)\.?$/i, '').trim()
}

// ---- Model ----

export function parseModel(report: HardwareReport, brand: string): string {
  const sys = report.system || {}
  // A Mac's identifier ("MacBookAir10,1") -> "MacBook Air A2337", the way this
  // business names Mac SKUs. Unknown identifier -> the family name alone.
  if (report.platform === 'mac') {
    const known = macModel(report.mac?.model_identifier)
    return known ? `${known.family} ${known.a}` : clean(sys.model)
  }
  let model = clean(sys.model)
  // Lenovo's Model is a machine-type code (20S0S0XX00); the marketing name
  // ("ThinkPad T14 Gen 1") lives in Win32_ComputerSystemProduct.Version.
  if (brand === 'Lenovo') {
    const version = clean(sys.version) || clean(sys.family)
    if (version && !/^\d/.test(version) && !/^lenovo$/i.test(version)) model = version
  }
  // "HP EliteBook 840 G5 Notebook PC" -> "EliteBook 840 G5"
  model = model.replace(new RegExp(`^${brand}\\s+`, 'i'), '')
  model = model.replace(/^(hewlett[- ]packard|hp)\s+/i, '')
  model = model.replace(/\s+(notebook|laptop|desktop|mobile workstation|workstation|tower|mini)?\s*pc$/i, '')
  model = model.replace(/\s+(notebook|laptop)$/i, '')
  // Asus' "VivoBook_ASUSLaptop X512FA_X512FA"
  model = model.replace(/_ASUSLaptop/i, '').replace(/_/g, ' ')
  return model.replace(/\s+/g, ' ').trim()
}

// ---- CPU ----

export interface CpuReading {
  cpu: string          // "i5", "Ryzen 5", "Core Ultra 5", "Celeron", ...
  generation: string   // "8th", "12th", "" when it has no meaningful generation
  model: string        // full cleaned name, for notes
  launchYear: number | null
}

const ordinal = (n: number) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] || 'th'
  return `${n}${s}`
}

// Rough launch year per Intel Core generation -- used only to tell whether a
// screen panel is much newer than the machine (a replaced screen).
const INTEL_GEN_YEAR: Record<number, number> = {
  1: 2010, 2: 2011, 3: 2012, 4: 2013, 5: 2015, 6: 2015, 7: 2016, 8: 2017,
  9: 2018, 10: 2019, 11: 2020, 12: 2022, 13: 2023, 14: 2024,
}
const RYZEN_SERIES_YEAR: Record<number, number> = { 1: 2017, 2: 2018, 3: 2019, 4: 2020, 5: 2021, 6: 2022, 7: 2023, 8: 2024 }

export function intelGeneration(modelNumber: string): number | null {
  // modelNumber is the part after "i5-": "8350U", "10210U", "1135G7", "520M"
  const digits = (modelNumber.match(/^\d+/) || [''])[0]
  if (digits.length === 5) return Number(digits.slice(0, 2))
  if (digits.length === 4) {
    if (digits[0] === '1' && /[0-4]/.test(digits[1]) && /^\d{4}[A-Z]/i.test(modelNumber)) {
      // 1065G7 -> 10, 1135G7 -> 11, 1235U -> 12, 1345U -> 13
      return Number(digits.slice(0, 2))
    }
    return Number(digits[0])
  }
  if (digits.length === 3) return 1
  return null
}

export function parseCpu(name: string | undefined): CpuReading {
  const model = clean(name).replace(/\s+CPU\b/i, '').replace(/\s*@.*$/, '').trim()
  const none: CpuReading = { cpu: '', generation: '', model, launchYear: null }
  if (!model) return none

  // Apple Silicon: "Apple M1", "Apple M2 Pro" -- kept whole, as the SKUs spell it.
  const apple = model.match(/^Apple\s+(M\d+)(\s+(Pro|Max|Ultra))?\b/i)
  if (apple) {
    const year: Record<string, number> = { M1: 2020, M2: 2022, M3: 2023, M4: 2024, M5: 2025 }
    return { cpu: `Apple ${apple[1].toUpperCase()}${apple[3] ? ` ${apple[3][0].toUpperCase()}${apple[3].slice(1).toLowerCase()}` : ''}`, generation: 'No', model, launchYear: year[apple[1].toUpperCase()] ?? null }
  }

  const ultra = model.match(/Core\s+Ultra\s+([579])/i)
  if (ultra) return { cpu: `Core Ultra ${ultra[1]}`, generation: '', model, launchYear: 2023 }
  // 2023+ "Intel Core 5 120U" (no "i")
  const core = model.match(/\bCore\s+([357])\s+\d{3}[A-Z]/i)
  if (core) return { cpu: `Core ${core[1]}`, generation: '', model, launchYear: 2023 }

  // 1st gen: "Intel Core i5 CPU M 520"
  const first = model.match(/\bi([3579])\s+(?:CPU\s+)?[A-Z]\s*\d{3}\b/i)
  if (first) return { cpu: `i${first[1]}`, generation: '1st', model, launchYear: 2010 }

  let m = model.match(/\bi([3579])[- ](\d{3,5}[A-Z0-9]*)/i)
  if (m) {
    const gen = intelGeneration(m[2])
    return {
      cpu: `i${m[1]}`,
      generation: gen ? ordinal(gen) : '',
      model,
      launchYear: gen ? INTEL_GEN_YEAR[gen] ?? null : null,
    }
  }
  m = model.match(/Ryzen\s+([3579])(?:\s+PRO)?\s+(\d)(\d{3})/i)
  if (m) {
    const series = Number(m[2])
    return { cpu: `Ryzen ${m[1]}`, generation: `${series}000 series`, model, launchYear: RYZEN_SERIES_YEAR[series] ?? null }
  }
  m = model.match(/Ryzen\s+([3579])/i)
  if (m) return { cpu: `Ryzen ${m[1]}`, generation: '', model, launchYear: null }
  if (/Xeon/i.test(model)) return { cpu: 'Xeon', generation: '', model, launchYear: null }
  if (/Celeron/i.test(model)) return { cpu: 'Celeron', generation: '', model, launchYear: null }
  if (/Pentium/i.test(model)) return { cpu: 'Pentium', generation: '', model, launchYear: null }
  if (/Athlon/i.test(model)) return { cpu: 'Athlon', generation: '', model, launchYear: null }
  if (/Snapdragon/i.test(model)) return { cpu: 'Snapdragon', generation: '', model, launchYear: null }
  return none
}

// ---- RAM / storage ----

export function totalRamGb(report: HardwareReport): number | null {
  const sticks = report.memory || []
  const total = sticks.reduce((sum, s) => sum + (Number(s.gb) || 0), 0)
  return total > 0 ? Math.round(total) : null
}

const MARKET_SIZES_GB = [64, 120, 128, 240, 250, 256, 320, 480, 500, 512, 640, 750, 960, 1000, 2000, 4000]

export function marketedSize(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return ''
  const gb = bytes / 1e9
  let best = MARKET_SIZES_GB[0]
  for (const s of MARKET_SIZES_GB) if (Math.abs(s - gb) < Math.abs(best - gb)) best = s
  if (Math.abs(best - gb) / best > 0.12) return `${Math.round(gb)}GB`
  return best >= 1000 ? `${best / 1000}TB` : `${best}GB`
}

// Apple sells 128/256/512 GB and 1/2/4/8 TB, but its SSDs report 121, 251 and
// 500 GB, which the generic rounding above would call 120/250/500 GB.
const APPLE_SIZES_GB = [128, 256, 512, 1000, 2000, 4000, 8000]
export function appleMarketedSize(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return ''
  const gb = bytes / 1e9
  let best = APPLE_SIZES_GB[0]
  for (const s of APPLE_SIZES_GB) if (Math.abs(Math.log(s / gb)) < Math.abs(Math.log(best / gb))) best = s
  return best >= 1000 ? `${best / 1000}TB` : `${best}GB`
}

export function internalDisks(report: HardwareReport): HwDisk[] {
  return (report.disks || [])
    .filter((d) => !/usb|sd|mmc|virtual|file backed/i.test(d.bus_type || '') && (d.size_bytes || 0) > 16e9)
    .sort((a, b) => (b.size_bytes || 0) - (a.size_bytes || 0))
}

const isHdd = (d: HwDisk) => /hdd/i.test(d.media_type || '')

// ---- GPU ----

const INTEGRATED_GPU_RE = /^apple\b|intel|microsoft basic|radeon\(?\s*tm\)?\s+graphics$|radeon graphics|vega \d+ graphics|radeon\s+(r[2-7]|hd \d{4}) graphics|parsec|virtual|displaylink|citrix|remote/i

/** Dedicated graphics memory in whole GB, or null when the machine didn't say. */
export function gpuMemoryGb(g: { vram_bytes?: number | null; adapter_ram?: number | null }): number | null {
  const GB = 1024 ** 3
  if (g.vram_bytes && g.vram_bytes >= 0.75 * GB) return Math.round(g.vram_bytes / GB)
  // AdapterRAM is 32-bit and tops out just under 4 GB, so near that ceiling it
  // can't tell 4 GB from 6 or 8 GB: trust it only clearly below.
  if (!g.vram_bytes && g.adapter_ram && g.adapter_ram >= 0.75 * GB && g.adapter_ram < 3.5 * GB) return Math.round(g.adapter_ram / GB)
  return null
}

/** The dedicated GPU as the owner's dropdown spells it: "4GB NVIDIA T500". */
export function discreteGpu(report: HardwareReport): string {
  const gpu = (report.gpus || []).find((g) => clean(g.name) && !INTEGRATED_GPU_RE.test(clean(g.name)))
  if (!gpu) return ''
  const name = clean(gpu.name)
    .replace(/^NVIDIA\s+GeForce\s+/i, '')
    .replace(/\s+Laptop GPU$/i, '')
    .replace(/^AMD\s+/i, 'AMD ')
    .trim()
  const gb = gpuMemoryGb(gpu)
  return gb ? `${gb}GB ${name}` : name
}

// ---- Screen ----

const COMMON_SIZES = [10.1, 11.6, 12.0, 12.5, 13.0, 13.3, 13.5, 14.0, 15.0, 15.6, 16.0, 17.3]

export function internalMonitor(report: HardwareReport) {
  // A desktop's monitor is never its "built-in screen" (except an all-in-one).
  if (deviceKind(report) === 'desktop' && !isAllInOne(report)) return undefined
  const mons = report.monitors || []
  return mons.find((m) => m.internal) || (mons.length === 1 ? mons[0] : undefined)
}

export function screenInches(report: HardwareReport): number | null {
  const mon = internalMonitor(report)
  if (!mon?.width_cm || !mon?.height_cm) return null
  const diag = Math.sqrt(mon.width_cm ** 2 + mon.height_cm ** 2) / 2.54
  let best = COMMON_SIZES[0]
  for (const s of COMMON_SIZES) if (Math.abs(s - diag) < Math.abs(best - diag)) best = s
  return Math.abs(best - diag) <= 0.6 ? best : Math.round(diag * 10) / 10
}

export function resolution(report: HardwareReport): string {
  const g = (report.gpus || []).find((x) => x.h_res && x.v_res)
  return g ? `${g.h_res}x${g.v_res}` : ''
}

// ---- Device kind ----

const LAPTOP_CHASSIS = new Set([8, 9, 10, 11, 12, 14, 18, 21, 30, 31, 32])

// Desktop / tower / mini PC / all-in-one / stick PC (SMBIOS chassis types).
const DESKTOP_CHASSIS = new Set([3, 4, 5, 6, 7, 13, 15, 16, 23, 24, 34, 35, 36])
const ALL_IN_ONE_CHASSIS = 13

/**
 * Laptop or desktop. What the BIOS says about the machine decides (system type,
 * chassis type); a "battery" only counts when nothing else says, and only a real
 * one with capacity -- desktops report a UPS or a wireless keyboard/mouse
 * battery too (a ThinkCentre M720q was taken for a laptop, 2026-12-05).
 */
export function deviceKind(report: HardwareReport): DeviceKind {
  const sys = report.system?.pc_system_type
  const chassis = report.system?.chassis_types || []
  if (sys === 2 || sys === 8) return 'laptop'
  if (chassis.some((t) => LAPTOP_CHASSIS.has(t))) return 'laptop'
  if (chassis.some((t) => DESKTOP_CHASSIS.has(t)) || (sys != null && [1, 3, 4, 5, 6, 7].includes(sys))) return 'desktop'
  const realBattery = (report.battery?.units || []).some((u) => (u.design_mwh || 0) > 0) || (report.battery?.design_mwh || 0) > 0
  return realBattery ? 'laptop' : 'desktop'
}

/** An all-in-one desktop: built-in screen (and usually speakers, mic, camera). */
export function isAllInOne(report: HardwareReport): boolean {
  // Macs report no chassis type: an iMac is the all-in-one.
  if (/^iMac/i.test(report.mac?.model_identifier || '')) return true
  return (report.system?.chassis_types || []).includes(ALL_IN_ONE_CHASSIS)
}

// ---- OS ----

export function osName(report: HardwareReport): string {
  if (report.platform === 'mac') {
    const ver = clean(report.os?.version)
    const name = MACOS_NAMES[parseInt(ver, 10)]
    return ver ? `macOS ${name ? `${name} ` : ''}${ver}` : 'macOS'
  }
  return clean(report.os?.caption).replace(/^Microsoft\s+/i, '')
}

// ---- Battery ----

export function batteryHealth(report: HardwareReport): number | null {
  // Apple's own figure (System Settings -> Battery), what a customer will compare with.
  const apple = report.mac?.max_capacity_pct
  if (typeof apple === 'number' && apple > 0) return Math.min(100, Math.round(apple))
  // Two batteries (ThinkPad built-in + removable): the main one, Battery 1 --
  // owner 2026-12-19: it passes at 60%+, the second only adds backup on top.
  const units = batteryUnits(report)
  if (units.length > 1) return units[0].pct
  const b = report.battery
  if (!b?.design_mwh || !b.full_mwh || b.design_mwh <= 0) return null
  return Math.min(100, Math.round((b.full_mwh / b.design_mwh) * 100))
}

/** Each battery with its own health %, labelled for people ("Battery 1 (internal-or-external)"). */
export function batteryUnits(report: HardwareReport): { label: string; pct: number; cycles: number | null; full: number; design: number; manufacturer: string }[] {
  // Battery 1 first: it is the main one when there are two (see batteryHealth).
  const units = [...(report.battery?.units || [])].sort((a, b) => (a.index ?? 99) - (b.index ?? 99))
  return units
    .filter((u) => u.design_mwh && u.full_mwh && u.design_mwh > 0)
    .map((u, i) => ({
      label: `Battery ${u.index ?? i + 1}${u.id ? ` (${u.id})` : ''}`,
      pct: Math.min(100, Math.round(((u.full_mwh as number) / (u.design_mwh as number)) * 100)),
      cycles: u.cycles ?? null,
      full: u.full_mwh as number,
      design: u.design_mwh as number,
      manufacturer: u.manufacturer || '',
    }))
}

/**
 * The plain detected specs, keyed by the LAP/DES template field names. Only
 * non-empty values are included; evaluate.ts then keeps just the fields the
 * category's template actually has.
 */
export function detectSpecs(report: HardwareReport): Record<string, string | number | boolean> {
  const brand = parseBrand(report.system?.manufacturer)
  const cpu = parseCpu(report.cpu?.[0]?.name)
  const ram = totalRamGb(report)
  const disks = internalDisks(report)
  const kind = deviceKind(report)
  const out: Record<string, string | number | boolean> = {}

  if (brand) out.brand = brand
  const model = parseModel(report, brand)
  if (model) out.model = model
  if (cpu.cpu) out.cpu = cpu.cpu
  if (cpu.generation) out.generation = cpu.generation
  if (ram) out.ram = `${ram}GB`

  if (kind === 'desktop') {
    const ssd = disks.find((d) => !isHdd(d))
    const hdd = disks.find(isHdd)
    if (ssd) out.ssd = report.platform === 'mac' ? appleMarketedSize(ssd.size_bytes) : marketedSize(ssd.size_bytes)
    if (hdd) out.hdd = Math.round((hdd.size_bytes || 0) / 1e9)
  } else if (disks[0]) {
    const size = report.platform === 'mac' ? appleMarketedSize(disks[0].size_bytes) : marketedSize(disks[0].size_bytes)
    out.ssd = isHdd(disks[0]) ? `${size} HDD` : size
  }

  const gpu = discreteGpu(report)
  if (gpu) out.gpu = gpu

  if (kind === 'laptop') {
    const inches = screenInches(report)
    if (inches) out.screen_size = inches
    out.display_type = report.touch ? 'Touch' : 'Non-Touch'
    const res = resolution(report)
    if (res) out.resolution = res
    out.has_webcam = (report.cameras || []).length > 0
    out.has_fingerprint_reader = (report.biometric || []).length > 0
  }
  if (report.platform === 'mac') {
    const known = macModel(report.mac?.model_identifier)
    if (known) {
      out.model_year = String(known.year)
      if (known.inches && kind === 'laptop') out.screen_size = known.inches
      if (kind === 'laptop') out.has_fingerprint_reader = !!known.touchId
    }
    // Apple Silicon has no Intel-style generation; SKUs record it as "No".
    if (report.mac?.chip) out.generation = 'No'
  }
  const os = osName(report)
  if (os) out.os = os
  return out
}
