// Server-side: one Auto Check session row -> everything the review screen shows.
// Detected specs matched to the owner's dropdown spellings, the existing SKU
// this unit belongs to (if any), whether the serial is already in the ERP, the
// QC verdicts, condition fields and a suggested grade.
//
// Never selects cost/vendor columns: employees use this screen.

import { supabaseAdmin } from '@/lib/supabase/service'
import { normalizeSpecifications } from '@/lib/sku-normalizer'
import { getCustomOptionsCategory } from '@/lib/sku-field-options'
import { normalizeForComparison, isLikelyDuplicateText } from '@/lib/text-normalize'
import { findDuplicateSerial } from '@/lib/duplicate-serial'
import { COSMETIC_AREAS, COSMETIC_LEVELS, TEMPLATE_SYNONYMS, CHECKS, RE_QC_STATUSES, type DeviceKind } from './checklist'
import { aNumber, macModel } from './mac-models'
import { platformOf, batteryHealth, batteryUnits, gpuMemoryGb, cleanSerial, deviceKind, detectSpecs, hardwareMacs, internalDisks, internalMonitor, isMacSuffixedSerial, isPlaceholderSerial, parseCpu } from './parse'
import { evaluateChecks, THRESHOLDS, type Verdict } from './rules'
import type { BackgroundResults, CosmeticLevel, HardwareReport, InteractiveResults, LiveSnapshot, SessionOptions } from './types'

export interface SessionRow {
  id: string
  code: string
  created_by: string
  created_at: string
  expires_at: string
  status: 'waiting' | 'running' | 'completed'
  options: SessionOptions | null
  hardware_report: HardwareReport | null
  reported_at: string | null
  background_results: BackgroundResults | null
  live: LiveSnapshot | null
  live_at: string | null
  interactive_results: InteractiveResults | null
  asset_id: string | null
  completed_at: string | null
}

export interface SpecMeta {
  detected: string
  is_new: boolean
  options_category: string | null
}

export interface SkuMatch {
  id: string
  full_sku_code: string
  description: string
  quantity_in_stock: number
  specifications: Record<string, any>
  /** The SKU's own model name, e.g. "Macbook A2337". */
  model: string
  /** 'same' = named exactly as Auto Check names it; 'resembling' = same machine + config, other wording. */
  naming: 'same' | 'resembling'
  /** Spec fields Auto Check knows that this SKU doesn't record. */
  missing_detail: string[]
  /** Website facts, so the engineer sees what an upgrade carries over. */
  is_published: boolean
  image_count: number
}

export interface Evaluation {
  device: DeviceKind
  type: 'Laptop' | 'Desktop'
  category: 'LAP' | 'DES'
  serial: string
  serial_placeholder: boolean
  specs: Record<string, any>
  spec_meta: Record<string, SpecMeta>
  sku_match: SkuMatch | null
  existing_unit: {
    id: string; status: string; asset_number: string | null; qcable: boolean
    /** The unit's serial as saved (e.g. PC0NCL63-AABBCC for a repeated BIOS serial). */
    serial_number: string | null
    /** The run was started from this unit's QC tab. */
    target: boolean
    /** The machine is a different unit already in the ERP -- wrong laptop, hard block. */
    serial_mismatch: string | null
    /** The machine's serial wins over a typed one (2026-12-06): the unit's serial
     *  should become `to`. Blank serial -> filled without asking; a different typed
     *  serial -> only when a person ticks (needs_tick). */
    serial_fix: { from: string | null; to: string; needs_tick: boolean; note: string | null } | null
    /** Unit's SKU specs that differ from what the machine reports (shown, never changed). */
    spec_diff: { field: string; unit: string; machine: string }[]
    /** Same BIOS serial: is it the same machine? By network-card MACs vs that unit's last
     *  Auto Check; null = can't tell (no MACs on record). */
    same_machine: boolean | null
  } | null
  /** The BIOS serial is already on another unit and this may be a different machine
   *  (a batch with one serial flashed into every BIOS). suggested = a free serial to save
   *  it under: BIOS serial + "-" + last 6 of a MAC; null when no MAC was read. */
  shared_serial: { bios: string; suggested: string | null; macs: string[] } | null
  /** No unit has this serial: units of this type entered without a serial and still
   *  with us, so the engineer can say "it's this one" instead of stocking in twice. */
  serial_less_units: { id: string; status: string; model: string; received_at: string | null; notes: string | null }[]
  verdicts: Verdict[]
  battery_health_percent: number | null
  /** 100 - wear of the worst internal drive; null when wear couldn't be read (no admin). */
  storage_health_percent: number | null
  estimated_backup_hours: number | null
  conditions: { screen_condition: string | null; keyboard_condition: string | null; body_condition: string | null }
  suggested_grade: string | null
  cosmetic_done: boolean
  hardware_lines: string[]
}



