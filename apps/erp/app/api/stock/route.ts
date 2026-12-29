import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess, isOwner, canEditPage } from '@/lib/auth/session'
import { redactManyForRole } from '@/lib/auth/redact'
import { findDuplicateSerial } from '@/lib/duplicate-serial'
import { logFieldCorrections } from '@/lib/field-corrections'
import { logAuditEvent } from '@/lib/audit-log'
import { parsePagination } from '@/lib/pagination'
import { resolveEntityKey } from '@/lib/invoice-finalize'
import { latestPaymentDatesFromRows } from '@/lib/sale-payment-dates'
import { buildCustomerSummary } from '@/lib/customer-summary'
import { withRetry } from '@/lib/db-retry'


// ---------- GET: list all assets ----------
// Used by Live Stock, Sell/Service unit search, and the main-ERP Stock page + RMA.
export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(sessionUser, ['live_stock', 'new_entry', 'invoices', 'stock'])) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const { searchParams } = new URL(req.url)
  const statusFilter = searchParams.get('status')      // optional
  const search = searchParams.get('search')            // optional (asset number, serial, or SKU code/brand/model/description)
  const sku_id = searchParams.get('sku_id')            // optional
  const id = searchParams.get('id')                    // optional (fetch a single unit by id)
  const source = searchParams.get('source')            // optional exact match, e.g. 'employee_intake'
  const excludeSource = searchParams.get('exclude_source') // optional not-equal, e.g. 'employee_intake'
  const paymentStatusFilter = searchParams.get('payment_status') // optional -- 'pending'/'partial'/'paid', sold tab only
  const pagination = parsePagination(searchParams, 20)

  // Stat-card counts mode: one grouped-aggregate round trip instead of 4-6 separate
  // exact-count queries. The previous version fired up to 4 concurrent count queries
  // (plus 2 more, sequential, for an owner) on every Stock/Live Stock page load --
  // each one a separate connection into the same free-tier connection pool that
  // search/pagination also contends for (see docs/decisions.md, 2026-09-28 stock-perf
  // entry). stock_status_counts() computes every number (including missing-invoice,
  // now a proper NOT EXISTS instead of a fetch-all-ids-then-NOT-IN string) in one
  // query via conditional aggregates.
  if (searchParams.get('counts') === 'true') {
    const { data, error: countsError } = await supabaseAdmin
      .rpc('stock_status_counts', { p_source: source || null, p_exclude_source: excludeSource || null })
      .single()
    if (countsError) return NextResponse.json({ error: countsError.message }, { status: 500 })
    const row = data as any

    const result: Record<string, number> = {
      totalCurrent: row.total_current || 0,
      readyForSale: row.ready_for_sale || 0,
      qcPending: row.qc_pending || 0,
      totalSold: row.total_sold || 0,
    }
    if (isOwner(sessionUser)) {
      result.missingPoCount = row.missing_po || 0
      result.missingInvoiceCount = row.missing_invoice || 0
    }
    return NextResponse.json(result)
  }

  // Sort is opt-in -- callers that don't pass it (Sell/Service pickers, RMA,
  // SearchableItemSelect, pending-tasks) keep today's exact asset_number-ascending
  // order, unchanged. Whitelisted to real, single-column, always-populated fields;
  // sku_code isn't here because it's derived/joined, not reliably orderable.
  const SORTABLE_FIELDS = new Set(['asset_number', 'status', 'created_at', 'sold_at', 'updated_at'])
  const sortParam = searchParams.get('sort')
  const sortField = sortParam && SORTABLE_FIELDS.has(sortParam) ? sortParam : 'asset_number'
  const sortAscending = searchParams.get('order') !== 'desc'

  // Month/Year filter -- year anchors the filter (a bare month with no year is
  // ignored), month optionally narrows it to one calendar month within that year.
  // date_field picks which column it applies to: Current tab filters by when the unit
  // was entered (created_at), Sold tab by when it was sold (sold_at).
  const DATE_FILTER_FIELDS = new Set(['created_at', 'sold_at'])
  const dateFieldParam = searchParams.get('date_field')
  const dateField = dateFieldParam && DATE_FILTER_FIELDS.has(dateFieldParam) ? dateFieldParam : 'created_at'
  const monthParam = searchParams.get('month')
  const yearParam = searchParams.get('year')

  const year = yearParam ? parseInt(yearParam, 10) : NaN
  let dateFrom: string | null = null
  let dateTo: string | null = null
  if (!Number.isNaN(year)) {
    const month = monthParam ? parseInt(monthParam, 10) : null
    dateFrom = month ? `${year}-${String(month).padStart(2, '0')}-01` : `${year}-01-01`
    const toYear = month ? (month === 12 ? year + 1 : year) : year + 1
    const toMonth = month ? (month === 12 ? 1 : month + 1) : 1
    dateTo = `${toYear}-${String(toMonth).padStart(2, '0')}-01`
  }

  // One trip (stock_page, supabase/migrations/20261229_search_page_functions.sql):
  // the matching units, shaped exactly like the old select with its
  // purchase_order_items -> purchase_orders / sku_master embed (a LEFT join: legacy-
  // door rows have no PO item and must still show), sorted (rows with no value for
  // the sort field sink to the bottom either way; then sold_recorded_at desc, so
  // units sold the same day show the one entered last on top; then id, so pages
  // never overlap) and paged -- plus every lookup the flattening below needs. Before,
  // this was search lookups, the list, then two rounds of enrichment, each a ~60 ms
  // trip from Vercel to the office database.
  //
  // A search term matches the unit's asset/serial number, its SKU (code, brand,
  // model, description, or any template spec value like "16GB"/"i5"), or the
  // customer/invoice number of a sale of it. The matching runs in the database, so a
  // broad term no longer builds an id list too long for the request URL.
  const statuses = statusFilter ? statusFilter.split(',').map((x) => x.trim()) : null
  const { data: pageData, error } = await withRetry(() => supabaseAdmin.rpc('stock_page', {
    p_statuses: statuses,
    p_search: search || null,
    p_payment_status: paymentStatusFilter || null,
    p_sku_id: sku_id || null,
    p_id: id || null,
    p_source: source || null,
    p_exclude_source: excludeSource || null,
    p_date_field: dateField,
    p_date_from: dateFrom,
    p_date_to: dateTo,
    p_sort: sortField,
    p_sort_asc: sortAscending,
    p_offset: pagination ? pagination.from : 0,
    p_limit: pagination ? pagination.to - pagination.from + 1 : null,
  }))

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  const pg = (pageData || {}) as any
  const assets: any[] = pg.rows || []
  const count: number = Number(pg.total) || 0

  // Purchased-as SKU for rows with no PO item, every current_sku_id override (which
  // always wins, see lib/effective-sku.ts), and bundled accessories' names -- the
  // function returns all of them in one list.
  const skuById = new Map<string, any>((pg.skus || []).map((s: any) => [s.id, s]))
  const bundledSkuById = skuById
  const vendorById = new Map<string, any>((pg.vendors || []).map((v: any) => [v.id, v]))
  // A unit currently out for repair keeps whatever asset_ledger.status it already
  // had (repair-job creation never changes it) -- this is the only place that fact
  // is otherwise visible, so surface it as a badge here rather than a stored status.
  const repairJobByAssetId = new Map<string, any>((pg.repair_jobs || []).map((r: any) => [r.asset_id, r.job_number]))
  // Sold units get their sale info merged in (customer, invoice status) -- this is
  // what makes the Sold Stock view usable as a warranty lookup. Live sales only,
  // oldest first: saleByAssetId below keeps the last one per unit, i.e. its current
  // sale -- a unit sold, traded back in and sold again has two live sales.
  const salesRows: any[] = pg.sales || []
  // Digitalbluez's invoicing mode decides the Sold tab's button: "Generate Invoice"
  // (ERP) or "Record Zoho Invoice #" (external) -- same resolution /api/sales does.
  const invoicingModeByKey = new Map<string, string>((pg.profiles || []).map((p: any) => [p.key, p.invoicing_mode]))
  // customer_name is a snapshot frozen at sale creation -- for sales not yet finalized
  // into a GST invoice, prefer the customer's current name; the small identity
  // summary is always current.
  const liveCustomerNameById = new Map<string, any>((pg.customers || []).map((c: any) => [c.id, c.customer_name]))
  const liveCustomerById = new Map<string, any>((pg.customers || []).map((c: any) => [c.id, c]))
  const paymentDateBySaleId = latestPaymentDatesFromRows(pg.payments || [])

  const saleByAssetId = new Map((salesRows || []).map((s: any) => {
    const liveCustomer = s.customer_id ? liveCustomerById.get(s.customer_id) : null
    return [
      s.asset_ledger_id,
      {
        ...(!s.finalized && s.customer_id && liveCustomerNameById.has(s.customer_id)
          ? { ...s, customer_name: liveCustomerNameById.get(s.customer_id) }
          : s),
        customer_summary: liveCustomer ? buildCustomerSummary(liveCustomer) : null,
        bundled_accessories_display: (Array.isArray(s.bundled_accessories) ? s.bundled_accessories : []).map((b: any) => {
          const bsku = bundledSkuById.get(b.accessory_id)
          return { name: bsku?.sku_description || bsku?.full_sku_code || 'Accessory', quantity: b.quantity }
        }),
        payment_date: paymentDateBySaleId.get(s.id) || null,
      },
    ]
  }))

  // Flatten the nested joins into a simpler structure
  const result = (assets || []).map((asset: any) => {
    const item = asset.purchase_order_items
    const po = item?.purchase_orders
    // "Purchased as" -- the historical, as-bought spec (item's sku_master, or the
    // plain sku_id fallback for a no-PO row). Never affected by current_sku_id.
    const purchasedSku = item?.sku_master || skuById.get(asset.sku_id)
    // "Current" -- what this unit effectively is right now. An override (set only by
    // SKU reassignment) always wins; otherwise identical to purchasedSku. See
    // lib/effective-sku.ts for the same precedence rule used everywhere else.
    const sku = asset.current_sku_id ? skuById.get(asset.current_sku_id) : purchasedSku
    const fallbackVendor = vendorById.get(asset.vendor_id)
    const sale = saleByAssetId.get(asset.id)
    return {
      id: asset.id,
      asset_number: asset.asset_number,
      serial_number: asset.serial_number,
      status: asset.status,
      qc_grade: asset.qc_grade,
      qc_status: asset.qc_status,
      reserved_at: asset.reserved_at,
      received_at: asset.received_at,
      sold_at: asset.sold_at,
      created_at: asset.created_at,
      updated_at: asset.updated_at,
      po_id: asset.po_id,
      sku_id: asset.sku_id,
      sku_code: sku?.full_sku_code || '',
      description: sku?.sku_description || '',
      category: sku?.category || null,
      specifications: sku?.specifications || null,
      // Only set when a reassignment has actually happened -- lets the UI show
      // "Purchased as: X" alongside the current spec without cluttering the common
      // case (the vast majority of units, never reassigned) with a redundant field.
      purchased_sku_code: asset.current_sku_id ? (purchasedSku?.full_sku_code || null) : null,
      purchased_description: asset.current_sku_id ? (purchasedSku?.sku_description || null) : null,
      under_repair_job_number: repairJobByAssetId.get(asset.id) || null,
      quantity: item?.quantity ?? 1,
      // A unit back from a customer trade-in costs what we gave for it (its
      // current life), not its original purchase price.
      unit_price: asset.trade_in_value ?? item?.unit_price ?? asset.cost_price,
      traded_in_at: asset.traded_in_at ?? null,
      from_trade_in: !!asset.from_trade_in,
      gst_percentage: item?.gst_percentage ?? asset.gst_percentage,
      line_total: item?.line_total,
      po_number: po?.po_number,
      po_date: po?.po_date,
      vendor_name: asset.trade_in_value != null ? 'Customer trade-in' : po?.vendor_name || fallbackVendor?.company_name,
      purchased_by_type: po?.purchased_by_type || asset.purchased_by_type,
      sale_id: sale?.id,
      customer_id: sale?.customer_id,
      customer_name: sale?.customer_name,
      customer_summary: sale?.customer_summary,
      sale_total: sale?.sale_total,
      invoice_finalized: sale?.finalized,
      invoice_number: sale?.invoice_number,
      invoice_mode: sale ? (invoicingModeByKey.get(resolveEntityKey(sale.payment_account)) === 'external' ? 'external' : 'erp') : undefined,
      payment_status: sale?.payment_status,
      amount_paid: sale?.amount_paid,
      payment_date: sale?.payment_date,
      payment_account: sale?.payment_account,
      bundled_accessories: sale?.bundled_accessories,
      bundled_accessories_display: sale?.bundled_accessories_display,
      original_sold_date: sale?.original_sold_date,
    }
  })

  const redacted = await redactManyForRole(result, 'stock_list', sessionUser.role)
  if (pagination) return NextResponse.json({ data: redacted, total: count ?? 0 })
  return NextResponse.json(redacted)
}

