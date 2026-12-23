// One Claude call with web search (and optionally web fetch), for lead
// finding. Server-only.
//
// Rules this file enforces (CLAUDE.md "Lead Bank"):
// * Every call is started by a person pressing a button; the daily ₹ cap is
//   checked by the caller (assertClaudeBudget) before this runs.
// * Only URLs that actually came back in a web_search / web_fetch result are
//   kept. A link Claude typed itself is dropped, so nothing made-up reaches
//   the bank or the inbox.
// * Justdial / IndiaMART / Sulekha / TradeIndia are never searched.
//
// Structured outputs can't be combined with web search here (search answers
// carry citations, and citations + output_config.format is a 400), so Claude
// writes its JSON inside <json> tags and we validate it with zod.

import Anthropic from '@anthropic-ai/sdk'
import type { z } from 'zod'
import { claudeCostInr } from './server'
import { NEVER_SOURCE_DOMAINS } from './constants'

export interface WebSearchRun<T> {
  items: T[]
  dropped: number
  costInr: number
  searches: number
  sourceUrls: Map<string, { title: string; page_age: string | null }>
}

export function canonicalUrl(u: string): string {
  try {
    const x = new URL(u)
    x.hash = ''
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|ref_src)/i.test(k)) x.searchParams.delete(k)
    return x.toString().replace(/\/$/, '')
  } catch {
    return u
  }
}

function extractJson(text: string): unknown {
  const tagged = text.match(/<json>([\s\S]*?)<\/json>/i)
  const body = tagged ? tagged[1] : (text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? text)
  const start = body.search(/[[{]/)
  if (start < 0) return null
  try { return JSON.parse(body.slice(start).trim()) } catch { return null }
}

export async function runClaudeWebSearch<T extends { url?: string | null; evidence_url?: string | null }>(opts: {
  model: string
  system: string
  prompt: string
  schema: z.ZodType<T>
  allowedDomains?: string[]
  maxUses?: number
  city?: string
  useFetch?: boolean
}): Promise<WebSearchRun<T>> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('Claude is not set up on this server (ANTHROPIC_API_KEY).')
  const client = new Anthropic({ apiKey })

  const allowed = opts.allowedDomains?.length ? opts.allowedDomains : null
  const tools: Anthropic.Beta.BetaToolUnion[] = [{
    type: 'web_search_20260209',
    name: 'web_search',
    max_uses: opts.maxUses ?? 4,
    // allowed_domains and blocked_domains can't both be sent.
    ...(allowed ? { allowed_domains: allowed } : { blocked_domains: NEVER_SOURCE_DOMAINS }),
    user_location: { type: 'approximate', city: opts.city || 'Noida', region: 'Uttar Pradesh', country: 'IN', timezone: 'Asia/Kolkata' },
  }]
  if (opts.useFetch) {
    tools.push({
      type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 2, max_content_tokens: 20000,
      ...(allowed ? { allowed_domains: allowed } : { blocked_domains: NEVER_SOURCE_DOMAINS }),
    } as Anthropic.Beta.BetaToolUnion)
  }

  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: opts.prompt }]
  const sourceUrls = new Map<string, { title: string; page_age: string | null }>()
  let text = ''
  let costInr = 0
  let searches = 0

  // A server-side tool loop can pause after 10 iterations; resume it at most twice.
  for (let round = 0; round < 3; round++) {
    const msg = await client.beta.messages.create({
      model: opts.model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      system: opts.system,
      tools,
      messages,
    } as Anthropic.Beta.MessageCreateParamsNonStreaming)
    costInr += claudeCostInr(msg.model || opts.model, msg.usage as any)
    searches += (msg.usage as any)?.server_tool_use?.web_search_requests || 0

    for (const block of msg.content as any[]) {
      if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
        for (const r of block.content) if (r?.url) sourceUrls.set(canonicalUrl(r.url), { title: r.title || '', page_age: r.page_age ?? null })
      } else if (block.type === 'web_fetch_tool_result' && block.content?.url) {
        sourceUrls.set(canonicalUrl(block.content.url), { title: block.content?.content?.title || '', page_age: null })
      } else if (block.type === 'text') {
        text += block.text
        for (const c of block.citations || []) if (c?.url) sourceUrls.set(canonicalUrl(c.url), { title: c.title || '', page_age: null })
      }
    }

    if (msg.stop_reason === 'refusal') throw new Error('Claude would not run this search. Try different words.')
    if (msg.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: msg.content as any })
      continue
    }
    break
  }

  const parsed = extractJson(text)
  const list = Array.isArray(parsed) ? parsed : Array.isArray((parsed as any)?.items) ? (parsed as any).items : []
  const items: T[] = []
  let dropped = 0
  for (const raw of list) {
    const ok = opts.schema.safeParse(raw)
    if (!ok.success) { dropped++; continue }
    const link = ok.data.url || ok.data.evidence_url
    if (!link || !sourceUrls.has(canonicalUrl(link))) { dropped++; continue }
    items.push(ok.data)
  }
  return { items, dropped, costInr: Math.round(costInr * 100) / 100, searches, sourceUrls }
}