// ---------- grading ----------

const LEVEL_RANK: Record<CosmeticLevel, number> = { like_new: 0, light: 1, visible: 2, damaged: 3 }
const GRADES = ['A', 'B', 'C', 'D']

const conditionOf = (level: CosmeticLevel | undefined) =>
  level ? COSMETIC_LEVELS.find((l) => l.key === level)?.condition ?? null : null

function worst(levels: (CosmeticLevel | undefined)[]): CosmeticLevel | undefined {
  const present = levels.filter((l): l is CosmeticLevel => !!l)
  if (!present.length) return undefined
  return present.reduce((a, b) => (LEVEL_RANK[b] > LEVEL_RANK[a] ? b : a))
}

export function gradeAndConditions(device: DeviceKind, cosmetic: Record<string, CosmeticLevel> | undefined, batteryPct: number | null) {
  const c = cosmetic || {}
  const areas = COSMETIC_AREAS.filter((a) => !a.only || a.only === device)
  const done = areas.every((a) => !!c[a.key])
  const overall = worst(areas.map((a) => c[a.key]))
  let grade: string | null = null
  if (done && overall) {
    let idx = LEVEL_RANK[overall]
    // A weak battery (usable but under the "good" line) costs one grade step.
    if (device === 'laptop' && batteryPct != null && batteryPct < THRESHOLDS.batteryGood) idx = Math.min(idx + 1, GRADES.length - 1)
    grade = GRADES[idx]
  }
  const conditions = device === 'laptop'
    ? {
        screen_condition: conditionOf(c.screen_glass),
        keyboard_condition: conditionOf(worst([c.keys, c.palmrest])),
        body_condition: conditionOf(worst([c.lid, c.palmrest, c.bottom])),
      }
    : { screen_condition: null, keyboard_condition: null, body_condition: conditionOf(worst([c.case, c.front])) }
  return { grade, conditions, done }
}

// ---------- dropdown matching ----------

const cmp = (field: string, value: unknown): string => {
  if (value == null) return ''
  const s = String(value).trim()
  if (/^(no|none|na|n\/a|nil|integrated|-|0)$/i.test(s)) return ''
  if (field === 'screen_size') { const n = parseFloat(s); return Number.isFinite(n) ? String(n) : '' }
  if (field === 'generation') return (s.match(/\d+/) || [normalizeForComparison(s)])[0]
  return normalizeForComparison(s).replace(/\s+/g, '')
}

// "4GB NVIDIA T500" and "NVIDIA T500" are the same card: compare the model,
// and the memory only when both sides state it.
function gpuParts(v: unknown): { gb: string | null; name: string } {
  const s = String(v ?? '')
  const gb = s.match(/(\d+)\s*GB/i)?.[1] ?? null
  const name = normalizeForComparison(s.replace(/\d+\s*GB/ig, ' ').replace(/\b(nvidia|geforce|amd|graphics)\b/ig, ' ')).replace(/\s+/g, '')
  return { gb, name }
}
function sameGpu(a: unknown, b: unknown): boolean {
  const x = gpuParts(a), y = gpuParts(b)
  if (x.name && y.name && x.name !== y.name) return false
  if (x.gb && y.gb && x.gb !== y.gb) return false
  return true
}

// For picking the dropdown spelling: same card AND same memory (or neither states it).
function sameGpuExact(a: unknown, b: unknown): boolean {
  const x = gpuParts(a), y = gpuParts(b)
  return !!x.name && x.name === y.name && x.gb === y.gb
}

