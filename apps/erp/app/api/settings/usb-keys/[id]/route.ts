import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, isOwner } from '@/lib/auth/session'
import { logAuditEvent } from '@/lib/audit-log'

// ---------- DELETE: revoke a pen drive's key (kept for history, never reusable) ----------
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!isOwner(user)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const { data, error } = await supabaseAdmin
    .from('qc_usb_keys')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id).is('revoked_at', null)
    .select('id, label')
    .maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Not found or already revoked' }, { status: 404 })
  await logAuditEvent({
    actor: { id: user.id, email: user.email, role: user.role },
    actionType: 'status_change', module: 'settings', tableName: 'qc_usb_keys', recordId: id,
    recordLabel: `Auto Check pen drive "${data.label}"`, metadata: { to: 'revoked' },
  })
  return NextResponse.json({ ok: true })
}
