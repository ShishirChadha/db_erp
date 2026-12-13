import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser, isManagerOrAbove } from '@/lib/auth/session'
import { sharePurchaseOrder } from '@/lib/assistant/share'
import { logAuditEvent } from '@/lib/audit-log'

// ---------- POST: share a PO with its vendor on WhatsApp ----------
// Same mechanism as invoices and PIs (lib/assistant/share.ts): the PDF goes to
// the private `documents` bucket behind a 30-day digitalbluez.com/d/<code> link,
// and the returned wa.me links pre-fill the message -- to the vendor's mobile
// when one is on file, or "choose a chat". Nothing is sent automatically.
// Gated like viewing the PO (owner or manager), since the PDF carries costs.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!isManagerOrAbove(sessionUser)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const { id } = await params

  try {
    const result = await sharePurchaseOrder(id, sessionUser.id)
    await logAuditEvent({
      actor: { id: sessionUser.id, email: sessionUser.email, role: sessionUser.role },
      actionType: 'update',
      module: 'purchase_orders',
      tableName: 'purchase_orders',
      recordId: id,
      recordLabel: result.po_number,
      reason: 'Share link created for WhatsApp',
    })
    return NextResponse.json(result)
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not create the share link.' }, { status: 400 })
  }
}