async function canonicalizeSpecs(category: string, detected: Record<string, any>, fieldNames: string[]) {
  const specs: Record<string, any> = {}
  const meta: Record<string, SpecMeta> = {}
  const wanted = fieldNames.filter((f) => detected[f] !== undefined && detected[f] !== '')
  const optionCats = Array.from(new Set(wanted.map((f) => getCustomOptionsCategory(category, f)).filter((c): c is string => !!c)))

  const byCat: Record<string, string[]> = {}
  if (optionCats.length) {
    const { data } = await supabaseAdmin
      .from('custom_options').select('category, value').in('category', optionCats).eq('is_active', true)
    for (const row of data || []) (byCat[row.category] ||= []).push(row.value)
  }

  for (const field of wanted) {
    const raw = detected[field]
    const optCat = getCustomOptionsCategory(category, field) || null
    if (typeof raw === 'boolean' || !optCat) {
      specs[field] = raw
      meta[field] = { detected: String(raw), is_new: false, options_category: null }
      continue
    }
    const target = cmp(field, raw)
    const hit = field === 'gpu'
      ? (byCat[optCat] || []).find((o) => sameGpuExact(o, raw))
      : (byCat[optCat] || []).find((o) => cmp(field, o) === target && target !== '')
    specs[field] = hit ?? (field === 'screen_size' ? `${raw} inch` : String(raw))
    meta[field] = { detected: String(raw), is_new: !hit, options_category: optCat }
  }
  return { specs, meta }
}

// ---------- SKU matching ----------

// resolveOrCreateSku only reuses a SKU when EVERY spec matches exactly, and
// Auto Check fills more fields (resolution, webcam, OS) than most existing SKUs
// were entered with -- so sending detected specs would mint a duplicate SKU for
// nearly every unit. Instead the review screen picks the existing SKU for the
// same brand + model whose price-relevant fields match, and sends its sku_id.
// The SKU this machine belongs to. Exact naming wins; otherwise a SKU whose
// model only *resembles* Auto Check's ("T14 Gen2" vs "ThinkPad T14 Gen 2",
// "Macbook A2337" vs "MacBook Air A2337") still counts when CPU, RAM and SSD
// are recorded on both and equal and no other variant field contradicts --
// so a fresh SKU is never minted next to an old one for the same config.
const CORE_FIELDS = ['cpu', 'ram', 'ssd']
// Unit-specific or cosmetic fields not worth upgrading a SKU for.
const NOT_DETAIL = new Set(['os', 'model', 'brand', 'item_name', 'model_year'])

async function findSkuMatch(category: string, specs: Record<string, any>, variantFields: string[], fieldNames: string[]): Promise<SkuMatch | null> {
  if (!specs.brand || !specs.model) return null
  const norm = await normalizeSpecifications(category, specs)
  const { data } = await supabaseAdmin
    .from('sku_master')
    .select('id, full_sku_code, sku_description, quantity_in_stock, specifications, brand, model_name, status, is_published')
    .eq('category', category)
    .neq('status', 'archived')
    .ilike('brand', String(specs.brand))
    .limit(500)
  const model = normalizeForComparison(String(specs.model))
  const compact = (x: string) => normalizeForComparison(x).replace(/\s+/g, '')
  const fields = Array.from(new Set([...variantFields, 'generation']))
  // Apple SKUs here are named inconsistently ("Macbook A2337", "MacBook Air
  // A2337", "Macbook Pro 2485"); the A-number is the reliable part.
  const wantA = /^apple$/i.test(String(specs.brand)) ? aNumber(String(specs.model)) : null

  let best: { row: any; score: number; naming: 'same' | 'resembling' } | null = null
  for (const row of data || []) {
    const rowModelRaw = String(row.specifications?.model || row.model_name || '')
    const same = normalizeForComparison(rowModelRaw) === model
    let resembling = false
    if (!same) {
      if (wantA) resembling = aNumber(rowModelRaw) === wantA
      else resembling = compact(rowModelRaw) === compact(String(specs.model)) || isLikelyDuplicateText(rowModelRaw, String(specs.model))
      if (!resembling) continue
      // A looser name needs the core config recorded on both sides, and equal.
      if (CORE_FIELDS.some((f) => !cmp(f, norm[f]) || !cmp(f, row.specifications?.[f]))) continue
    }
    let score = same ? 100 : 0
    let ok = true
    for (const f of fields) {
      const a = cmp(f, norm[f])
      const b = cmp(f, row.specifications?.[f])
      if (f === 'gpu' && a && b) { if (!sameGpu(norm[f], row.specifications?.[f])) { ok = false; break } score++ }
      else if (a && b) { if (a !== b) { ok = false; break } score++ }
      else if (f === 'gpu' && (a || b)) { ok = false; break } // integrated vs discrete
    }
    if (!ok) continue
    if (!best || score > best.score || (score === best.score && (row.quantity_in_stock || 0) > (best.row.quantity_in_stock || 0))) {
      best = { row, score, naming: same ? 'same' : 'resembling' }
    }
  }
  if (!best) return null
  const r = best.row
  const empty = (x: unknown) => x === undefined || x === null || x === ''
  const missing = fieldNames.filter((f) => !NOT_DETAIL.has(f) && !empty(specs[f]) && empty(r.specifications?.[f]))
  const { count: images } = await supabaseAdmin.from('product_images').select('id', { count: 'exact', head: true }).eq('sku_id', r.id)
  return {
    id: r.id,
    full_sku_code: r.full_sku_code,
    description: r.sku_description || `${r.brand} ${r.model_name}`,
    quantity_in_stock: r.quantity_in_stock ?? 0,
    specifications: r.specifications || {},
    model: String(r.specifications?.model || r.model_name || ''),
    naming: best.naming,
    missing_detail: missing,
    is_published: !!r.is_published,
    image_count: images ?? 0,
  }
}

