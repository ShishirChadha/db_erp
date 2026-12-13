import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser, isManagerOrAbove } from '@/lib/auth/session'
import { renderPurchaseOrderPdf } from '@/lib/documents/renderPurchaseOrderPdf'

// ---------- GET: the PO as a PDF (preview/download) ----------
// It carries costs and vendor identity, so it is gated exactly like viewing the
// PO itself (GET /api/purchase-orders/[id]): owner or manager.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser(req)
  if (!isManagerOrAbove(sessionUser)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const { id } = await params
  const rendered = await renderPurchaseOrderPdf(id)
  if (!rendered) return NextResponse.json({ error: 'Purchase Order not found' }, { status: 404 })
  return new NextResponse(rendered.buffer, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${rendered.filename}"`,
    },
  })
}
