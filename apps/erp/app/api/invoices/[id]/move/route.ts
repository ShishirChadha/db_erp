import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser, isOwner } from '@/lib/auth/session'
import { loadMoveOptions, moveInvoice } from '@/lib/invoice-move'

// Move Invoice -- re-bill an invoice to a customer and a set of that customer's sales,
// keeping its number and date. Owner-only, like every other invoice correction.
// See lib/invoice-move.ts for the steps and the rules.

// ---------- GET: what the dialog shows -- sales on the invoice now, plus the chosen
// customer's un-invoiced sales (same entity) that could go on it ----------
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser(req)
  if (!isOwner(sessionUser)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const { id } = await params
  const customerId = new URL(req.url).searchParams.get('customer_id')
  const options = await loadMoveOptions(id, customerId)
  if (!options) return NextResponse.json({ error: 'Invoice not found.' }, { status: 404 })
  return NextResponse.json(options)
}

// ---------- POST: apply the move ----------
// body: { customer_id, sale_ids: string[], release_to_invoice_number?: string, reason }
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser(req)
  if (!isOwner(sessionUser)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const { id } = await params
  const body = await req.json().catch(() => ({}))

  const result = await moveInvoice({
    invoiceId: id,
    customerId: String(body.customer_id || ''),
    saleIds: Array.isArray(body.sale_ids) ? body.sale_ids.map(String) : [],
    releaseToInvoiceNumber: body.release_to_invoice_number ? String(body.release_to_invoice_number) : null,
    reason: String(body.reason || ''),
    actor: { id: sessionUser!.id, email: sessionUser!.email, role: sessionUser!.role },
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result)
}
