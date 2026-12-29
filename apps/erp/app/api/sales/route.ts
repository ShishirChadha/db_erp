import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess, isOwner } from '@/lib/auth/session'
import { resolveEntityKey } from '@/lib/invoice-finalize'
import { parsePagination } from '@/lib/pagination'
import { latestPaymentDatesBySaleId, paymentAccountSplitsBySaleId } from '@/lib/sale-payment-dates'
import { resolveEffectiveSkuId } from '@/lib/effective-sku'
import { buildCustomerSummary } from '@/lib/customer-summary'
import { withRetry } from '@/lib/db-retry'
import { chunkedIn } from '@/lib/chunked-in'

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

  // customer_name on `sales` is a text snapshot frozen at sale time (not a live FK
  // lookup), so it can drift from the customer's actual current name (e.g. a sale
  // saved with the contact person's name instead of the company name). Resolving
  // matching customer_ids up front and OR-ing them in makes search resilient to
  // that drift -- a search still finds every sale for a matching customer even if
  // that particular sale's own snapshot text doesn't contain the search term.
  //
  // The three lookups below (matching customers, SKUs -> their units, repair jobs)
  // don't depend on each other, so they run side by side. Each is a round trip
  // through the tunnel to the office database (~60 ms from Vercel, the query itself
  // takes <5 ms), and run one after another they were most of a search's wait.
  const [searchCustomerIds, { searchAccessoryIds, searchAssetLedgerIds }, searchRepairJobIds] = await Promise.all([
    (async (): Promise<string[]> => {
      if (!search || customerId) return []
      const { data } = await withRetry(() =>
        supabaseAdmin
          .from('customers')
          .select('id')
          .or(`customer_name.ilike.%${search}%,contact_person.ilike.%${search}%`)
      )
      return (data || []).map((c: any) => c.id)
    })(),
    // Item name/SKU search: sales has no item/SKU column of its own (it's resolved via
    // accessory_id or asset_ledger_id -> sku_master, same as the enrichment below) --
    // find matching sku_master rows up front, then OR in every sale that points at one
    // directly (accessory_id) or indirectly via its unit's current/as-purchased SKU.
    (async (): Promise<{ searchAccessoryIds: string[]; searchAssetLedgerIds: string[] }> => {
      if (!search) return { searchAccessoryIds: [], searchAssetLedgerIds: [] }
      const { data: matchingSkus } = await withRetry(() =>
        supabaseAdmin
          .from('sku_master')
          .select('id')
          .or(`full_sku_code.ilike.%${search}%,sku_description.ilike.%${search}%`)
      )
      const matchingSkuIds = (matchingSkus || []).map((s: any) => s.id)
      if (!matchingSkuIds.length) return { searchAccessoryIds: [], searchAssetLedgerIds: [] }
      const { data: matchingAssets } = await withRetry(() =>
        supabaseAdmin
          .from('asset_ledger')
          .select('id')
          .or(`sku_id.in.(${matchingSkuIds.join(',')}),current_sku_id.in.(${matchingSkuIds.join(',')})`)
      )
      return { searchAccessoryIds: matchingSkuIds, searchAssetLedgerIds: (matchingAssets || []).map((a: any) => a.id) }
    })(),
    // A repair-derived sale (parts consumed or the job's own labor charge) has no
    // job_number column of its own -- resolve matching repair_jobs rows up front so a
    // search by job number (e.g. "RPR-26-100") finds the sale(s) linked via
    // sales.repair_job_id, the same way accessory/asset SKU search works above.
    (async (): Promise<string[]> => {
      if (!search) return []
      const { data: matchingJobs } = await withRetry(() =>
        supabaseAdmin
          .from('repair_jobs')
          .select('id')
          .ilike('job_number', `%${search}%`)
      )
      return (matchingJobs || []).map((j: any) => j.id)
    })(),
  ])
  // A pure-numeric search term also matches on sale_total -- lets someone find
  // "the ₹45000 sale" the same way they'd find it by customer/asset/serial/invoice.
  // ilike can't partial-match a numeric column, so this is an exact match only
  // (trimmed of stray whitespace); non-numeric search terms skip this clause
  // entirely rather than risk building a malformed PostgREST filter string.
  const searchAmount = search && /^\d+(\.\d{1,2})?$/.test(search.trim()) ? search.trim() : null
  // A pasted Sale ID (shown on every row/detail pane as a pastable reference,
  // see app/dashboard/sales/page.tsx) matches this exact sale directly -- lets
  // a specific row be handed off and looked up again later without describing
  // it in words.
  const searchSaleId = search && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(search.trim()) ? search.trim() : null
  const searchFilter = search
    ? `customer_name.ilike.%${search}%,asset_number.ilike.%${search}%,serial_number.ilike.%${search}%,invoice_number.ilike.%${search}%${searchCustomerIds.length ? `,customer_id.in.(${searchCustomerIds.join(',')})` : ''}${searchAmount ? `,sale_total.eq.${searchAmount}` : ''}${searchAccessoryIds.length ? `,accessory_id.in.(${searchAccessoryIds.join(',')})` : ''}${searchAssetLedgerIds.length ? `,asset_ledger_id.in.(${searchAssetLedgerIds.join(',')})` : ''}${searchRepairJobIds.length ? `,repair_job_id.in.(${searchRepairJobIds.join(',')})` : ''}${searchSaleId ? `,id.eq.${searchSaleId}` : ''}`
    : ''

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
    const countQuery = (extra: (q: any) => any): Promise<{ count: number | null }> => {
      const build = () => {
        let q = supabaseAdmin.from('sales').select('id', { count: 'exact', head: true }).eq('is_deleted', voided)
        if (paymentStatus) q = q.eq('payment_status', paymentStatus)
        if (paymentStatusNe) q = q.neq('payment_status', paymentStatusNe)
        if (receivedInto) q = q.eq('payment_account', receivedInto)
        if (customerId) q = q.eq('customer_id', customerId)
        if (monthStart && monthEnd) q = q.gte('effective_sale_date', monthStart).lte('effective_sale_date', monthEnd)
        // Combines with customerId (AND), not either/or -- see the main query below.
        if (search) q = q.or(searchFilter)
        return extra(q)
      }
      return withRetry(build)
    }
    // Sum of sale_total/amount_paid for the same base filter as totalSold, computed
    // DB-side via sales_ledger_sum (see migration) -- this is what lets a search like an
    // invoice number, or any other active filter, show its own total (e.g. "everything
    // on invoice DBI2026/27-00731 sums to ₹95,580") without pulling matching rows into
    // Node and reducing them in JS, which would cost more the larger the ledger gets.
    const [totalSold, pending, partial, awaitingInvoice, sumResult] = await Promise.all([
      countQuery((q: any) => q),
      countQuery((q: any) => q.eq('payment_status', 'pending')),
      countQuery((q: any) => q.eq('payment_status', 'partial')),
      countQuery((q: any) => q.eq('finalized', false)),
      withRetry(() =>
        supabaseAdmin.rpc('sales_ledger_sum', {
          p_voided: voided,
          p_payment_status: paymentStatus || null,
          p_payment_status_ne: paymentStatusNe || null,
          p_payment_account: receivedInto || null,
          // sales_ledger_sum ANDs p_customer_id and p_search independently --
          // both combine, same as the main query/counts above.
          p_search: search || null,
          p_customer_id: customerId || null,
          p_date_from: monthStart,
          p_date_to: monthEnd,
        })
      ),
    ])
    const sumRow = (sumResult.data as any[] | null)?.[0]
    return NextResponse.json({
      totalCount: totalSold.count || 0,
      pendingCount: pending.count || 0,
      partialCount: partial.count || 0,
      awaitingInvoiceCount: awaitingInvoice.count || 0,
      sumSaleTotal: Number(sumRow?.sum_sale_total) || 0,
      sumAmountPaid: Number(sumRow?.sum_amount_paid) || 0,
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

  let query = supabaseAdmin
    .from('sales')
    .select('*', paginateInSql ? { count: 'exact' } : undefined)
    .eq('is_deleted', voided)
    .order(nativeSortColumn || 'created_at', { ascending: nativeSortColumn ? sortDir === 1 : false })
    // The ledger always sorts by sale_date (-> effective_sale_date), which is a
    // DATE -- so every sale made on the same day tied and came back in whatever
    // order Postgres happened to produce. A sale recorded minutes ago could
    // appear below one from the morning. created_at breaks the tie by when the
    // sale was actually entered, which is what "newest on top" means here.
    .order('created_at', { ascending: false })

  if (paymentStatus) query = query.eq('payment_status', paymentStatus)
  if (paymentStatusNe) query = query.neq('payment_status', paymentStatusNe)
  if (receivedInto) query = query.eq('payment_account', receivedInto)
  if (finalized === 'true') query = query.eq('finalized', true)
  if (finalized === 'false') query = query.eq('finalized', false)
  if (customerId) query = query.eq('customer_id', customerId)
  if (monthStart && monthEnd) query = query.gte('effective_sale_date', monthStart).lte('effective_sale_date', monthEnd)
  // A customer pin and free-text search combine (AND), not either/or -- pinning
  // a customer then typing a description/SKU/amount narrows to that customer's
  // sales matching the search, same as every other filter here. searchFilter's
  // own customer-name-lookup clause (searchCustomerIds, above) is a no-op once
  // customerId is set -- it's only populated when !customerId in the first
  // place, so it never widens the result past the pinned customer.
  if (search) {
    query = query.or(searchFilter)
  }
  if (paginateInSql && pagination) {
    query = query.range(pagination.from, pagination.to)
  }

  const { data, error, count } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  // customer_name is a snapshot frozen at sale creation. For sales not yet finalized
  // into a GST invoice, prefer the customer's current name/details instead -- an
  // owner correcting incomplete/wrong info an employee entered (e.g. missing company
  // address) should see it reflected here immediately rather than only on the next
  // sale. Finalized sales keep their frozen snapshot untouched (legal GST record).
  const unfinalizedCustomerIds = [...new Set(
    (data || []).filter((s: any) => !s.finalized && s.customer_id).map((s: any) => s.customer_id)
  )]
  // Small disambiguation summary (type/contact/address/source) shown next to every
  // customer name in the ledger -- see lib/customer-summary.ts. Always live (not
  // frozen), for every sale regardless of finalized state, since it's informational
  // rather than a legal invoice field.
  const allCustomerIds = [...new Set((data || []).filter((s: any) => s.customer_id).map((s: any) => s.customer_id))]
  // Product description: accessory sales point at sku_master directly via
  // accessory_id; unit sales need asset_ledger_id -> its EFFECTIVE (current) sku_id
  // first -- resolveEffectiveSkuId prefers current_sku_id (set only by a post-
  // purchase SKU reassignment) over the as-purchased spec, so a sale correctly
  // describes/RAM-SSDs/bills what was actually sold, not what was originally bought.
  // Same pattern as /api/stock/sold-accessories.
  const assetLedgerIds = [...new Set((data || []).map((s: any) => s.asset_ledger_id).filter(Boolean))]
  // Bundled accessories are stored inline on the unit's own sales row
  // (sales.bundled_accessories JSONB: [{accessory_id, quantity, unit_price}]) --
  // resolve each accessory_id to a display name in one batched lookup.
  const bundledAccessoryIds = [...new Set(
    (data || []).flatMap((s: any) => (Array.isArray(s.bundled_accessories) ? s.bundled_accessories : []).map((b: any) => b.accessory_id).filter(Boolean))
  )]
  // Repair-derived sales rows (sales.repair_job_id) have no sku_master row --
  // resolve their display text from the linked repair_jobs row instead.
  const repairJobIds = [...new Set((data || []).map((s: any) => s.repair_job_id).filter(Boolean))]
  // Rental-derived sales rows (sales.rental_agreement_id) likewise have no sku_master
  // row of their own -- a rent charge has no asset/accessory link at all, so its
  // display text comes from the linked agreement.
  const rentalAgreementIds = [...new Set((data || []).map((s: any) => s.rental_agreement_id).filter(Boolean))]
  // invoice_id resolves to the invoice's own invoice_date (ERP-generated or
  // Zoho-recorded) -- distinct from sale_date, which is when the item itself was sold.
  const invoiceIds = [...new Set((data || []).map((s: any) => s.invoice_id).filter(Boolean))]
  // Only the voided view needs to know what happened to the money (Refund/Credit
  // Note) -- see lib/rma.ts's processCustomerReturn and the Refund/Credit Note
  // prompt on the RMA page.
  const voidedSaleIds = voided ? (data || []).map((s: any) => s.id) : []

  // Every lookup below only depends on `data` (already fetched above), not on each
  // other -- run them concurrently rather than as 7 sequential round trips, each of
  // which is real network latency to Supabase, not query cost (these tables are
  // small). This is what made a single Sales Ledger request take multiple seconds
  // and, under load, occasionally exceed the serverless function's timeout entirely
  // (surfacing client-side as "unable to fetch") -- same class of fix already applied
  // to /api/stock's GET handler.
  const [
    { data: liveCustomers },
    { data: summaryCustomers },
    { data: profiles },
    { data: assetLedgerRows },
    { data: bundledSkus },
    { data: repairJobs },
    { data: rentalAgreements },
    { data: invoices },
    { data: saleRefunds },
    { data: saleCredits },
    paymentDateBySaleId,
    paymentSplitBySaleId,
  ] = await Promise.all([
    chunkedIn<any>(unfinalizedCustomerIds, chunk =>
      supabaseAdmin.from('customers').select('id, customer_name').in('id', chunk)
    ),
    chunkedIn<any>(allCustomerIds, chunk =>
      supabaseAdmin.from('customers').select('id, type, contact_person, address_line1, address_line2, city, source').in('id', chunk)
    ),
    // Per-sale invoicing mode (Zoho transition): resolve each sale's entity from its
    // payment_account and tag it 'erp' or 'external' so the ledger UI shows the right
    // action -- "Generate Invoice" (ERP) vs "Record Zoho Invoice #" (external).
    withRetry(() => supabaseAdmin.from('business_profiles').select('key, invoicing_mode')),
    chunkedIn<any>(assetLedgerIds, chunk =>
      supabaseAdmin.from('asset_ledger').select('id, sku_id, current_sku_id, purchase_order_items(sku_id)').in('id', chunk)
    ),
    chunkedIn<any>(bundledAccessoryIds, chunk =>
      supabaseAdmin.from('sku_master').select('id, full_sku_code, sku_description, hsn_code').in('id', chunk)
    ),
    chunkedIn<any>(repairJobIds, chunk =>
      supabaseAdmin.from('repair_jobs').select('id, job_number, problem_description').in('id', chunk)
    ),
    chunkedIn<any>(rentalAgreementIds, chunk =>
      supabaseAdmin.from('rental_agreements').select('id, agreement_number').in('id', chunk)
    ),
    chunkedIn<any>(invoiceIds, chunk =>
      supabaseAdmin.from('invoices').select('id, invoice_date, grand_total').in('id', chunk)
    ),
    chunkedIn<any>(voidedSaleIds, chunk =>
      supabaseAdmin.from('sale_refunds').select('sale_id, amount, payment_account').in('sale_id', chunk)
    ),
    chunkedIn<any>(voidedSaleIds, chunk =>
      supabaseAdmin.from('customer_credit_ledger').select('sale_id, amount').in('sale_id', chunk).gt('amount', 0)
    ),
    // Most recent sale_payments installment date per sale -- shown as "Payment Date"
    // alongside sale_date; a sale with 2+ partial payments shows its latest one.
    latestPaymentDatesBySaleId((data || []).map((s: any) => s.id)),
    // A sale's payment can be split across accounts (e.g. part Digitalbluez, part
    // Techtenth) -- surfaced so "Received Into" doesn't silently show just one
    // account while invoicing/GST filing cares which account actually got how much.
    paymentAccountSplitsBySaleId((data || []).map((s: any) => s.id)),
  ])
  const liveNameById = new Map((liveCustomers || []).map((c: any) => [c.id, c.customer_name]))
  const customerSummaryById = new Map((summaryCustomers || []).map((c: any) => [c.id, buildCustomerSummary(c)]))
  const modeByKey = new Map((profiles || []).map((p: any) => [p.key, p.invoicing_mode]))
  const skuIdByAssetLedgerId = new Map((assetLedgerRows || []).map((a: any) => [a.id, resolveEffectiveSkuId(a)]))
  const bundledSkuById = new Map((bundledSkus || []).map((s: any) => [s.id, s]))
  const repairJobById = new Map((repairJobs || []).map((r: any) => [r.id, r]))
  const rentalAgreementById = new Map((rentalAgreements || []).map((r: any) => [r.id, r]))
  const invoiceDateById = new Map((invoices || []).map((i: any) => [i.id, i.invoice_date]))
  const invoiceGrandTotalById = new Map((invoices || []).map((i: any) => [i.id, i.grand_total]))
  const refundBySaleId = new Map((saleRefunds || []).map((r: any) => [r.sale_id, r]))
  const creditBySaleId = new Map((saleCredits || []).map((r: any) => [r.sale_id, r]))

  // Include specifications/category so the ledger can surface RAM/SSD directly
  // (specifications.ram / specifications.ssd -- see sku_category_templates field
  // naming convention, same keys used by website-admin upgrade rules). Depends on
  // skuIdByAssetLedgerId above, so it can't join the concurrent batch -- it's the
  // only genuinely second-stage lookup, everything else above is now one round trip.
  const skuIds = [...new Set(
    (data || [])
      .map((s: any) => s.accessory_id || skuIdByAssetLedgerId.get(s.asset_ledger_id))
      .filter(Boolean)
  )]
  const { data: skus } = await chunkedIn<any>(skuIds as string[], chunk =>
    supabaseAdmin.from('sku_master').select('id, full_sku_code, sku_description, specifications, hsn_code').in('id', chunk)
  )
  const skuById = new Map((skus || []).map((s: any) => [s.id, s]))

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
    const pageIds = result.map((r: any) => r.id)
    const parentIds = [...new Set(result.map((r: any) => r.bundled_with_sale_id).filter(Boolean))] as string[]
    const [{ data: childRows }, { data: parentRows }] = await Promise.all([
      chunkedIn<any>(pageIds, chunk =>
        supabaseAdmin.from('sales').select('id, bundled_with_sale_id, accessory_id, accessory_quantity, sale_total, is_deleted').in('bundled_with_sale_id', chunk)
      ),
      chunkedIn<any>(parentIds, chunk =>
        supabaseAdmin.from('sales').select('id, asset_number, serial_number').in('id', chunk)
      ),
    ])
    const childSkuIds = [...new Set((childRows || []).map((c: any) => c.accessory_id).filter(Boolean))] as string[]
    const { data: childSkus } = await chunkedIn<any>(childSkuIds, chunk =>
      supabaseAdmin.from('sku_master').select('id, full_sku_code, sku_description').in('id', chunk)
    )
    const childSkuById = new Map((childSkus || []).map((x: any) => [x.id, x]))
    const parentById = new Map((parentRows || []).map((x: any) => [x.id, x]))
    for (const r of result as any[]) {
      r.bundle_children = (childRows || [])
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
