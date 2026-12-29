import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess, isOwner } from '@/lib/auth/session'
import { resolveEntityKey } from '@/lib/invoice-finalize'
import { parsePagination } from '@/lib/pagination'
import { latestPaymentDatesFromRows, paymentAccountSplitsFromRows } from '@/lib/sale-payment-dates'
import { resolveEffectiveSkuId } from '@/lib/effective-sku'
import { buildCustomerSummary } from '@/lib/customer-summary'
import { withRetry } from '@/lib/db-retry'

// ---------- GET: the full Sales ledger (every sale, unit + accessory) ----------
// This is the transactional/financial view (payment state, incentive attribution),
// distinct from the Sold Stock tab on the Stock page (inventory/warranty view). Both
// read from the same `sales` table. View requires the 'sales' page grant; finalize/void
// stay owner-only (see [id]/finalize, [id]/void, finalize-batch, record-external-invoice).
export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUser(req)
  if (!hasPageAccess(sessionUser, 'sales')) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const { searchParams } = new URL(req.url)
  const paymentStatus = searchParams.get('payment_status')
  // 'not paid' (pending or partial) without enumerating both -- used by Pending
  // Tasks, which previously fetched every sale ever just to filter this client-side.
  const paymentStatusNe = searchParams.get('payment_status_ne')
  const receivedInto = searchParams.get('received_into')
  const search = searchParams.get('search')
  // Exact pin to one customer -- from the search-suggestion dropdown (click a
  // suggested sale to see everything for that customer, not just whatever still
  // matches the typed text). Takes priority over `search` when both are present.
  const customerId = searchParams.get('customer_id')
  // 'YYYY-MM' -- translated into an inclusive effective_sale_date range below, the
  // same column the ledger already sorts/displays by (so "September" means every
  // sale that visually shows as September, including a replacement's original date).
  const month = searchParams.get('month')
  let monthStart: string | null = null
  let monthEnd: string | null = null
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const [y, m] = month.split('-').map(Number)
    monthStart = `${month}-01`
    const lastDay = new Date(y, m, 0).getDate()
    monthEnd = `${month}-${String(lastDay).padStart(2, '0')}`
  }
  const finalized = searchParams.get('finalized') // optional 'true'/'false' -- e.g. "Awaiting Invoice" filter
  const sortKey = searchParams.get('sort')
  const sortDir = searchParams.get('dir') === 'desc' ? -1 : 1
  // Mirrors the Vendors page's "Show deleted" toggle -- the ledger's normal view is
  // always active (non-voided) sales; passing voided=true instead shows ONLY voided
  // ones (an audit/reference view of what was corrected and why), never both mixed
  // together, so a voided sale never silently reappears in the operational view.
  const voided = searchParams.get('voided') === 'true'
  const pagination = parsePagination(searchParams)

  // Search matching (snapshot customer name, the customer's CURRENT name/contact,
  // asset/serial/invoice number, an exact amount, the item's SKU text, a repair job
  // number, a pasted Sale ID) is one SQL definition, sales_matches_search() (see
  // supabase/migrations/20261229_search_page_functions.sql), shared by the list, the
  // stat counts and the total -- so they can't disagree, and a broad term ("lenovo")
  // no longer builds an id list too long for the request URL.
  const pageArgs = {
    p_voided: voided,
    p_payment_status: paymentStatus || null,
    p_payment_status_ne: paymentStatusNe || null,
    p_payment_account: receivedInto || null,
    p_customer_id: customerId || null,
    p_date_from: monthStart,
    p_date_to: monthEnd,
    p_search: search || null,
  }

  // Customers Owed Money mode: two cases where money is owed back that nothing else
  // surfaces -- (a) a live sale that's overpaid (amount_paid > sale_total, e.g. a
  // confirmed replacement top-up overshoot) and (b) a voided sale that still shows a
  // paid amount (a customer return with no refund mechanism -- see lib/rma.ts). Used
  // by Pending Tasks. Case (a) needs a column-vs-column comparison PostgREST can't
  // express directly, so it's bounded to `payment_status = 'paid'` sales (the only
  // state where amount_paid could exceed sale_total) and filtered in JS -- this stays
  // small because an overpayment is meant to be a rare confirmed exception, not a
  // routine state, same "naturally-bounded queue" reasoning as this route's other
  // owner-only Pending Tasks modes.
  if (searchParams.get('credit_owed') === 'true') {
    if (!isOwner(sessionUser)) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const [{ data: paidSales }, { data: voidedPaidSales }, { data: resolvedRefunds }, { data: resolvedCredits }] = await Promise.all([
      withRetry(() =>
        supabaseAdmin
          .from('sales')
          .select('id, customer_name, sale_total, amount_paid, is_deleted, created_at')
          .eq('is_deleted', false)
          .eq('payment_status', 'paid')
          .order('created_at', { ascending: false })
          .limit(500)
      ),
      withRetry(() =>
        supabaseAdmin
          .from('sales')
          .select('id, customer_name, sale_total, amount_paid, is_deleted, created_at')
          .eq('is_deleted', true)
          .gt('amount_paid', 0.5)
          .order('created_at', { ascending: false })
          .limit(500)
      ),
      withRetry(() => supabaseAdmin.from('sale_refunds').select('sale_id')),
      withRetry(() => supabaseAdmin.from('customer_credit_ledger').select('sale_id').not('sale_id', 'is', null)),
    ])

    // A voided return already resolved with a Refund or Credit Note (see
    // lib/rma.ts's processCustomerReturn) is no longer an open liability -- drop it
    // from this list the moment it's resolved, instead of leaving it here forever.
    const resolvedSaleIds = new Set([
      ...(resolvedRefunds || []).map((r: any) => r.sale_id),
      ...(resolvedCredits || []).map((r: any) => r.sale_id),
    ])
    const unresolvedVoidedPaid = (voidedPaidSales || []).filter((s: any) => !resolvedSaleIds.has(s.id))

    const overpaidLive = (paidSales || []).filter((s: any) => Number(s.amount_paid) > Number(s.sale_total) + 0.5)
    const combined = [...overpaidLive, ...unresolvedVoidedPaid]
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))

    return NextResponse.json({
      data: combined.slice(0, 8),
      total: overpaidLive.length + unresolvedVoidedPaid.length,
    })
  }

  // Stat-card counts mode: SQL exact counts for the same filters the ledger's stat
  // cards use (search/payment_status/received_into, never `finalized` -- matches
  // sales/page.tsx's fetchStats, which deliberately omits it so Pending/Partial/
  // Awaiting Invoice always count across both finalized states). Replaces an
  // unpaginated select('*') + JS .filter().length that silently plateaued at
  // PostgREST's row cap as the ledger grew.
  if (searchParams.get('counts') === 'true') {
    // One query for all four counts and both sums (sales_ledger_stats), over the same
    // search definition as the list -- so a search's total under the table always
    // covers exactly the rows it shows.
    const { data: statsRows, error: statsError } = await withRetry(() => supabaseAdmin.rpc('sales_ledger_stats', pageArgs))
    if (statsError) return NextResponse.json({ error: statsError.message }, { status: 500 })
    const row = (statsRows as any[] | null)?.[0]
    return NextResponse.json({
      totalCount: Number(row?.total_count) || 0,
      pendingCount: Number(row?.pending_count) || 0,
      partialCount: Number(row?.partial_count) || 0,
      awaitingInvoiceCount: Number(row?.awaiting_invoice_count) || 0,
      sumSaleTotal: Number(row?.sum_sale_total) || 0,
      sumAmountPaid: Number(row?.sum_amount_paid) || 0,
    })
  }

  // Several sortable columns (description/RAM/SSD/bundle/customer display name/
  // payment date) are resolved from joins/enrichment below, not real columns on
  // `sales` -- sorting by one of those still requires the full filtered set in
  // memory so pagination stays correct across pages. But most page loads (the
  // default view, or a sort on a plain native column) don't need that: for those,
  // paginate in SQL so the enrichment batches below only ever run over the current
  // page's rows instead of the whole ledger, which is what let this endpoint's
  // cost grow forever with total sales history rather than with page size.
  const NATIVE_SORT_COLUMNS: Record<string, string> = {
    // effective_sale_date (generated, coalesce(original_sold_date, sale_date)) so a
    // replacement's new sale sorts alongside whichever date it actually displays as
    // "sold" (its original sale date when set), not its own sale_date -- see the
    // 2026-09-30 migration.
    sale_date: 'effective_sale_date',
    sale_total: 'sale_total',
    payment_status: 'payment_status',
    amount_paid: 'amount_paid',
    payment_account: 'payment_account',
    sold_by: 'sold_by',
    invoice: 'invoice_number',
  }
  const nativeSortColumn = sortKey ? NATIVE_SORT_COLUMNS[sortKey] : undefined
  const paginateInSql = !!pagination && (!sortKey || !!nativeSortColumn)

  // One trip: the page's rows (filtered, sorted -- the effective_sale_date sort ties
  // are broken by created_at desc, "newest entered on top" -- and paged) plus every
  // row the enrichment below needs. Before, this was the list query and then 3 more
  // rounds of lookups, each a ~60 ms trip from Vercel to the office database.
  const { data: pageData, error } = await withRetry(() => supabaseAdmin.rpc('sales_ledger_page', {
    ...pageArgs,
    p_finalized: finalized === 'true' ? true : finalized === 'false' ? false : null,
    p_sort: nativeSortColumn || null,
    p_sort_asc: sortDir === 1,
    p_offset: paginateInSql && pagination ? pagination.from : 0,
    p_limit: paginateInSql && pagination ? pagination.to - pagination.from + 1 : null,
  }))
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })
  const pg = (pageData || {}) as any
  const data: any[] = pg.rows || []
  const count: number = Number(pg.total) || 0

  // customer_name is a snapshot frozen at sale creation. For sales not yet finalized
  // into a GST invoice, prefer the customer's current name/details instead -- an
  // owner correcting incomplete/wrong info an employee entered (e.g. missing company
  // address) should see it reflected here immediately rather than only on the next
  // sale. Finalized sales keep their frozen snapshot untouched (legal GST record).
  // The small disambiguation summary (type/contact/address/source, see
  // lib/customer-summary.ts) is always live, for every sale.
  const customers: any[] = pg.customers || []
  const liveNameById = new Map<string, any>(customers.map((c: any) => [c.id, c.customer_name]))
  const customerSummaryById = new Map<string, any>(customers.map((c: any) => [c.id, buildCustomerSummary(c)]))
  // Per-sale invoicing mode (Zoho transition): resolve each sale's entity from its
  // payment_account and tag it 'erp' or 'external' so the ledger UI shows the right
  // action -- "Generate Invoice" (ERP) vs "Record Zoho Invoice #" (external).
  const modeByKey = new Map<string, any>((pg.profiles || []).map((p: any) => [p.key, p.invoicing_mode]))
  // Product description: accessory sales point at sku_master directly via
  // accessory_id; unit sales go asset_ledger_id -> its EFFECTIVE (current) sku_id --
  // resolveEffectiveSkuId prefers current_sku_id (set only by a post-purchase SKU
  // reassignment) over the as-purchased spec, so a sale describes what was actually
  // sold. The function returns every candidate SKU (current, as-purchased, bundled,
  // bundle children), so one map serves all of them.
  const skuIdByAssetLedgerId = new Map<string, any>((pg.assets || []).map((a: any) => [a.id, resolveEffectiveSkuId(a)]))
  const skuById = new Map<string, any>((pg.skus || []).map((s: any) => [s.id, s]))
  const bundledSkuById = skuById
  // Repair-derived and rental-derived sales have no sku_master row -- their display
  // text comes from the linked repair job / agreement.
  const repairJobById = new Map<string, any>((pg.repair_jobs || []).map((r: any) => [r.id, r]))
  const rentalAgreementById = new Map<string, any>((pg.rental_agreements || []).map((r: any) => [r.id, r]))
  // invoice_id resolves to the invoice's own invoice_date (ERP-generated or
  // Zoho-recorded) -- distinct from sale_date, which is when the item itself was sold.
  const invoiceDateById = new Map<string, any>((pg.invoices || []).map((i: any) => [i.id, i.invoice_date]))
  const invoiceGrandTotalById = new Map<string, any>((pg.invoices || []).map((i: any) => [i.id, i.grand_total]))
  // Only the voided view gets these: what happened to the money (Refund/Credit Note)
  // -- see lib/rma.ts's processCustomerReturn.
  const refundBySaleId = new Map<string, any>((pg.refunds || []).map((r: any) => [r.sale_id, r]))
  const creditBySaleId = new Map<string, any>((pg.credits || []).map((r: any) => [r.sale_id, r]))
  // "Payment Date" (latest installment) and the per-account split of what was paid.
  const paymentDateBySaleId = latestPaymentDatesFromRows(pg.payments || [])
  const paymentSplitBySaleId = paymentAccountSplitsFromRows(pg.payments || [])

  const result = (data || []).map((s: any) => {
    const withName = !s.finalized && s.customer_id && liveNameById.has(s.customer_id)
      ? { ...s, customer_name: liveNameById.get(s.customer_id) }
      : { ...s }
    withName.customer_summary = s.customer_id ? customerSummaryById.get(s.customer_id) || null : null
    withName.invoice_mode = modeByKey.get(resolveEntityKey(s.payment_account)) === 'external' ? 'external' : 'erp'
    const sku = skuById.get(s.accessory_id || skuIdByAssetLedgerId.get(s.asset_ledger_id))
    withName.sku_description = sku?.sku_description || null
    withName.full_sku_code = sku?.full_sku_code || null
    withName.cpu = sku?.specifications?.cpu || null
    withName.generation = sku?.specifications?.generation || null
    withName.ram = sku?.specifications?.ram || null
    withName.ssd = sku?.specifications?.ssd || null
    withName.hsn_code = sku?.hsn_code || null
    withName.bundled_accessories_display = (Array.isArray(s.bundled_accessories) ? s.bundled_accessories : []).map((b: any) => {
      const bsku = bundledSkuById.get(b.accessory_id)
      return { name: bsku?.sku_description || bsku?.full_sku_code || 'Accessory', quantity: b.quantity, unit_price: b.unit_price || 0, hsn_code: bsku?.hsn_code || null }
    })
    const repairJob = s.repair_job_id ? repairJobById.get(s.repair_job_id) : null
    withName.repair_job_number = repairJob?.job_number || null
    withName.repair_description = repairJob?.problem_description || null
    const rentalAgreement = s.rental_agreement_id ? rentalAgreementById.get(s.rental_agreement_id) : null
    withName.rental_agreement_number = rentalAgreement?.agreement_number || null
    // A buyout carries asset_ledger_id and is an ordinary unit sale; only a row with
    // rental_agreement_id and NO asset link is rent revenue.
    withName.is_rental_charge = !!s.rental_agreement_id && !s.asset_ledger_id
    withName.rental_period = s.rental_period_start && s.rental_period_end
      ? `${s.rental_period_start} to ${s.rental_period_end}` : null
    withName.payment_date = paymentDateBySaleId.get(s.id) || null
    const splits = paymentSplitBySaleId.get(s.id) || []
    withName.payment_split = splits.length > 1 ? splits : null
    withName.invoice_date = s.invoice_id ? invoiceDateById.get(s.invoice_id) || null : null
    // The invoice's own grand_total can exceed this sale's own sale_total --
    // e.g. a shipping/custom charge added at the invoice level (see
    // POST /api/invoices/[id]/items) that has no counterpart on the sale
    // itself. Surfaced so that extra charge isn't invisible from the ledger.
    withName.invoice_grand_total = s.invoice_id ? invoiceGrandTotalById.get(s.invoice_id) ?? null : null
    const refund = refundBySaleId.get(s.id)
    const credit = creditBySaleId.get(s.id)
    withName.refund_resolution = refund
      ? { type: 'refund', amount: refund.amount, payment_account: refund.payment_account }
      : credit
        ? { type: 'credit_note', amount: credit.amount }
        : null
    return withName
  })

  // Display grouping (sales.bundled_with_sale_id): attach each unit's linked accessory
  // rows, and each accessory's unit, so the ledger can show them together. View-only --
  // every row stays its own sale and its own GST line.
  {
    const childRows: any[] = pg.children || []
    const parentRows: any[] = pg.parents || []
    const childSkuById = skuById
    const parentById = new Map<string, any>(parentRows.map((x: any) => [x.id, x]))
    for (const r of result as any[]) {
      r.bundle_children = childRows
        .filter((c: any) => c.bundled_with_sale_id === r.id && !c.is_deleted)
        .map((c: any) => {
          const k: any = childSkuById.get(c.accessory_id)
          return { id: c.id, name: k?.sku_description || k?.full_sku_code || 'Accessory', quantity: c.accessory_quantity || 1, sale_total: c.sale_total || 0 }
        })
      const par: any = r.bundled_with_sale_id ? parentById.get(r.bundled_with_sale_id) : null
      r.bundle_parent = par ? { id: par.id, label: par.asset_number || (par.serial_number ? `SN: ${par.serial_number}` : 'main item') } : null
    }
  }

  // sold_by is already a plain name (see custom_options 'staff_names') -- no join needed.
  // Only re-sort in JS when the DB couldn't already do it above (a derived/enriched
  // column) -- a native-column sort was already applied and paginated in SQL.
  if (sortKey && !nativeSortColumn) {
    const value = getSortValue(sortKey)
    result.sort((a: any, b: any) => {
      const av = value(a)
      const bv = value(b)
      if (av < bv) return -sortDir
      if (av > bv) return sortDir
      return 0
    })
  }

  if (pagination) {
    if (paginateInSql) {
      return NextResponse.json({ data: result, total: count ?? result.length })
    }
    const page = result.slice(pagination.from, pagination.to + 1)
    return NextResponse.json({ data: page, total: result.length })
  }
  return NextResponse.json(result)
}

