import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { createShareLink, whatsappNumber } from '@/lib/assistant/share'
import { buildWhatsAppDirectLink, buildWhatsAppShareLink } from '@/lib/marketing/share-links'

// Share a customer ledger PDF on WhatsApp: the browser builds the PDF (the
// same one "Download PDF" saves), posts it here, and it goes to the private
// `documents` bucket behind a 30-day digitalbluez.com/d/<code> link -- the
// same mechanism as PI/quotation sharing (lib/assistant/share.ts). Nothing is
// sent automatically; the returned wa.me links pre-fill the message.
const MAX_BYTES = 8 * 1024 * 1024

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(sessionUser, 'customers')) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const { id } = await params

  const { data: customer } = await supabaseAdmin
    .from('customers').select('id, customer_name, phone').eq('id', id).maybeSingle()
  if (!customer) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })

  const form = await req.formData().catch(() => null)
  const file = form?.get('pdf')
  const period = String(form?.get('period') || '').slice(0, 80)
  const closing = String(form?.get('closing') || '').slice(0, 40)
  if (!(file instanceof Blob) || file.size === 0) return NextResponse.json({ error: 'No PDF received.' }, { status: 400 })
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'The PDF is too large to share.' }, { status: 400 })
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (String.fromCharCode(...bytes.slice(0, 5)) !== '%PDF-') return NextResponse.json({ error: 'That is not a PDF.' }, { status: 400 })

  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)
  const path = `ledger-shares/${customer.id}/Statement-${stamp}.pdf`
  const { error: upErr } = await supabaseAdmin.storage.from('documents')
    .upload(path, bytes, { contentType: 'application/pdf', upsert: true })
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })

  let link: string
  try {
    link = await createShareLink({ storagePath: path, title: 'Statement of Account', customerId: customer.id, createdBy: sessionUser.id })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not create the link.' }, { status: 500 })
  }

  const message =
    `Dear ${customer.customer_name || 'Customer'},\n\n` +
    `Please find your statement of account${period ? ` for ${period}` : ''}` +
    `${closing ? ` (closing balance ₹${closing})` : ''}:\n${link}\n\n` +
    `Thank you,\nDigitalbluez`
  const phone = whatsappNumber(customer.phone)
  return NextResponse.json({
    link,
    whatsapp_to_customer: phone ? buildWhatsAppDirectLink(phone, message) : null,
    whatsapp_pick_chat: buildWhatsAppShareLink(message),
  })
}
