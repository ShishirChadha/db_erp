import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, isOwner } from '@/lib/auth/session'
import { logAuditEvent } from '@/lib/audit-log'

// ---------- PUT: owner reorders a PO's line items (drag on the PO page) ----------
// Renumbers line_item_number 1..n in the given order and touches nothing else:
// unlike the draft-only full-replace PUT on /api/purchase-orders/[id], the line
// rows (and every asset_ledger / stock_movements row pointing at them by id)
// stay exactly as they are, so this is safe at any status but cancelled.
// line_item_number is display order only (no constraint, no trigger); new lines
// added later still go to max+1. The Purchase Invoice view reads the same live
// numbering, so it follows the new order too.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const sessionUser = await getSessionUser(req)
  if (!isOwner(sessionUser)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  const { id: poId } = await params

  const body = await req.json().catch(() => ({}))
  const itemIds: unknown = body?.item_ids
  if (!Array.isArray(itemIds) || itemIds.some((x) => typeof x !== 'string')) {
    return NextResponse.json({ error: 'item_ids must be a list of line item ids.' }, { status: 400 })
  }

  const { data: po } = await supabaseAdmin.from('purchase_orders').select('po_status, po_number').eq('id', poId).maybeSingle()
  if (!po) return NextResponse.json({ error: 'Purchase Order not found' }, { status: 404 })
  if (po.po_status === 'cancelled') return NextResponse.json({ error: 'A cancelled PO cannot be edited.' }, { status: 400 })

  const { data: items, error: itemsErr } = await supabaseAdmin
    .from('purchase_order_items').select('id, line_item_number').eq('po_id', poId)
  if (itemsErr) return NextResponse.json({ error: itemsErr.message }, { status: 500 })

  // Must be exactly this PO's lines, each once -- a stale page (a line added or
  // removed meanwhile) is refused rather than half-applied.
  const ids = itemIds as string[]
  const current = new Map((items || []).map((i) => [i.id, i.line_item_number as number | null]))
  if (ids.length !== current.size || new Set(ids).size !== ids.length || ids.some((x) => !current.has(x))) {
    return NextResponse.json({ error: 'The PO\'s lines changed since the page was loaded -- refresh and try again.' }, { status: 409 })
  }

  const changes = ids.map((id, i) => ({ id, from: current.get(id) ?? null, to: i + 1 })).filter((c) => c.from !== c.to)
  for (const c of changes) {
    const { error } = await supabaseAdmin.from('purchase_order_items').update({ line_item_number: c.to }).eq('id', c.id).eq('po_id', poId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }

  if (changes.length) {
    await logAuditEvent({
      actor: { id: sessionUser.id, email: sessionUser.email, role: sessionUser.role },
      actionType: 'update',
      module: 'purchase_orders',
      tableName: 'purchase_order_items',
      recordId: poId,
      recordLabel: po.po_number,
      reason: 'Line items reordered',
      metadata: { line_numbers: changes.map((c) => ({ id: c.id, from: c.from, to: c.to })) },
    })
  }
  return NextResponse.json({ success: true, changed: changes.length })
}