/** Would adopting Auto Check's naming / detail change anything for this SKU? */
export const canUpgradeSku = (m: SkuMatch | null) => !!m && (m.naming === 'resembling' || m.missing_detail.length > 0)

// ---------- hardware summary lines (for the review screen) ----------

function hardwareLines(r: HardwareReport): string[] {
  const lines: string[] = []
  if (r.platform === 'mac') {
    const id = r.mac?.model_identifier
    const known = macModel(id)
    lines.push(`Mac: ${id || '?'}${known ? ` = ${known.family} ${known.a} (${known.year})` : ' — not in the model table, type the A-number from the bottom case'}${r.mac?.model_number ? ` · order no. ${r.mac.model_number}` : ''}`)
  }
  const cpu = parseCpu(r.cpu?.[0]?.name)
  if (cpu.model) lines.push(`CPU: ${cpu.model}${r.cpu?.[0]?.cores ? ` (${r.cpu[0].cores} cores / ${r.cpu[0].threads} threads)` : ''}`)
  if (r.memory?.length) {
    lines.push(`RAM: ${r.memory.map((m) => `${m.gb}GB ${m.manufacturer || ''} ${m.configured_speed || m.speed || ''}MHz`.replace(/\s+/g, ' ')).join(' + ')}${r.memory_slots ? ` · ${r.memory.length} of ${r.memory_slots} slots used` : ''}`)
  }
  for (const d of internalDisks(r)) lines.push(`Disk: ${d.name} · ${d.media_type} ${d.bus_type} · ${Math.round((d.size_bytes || 0) / 1e9)} GB`)
  for (const g of r.gpus || []) {
    const gb = gpuMemoryGb(g)
    lines.push(`Graphics: ${g.name}${gb ? ` · ${gb} GB dedicated memory` : ''}`)
  }
  const mon = internalMonitor(r)
  if (mon) lines.push(`Screen panel: ${[mon.maker_code, mon.product_code, mon.name].filter(Boolean).join(' ')}${mon.year ? ` · made ${mon.year}` : ''}`)
  if (r.battery?.present) {
    const pct = batteryHealth(r)
    const units = batteryUnits(r)
    if (units.length > 1) {
      for (const u of units) lines.push(`${u.label}: ${u.manufacturer ? `${u.manufacturer} · ` : ''}${u.full} of ${u.design} mWh (${u.pct}%) · ${u.cycles ?? '?'} cycles`)
    } else {
      lines.push(`Battery: ${[r.battery.manufacturer, r.battery.name].filter(Boolean).join(' ')} · ${r.battery.full_mwh ?? '?'} of ${r.battery.design_mwh ?? '?'} mWh${pct != null ? ` (${pct}%)` : ''} · ${r.battery.cycles ?? '?'} cycles`)
    }
  }
  if (r.platform === 'mac') lines.push(`macOS ${r.os?.version || '?'}${r.mac?.battery_condition ? ` · battery condition: ${r.mac.battery_condition}` : ''}`)
  else if (r.os?.caption) lines.push(`Windows: ${r.os.caption} ${r.os.display_version || ''} (build ${r.os.build || '?'})`)
  const w11 = [r.tpm?.present ? `TPM ${r.tpm.version || ''}`.trim() : r.tpm ? 'no TPM' : null, r.secure_boot == null ? null : r.secure_boot ? 'Secure Boot on' : 'Secure Boot off']
    .filter(Boolean).join(' · ')
  if (w11) lines.push(`Security chip: ${w11}`)
  if (r.bios) lines.push(`BIOS: ${r.bios.vendor || ''} ${r.bios.version || ''} · serial ${r.bios.serial || '(blank)'}`)
  if (r.is_admin === false) {
    lines.push(r.platform === 'mac'
      ? "⚠ The Mac's password was not given — firmware password, pre-assigned Remote Management, Apple Silicon heat and the disk-cache flush could not be checked."
      : '⚠ Script ran WITHOUT admin rights — disk wear, BitLocker and TPM could not be read.')
  }
  return lines
}

