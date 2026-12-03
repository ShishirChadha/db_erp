import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess, isOwner } from '@/lib/auth/session'
import { logAuditEvent } from '@/lib/audit-log'
import { resolveEffectiveSkuId } from '@/lib/effective-sku'
import { latestPaymentDatesBySaleId } from '@/lib/sale-payment-dates'
import { RE_QC_STATUSES, CHECK_BY_KEY } from '@/lib/qc-agent/checklist'

// ---------- GET: asset detail + existing QC checklist ----------
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params

  // This route uses supabaseAdmin (service role, bypasses RLS), so it must
  // enforce staff-only access itself -- getSessionUser() resolves to null for
  // anyone without an active `profiles` row, which is exactly a staff check
  // (web customers only ever have a `customer_profiles` row).
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(sessionUser, ['live_stock', 'stock'])) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const { data: asset, error: assetErr } = await supabaseAdmin
    .from('asset_ledger')
    .select(`
      id, asset_number, serial_number, status, created_at, notes,
      qc_grade, qc_status, qc_notes, qc_by, qc_at,
      warranty_type, warranty_start_date, warranty_duration_months, warranty_expiry_date,
      battery_health_percent, estimated_backup_hours, storage_health_percent,
      screen_condition, keyboard_condition, body_condition, included_accessories,
      po_id, po_item_id, sku_id, current_sku_id, vendor_id, cost_price, trade_in_value, traded_in_at,
      purchase_order_items (
        unit_price, base_price, gst_percentage, gst_amount, cgst_amount, sgst_amount, igst_amount, line_total,
        sku_master ( full_sku_code, sku_description, category, brand, model_name, specifications ),
        purchase_orders ( po_number, vendor_name )
      )
    `)
    .eq('id', id)
    .single()

  if (assetErr || !asset) {
    return NextResponse.json({ error: 'Asset not found' }, { status: 404 })
  }

  // PO number / vendor / unit cost -- owner-only, same redaction rule as everywhere
  // else in the app (CLAUDE.md: cost/vendor/margin never shown to employees). Legacy-
  // door rows (no purchase_order_items link) fall back to asset_ledger's own
  // vendor_id/cost_price, same fallback /api/stock already uses.
  let purchaseInfo: {
    po_number: string | null; vendor_name: string | null; unit_price: number | null
    gst_percentage: number | null; cgst_amount: number | null; sgst_amount: number | null
    igst_amount: number | null; gst_amount: number | null; total: number | null
  } | null = null
  if (isOwner(sessionUser)) {
    const poItem = (asset as any).purchase_order_items
    const po = poItem?.purchase_orders
    let vendorName: string | null = po?.vendor_name || null
    if (!vendorName && asset.vendor_id) {
      const { data: vendor } = await supabaseAdmin.from('vendors').select('company_name').eq('id', asset.vendor_id).maybeSingle()
      vendorName = vendor?.company_name || null
    }
    // Back from a customer trade-in: its cost now is what we gave for it.
    const tradeIn = (asset as any).trade_in_value != null
    purchaseInfo = {
      po_number: po?.po_number || null,
      vendor_name: tradeIn ? 'Customer trade-in' : vendorName,
      unit_price: tradeIn ? Number((asset as any).trade_in_value) : poItem?.unit_price ?? asset.cost_price ?? null,
      // Tax split exists only on a real PO line; legacy/trade-in units have base cost only.
      ...(() => {
        const n = (v: any) => (v == null ? null : Number(v))
        if (tradeIn || !poItem) return { gst_percentage: null, cgst_amount: null, sgst_amount: null, igst_amount: null, gst_amount: null, total: null }
        return {
          gst_percentage: n(poItem.gst_percentage), cgst_amount: n(poItem.cgst_amount), sgst_amount: n(poItem.sgst_amount),
          igst_amount: n(poItem.igst_amount), gst_amount: n(poItem.gst_amount), total: n(poItem.line_total),
        }
      })(),
    }
  }

  // Legacy-door rows have no purchase_order_items link -- fall back to the SKU
  // directly referenced on the ledger row itself. This is still the AS-PURCHASED
  // spec at this point -- current_sku_id (below) is resolved separately.
  if (!(asset as any).purchase_order_items && asset.sku_id) {
    const { data: sku } = await supabaseAdmin
      .from('sku_master')
      .select('full_sku_code, sku_description, category, brand, model_name, specifications')
      .eq('id', asset.sku_id)
      .single()
    if (sku) (asset as any).purchase_order_items = { sku_master: sku }
  }

  // If this unit was reassigned after purchase (Change SKU), swap in its CURRENT
  // effective spec as the primary `purchase_order_items.sku_master` the page reads,
  // and preserve the as-purchased one separately as `purchased_sku` so the page can
  // show both instead of silently losing the purchase history from view.
  // This route's own purchase_order_items join only selects sku_master, not sku_id,
  // so resolveEffectiveSkuId's PO-item fallback isn't reachable here -- asset.sku_id
  // alone is already a reliable stand-in (confirmed always populated and equal to the
  // PO item's original sku_id at creation time, see lib/effective-sku.ts).
  const effectiveSkuId = resolveEffectiveSkuId({ sku_id: asset.sku_id, current_sku_id: asset.current_sku_id })
  if (asset.current_sku_id && effectiveSkuId) {
    (asset as any).purchased_sku = (asset as any).purchase_order_items?.sku_master || null
    const { data: currentSku } = await supabaseAdmin
      .from('sku_master')
      .select('full_sku_code, sku_description, category, brand, model_name, specifications')
      .eq('id', effectiveSkuId)
      .single()
    if (currentSku) (asset as any).purchase_order_items = { sku_master: currentSku }
  }

  const { data: checks } = await supabaseAdmin
    .from('asset_qc_checks')
    .select('id, check_item, result, notes, checked_at')
    .eq('asset_id', id)
    .order('checked_at', { ascending: true })

  // Surfaced so the asset detail page can show a "Sale Details" summary (and offer an
  // edit panel) for sold/invoiced/returned units without a second round trip.
  let saleId: string | null = null
  let saleSummary: {
    customer_name: string | null
    sale_base_price: number | null
    sale_gst: number | null
    sale_total: number | null
    payment_status: string | null
    amount_paid: number | null
    payment_date: string | null
    payment_account: string | null
    bundled_accessories_display: { name: string; quantity: number; unit_price: number }[]
  } | null = null
  if (['sold', 'invoiced', 'returned'].includes(asset.status)) {
    const { data: saleRow } = await supabaseAdmin
      .from('sales')
      .select('id, customer_name, sale_base_price, sale_gst, sale_total, payment_status, amount_paid, payment_account, bundled_accessories')
      .eq('asset_ledger_id', id)
      .eq('is_deleted', false)
      // Newest live sale -- a traded-in unit sold again has two.
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    saleId = saleRow?.id ?? null
    if (saleRow) {
      // "Payment date" here is the same "latest installment" definition Sales
      // Ledger/Stock/Sold Accessories already use, not sales.created_at.
      const paymentDateBySaleId = await latestPaymentDatesBySaleId([saleRow.id])
      // Bundled accessories are stored inline on the sale row (sales.bundled_accessories
      // JSONB: [{accessory_id, quantity}]) -- resolve each to a display name, same
      // pattern as /api/sales and /api/stock.
      const bundled = Array.isArray(saleRow.bundled_accessories) ? saleRow.bundled_accessories : []
      const bundledIds = [...new Set(bundled.map((b: any) => b.accessory_id).filter(Boolean))]
      const { data: bundledSkus } = bundledIds.length
        ? await supabaseAdmin.from('sku_master').select('id, full_sku_code, sku_description').in('id', bundledIds)
        : { data: [] as any[] }
      const bundledSkuById = new Map((bundledSkus || []).map((s: any) => [s.id, s]))
      saleSummary = {
        customer_name: saleRow.customer_name,
        sale_base_price: saleRow.sale_base_price,
        sale_gst: saleRow.sale_gst,
        sale_total: saleRow.sale_total,
        payment_status: saleRow.payment_status,
        amount_paid: saleRow.amount_paid,
        payment_date: paymentDateBySaleId.get(saleRow.id) || null,
        payment_account: saleRow.payment_account,
        bundled_accessories_display: bundled.map((b: any) => {
          const bsku = bundledSkuById.get(b.accessory_id)
          return { name: bsku?.sku_description || bsku?.full_sku_code || 'Accessory', quantity: b.quantity, unit_price: b.unit_price || 0 }
        }),
      }
    }
  }

  // vendor_id/cost_price, and purchase_order_items.unit_price/purchase_orders, were
  // only selected to compute purchase_info above -- strip them from the raw asset
  // spread so a non-owner response never carries cost/vendor data regardless of this
  // route's own gating bugs (purchase_info itself is already null for non-owners).
  const { vendor_id: _vendorId, cost_price: _costPrice, trade_in_value: _tradeInValue, ...assetWithoutCostFields } = asset as any
  if (assetWithoutCostFields.purchase_order_items) {
    const { unit_price: _unitPrice, base_price: _bp, gst_percentage: _gp, gst_amount: _ga, cgst_amount: _ca, sgst_amount: _sa, igst_amount: _ia, line_total: _lt, purchase_orders: _po, ...restPoItem } = assetWithoutCostFields.purchase_order_items
    assetWithoutCostFields.purchase_order_items = restPoItem
  }

  return NextResponse.json({ ...assetWithoutCostFields, checks: checks || [], sale_id: saleId, sale_summary: saleSummary, purchase_info: purchaseInfo })
}

