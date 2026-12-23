import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankOwner, bad } from '@/lib/lead-bank/auth'
import { logAuditEvent } from '@/lib/audit-log'

// ---------- POST {months, dry_run}: delete fetched contacts nobody ever worked ----------
// Owner-only button (no schedule). dry_run:true returns the count first.
export async function POST(req: NextRequest) {
  const gate = await requireBankOwner(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  const months = Math.max(3, Math.min(60, Number(b?.months) || 12))
  const dry = b?.dry_run !== false
  const { data, error } = await supabaseAdmin.rpc('purge_untouched_lead_contacts', { p_months: months, p_dry_run: dry })
  if (error) return bad(error.message, 500)
  if (!dry) {
    await logAuditEvent({
      actor: { id: gate.user.id, email: gate.user.email, role: gate.user.role },
      actionType: 'hard_delete', module: 'leads', tableName: 'lead_contacts', recordLabel: `purged ${data} untouched contacts older than ${months} months`,
    })
  }
  return NextResponse.json({ months, count: Number(data || 0), dry_run: dry })
}