function storageHealth(r: HardwareReport): number | null {
  const wears = internalDisks(r).map((d) => d.wear).filter((w): w is number => typeof w === 'number')
  return wears.length ? Math.max(0, Math.min(100, Math.round(100 - Math.max(...wears)))) : null
}

function sameSerial(a: string, b: string): boolean {
  const n = (x: string) => x.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return n(a) === n(b)
}

type FoundUnit = { id: string; status: string; asset_number: string | null; serial_number: string | null; same_machine: boolean | null }

// Which ERP unit this machine is, by serial. When the BIOS serial repeats across
// machines, the network cards' MACs decide (see hardwareMacs in parse.ts).
// One shared MAC is not proof: a batch cloned from one BIOS image also shares
// the onboard Ethernet's MAC (it lives in the BIOS chip), so only the same SET
// of cards as that unit's last Auto Check counts as the same machine.
async function lastRunMacs(assetId: string, rowId: string): Promise<string[]> {
  const { data: prev } = await supabaseAdmin.from('qc_agent_sessions').select('hardware_report')
    .eq('asset_id', assetId).neq('id', rowId).not('hardware_report', 'is', null)
    .order('created_at', { ascending: false }).limit(1).maybeSingle()
  return prev?.hardware_report ? hardwareMacs(prev.hardware_report as HardwareReport) : []
}
/** All the same cards: true. None in common: false. Some, or nothing on record: null (ask). */
function sameCards(theirs: string[], ours: string[]): boolean | null {
  if (!theirs.length || !ours.length) return null
  const common = theirs.filter((m) => ours.includes(m)).length
  return common === 0 ? false : common === theirs.length && common === ours.length ? true : null
}

async function findThisUnit(r: HardwareReport, rowId: string): Promise<{ existing: FoundUnit | null; shared: Evaluation['shared_serial'] }> {
  const bios = cleanSerial(r.bios?.serial)
  if (!bios || isPlaceholderSerial(bios)) return { existing: null, shared: null }
  const macs = hardwareMacs(r)
  // Saved earlier as "<BIOS serial>-<MAC tail>": this machine only if its cards match.
  let suffixed: FoundUnit[] = []
  if (macs.length && /^[A-Z0-9-]+$/.test(bios)) {
    const { data } = await supabaseAdmin.from('asset_ledger').select('id, asset_number, status, serial_number, is_deleted').ilike('serial_number', `${bios}-%`)
    const hits = (data || []).filter((u) => !u.is_deleted && isMacSuffixedSerial(u.serial_number, bios, macs))
    suffixed = await Promise.all(hits.map(async (u) => ({
      id: u.id, status: u.status, asset_number: u.asset_number, serial_number: u.serial_number, same_machine: sameCards(await lastRunMacs(u.id, rowId), macs),
    })))
    const sure = suffixed.filter((u) => u.same_machine === true)
    if (sure.length === 1) return { existing: sure[0], shared: null }
  }
  const exact = await findDuplicateSerial(bios)
  // Closest unit to show: a "maybe" suffixed one, else the plain BIOS-serial one.
  let existing: FoundUnit | null = suffixed.find((u) => u.same_machine === null) || null
  if (!existing && exact) existing = { id: exact.id, status: exact.status, asset_number: exact.asset_number, serial_number: exact.serial_number, same_machine: sameCards(await lastRunMacs(exact.id, rowId), macs) }
  if (!existing && suffixed.length) existing = suffixed[0]
  if (!existing) return { existing: null, shared: null }
  // Serial for a different machine: BIOS serial + last 6 of a MAC not taken yet.
  let suggested: string | null = null
  for (const m of macs) {
    const candidate = `${bios}-${m.slice(-6)}`
    if (!(await findDuplicateSerial(candidate))) { suggested = candidate; break }
  }
  return { existing, shared: { bios, suggested, macs } }
}