// Mirrors the column accessors in app/dashboard/sales/page.tsx's COLUMNS so
// "sort by X" means the same thing whether it's applied here (full dataset,
// pre-pagination) or would have been applied client-side.
function getSortValue(key: string): (s: any) => string | number {
  switch (key) {
    case 'sale_date': return (s) => s.original_sold_date || s.sale_date || ''
    case 'payment_date': return (s) => s.payment_date || ''
    case 'customer_name': return (s) => s.customer_name || ''
    case 'item': return (s) => s.asset_number || (s.serial_number ? `SN: ${s.serial_number}` : s.accessory_id ? 'Accessory' : s.repair_job_id ? (s.repair_job_number || 'Repair') : s.is_rental_charge ? (s.rental_agreement_number || 'Rental') : '')
    case 'description': return (s) => s.sku_description || s.full_sku_code || s.repair_description || (s.is_rental_charge ? s.asset_description : '') || ''
    case 'ram': return (s) => s.ram || ''
    case 'ssd': return (s) => s.ssd || ''
    case 'bundle': return (s) => (s.bundled_accessories_display || []).length
    case 'sale_total': return (s) => s.sale_total || 0
    case 'payment_status': return (s) => s.payment_status || ''
    case 'amount_paid': return (s) => s.amount_paid || 0
    case 'payment_account': return (s) => s.payment_account || ''
    case 'sold_by': return (s) => s.sold_by || ''
    case 'invoice': return (s) => s.invoice_number || ''
    default: return () => 0
  }
}
