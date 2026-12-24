import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager, bad } from '@/lib/lead-bank/auth'
import { cleanFilters } from '@/lib/lead-bank/filters'

// ---------- POST {filters, by_locality?}: how many contacts a campaign could hand out right now ----------
// by_locality adds, for every locality, what picking it would give with the
// campaign's other filters (its own locality pick ignored), for the area tags.
export async function POST(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  const filters = cleanFilters(b?.filters)
  const count = async (f: typeof filters) => {
    const { data, error } = await supabaseAdmin.rpc('lead_campaign_available_count', { p_filters: f })
    if (error) throw new Error(error.message)
    return Number(data || 0)
  }
  try {
    const available = await count(filters)
    if (!b?.by_locality) return NextResponse.json({ available })
    const { data: locs } = await supabaseAdmin.from('lead_localities').select('id')
    const counts = await Promise.all((locs || []).map(async (l) => [l.id, await count({ ...filters, locality_ids: [l.id] })] as const))
    return NextResponse.json({ available, by_locality: Object.fromEntries(counts) })
  } catch (e) {
    return bad(e instanceof Error ? e.message : 'Could not count.', 500)
  }
}
