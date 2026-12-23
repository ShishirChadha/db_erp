// Company discovery through Claude web search (costs Claude API money per
// click, capped daily). We read only what search engines show publicly and
// never log in to LinkedIn or any other platform. Each company found becomes
// a bank contact with its evidence link; the phone/email then comes from the
// company's OWN website (sources/website.ts), not from the platform.

import { z } from 'zod'
import { runClaudeWebSearch } from '../claude'
import type { CategoryRow, IngestRow, LocalityRow } from '../server'
import { domainOf, normaliseWebsite, slug } from '../server'

export type DiscoveryKind = 'hiring' | 'startups' | 'associations' | 'exhibitors' | 'linkedin'

const Company = z.object({
  company: z.string().min(2).max(200),
  website: z.string().max(300).nullish(),
  phone: z.string().max(40).nullish(),
  email: z.string().max(200).nullish(),
  locality: z.string().max(120).nullish(),
  detail: z.string().max(240).nullish(),
  evidence_url: z.string().url(),
})
type CompanyHit = z.infer<typeof Company>

const DOMAINS: Partial<Record<DiscoveryKind, string[]>> = {
  hiring: ['linkedin.com', 'naukri.com', 'indeed.com', 'foundit.in', 'apna.co', 'internshala.com', 'glassdoor.co.in', 'workindia.in'],
  startups: ['startupindia.gov.in', 'inc42.com', 'yourstory.com', 'entrackr.com', 'linkedin.com', 'economictimes.indiatimes.com'],
  linkedin: ['linkedin.com'],
}

const SYSTEM = `You find business prospects for DigitalBluez, a Noida company that sells and rents certified refurbished business laptops (Dell Latitude, Lenovo ThinkPad, HP EliteBook) with warranty and GST invoices.
Use web search. Report only companies you actually saw in search results or fetched pages, each with the exact URL where you saw it (evidence_url).
Never invent websites, phone numbers or emails: only report a phone or email if it appeared on the page you cite and belongs to the business itself (an office/reception line or a generic company email), never a named individual's personal number.
Skip Justdial, IndiaMART, Sulekha and TradeIndia. Skip large multinationals and government departments, which buy through tenders.
Finish with a JSON array inside <json></json> tags, nothing after it. Each item: {"company","website","phone","email","locality","detail","evidence_url"}. detail = one short line on why they may need laptops (e.g. "hiring 8 sales executives", "new office opened Nov 2026"). Use null for unknown fields.`

function promptFor(kind: DiscoveryKind, place: string, categories: CategoryRow[], keyword: string | null): string {
  const what = keyword || categories.map((c) => c.name).join(', ') || 'small and mid-size businesses'
  switch (kind) {
    case 'hiring':
      return `Find up to 15 companies located in or near ${place} that posted job openings in the last 30 days for office roles (sales, support, developers, accounts, BPO, interns). Industry focus: ${what}. Prefer companies hiring several people. Look on LinkedIn Jobs, Naukri, Indeed, Foundit, Apna, Internshala.`
    case 'startups':
      return `Find up to 15 startups or young companies (founded or funded since 2024) based in ${place}. Sector focus: ${what}. Use the Startup India directory, Inc42, YourStory, Entrackr and LinkedIn company pages.`
    case 'associations':
      return `Find up to 15 member companies of business or industry associations in ${place} (for example the Noida Entrepreneurs Association, NASSCOM members, PHDCCI, local traders' associations). Sector focus: ${what}. Use the associations' own public member lists or directories.`
    case 'exhibitors':
      return `Find up to 15 exhibitor companies from recent or upcoming trade fairs and expos in Delhi NCR (India Expo Mart Greater Noida, Bharat Mandapam / Pragati Maidan, Yashobhoomi) related to: ${what}. Prefer companies with an office in ${place}. Use the expos' public exhibitor lists.`
    case 'linkedin':
      return `Find up to 15 company pages on LinkedIn for companies with an office in ${place}, in: ${what}. Prefer companies with 10-500 employees.`
  }
}

