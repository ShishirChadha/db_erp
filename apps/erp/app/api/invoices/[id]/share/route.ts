import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { shareInvoice } from '@/lib/assistant/share'
import { logAuditEvent } from '@/lib/audit-log'

// ---------- POST: share an invoice/credit note on WhatsApp ----------
// Same mechanism as PI/quotation sharing (lib/assistant/share.ts): the PDF goes
// to the private `documents` bucket behind a 30-day digitalbluez.com/d/<code>
// link, and the returned wa.me links pre-fill the message -- to the customer's
// mobile when one is on file, or "choose a chat". Nothing is sent automatically.
// Gated like the PDF download (same `invoices` page access).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(sessionUser, 'invoices')) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const { id } = await params

  try {
    const result = await shareInvoice(id, sessionUser.id)
    await logAuditEvent({
      actor: { id: sessionUser.id, email: sessionUser.email, role: sessionUser.role },
      actionType: 'update',
      module: 'invoices',
      tableName: 'invoices',
      recordId: id,
      recordLabel: result.invoice_number,
      reason: 'Share link created for WhatsApp',
    })
    return NextResponse.json(result)
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not create the share link.' }, { status: 400 })
  }
}
