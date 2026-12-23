import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { requireBankManager, bad } from '@/lib/lead-bank/auth'
import { ingestContacts, type IngestRow } from '@/lib/lead-bank/server'

// ---------- POST: a CSV (parsed in the browser by BulkImportDialog) into the bank ----------
// Same dedupe + suppression as every fetch. Returns the counts instead of
// creating a Lead Set: the rows reach callers through a campaign.
export async function POST(req: NextRequest) {
  const gate = await requireBankManager(req)
  if (gate.error) return gate.error
  const b = await req.json().catch(() => null)
  if (!Array.isArray(b?.rows) || b.rows.length === 0) return bad('No rows to import.')
  if (b.rows.length > 5000) return bad('At most 5,000 rows per import.')
  const { data: f } = await supabaseAdmin.from('lead_fetches')
    .insert({ source: 'import', params: { name: b.name || null, rows: b.rows.length }, status: 'running', started_by: gate.user.id, message: 'Importing…' })
    .select('id').single()
  const rows: IngestRow[] = b.rows.map((r: any) => ({
    name: String(r.name || '').trim(),
    phone: r.phone || null, email: r.email || null, address: r.address || null,
    website: r.website || null, note: r.external_identifier || r.note || null,
    locality_id: b.locality_id || null, category_id: b.category_id || null,
    party_type: b.party_type === 'individual' ? 'individual' : 'business',
  }))
  try {
    const res = await ingestContacts(rows, 'import', f?.id || null)
    if (f) await supabaseAdmin.from('lead_fetches').update({ status: 'done', finished_at: new Date().toISOString(), message: `${res.new} new, ${res.already_in_bank} already in bank, ${res.suppressed} on the do-not-contact list.` }).eq('id', f.id)
    return NextResponse.json({ success: true, row_count: rows.length, ...res, new_ids: undefined, dup_ids: undefined }, { status: 201 })
  } catch (e: any) {
    if (f) await supabaseAdmin.from('lead_fetches').update({ status: 'failed', error: String(e?.message || e), finished_at: new Date().toISOString() }).eq('id', f.id)
    return bad(String(e?.message || e), 500)
  }
}
