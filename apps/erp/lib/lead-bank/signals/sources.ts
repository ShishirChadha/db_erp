// Intent Signals: public posts where someone is asking to buy a laptop.
// Output is a post LINK + snippet, never a scraped phone number. An employee
// opens the post and replies from the business's own account.
//   * Claude web search over public pages of Reddit / Quora / X / OLX /
//     Facebook / LinkedIn / Instagram (search-engine index only, never logged in)
//   * YouTube comments, through Google's official free API (text kept 30 days max)
//   * RSS feeds: Google Alerts (pasted in Settings), Reddit search (off by default)

import { z } from 'zod'
import { guardedFetch } from '@/lib/net-guard'
import { runClaudeWebSearch, canonicalUrl } from '../claude'
import { SIGNAL_PLATFORMS } from '../constants'

export interface SignalRow {
  url: string
  platform: string
  kind: 'intent' | 'hiring' | 'directory' | 'manual'
  title: string | null
  snippet: string | null
  author_handle: string | null
  keyword: string | null
  locality_guess: string | null
  posted_at: string | null
  intent_score: number | null
  reason: string | null
  expires_at: string | null
}

function platformOf(url: string): string {
  const host = (() => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' } })()
  for (const p of SIGNAL_PLATFORMS) if (p.domains.some((d) => host === d || host.endsWith(`.${d}`))) return p.key
  if (/youtube\.com|youtu\.be/.test(host)) return 'youtube'
  return host || 'web'
}

function isoOrNull(v: unknown): string | null {
  if (!v) return null
  const d = new Date(String(v))
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

// ------------------------------------------------------------- Claude
const Post = z.object({
  url: z.string().url(),
  title: z.string().max(300).nullish(),
  snippet: z.string().max(600).nullish(),
  author: z.string().max(120).nullish(),
  posted_at: z.string().max(40).nullish(),
  locality: z.string().max(120).nullish(),
  intent_score: z.number().min(0).max(100),
  reason: z.string().max(240).nullish(),
})
type PostHit = z.infer<typeof Post>

const SIGNAL_SYSTEM = `You find PUBLIC posts where a real person or business in India (ideally Delhi NCR) is asking to buy, rent or get advice on buying a laptop, especially a used / refurbished / second-hand business laptop (Dell Latitude, Lenovo ThinkPad, HP EliteBook), or bulk laptops for an office.
Use web search. Only report posts you actually saw in the results, each with its exact URL. Skip sellers' own ads, news articles, and posts older than the window you are given.
intent_score: 90+ = clearly wants to buy soon and mentions NCR; 60-89 = asking for recommendations or prices; below 60 = weak. reason = one short line.
Finish with a JSON array inside <json></json> tags, nothing after it. Each item: {"url","title","snippet","author","posted_at","locality","intent_score","reason"}. Use null for unknown fields.`

export async function searchSignalsWithClaude(opts: { model: string; platforms: string[]; keywords: string[]; locality: string; days: number }): Promise<{ rows: SignalRow[]; costInr: number; dropped: number }> {
  const picked = SIGNAL_PLATFORMS.filter((p) => opts.platforms.includes(p.key))
  const domains = [...new Set((picked.length ? picked : SIGNAL_PLATFORMS).flatMap((p) => [...p.domains]))]
  const run = await runClaudeWebSearch<PostHit>({
    model: opts.model,
    system: SIGNAL_SYSTEM,
    prompt: `Window: posts from the last ${opts.days} days. Area: ${opts.locality || 'Delhi NCR (Noida, Delhi, Gurugram, Ghaziabad)'}.\nSearch for people asking about: ${opts.keywords.map((k) => `"${k}"`).join(', ')}.\nReturn up to 20 posts, best first.`,
    schema: Post,
    allowedDomains: domains,
    maxUses: 5,
  })
  const rows: SignalRow[] = run.items.map((p) => ({
    url: canonicalUrl(p.url),
    platform: platformOf(p.url),
    kind: 'intent',
    title: p.title || run.sourceUrls.get(canonicalUrl(p.url))?.title || null,
    snippet: p.snippet || null,
    author_handle: p.author || null,
    keyword: opts.keywords.join(', ').slice(0, 200),
    locality_guess: p.locality || null,
    posted_at: isoOrNull(p.posted_at) || isoOrNull(run.sourceUrls.get(canonicalUrl(p.url))?.page_age),
    intent_score: Math.round(p.intent_score),
    reason: p.reason || null,
    expires_at: null,
  }))
  return { rows, costInr: run.costInr, dropped: run.dropped }
}

// ------------------------------------------------------------- YouTube (official API, free quota)
const BUYING = /\b(where|kahan|kaha|kidhar)\b.*\b(buy|milega|milegi|mil\s*jayega|purchase|get)\b|\b(price|rate|cost|kitne\s*ka|kitna|available|stock|contact|number|whatsapp|shop|store|dukaan|address)\b|\b(want|need|chahiye|lena|leni)\b.*\blaptop\b/i
const PLACE = /\b(delhi|noida|gurgaon|gurugram|ghaziabad|faridabad|ncr|greater noida|dwarka|nehru place|laxmi nagar)\b/i
const SELLER_SPAM = /\b(call us|contact us at|we (sell|provide)|dm (us|me) for|visit our)\b/i

export async function youtubeSignals(keyword: string, days: number): Promise<{ rows: SignalRow[]; quotaUsed: number }> {
  const key = process.env.YOUTUBE_API_KEY?.trim()
  if (!key) throw new Error('YouTube is not set up: add a free YOUTUBE_API_KEY (Google Cloud console → YouTube Data API v3 → API key; no billing needed).')
  const after = new Date(Date.now() - Math.max(days, 30) * 86400_000 * 6).toISOString() // videos up to ~6 months old still get fresh comments
  const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=8&regionCode=IN&relevanceLanguage=en&order=relevance&publishedAfter=${encodeURIComponent(after)}&q=${encodeURIComponent(keyword)}&key=${key}`
  const sres = await guardedFetch(searchUrl, { timeoutMs: 15000, maxBytes: 1_000_000 })
  if (sres.status !== 200) throw new Error(`YouTube search answered HTTP ${sres.status}.`)
  const videos = (JSON.parse(sres.body).items || []).map((v: any) => ({ id: v.id?.videoId as string, title: v.snippet?.title as string })).filter((v: { id: string }) => v.id)
  let quotaUsed = 100
  const since = Date.now() - days * 86400_000
  const rows: SignalRow[] = []
  for (const v of videos) {
    const cres = await guardedFetch(`https://www.googleapis.com/youtube/v3/commentThreads?part=snippet&maxResults=100&order=time&textFormat=plainText&videoId=${v.id}&key=${key}`, { timeoutMs: 15000, maxBytes: 2_000_000 })
    quotaUsed += 1
    if (cres.status !== 200) continue // comments switched off on that video
    for (const t of JSON.parse(cres.body).items || []) {
      const s = t.snippet?.topLevelComment?.snippet
      if (!s?.textDisplay) continue
      const at = new Date(s.publishedAt).getTime()
      if (!(at >= since)) continue
      const text = String(s.textDisplay)
      if (!BUYING.test(text) || SELLER_SPAM.test(text)) continue
      const local = PLACE.test(text)
      rows.push({
        url: `https://www.youtube.com/watch?v=${v.id}&lc=${t.id}`,
        platform: 'youtube',
        kind: 'intent',
        title: `Comment on "${v.title}"`.slice(0, 300),
        snippet: text.slice(0, 600),
        author_handle: s.authorDisplayName || null,
        keyword,
        locality_guess: text.match(PLACE)?.[0] || null,
        posted_at: new Date(at).toISOString(),
        intent_score: local ? 80 : 55,
        reason: local ? 'Asks where to buy / price, mentions NCR' : 'Asks where to buy / price',
        // YouTube API policy: comment text must not be kept more than 30 days.
        expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
      })
    }
  }
  return { rows, quotaUsed }
}

// ------------------------------------------------------------- RSS / Atom
function decode(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim()
}

function realLink(href: string): string {
  // Google Alerts wraps links as https://www.google.com/url?...&url=REAL
  try {
    const u = new URL(href)
    if (/google\.[a-z.]+$/.test(u.hostname) && u.pathname === '/url') return u.searchParams.get('url') || href
  } catch { /* keep as is */ }
  return href
}

export async function feedSignals(feedUrl: string, keyword: string | null): Promise<SignalRow[]> {
  const res = await guardedFetch(feedUrl, { timeoutMs: 15000, maxBytes: 2_000_000 })
  if (res.status !== 200) throw new Error(`Feed answered HTTP ${res.status}.`)
  const rows: SignalRow[] = []
  const entries = res.body.match(/<entry[\s\S]*?<\/entry>|<item[\s\S]*?<\/item>/gi) || []
  for (const e of entries.slice(0, 50)) {
    const href = e.match(/<link[^>]*href="([^"]+)"/i)?.[1] || decode(e.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '')
    if (!href) continue
    const url = canonicalUrl(realLink(href.replace(/&amp;/g, '&')))
    const title = decode(e.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')
    const body = decode(e.match(/<(content|summary|description)[^>]*>([\s\S]*?)<\/\1>/i)?.[2] || '')
    const when = e.match(/<(published|updated|pubDate)>([\s\S]*?)<\/\1>/i)?.[2]
    rows.push({
      url, platform: platformOf(url), kind: 'intent', title: title.slice(0, 300) || null, snippet: body.slice(0, 600) || null,
      author_handle: decode(e.match(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>/i)?.[1] || '') || null,
      keyword, locality_guess: (title + ' ' + body).match(PLACE)?.[0] || null, posted_at: isoOrNull(when),
      intent_score: BUYING.test(title + ' ' + body) ? 60 : 40, reason: 'From a feed', expires_at: null,
    })
  }
  return rows
}

const REDDIT_SUBS = ['delhi', 'noida', 'gurgaon', 'IndiaTech', 'developersIndia', 'IndianGaming']

export function redditFeedUrls(keywords: string[]): { url: string; keyword: string }[] {
  const out: { url: string; keyword: string }[] = []
  for (const sub of REDDIT_SUBS) for (const k of keywords.slice(0, 3)) {
    out.push({ url: `https://www.reddit.com/r/${sub}/search.rss?q=${encodeURIComponent(k)}&restrict_sr=1&sort=new&t=month`, keyword: k })
  }
  return out
}