// ---------- PUT: update asset number or serial ----------
export async function PUT(req: NextRequest) {
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(sessionUser, ['live_stock', 'stock'])) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  // Editing (any status) requires the edit grant on whichever page reached this asset --
  // view-only access to Live Stock/Main ERP Stock is not enough, closing a prior gap
  // where a current (unsold) unit's tag/date/notes could be edited by anyone with mere
  // view access.
  if (!isOwner(sessionUser) && !canEditPage(sessionUser, 'live_stock') && !canEditPage(sessionUser, 'stock')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  }

  const body = await req.json()
  const { id, asset_number, serial_number, created_at, notes, confirm_override, reason } = body

  if (!id) {
    return NextResponse.json({ error: 'Asset id is required' }, { status: 400 })
  }

  // Serial number has no DB-level uniqueness constraint -- hard block a correction
  // that would collide with another existing unit's serial, for everyone including
  // the owner (no confirm-and-proceed override). Same reasoning as stock-intake's
  // own duplicate check.
  if (serial_number) {
    const dup = await findDuplicateSerial(serial_number, id)
    if (dup) {
      const statusNote = dup.status === 'sold' ? ' (a SOLD unit)' : ''
      return NextResponse.json({
        error: `Serial "${serial_number}" already exists as ${dup.asset_number || 'an untagged unit'}${statusNote} (status: ${dup.status}, source: ${dup.source}). This change cannot be saved -- check Stock/QC for the existing entry first.`,
        error_code: 'duplicate_serial',
        existing: dup,
      }, { status: 409 })
    }
  }

  // Check current asset status
  const { data: asset, error: fetchErr } = await supabaseAdmin
    .from('asset_ledger')
    .select('status, asset_number, serial_number, created_at, notes')
    .eq('id', id)
    .single()

  if (fetchErr || !asset) {
    return NextResponse.json({ error: 'Asset not found' }, { status: 404 })
  }

  // Only allow editing if asset is NOT sold or invoiced or returned -- unless the owner
  // explicitly overrides with a reason (e.g. correcting a typo'd serial on a real sale,
  // or cleaning up test/debris data that was never a real transaction).
  if (['sold', 'invoiced', 'returned'].includes(asset.status)) {
    const canOverride = isOwner(sessionUser) || canEditPage(sessionUser, 'live_stock') || canEditPage(sessionUser, 'stock')
    if (!canOverride || !confirm_override) {
      return NextResponse.json(
        {
          error: `Cannot edit asset in '${asset.status}' status. Only unsold assets can be edited.`,
          error_code: canOverride ? 'sold_edit_requires_override' : undefined,
        },
        { status: 400 }
      )
    }
    if (!(reason || '').trim()) {
      return NextResponse.json({ error: 'A reason is required to edit a sold/invoiced/returned asset.' }, { status: 400 })
    }
  }

  // Prepare update object
  const updates: any = {}
  if (asset_number !== undefined) updates.asset_number = asset_number
  if (serial_number !== undefined) updates.serial_number = serial_number
  if (created_at !== undefined) updates.created_at = created_at
  if (notes !== undefined) updates.notes = notes

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: 'No fields to update' }, { status: 400 })
  }

  const { error: updateErr } = await supabaseAdmin
    .from('asset_ledger')
    .update(updates)
    .eq('id', id)

  if (updateErr) {
    return NextResponse.json({ error: updateErr.message }, { status: 500 })
  }

  const fieldCorrectionIds = await logFieldCorrections('asset_ledger', id, [
    { field: 'asset_number', oldValue: asset.asset_number, newValue: updates.asset_number ?? asset.asset_number },
    { field: 'serial_number', oldValue: asset.serial_number, newValue: updates.serial_number ?? asset.serial_number },
    ...(created_at !== undefined ? [{ field: 'created_at', oldValue: asset.created_at, newValue: updates.created_at }] : []),
    ...(notes !== undefined ? [{ field: 'notes', oldValue: asset.notes, newValue: updates.notes }] : []),
  ], sessionUser.id, reason || null)

  await logAuditEvent({
    actor: { id: sessionUser.id, email: sessionUser.email, role: sessionUser.role },
    actionType: 'update',
    module: 'stock',
    tableName: 'asset_ledger',
    recordId: id,
    recordLabel: updates.asset_number ?? asset.asset_number ?? asset.serial_number ?? id,
    fieldCorrectionIds,
    reason: reason || null,
  })

  // sales.asset_number/serial_number are snapshots frozen at sale time, not a live join
  // to asset_ledger -- a correction here (typo fix, or filling in a serial that wasn't
  // known yet at sale time) would otherwise leave the Sales Ledger showing the old/blank
  // value forever, with no visible link back to this correction. Propagate the same
  // change into any live (non-voided) linked sale so the two never drift apart.
  if (updates.asset_number !== undefined || updates.serial_number !== undefined) {
    const saleUpdates: Record<string, any> = {}
    if (updates.asset_number !== undefined) saleUpdates.asset_number = updates.asset_number
    if (updates.serial_number !== undefined) saleUpdates.serial_number = updates.serial_number
    const { data: linkedSales } = await supabaseAdmin
      .from('sales')
      .select('id, asset_number, serial_number')
      .eq('asset_ledger_id', id)
      .eq('is_deleted', false)
    for (const sale of linkedSales || []) {
      await supabaseAdmin.from('sales').update(saleUpdates).eq('id', sale.id)
      await logFieldCorrections(
        'sales',
        sale.id,
        [
          ...(updates.asset_number !== undefined ? [{ field: 'asset_number', oldValue: sale.asset_number, newValue: saleUpdates.asset_number }] : []),
          ...(updates.serial_number !== undefined ? [{ field: 'serial_number', oldValue: sale.serial_number, newValue: saleUpdates.serial_number }] : []),
        ],
        sessionUser.id,
        `Propagated from asset correction${reason ? `: ${reason}` : ''}`
      )
    }
  }

  return NextResponse.json({ success: true })
}