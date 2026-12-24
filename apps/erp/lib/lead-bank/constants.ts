// Lead Bank names and labels shared by pages and API routes. No server
// imports here -- 'use client' pages import this file.

export const TOUCH_CHANNELS = ['call', 'whatsapp', 'email', 'visit', 'other'] as const
export type TouchChannel = (typeof TOUCH_CHANNELS)[number]

export const TOUCH_OUTCOMES = [
  'no_answer', 'switched_off', 'busy_call_back', 'interested', 'not_interested',
  'already_bought', 'converted', 'wrong_number', 'do_not_contact', 'sent',
] as const
export type TouchOutcome = (typeof TOUCH_OUTCOMES)[number]

/** One-tap outcome buttons, in the order a caller needs them. */
export const OUTCOME_BUTTONS: { outcome: TouchOutcome; label: string; tone: 'neutral' | 'good' | 'bad' | 'warn' }[] = [
  { outcome: 'no_answer', label: 'No answer', tone: 'neutral' },
  { outcome: 'switched_off', label: 'Switched off', tone: 'neutral' },
  { outcome: 'busy_call_back', label: 'Call back later', tone: 'warn' },
  { outcome: 'interested', label: 'Interested', tone: 'good' },
  { outcome: 'converted', label: 'Bought', tone: 'good' },
  { outcome: 'not_interested', label: 'Not interested', tone: 'bad' },
  { outcome: 'already_bought', label: 'Already bought elsewhere', tone: 'bad' },
  { outcome: 'wrong_number', label: 'Wrong number', tone: 'bad' },
  { outcome: 'do_not_contact', label: 'Do not contact', tone: 'bad' },
]

export const OUTCOME_LABELS: Record<TouchOutcome, string> = {
  no_answer: 'No answer', switched_off: 'Switched off', busy_call_back: 'Call back later', interested: 'Interested',
  not_interested: 'Not interested', already_bought: 'Already bought elsewhere', converted: 'Bought',
  wrong_number: 'Wrong number', do_not_contact: 'Do not contact', sent: 'Message sent',
}

export const CHANNEL_LABELS: Record<TouchChannel, string> = {
  call: 'Call', whatsapp: 'WhatsApp', email: 'Email', visit: 'Visit', other: 'Other',
}

/** Where a contact came from (lead_contacts.source). */
export const SOURCE_LABELS: Record<string, string> = {
  osm: 'OpenStreetMap',
  gmaps: 'Google Maps (Apify)',
  mca: 'New company (MCA)',
  udyam: 'MSME (Udyam)',
  customer: 'Past customer',
  hiring: 'Hiring company',
  startups: 'Startup directory',
  associations: 'Association member',
  exhibitors: 'Expo exhibitor',
  linkedin: 'LinkedIn company page',
  website: 'Business website',
  signal: 'Intent signal',
  manual: 'Added by hand',
  import: 'CSV import',
  upload: 'Lead Set upload',
  scrape: 'Lead Set (scrape)',
  customers_snapshot: 'Lead Set (customers)',
}

/** The Fetch panel's sources. `claude` = costs Claude API money per click. */
export const FETCH_SOURCES = [
  { key: 'osm', label: 'OpenStreetMap businesses', claude: false, needs: 'localities' },
  { key: 'gmaps', label: 'Google Maps (Apify free credit)', claude: false, needs: 'localities' },
  { key: 'mca', label: 'New companies (MCA register)', claude: false, needs: 'dates' },
  { key: 'udyam', label: 'MSMEs (Udyam register)', claude: false, needs: 'dates' },
  { key: 'customer', label: 'Customer win-back', claude: false, needs: 'months' },
  { key: 'website', label: 'Read business websites (find phone/email)', claude: false, needs: 'none' },
  { key: 'hiring', label: 'Hiring companies (job portals)', claude: true, needs: 'localities' },
  { key: 'startups', label: 'Startups (Startup India, news)', claude: true, needs: 'localities' },
  { key: 'associations', label: 'Association member lists', claude: true, needs: 'localities' },
  { key: 'exhibitors', label: 'Expo exhibitor lists', claude: true, needs: 'keyword' },
  { key: 'linkedin', label: 'LinkedIn company pages', claude: true, needs: 'localities' },
  { key: 'claude_enrich', label: 'Find phone for companies with none (Claude)', claude: true, needs: 'none' },
] as const
export type FetchSourceKey = (typeof FETCH_SOURCES)[number]['key']

