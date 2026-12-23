// Read a business's OWN website for the phone / email / WhatsApp it
// publishes: tel:, mailto:, wa.me links, schema.org JSON-LD, and plain-text
// Indian numbers. Free; uses guardedFetch (https only, public addresses,
// size + time caps) and respects robots.txt.

import { guardedFetch } from '@/lib/net-guard'
import { parseRobots, robotsAllows } from '@/lib/seo-competitor'
import { normalizeIndianPhone } from '@db/shared'

export interface SiteContacts {
  phones: string[]
  emails: string[]
  whatsapp: string[]
  pages: string[]
}

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi
const PHONE_RE = /(?:\+?91[\s.-]?|0)?[6-9]\d{4}[\s.-]?\d{5}\b|(?:\+?91[\s.-]?|0)\d{2,4}[\s.-]?\d{6,8}\b/g
const BAD_EMAIL = /\.(png|jpe?g|gif|webp|svg|css|js)$|@(example|sentry|wixpress|domain|email)\.|^(no-?reply|noreply)@/i

function textOf(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ')
}

function jsonLdContacts(html: string): { phones: string[]; emails: string[] } {
  const phones: string[] = []
  const emails: string[] = []
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (v: any) => {
        if (!v || typeof v !== 'object') return
        if (Array.isArray(v)) return v.forEach(walk)
        if (typeof v.telephone === 'string') phones.push(v.telephone)
        if (typeof v.email === 'string') emails.push(v.email.replace(/^mailto:/i, ''))
        Object.values(v).forEach(walk)
      }
      walk(JSON.parse(m[1]))
    } catch { /* a broken JSON-LD block is just skipped */ }
  }
  return { phones, emails }
}

export function extractContacts(html: string): { phones: string[]; emails: string[]; whatsapp: string[]; links: string[] } {
  const phones: string[] = []
  const emails: string[] = []
  const whatsapp: string[] = []
  const links: string[] = []
  for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    const href = m[1].trim()
    if (/^tel:/i.test(href)) phones.push(decodeURIComponent(href.slice(4)))
    else if (/^mailto:/i.test(href)) emails.push(decodeURIComponent(href.slice(7)).split('?')[0])
    else if (/wa\.me\/|api\.whatsapp\.com\/send/i.test(href)) {
      const n = href.match(/wa\.me\/(\d+)/i)?.[1] || href.match(/phone=(\d+)/i)?.[1]
      if (n) whatsapp.push(n)
    } else links.push(href)
  }
  const ld = jsonLdContacts(html)
  phones.push(...ld.phones)
  emails.push(...ld.emails)
  const text = textOf(html)
  phones.push(...(text.match(PHONE_RE) || []))
  emails.push(...(text.match(EMAIL_RE) || []))
  return { phones, emails, whatsapp, links }
}

function uniqPhones(list: string[]): string[] {
  const out = new Map<string, string>()
  for (const p of list) {
    const n = normalizeIndianPhone(p)
    if (n && !out.has(n)) out.set(n, p.trim())
  }
  return [...out.values()]
}

function uniqEmails(list: string[], siteHost: string): string[] {
  const clean = [...new Set(list.map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e) && !BAD_EMAIL.test(e)))]
  // The business's own domain first.
  const host = siteHost.replace(/^www\./, '')
  return clean.sort((a, b) => Number(b.endsWith(host)) - Number(a.endsWith(host)))
}

/** Home page + up to two contact/about pages. Never throws: a dead site just gives nothing. */
export async function readSiteContacts(website: string): Promise<SiteContacts> {
  const result: SiteContacts = { phones: [], emails: [], whatsapp: [], pages: [] }
  let base: URL
  try { base = new URL(website) } catch { return result }

  let rules = null as ReturnType<typeof parseRobots> | null
  try {
    const r = await guardedFetch(new URL('/robots.txt', base).toString(), { timeoutMs: 5000, maxBytes: 200_000 })
    if (r.status === 200) rules = parseRobots(r.body)
  } catch { /* no robots.txt = allowed */ }
  const allowed = (path: string) => !rules || robotsAllows(rules, path)

  const queue = [base.toString()]
  const seen = new Set<string>()
  const phones: string[] = []
  const emails: string[] = []
  const wa: string[] = []
  while (queue.length && seen.size < 3) {
    const url = queue.shift()!
    if (seen.has(url)) continue
    seen.add(url)
    let path = '/'
    try { path = new URL(url).pathname } catch { continue }
    if (!allowed(path)) continue
    try {
      const res = await guardedFetch(url, { timeoutMs: 8000, maxBytes: 1_500_000 })
      if (res.status !== 200 || !/html/i.test(res.contentType)) continue
      result.pages.push(res.finalUrl)
      const found = extractContacts(res.body)
      phones.push(...found.phones)
      emails.push(...found.emails)
      wa.push(...found.whatsapp)
      if (seen.size === 1) {
        for (const href of found.links) {
          let u: URL
          try { u = new URL(href, res.finalUrl) } catch { continue }
          if (u.hostname.replace(/^www\./, '') !== base.hostname.replace(/^www\./, '')) continue
          if (/contact|reach|get-in-touch|about|support/i.test(u.pathname) && !seen.has(u.toString())) queue.push(u.toString())
          if (queue.length >= 2) break
        }
      }
    } catch { /* unreachable page */ }
  }
  result.phones = uniqPhones([...wa, ...phones]).slice(0, 3)
  result.emails = uniqEmails(emails, base.hostname).slice(0, 3)
  result.whatsapp = uniqPhones(wa).slice(0, 2)
  return result
}