// "Auto Test" from a unit's page must be run on THAT unit. The machine's own
// serial wins over a typed one (owner, 2026-12-06): a blank serial is filled in,
// a different one is corrected only when a person ticks it (it can also mean the
// wrong laptop). The one hard block: the machine is provably ANOTHER unit.
function targetSerial(
  target: { id: string; serial_number: string | null },
  found: { existing: FoundUnit | null; shared: Evaluation['shared_serial'] },
  serial: string,
  macs: string[],
): { mismatch: string | null; fix: NonNullable<Evaluation['existing_unit']>['serial_fix'] } {
  if (!serial || isPlaceholderSerial(serial)) return { mismatch: null, fix: null }
  const from = target.serial_number || null
  const existing = found.existing
  if (existing && existing.id !== target.id) {
    const label = existing.asset_number || existing.serial_number || 'another unit'
    // Cards prove a different machine, or this BIOS serial is already known to repeat
    // (that unit was saved as "<BIOS>-<MAC tail>"): offer its own serial by a tick.
    // Otherwise (same cards, or can't tell on a normal serial) it IS that unit.
    const bios = found.shared?.bios || ''
    const knownShared = !!bios && !!existing.serial_number && existing.serial_number.toUpperCase().startsWith(`${bios.toUpperCase()}-`)
    const provablyOther = existing.same_machine === false || (existing.same_machine === null && knownShared)
    if (!provablyOther || !found.shared?.suggested) {
      return { mismatch: `This machine (serial ${serial}) is a different unit in the ERP (${label}).`, fix: null }
    }
    // A batch with one BIOS serial: save this machine under its own serial, by a tick.
    return { mismatch: null, fix: { from, to: found.shared.suggested, needs_tick: true, note: `BIOS serial ${found.shared.bios} is also on ${label}; this machine gets its own serial.` } }
  }
  if (from && (sameSerial(from, serial) || isMacSuffixedSerial(from, serial, macs))) return { mismatch: null, fix: null }
  return { mismatch: null, fix: { from, to: serial, needs_tick: !!from, note: null } }
}

// Price-relevant specs the unit's SKU records vs what the machine reports.
const DIFF_FIELDS = ['model', 'cpu', 'generation', 'ram', 'ssd', 'hdd', 'storage']
function specDiff(unitSpecs: Record<string, any> | null, machine: Record<string, any>): { field: string; unit: string; machine: string }[] {
  if (!unitSpecs) return []
  const out: { field: string; unit: string; machine: string }[] = []
  for (const f of DIFF_FIELDS) {
    const a = unitSpecs[f], b = machine[f]
    if (a == null || b == null || a === '' || b === '') continue
    if (normalizeForComparison(String(a)) !== normalizeForComparison(String(b))) out.push({ field: f, unit: String(a), machine: String(b) })
  }
  return out
}

async function serialLessUnits(category: string, model: string | undefined): Promise<Evaluation['serial_less_units']> {
  const { data } = await supabaseAdmin.from('asset_ledger')
    .select('id, status, received_at, notes, sku_master!purchase_order_asset_mapping_sku_id_fkey!inner(category, brand, model_name)')
    .is('serial_number', null).eq('is_deleted', false).in('status', RE_QC_STATUSES)
    .eq('sku_master.category', category)
    .order('received_at', { ascending: false }).limit(20)
  const rows = (data || []).map((u: any) => {
    const sku = Array.isArray(u.sku_master) ? u.sku_master[0] : u.sku_master
    return { id: u.id, status: u.status, model: [sku?.brand, sku?.model_name].filter(Boolean).join(' '), received_at: u.received_at, notes: u.notes }
  })
  // Same model first, then newest.
  const m = model ? normalizeForComparison(model) : ''
  return m ? [...rows.filter((u) => normalizeForComparison(u.model).includes(m)), ...rows.filter((u) => !normalizeForComparison(u.model).includes(m))] : rows
}

// ---------- entry point ----------