export const CLAUDE_SOURCES = new Set<string>([
  ...FETCH_SOURCES.filter((s) => s.claude).map((s) => s.key),
  'signals_claude',
])

export const SIGNAL_PLATFORMS = [
  { key: 'reddit', label: 'Reddit', domains: ['reddit.com'] },
  { key: 'quora', label: 'Quora', domains: ['quora.com'] },
  { key: 'x', label: 'X / Twitter', domains: ['x.com', 'twitter.com'] },
  { key: 'olx', label: 'OLX', domains: ['olx.in'] },
  { key: 'facebook', label: 'Facebook (public)', domains: ['facebook.com'] },
  { key: 'linkedin', label: 'LinkedIn posts', domains: ['linkedin.com'] },
  { key: 'instagram', label: 'Instagram (public)', domains: ['instagram.com'] },
] as const

export const SIGNAL_STATUSES = ['new', 'working', 'replied', 'converted', 'ignored'] as const
export type SignalStatus = (typeof SIGNAL_STATUSES)[number]

export const BANK_STATUS_LABELS: Record<string, string> = {
  available: 'Available', in_set: 'With a caller', cooling: 'Resting', converted: 'Bought', suppressed: 'Do not contact',
}

export const SIZE_EST_LABELS: Record<string, string> = {
  micro: 'Micro (est.)', small: 'Small (est.)', medium: 'Medium (est.)', large: 'Large (est.)',
}

/** Sites that are never a lead source (Justdial won Delhi HC relief against copying its listings). */
export const NEVER_SOURCE_DOMAINS = ['justdial.com', 'indiamart.com', 'sulekha.com', 'tradeindia.com', 'exportersindia.com']

/** Delhi-NCR districts as the Udyam register spells them. */
export const NCR_UDYAM_DISTRICTS = [
  'GAUTAM BUDDHA NAGAR', 'GHAZIABAD', 'GURUGRAM', 'FARIDABAD',
  'NEW DELHI', 'CENTRAL', 'EAST', 'NORTH', 'NORTH EAST', 'NORTH WEST', 'SHAHDARA', 'SOUTH', 'SOUTH EAST', 'SOUTH WEST', 'WEST',
]

export interface CampaignFilters {
  locality_ids?: string[]
  category_ids?: string[]
  sources?: string[]
  size_est?: string[]
  party_type?: '' | 'business' | 'individual'
  min_score?: number
  contact_via?: 'phone' | 'mobile' | 'email' | 'any'
  include_customers?: boolean
  customers_only?: boolean
}

/** Fill {name} / {staff} in a pitch template. */
export function fillPitch(template: string, vars: { name?: string | null; staff?: string | null }): string {
  return template.replace(/\{name\}/g, vars.name?.trim() || 'there').replace(/\{staff\}/g, vars.staff?.trim() || 'DigitalBluez')
}

/**
 * A bank note as a caller may see it: parts that name where the lead came
 * from ("45 Google reviews", "MSME registered ...") or a link are dropped
 * (owner, 2026-12-24: callers get the lead, not our sources). Managers and
 * the owner see the note as stored.
 */
export function callerNote(note: string | null | undefined): string | null {
  const out = String(note || '').split(' · ')
    .filter((part) => !/google|apify|openstreetmap|\bosm\b|udyam|msme|data\.gov|\bmca\b|https?:\/\/|www\.|^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(part.trim()))
    .join(' · ').trim()
  return out || null
}
