// Government registers on data.gov.in (free API key from data.gov.in; the
// site's public sample key works too but returns only 10 rows per call).
//   * RoC-wise Company Master Data  -- new companies (CIN, class, capital, address)
//   * List of MSME units under UDYAM -- new MSMEs (name, address, pincode, NIC)
// Neither has a phone number: these come in as "names to research" and need
// the website or Claude step before anyone can call them.

import { guardedFetch } from '@/lib/net-guard'
import type { CategoryRow, IngestRow, LocalityRow } from '../server'
import { categoryForNic, localityForPincode, pincodeIn, sizeFromPaidUp } from '../server'
import { createHash } from 'crypto'

export const MCA_RESOURCE = '4dbe5667-7b6b-41d7-82af-211562424d9a'
export const UDYAM_RESOURCE = '8b68ae56-84cf-4728-a0a6-1be11028dea7'
const SAMPLE_KEY = '579b464db66ec23bdd000001cdd3946e44ce4aad7209ff7b23ac571b'

export function dataGovKey(): { key: string; pageSize: number; sample: boolean } {
  const key = process.env.DATA_GOV_IN_API_KEY?.trim()
  return key ? { key, pageSize: 500, sample: false } : { key: SAMPLE_KEY, pageSize: 10, sample: true }
}

async function page(resource: string, filters: Record<string, string>, offset: number): Promise<{ total: number; records: Record<string, string>[] }> {
  const { key, pageSize } = dataGovKey()
  const qs = new URLSearchParams({ 'api-key': key, format: 'json', limit: String(pageSize), offset: String(offset) })
  for (const [k, v] of Object.entries(filters)) qs.set(`filters[${k}]`, v)
  const res = await guardedFetch(`https://api.data.gov.in/resource/${resource}?${qs}`, { timeoutMs: 45000, maxBytes: 6_000_000 })
  if (res.status !== 200) throw new Error(`data.gov.in answered HTTP ${res.status}.`)
  const d = JSON.parse(res.body)
  return { total: Number(d.total || 0), records: d.records || [] }
}

/** Every day from `from` to `to` (inclusive), as YYYY-MM-DD. Capped at 62 days per fetch. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = []
  const d = new Date(`${from}T00:00:00Z`)
  const end = new Date(`${to}T00:00:00Z`)
  while (d <= end && out.length < 62) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}

// ------------------------------------------------------------- MCA
const CLASSIFICATION_TO_CATEGORY: [RegExp, string][] = [
  [/manufactur/i, 'manufacturing'], [/real estate|construction/i, 'real_estate'], [/financ|insurance/i, 'finance'],
  [/transport|storage|communication/i, 'logistics'], [/trading|wholesale|retail/i, 'retail'], [/business services/i, 'consulting'],
  [/hotel|restaurant/i, 'hospitality'], [/education/i, 'coaching'], [/health/i, 'health'],
]

export async function fetchMcaDay(state: string, day: string, offset: number, categories: CategoryRow[], localities: LocalityRow[]): Promise<{ rows: IngestRow[]; total: number; got: number }> {
  const { total, records } = await page(MCA_RESOURCE, { CompanyStateCode: state, CompanyRegistrationdate_date: day }, offset)
  const rows: IngestRow[] = []
  for (const r of records) {
    if (r.CompanyStatus && !/^active$/i.test(r.CompanyStatus)) continue
    const address = r.Registered_Office_Address && r.Registered_Office_Address !== 'NA' ? r.Registered_Office_Address.replace(/-India$/, '') : null
    const pin = pincodeIn(address)
    const nicCat = r.nic_code && r.nic_code !== 'NA' ? categoryForNic(categories, r.nic_code) : null
    const textKey = CLASSIFICATION_TO_CATEGORY.find(([re]) => re.test(r.CompanyIndustrialClassification || ''))?.[1]
    const cat = nicCat || categories.find((c) => c.key === (textKey || 'office')) || null
    const paidUp = Number(r.PaidupCapital)
    rows.push({
      name: r.CompanyName,
      address,
      pincode: pin,
      city: null,
      locality_id: localityForPincode(localities, pin)?.id || null,
      category_id: cat?.id || null,
      party_type: 'business',
      place_key: `cin:${r.CIN}`,
      size_est: sizeFromPaidUp(paidUp),
      size_basis: Number.isFinite(paidUp) && paidUp > 0 ? `MCA paid-up capital ₹${paidUp.toLocaleString('en-IN')}` : null,
      paid_up_capital: Number.isFinite(paidUp) ? paidUp : null,
      registered_on: r.CompanyRegistrationdate_date || null,
      note: `New ${r.CompanyClass?.toLowerCase() || ''} company, registered ${r.CompanyRegistrationdate_date}${r.CompanyIndustrialClassification ? ` · ${r.CompanyIndustrialClassification}` : ''}`.replace(/\s+/g, ' '),
      url: `https://www.data.gov.in/resource/registrars-companies-roc-wise-company-master-data#${r.CIN}`,
      raw: { cin: r.CIN, roc: r.CompanyROCcode, class: r.CompanyClass, classification: r.CompanyIndustrialClassification },
    })
  }
  return { rows, total, got: records.length }
}

// ------------------------------------------------------------- Udyam
const BUSINESS_WORDS = /\b(pvt|private|ltd|limited|llp|enterprises?|traders?|trading|solutions?|services?|industries|technologies|tech|associates|agency|consultants?|infotech|systems|studio|clinic|hospital|school|academy|institute|centre|center|store|mart|foods?|m\/s)\b/i

/** Udyam dates are DD/MM/YYYY. */
export function udyamDate(day: string): string {
  const [y, m, d] = day.split('-')
  return `${d}/${m}/${y}`
}

export async function fetchUdyamDay(district: string, day: string, offset: number, categories: CategoryRow[], localities: LocalityRow[]): Promise<{ rows: IngestRow[]; total: number; got: number }> {
  const { total, records } = await page(UDYAM_RESOURCE, { District: district, RegistrationDate: udyamDate(day) }, offset)
  const rows: IngestRow[] = []
  for (const r of records) {
    const name = String(r.EnterpriseName || '').replace(/^M\/S\.?\s*/i, '').trim()
    if (!name) continue
    let acts: { NIC5DigitId?: string; Description?: string }[] = []
    try { acts = JSON.parse(r.Activities || '[]') } catch { acts = [] }
    const cat = categoryForNic(categories, acts[0]?.NIC5DigitId)
    const pin = String(r.Pincode || '').replace(/\.0$/, '') || pincodeIn(r.CommunicationAddress)
    const address = r.CommunicationAddress || null
    rows.push({
      name,
      address,
      pincode: pin || null,
      city: r.District ? r.District.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : null,
      locality_id: localityForPincode(localities, pin)?.id || null,
      category_id: cat?.id || null,
      // Udyam names are often the proprietor's own name; it is still a registered business.
      party_type: 'business',
      place_key: `udyam:${createHash('sha256').update(`${name}|${address}|${r.RegistrationDate}`).digest('hex').slice(0, 24)}`,
      registered_on: day,
      note: `MSME registered ${day}${acts[0]?.Description ? ` · ${acts[0].Description.slice(0, 90)}` : ''}${BUSINESS_WORDS.test(name) ? '' : ' · proprietor name'}`,
      url: `https://data.gov.in/resource/list-msme-registered-units-under-udyam`,
      raw: { district: r.District, nic: acts.map((a) => a.NIC5DigitId).filter(Boolean) },
    })
  }
  return { rows, total, got: records.length }
}
