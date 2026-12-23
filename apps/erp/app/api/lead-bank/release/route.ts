import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager, bad } from '@/lib/lead-bank/auth'

// ---------- POST {set_id}: return a Set's unworked contacts to the bank ----------
// Untouched leads leave the Set; worked ones stay in it as history, while
// their numbers go back to the bank (no-answer ones rest a few days first).
export async function POST(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  if (!b?.set_id) return bad('set_id is required.')
  const { data, error } = await supabaseAdmin.rpc('lead_release_set', { p_set_id: String(b.set_id) })
  if (error) return bad(error.message, 500)
  return NextResponse.json({ released: Number(data || 0) })
}