export async function evaluateSession(row: SessionRow): Promise<Evaluation | null> {
  const r = row.hardware_report
  if (!r) return null
  const device = deviceKind(r)
  const category = device === 'laptop' ? 'LAP' : 'DES'

  const { data: template } = await supabaseAdmin
    .from('sku_category_templates').select('field_schema, qc_checklist').eq('category', category).maybeSingle()
  let schema: any = template?.field_schema
  if (typeof schema === 'string') { try { schema = JSON.parse(schema) } catch { schema = null } }
  const fieldNames: string[] = (schema?.fields || []).map((f: any) => f.name)
  const variantFields: string[] = schema?.variant_fields || []

  const [{ specs, meta }, found] = await Promise.all([
    canonicalizeSpecs(category, detectSpecs(r), fieldNames),
    findThisUnit(r, row.id),
  ])
  const existing = found.existing
  const targetId = row.options?.asset_id
  const { data: target } = targetId
    ? await supabaseAdmin.from('asset_ledger').select('id, status, asset_number, serial_number, sku_id, current_sku_id').eq('id', targetId).maybeSingle()
    : { data: null }
  const { data: targetSku } = target
    ? await supabaseAdmin.from('sku_master').select('specifications').eq('id', target.current_sku_id || target.sku_id).maybeSingle()
    : { data: null }
  const skuMatch = await findSkuMatch(category, specs, variantFields, fieldNames).catch(() => null)

  const interactive = row.interactive_results || {}
  const verdicts = evaluateChecks({
    report: r,
    background: row.background_results,
    interactive,
    // A laptop that stopped reporting is not "still installing updates".
    live: row.live && row.live.updates_installing && (!row.live_at || Date.now() - Date.parse(row.live_at) > 120_000)
      ? { ...row.live, updates_installing: false }
      : row.live,
    options: row.options || {},
    device,
    platform: platformOf(r),
  })

  // The owner's own per-category QC items that this list doesn't already cover.
  const ours = new Set(CHECKS.map((c) => normalizeForComparison(c.label)))
  const templateItems: string[] = Array.isArray(template?.qc_checklist) ? template!.qc_checklist : []
  for (const item of templateItems) {
    const n = normalizeForComparison(item)
    if (TEMPLATE_SYNONYMS[n] || ours.has(n)) continue
    const key = `tpl:${n}`
    const a = interactive.answers?.[key]
    verdicts.push({
      key, label: item, area: 'Your extra checks', kind: 'guided',
      state: a ? a.result : 'missing', note: a?.note || 'From your QC list for this category — check by hand.',
    })
  }

  const pct = batteryHealth(r)
  // Two batteries whose main one passes (60%+): the grade isn't lowered either.
  const gradePct = batteryUnits(r).length > 1 && pct != null && pct >= THRESHOLDS.batteryFail ? null : pct
  const { grade, conditions, done } = gradeAndConditions(device, interactive.cosmetic, gradePct)
  const serial = cleanSerial(r.bios?.serial)
  const tSerial = target ? targetSerial(target, found, serial, hardwareMacs(r)) : null

  return {
    device,
    type: device === 'laptop' ? 'Laptop' : 'Desktop',
    category,
    serial: isPlaceholderSerial(serial) ? '' : serial,
    serial_placeholder: isPlaceholderSerial(serial),
    specs,
    spec_meta: meta,
    sku_match: skuMatch,
    existing_unit: target
      ? {
          id: target.id, status: target.status, asset_number: target.asset_number, serial_number: target.serial_number,
          qcable: RE_QC_STATUSES.includes(target.status), target: true,
          serial_mismatch: tSerial!.mismatch,
          serial_fix: tSerial!.fix,
          spec_diff: specDiff(targetSku?.specifications as Record<string, any> | null, specs),
          same_machine: true,
        }
      : existing
        ? { id: existing.id, status: existing.status, asset_number: existing.asset_number, serial_number: existing.serial_number, qcable: RE_QC_STATUSES.includes(existing.status), target: false, serial_mismatch: null, serial_fix: null, spec_diff: [], same_machine: existing.same_machine }
        : null,
    shared_serial: target ? null : found.shared,
    serial_less_units: !target && !existing ? await serialLessUnits(category, specs.model) : [],
    verdicts,
    battery_health_percent: pct,
    storage_health_percent: storageHealth(r),
    estimated_backup_hours: row.background_results?.backup?.hours ?? null,
    conditions,
    suggested_grade: grade,
    cosmetic_done: done,
    hardware_lines: hardwareLines(r),
  }
}