// ---------- PUT: submit QC checklist + grade, transition status ----------
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params

  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(sessionUser, ['live_stock', 'stock'])) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const { data: asset } = await supabaseAdmin
    .from('asset_ledger')
    .select('status, qc_status, warranty_type, warranty_start_date')
    .eq('id', id)
    .single()

  // Any unit physically with us can be (re-)QC'd -- a stocked unit re-tested
  // with Auto Test included. Out on rent / reserved / sold / scrapped cannot.
  if (!asset || !RE_QC_STATUSES.includes(asset.status)) {
    return NextResponse.json(
      { error: `Cannot QC an asset in '${asset?.status}' status` },
      { status: 400 }
    )
  }

  const body = await req.json()
  const {
    checks, qc_grade, qc_notes,
    battery_health_percent, estimated_backup_hours, storage_health_percent,
    screen_condition, keyboard_condition, body_condition, included_accessories,
    warranty_duration_months,
  } = body as {
    checks: { check_item: string; result: 'pass' | 'fail' | 'na'; notes?: string }[]
    partial?: boolean
    skipped?: string[]
    qc_grade: string | null
    qc_notes: string | null
    battery_health_percent?: number | null
    estimated_backup_hours?: number | null
    storage_health_percent?: number | null
    screen_condition?: string | null
    keyboard_condition?: string | null
    body_condition?: string | null
    included_accessories?: string | null
    warranty_duration_months?: number | null
  }

  if (storage_health_percent != null && !(Number.isInteger(storage_health_percent) && storage_health_percent >= 0 && storage_health_percent <= 100)) {
    return NextResponse.json({ error: 'SSD health must be a whole number from 0 to 100' }, { status: 400 })
  }

  // A PARTIAL QC (owner decision 2026-12-03): the engineer skipped some checks
  // to get the unit into the ERP now and finish QC later. Skipped checks are
  // never saved as passed, and a partial QC never puts a unit on sale.
  const partial = body?.partial === true
  const skipped: string[] = Array.isArray(body?.skipped) ? body.skipped.filter((x: unknown) => typeof x === 'string').slice(0, 200) : []
  const checkList = Array.isArray(checks) ? checks : []
  if (checkList.some((c) => !['pass', 'fail', 'na'].includes(c?.result) || typeof c?.check_item !== 'string')) {
    return NextResponse.json({ error: 'Each check needs a name and a result of pass, fail or N/A' }, { status: 400 })
  }
  if (checkList.length === 0 && !partial) {
    return NextResponse.json({ error: 'At least one checklist item is required' }, { status: 400 })
  }

  // A full QC replaces the prior checklist. A partial one only replaces the
  // checks it actually answered: whatever was answered before for a skipped
  // check stays on the report until it is checked again.
  if (partial) {
    if (checkList.length) {
      await supabaseAdmin.from('asset_qc_checks').delete().eq('asset_id', id).in('check_item', checkList.map((c) => c.check_item))
    }
  } else {
    await supabaseAdmin.from('asset_qc_checks').delete().eq('asset_id', id)
  }

  const { error: insertErr } = checkList.length === 0 ? { error: null } : await supabaseAdmin.from('asset_qc_checks').insert(
    checkList.map((c) => ({
      asset_id: id,
      check_item: c.check_item,
      result: c.result,
      notes: c.notes || null,
      checked_by: sessionUser.id,
    }))
  )
  if (insertErr) return NextResponse.json({ error: insertErr.message }, { status: 500 })

  const anyFail = checkList.some((c) => c.result === 'fail')
  // A partial re-test of a unit that already passed a full QC keeps 'passed':
  // its earlier answers for the skipped checks are still on the report.
  // Exception (owner decision 2026-12-03): when the ONLY skipped check is
  // "Windows up to date", the unit counts as passed and may go on sale --
  // updates can be done later without re-testing the hardware.
  const onlyUpdatesSkipped = partial && skipped.length > 0 && skipped.every((l) => l === CHECK_BY_KEY.windows_updates.label)
  const counted = !partial || onlyUpdatesSkipped
  const qcStatus = anyFail ? 'failed' : counted ? 'passed' : asset.qc_status === 'passed' ? 'passed' : 'in_progress'
  // A re-QC that passes keeps a unit already on sale on sale; a fail always
  // takes it off sale (faulty). A partial QC never promotes a unit: a new one
  // stays qc_pending (not sellable), anything else keeps its status.
  const newStatus = anyFail ? 'faulty' : !counted ? asset.status : asset.status === 'ready_for_sale' ? 'ready_for_sale' : 'qc_passed'

  // The compute_warranty_expiry trigger only fires off warranty_start_date +
  // warranty_duration_months -- set a start date (today, if none already on
  // file) whenever a duration is being recorded, so warranty_expiry_date
  // actually gets computed rather than silently staying NULL.
  const warrantyUpdate: Record<string, unknown> = {}
  if (warranty_duration_months !== undefined) {
    warrantyUpdate.warranty_duration_months = warranty_duration_months
    if (warranty_duration_months != null) {
      warrantyUpdate.warranty_start_date = asset.warranty_start_date || new Date().toISOString().slice(0, 10)
      if (!asset.warranty_type) warrantyUpdate.warranty_type = 'in_house'
    }
  }

  const { error: updateErr } = await supabaseAdmin
    .from('asset_ledger')
    .update({
      qc_grade: qc_grade || null,
      qc_status: qcStatus,
      qc_notes: qc_notes || null,
      qc_by: sessionUser.id,
      qc_at: new Date().toISOString(),
      status: newStatus,
      battery_health_percent: battery_health_percent ?? null,
      estimated_backup_hours: estimated_backup_hours ?? null,
      // Omitted (undefined) leaves it as it was -- older callers don't send it.
      ...(storage_health_percent !== undefined ? { storage_health_percent } : {}),
      screen_condition: screen_condition || null,
      keyboard_condition: keyboard_condition || null,
      body_condition: body_condition || null,
      included_accessories: included_accessories || null,
      ...warrantyUpdate,
    })
    .eq('id', id)

  if (updateErr) return NextResponse.json({ error: updateErr.message }, { status: 500 })

  await logAuditEvent({
    actor: { id: sessionUser.id, email: sessionUser.email, role: sessionUser.role },
    actionType: 'status_change',
    module: 'stock',
    tableName: 'asset_ledger',
    recordId: id,
    metadata: { from: asset.status, to: newStatus, qc_status: qcStatus, qc_grade: qc_grade || null, ...(partial ? { partial: true, skipped } : {}) },
  })

  return NextResponse.json({ success: true, qc_status: qcStatus, status: newStatus })
}
