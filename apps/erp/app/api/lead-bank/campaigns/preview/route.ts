import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager, bad } from '@/lib/lead-bank/auth'
import { cleanFilters } from '@/lib/lead-bank/filters'

// ---------- POST {filters}: how many contacts a campaign could hand out right now ----------
export async function POST(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  const { data, error } = await supabaseAdmin.rpc('lead_campaign_available_count', { p_filters: cleanFilters(b?.filters) })
  if (error) return bad(error.message, 500)
  return NextResponse.json({ available: Number(data || 0) })
}
