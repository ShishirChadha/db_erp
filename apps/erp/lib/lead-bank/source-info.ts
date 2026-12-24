// Plain-English "what is this source" notes for the Fetch panel's (i) button.
// Keep these true to the code in lib/lead-bank/sources/*: which account or key
// a source uses, what it costs, and what it gives back.

import type { FetchSourceKey } from './constants'

export interface SourceInfo {
  /** What the source is, in one or two sentences. */
  what: string
  /** Where the data actually comes from. */
  from: string
  /** Which DigitalBluez account / key it uses, if any. */
  account: string
  cost: string
  /** What a fetch gives you. */
  gives: string
  bestFor: string
  note?: string
}

const CLAUDE_ACCOUNT = "DigitalBluez's own Claude API key. Claude never logs in to any website; it only reads public pages that a web search returns."
const CLAUDE_COST = 'Paid per step: about ₹4–8 of Claude API usage. Stops at the daily limit in Lead Bank → Settings.'
const PHONE_FROM_SITE = "The phone/email is then read from the company's own website, never from the job site or platform."

export const SOURCE_INFO: Record<FetchSourceKey, SourceInfo> = {
  osm: {
    what: 'OpenStreetMap is a free world map built by volunteers, the "Wikipedia of maps". Shops, offices, schools and clinics are added by local mappers and by the businesses themselves.',
    from: 'The public OpenStreetMap servers (overpass-api.de, with a mail.ru mirror when that one is busy). The area\'s map point is looked up once on OpenStreetMap\'s own search.',
    account: 'None. No login, no key, nothing with DigitalBluez\'s name on it. It is open data anyone may use.',
    cost: 'Free, no monthly limit.',
    gives: 'Name, address and category for every business on the map within the area\'s circle (radius set under Manage areas & categories, usually 2.5 km). Only about 1 in 5 has a phone; some have a website or email.',
    bestFor: 'A free first pass of a new area. Weak in housing societies and new areas (Techzone 4 gave 18 businesses, 6 with a phone).',
    note: 'Compared with Google Maps: far fewer businesses and phones, but free and fully allowed to use.',
  },
  gmaps: {
    what: 'Google Maps business listings, read for us by Apify, an online data-collection service, using its ready-made "Google Maps scraper" tool (compass/crawler-google-places).',
    from: 'Google Maps pages, read by Apify\'s servers. This is not Google\'s own API and does not use your Google account.',
    account: "DigitalBluez's Apify account (the same one used for GST-number lookups).",
    cost: "Free monthly credit only (Apify's free plan, $5 a month). About $0.09 per 20 places per search word. It refuses to start if the run could be billed, and keeps $1 aside for GST lookups.",
    gives: 'Most businesses come with a phone, many with a website, plus address and category. Far better phone coverage than OpenStreetMap.',
    bestFor: 'Getting callable numbers in an area OpenStreetMap covers poorly. Pick a few categories or type a keyword so the free credit lasts.',
    note: "Google's terms don't allow reading Maps pages automatically. That risk sits with Apify's tool, and these are numbers businesses publish themselves.",
  },
  mca: {
    what: 'The Ministry of Corporate Affairs register of companies: every newly registered Pvt Ltd / Ltd company, by state.',
    from: 'Government open data on data.gov.in ("RoC-wise Company Master Data").',
    account: "A free data.gov.in API key if one is set in the ERP's settings; otherwise the site's public sample key, which works but gives only 10 rows per call (slower).",
    cost: 'Free.',
    gives: 'Company name, CIN, registered address, company class, paid-up capital and registration date. No phone number.',
    bestFor: 'New companies that will soon set up an office and need laptops. Run "Read business websites" or "Find phone for companies with none" afterwards to get a number.',
  },
  udyam: {
    what: 'The Udyam register of MSMEs: small businesses that registered with the government as micro, small or medium enterprises.',
    from: 'Government open data on data.gov.in ("List of MSME Registered Units under UDYAM"), by district.',
    account: 'The same free data.gov.in key as New companies (or the public sample key).',
    cost: 'Free.',
    gives: 'Business name, address, pincode, line of business and its official size tier (micro/small/medium). No phone number.',
    bestFor: 'Small manufacturers, traders and service firms with a real size tier. Needs the website or Claude step before anyone can call.',
  },
  customer: {
    what: 'Your own past customers, from this ERP.',
    from: 'The ERP\'s customers and sales. Nothing outside the ERP is read.',
    account: 'None.',
    cost: 'Free.',
    gives: 'Customers whose last purchase was between the months you choose (e.g. 18–48 months ago). The caller sees what they bought and when, never the cost.',
    bestFor: 'The leads most likely to buy: upgrades, trade-ins, accessories and rentals.',
  },
  website: {
    what: "Reads each business's own website for the phone, email and WhatsApp it publishes (home, contact and about pages).",
    from: 'The websites of contacts already in the bank that have a website but no phone or email. It respects each site\'s robots.txt.',
    account: 'None.',
    cost: 'Free.',
    gives: 'Phone, email or WhatsApp added to contacts already in the bank. It finds no new businesses.',
    bestFor: 'Filling in contacts after a map or register fetch. It also runs by itself at the end of every map fetch.',
  },
  hiring: {
    what: 'Companies in your area that are hiring right now. A company adding staff needs laptops.',
    from: 'Public job listings found by Claude web search on LinkedIn Jobs, Naukri, Indeed, Foundit, Apna, Internshala, Glassdoor and WorkIndia.',
    account: CLAUDE_ACCOUNT,
    cost: CLAUDE_COST,
    gives: `Company name, area, the roles they are hiring for, and the link where it was seen. ${PHONE_FROM_SITE}`,
    bestFor: 'Warm leads with a clear reason to buy now.',
  },
  startups: {
    what: 'Startups based in your area: funded, newly launched or growing.',
    from: 'Claude web search on the Startup India directory, Inc42, YourStory, Entrackr, LinkedIn and Economic Times.',
    account: CLAUDE_ACCOUNT,
    cost: CLAUDE_COST,
    gives: `Startup name, area and the article or listing it came from. ${PHONE_FROM_SITE}`,
    bestFor: 'Young teams that buy or rent laptops in batches.',
  },
  associations: {
    what: 'Member lists of trade and industry associations (for example NASSCOM, PHDCCI or the Noida Entrepreneurs Association).',
    from: "The associations' public member directories, found by Claude web search.",
    account: CLAUDE_ACCOUNT,
    cost: CLAUDE_COST,
    gives: `Member company names, with the directory page they came from. ${PHONE_FROM_SITE}`,
    bestFor: 'Established local businesses of one industry.',
  },
  exhibitors: {
    what: 'Companies exhibiting at expos and trade fairs (India Expo Mart, Pragati Maidan and similar). Type the kind of expo as the keyword.',
    from: "Public exhibitor lists on the expos' own websites, found by Claude web search.",
    account: CLAUDE_ACCOUNT,
    cost: CLAUDE_COST,
    gives: `Exhibitor company names and the list they came from. ${PHONE_FROM_SITE}`,
    bestFor: 'Businesses in one industry that are actively spending on growth.',
  },
  linkedin: {
    what: 'Company pages on LinkedIn for businesses in your area.',
    from: "LinkedIn company pages as they appear in public web search results. Nobody logs in to LinkedIn, and no LinkedIn account (yours or DigitalBluez's) is used.",
    account: CLAUDE_ACCOUNT,
    cost: CLAUDE_COST,
    gives: `Company name, area and its LinkedIn page link. ${PHONE_FROM_SITE}`,
    bestFor: 'Offices and IT companies that OpenStreetMap misses.',
    note: "LinkedIn bans scraping and logged-in automation, so this only uses what any search engine shows publicly.",
  },
  claude_enrich: {
    what: 'For companies already in the bank with no phone and no email (mostly from the MCA/Udyam registers), Claude searches the web for their official website and office contact.',
    from: 'Public web search results and the companies\' own websites.',
    account: CLAUDE_ACCOUNT,
    cost: 'Paid: about ₹8 for each 5 companies. Stops at the daily limit in Lead Bank → Settings.',
    gives: "An office phone or company email added to existing contacts. Never a named person's personal number.",
    bestFor: 'Turning register names into callable leads.',
  },
}
