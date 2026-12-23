import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager, requireBankOwner, bad } from '@/lib/lead-bank/auth'
import { ALLOWED_MODELS, getLeadBankConfig } from '@/lib/lead-bank/server'

export async function GET(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  return NextResponse.json(await getLeadBankConfig())
}

// ---------- PUT: owner only (it holds the Claude ₹ cap and the Apify limits) ----------
export async function PUT(req: NextRequest) {
  const gate = await requireBankOwner(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  if (!b) return bad('Invalid body.')
  const upd: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: gate.user.id }
  const num = (k: string, min: number, max: number) => {
    if (b[k] === undefined) return
    const n = Number(b[k])
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${k.replace(/_/g, ' ')} must be between ${min} and ${max}.`)
    upd[k] = n
  }
  const list = (k: string, max: number) => {
    if (b[k] === undefined) return
    const v = Array.isArray(b[k]) ? b[k] : String(b[k]).split('\n')
    upd[k] = v.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, max)
  }
  try {
    num('claude_daily_inr_cap', 0, 2000)
    num('apify_monthly_usd_cap', 0, 5)
    num('apify_reserve_usd', 0, 5)
    num('max_no_answer_attempts', 1, 10)
    num('employee_daily_draw_cap', 10, 1000)
    num('employee_daily_call_cap', 10, 1000)
    list('signal_keywords', 30)
    list('youtube_keywords', 20)
    list('alert_feeds', 20)
  } catch (e: any) {
    return bad(e.message)
  }
  if (Array.isArray(upd.alert_feeds) && (upd.alert_feeds as string[]).some((u) => !/^https:\/\//.test(u))) return bad('Feed links must start with https://')
  if (b.claude_model !== undefined) {
    if (!(ALLOWED_MODELS as readonly string[]).includes(b.claude_model)) return bad('Unknown model.')
    upd.claude_model = b.claude_model
  }
  if (b.apify_actor !== undefined) {
    if (!/^[a-z0-9_-]+\/[a-z0-9_-]+$/i.test(String(b.apify_actor))) return bad('An Apify actor looks like "owner/actor-name".')
    upd.apify_actor = String(b.apify_actor)
  }
  if (b.reddit_rss_enabled !== undefined) upd.reddit_rss_enabled = !!b.reddit_rss_enabled
  for (const k of ['pitch_whatsapp', 'pitch_email_subject', 'pitch_email_body'] as const) {
    if (b[k] !== undefined) { if (!String(b[k]).trim()) return bad('Pitch text cannot be empty.'); upd[k] = String(b[k]).slice(0, 2000) }
  }
  if (b.cooldown_days !== undefined) {
    const c = b.cooldown_days || {}
    const out: Record<string, number> = {}
    for (const k of ['no_answer', 'no_answer_final', 'not_interested', 'already_bought']) {
      const n = Number(c[k])
      if (!Number.isFinite(n) || n < 0 || n > 730) return bad('Rest days must be between 0 and 730.')
      out[k] = n
    }
    upd.cooldown_days = out
  }
  const { error } = await supabaseAdmin.from('lead_bank_config').update(upd).eq('id', true)
  if (error) return bad(error.message, 500)
  return NextResponse.json(await getLeadBankConfig())
}