export async function discoverCompanies(opts: {
  kind: DiscoveryKind
  model: string
  locality: LocalityRow | null
  categories: CategoryRow[]
  keyword: string | null
}): Promise<{ rows: IngestRow[]; costInr: number; dropped: number }> {
  const place = opts.locality ? [opts.locality.name, opts.locality.city].filter(Boolean).join(', ') : 'Delhi NCR (Noida, Delhi, Gurugram, Ghaziabad)'
  const run = await runClaudeWebSearch<CompanyHit>({
    model: opts.model,
    system: SYSTEM,
    prompt: promptFor(opts.kind, place, opts.categories, opts.keyword),
    schema: Company,
    allowedDomains: DOMAINS[opts.kind],
    maxUses: 5,
    city: opts.locality?.city || 'Noida',
    useFetch: opts.kind === 'associations' || opts.kind === 'exhibitors',
  })
  const onlyCategory = opts.categories.length === 1 ? opts.categories[0] : null
  const rows: IngestRow[] = run.items.map((c) => {
    const website = normaliseWebsite(c.website)
    const dom = domainOf(website)
    // A website that is really a platform page (linkedin.com/company/...) is not the company's own site.
    const ownSite = dom && !/linkedin\.com|naukri\.com|indeed\.com|facebook\.com|instagram\.com|startupindia\.gov\.in/.test(dom) ? website : null
    return {
      name: c.company.trim(),
      website: ownSite,
      phone: c.phone || null,
      email: c.email || null,
      city: opts.locality?.city || null,
      locality_id: opts.locality?.id || null,
      category_id: onlyCategory?.id || null,
      party_type: 'business',
      place_key: ownSite ? `web:${domainOf(ownSite)}` : `name:${slug(c.company)}|${slug(opts.locality?.city || 'ncr')}`,
      note: [c.detail, c.locality].filter(Boolean).join(' · ').slice(0, 280) || null,
      url: c.evidence_url,
      raw: { kind: opts.kind },
    }
  })
  return { rows, costInr: run.costInr, dropped: run.dropped }
}

// ------------------------------------------------------------- phone for companies with none
const Found = z.object({
  index: z.number().int().min(1).max(10),
  website: z.string().max(300).nullish(),
  phone: z.string().max(40).nullish(),
  email: z.string().max(200).nullish(),
  evidence_url: z.string().url(),
})
type FoundHit = z.infer<typeof Found>

const CONTACT_SYSTEM = `You look up the public contact details Indian businesses publish about themselves, for DigitalBluez (a Noida seller of refurbished business laptops).
Use web search. For each company, find its official website and the business's own phone (office/reception line) or generic company email, as shown on its own website or official listing.
Never invent anything. Never report a named individual's personal number. Skip Justdial, IndiaMART, Sulekha and TradeIndia. Leave a company out if you are not sure it is the same business (same name and city).
Finish with a JSON array inside <json></json> tags, nothing after it. Each item: {"index","website","phone","email","evidence_url"} where index is the company's number in the list and evidence_url is the exact page where you saw the details. Use null for unknown fields.`

export async function findCompanyContacts(model: string, companies: { id: string; name: string; address: string | null; city: string | null; place_key: string | null }[]): Promise<{ rows: IngestRow[]; costInr: number }> {
  const list = companies.map((c, i) => `${i + 1}. ${c.name}${c.address ? ` — ${c.address}` : c.city ? ` — ${c.city}` : ''}`).join('\n')
  const run = await runClaudeWebSearch<FoundHit>({
    model,
    system: CONTACT_SYSTEM,
    prompt: `Find the official website and the business's own public phone number or email for each of these Indian companies. Match carefully on name and city.\n${list}`,
    schema: Found,
    maxUses: Math.min(6, companies.length + 1),
    useFetch: false,
  })
  const rows: IngestRow[] = []
  for (const f of run.items) {
    const c = companies[f.index - 1]
    if (!c || !c.place_key) continue
    rows.push({ name: c.name, place_key: c.place_key, website: normaliseWebsite(f.website), phone: f.phone || null, email: f.email || null, url: f.evidence_url })
  }
  return { rows, costInr: run.costInr }
}
