import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { shareSalesDocument } from '@/lib/assistant/share'
import { logAuditEvent } from '@/lib/audit-log'

// ---------- POST: share a quotation/PI on WhatsApp ----------
// Same mechanism the assistant uses (lib/assistant/share.ts): the PDF goes to the
// private `documents` bucket behind a 30-day digitalbluez.com/d/<code> link, and the
// returned wa.me links pre-fill the message -- to the customer's own mobile when the
// document has one, or "choose a chat". Nothing is sent automatically.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(sessionUser, 'quotations')) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const { id } = await params

  try {
    const result = await shareSalesDocument(id, sessionUser.id)
    await logAuditEvent({
      actor: { id: sessionUser.id, email: sessionUser.email, role: sessionUser.role },
      actionType: 'update',
      module: 'sales_documents',
      tableName: 'sales_documents',
      recordId: id,
      recordLabel: result.document_number,
      reason: 'Share link created for WhatsApp',
    })
    return NextResponse.json(result)
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Could not create the share link.' }, { status: 400 })
  }
}
