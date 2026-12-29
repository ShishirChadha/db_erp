import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { generateReplacementJobNumber, SELLABLE_STATUSES } from '@/lib/replacement-jobs'
import { parsePagination } from '@/lib/pagination'
import { processCustomerReturn } from '@/lib/rma'
import { activeTradeInsForSale } from '@/lib/trade-ins'
import { reverseSaleInventoryEffects } from '@/lib/sales-entry'
import { BaseSaleFields, CartItemInput, processSingleSaleItem } from '@/lib/sales-cart'
import { logAuditEvent } from '@/lib/audit-log'
import { withRetry } from '@/lib/db-retry'

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

// ---------- GET: list replacement jobs ----------
export async function GET(req: NextRequest) {
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(sessionUser, 'replacement_jobs')) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const { searchParams } = new URL(req.url)
  const status = searchParams.get('status')
  const pagination = parsePagination(searchParams)

  let query = supabaseAdmin
    .from('replacement_jobs')
    .select(`
      *, customers(customer_name, phone),
      old_asset:asset_ledger!replacement_jobs_asset_id_fkey(asset_number, serial_number),
      new_asset:asset_ledger!replacement_jobs_replacement_asset_id_fkey(asset_number, serial_number)
    `, pagination ? { count: 'exact' } : undefined)
    .order('created_at', { ascending: false })

  if (status) query = query.in('status', status.split(',').map(s => s.trim()))
  if (pagination) query = query.range(pagination.from, pagination.to)

  const { data, error, count } = await withRetry(() => query)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  // amount_charged on this row is a snapshot frozen at job creation -- if the linked sale's
  // price is corrected afterward (e.g. a free/placeholder entry voided and re-entered
  // correctly via the Sales Ledger, as opposed to editing this job's own amount_charged),
  // this list would keep showing the stale original figure forever. There's no real FK
  // between the two (a replacement's sale is only ever found by asset_ledger_id), so the
  // best available fix is to look up each job's current, non-voided sale on the replacement
  // unit here and prefer its live sale_total for display.
  const jobs = data || []
  const assetIds = jobs.map((j: any) => j.replacement_asset_id).filter(Boolean)
  if (assetIds.length > 0) {
    const { data: liveSales } = await supabaseAdmin
      .from('sales')
      .select('asset_ledger_id, sale_total, created_at')
      .in('asset_ledger_id', assetIds)
      .eq('is_deleted', false)
      .order('created_at', { ascending: false })
    const latestByAsset = new Map<string, number>()
    for (const s of liveSales || []) {
      if (!latestByAsset.has(s.asset_ledger_id)) latestByAsset.set(s.asset_ledger_id, s.sale_total)
    }
    for (const job of jobs) {
      const liveTotal = latestByAsset.get(job.replacement_asset_id)
      if (liveTotal !== undefined) job.amount_charged = liveTotal
    }
  }

  if (pagination) return NextResponse.json({ data: jobs, total: count ?? 0 })
  return NextResponse.json(jobs)
}

// ---------- POST: swap a customer's unit for another one from our stock ----------
// The old unit (asset_id, when is_own_stock) physically comes back -- reversed via the same
// lib/rma.ts helper a plain customer Return uses. The new unit (replacement_asset_id) gets a
// real sale via the same lib/sales-cart.ts function the Sell flow uses, so it shows up
// correctly (customer, amount, bundled accessories) in Sold Stock and everywhere else a sale
// does, with whatever was already paid on the old sale carried over automatically.
export async function POST(req: NextRequest) {
  const sessionUser = await getSessionUser(req)
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(sessionUser, 'new_entry')) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

  const body = await req.json()
  const {
    customer_id, is_own_stock, asset_id, customer_device_description, customer_device_serial,
    replacement_asset_id, problem_description, amount_charged, payment_account, job_date,
    parts, bundled_accessories, sold_by, sale_type, gst_percentage, additional_amount_paid,
  } = body

  if (!customer_id) return NextResponse.json({ error: 'customer_id is required.' }, { status: 400 })
  if (!replacement_asset_id) return NextResponse.json({ error: 'replacement_asset_id is required.' }, { status: 400 })
  if (is_own_stock && !asset_id) {
    return NextResponse.json({ error: 'asset_id is required when this is our own stock.' }, { status: 400 })
  }
  if (!is_own_stock && !customer_device_description) {
    return NextResponse.json({ error: 'Device description is required for a customer-owned device.' }, { status: 400 })
  }
  if (job_date && !/^\d{4}-\d{2}-\d{2}$/.test(job_date)) {
    return NextResponse.json({ error: 'job_date must be in YYYY-MM-DD format.' }, { status: 400 })
  }
  if (amount_charged == null || Number(amount_charged) < 0) {
    return NextResponse.json({ error: "amount_charged must be a valid number (0 is allowed for a free replacement) -- the new unit's pre-GST sale price." }, { status: 400 })
  }
  if (additional_amount_paid !== undefined && !(Number(additional_amount_paid) >= 0)) {
    return NextResponse.json({ error: 'additional_amount_paid cannot be negative.' }, { status: 400 })
  }

  // Parts consumed during the swap (accessory sku_master rows) -- validated up front so a
  // job never gets created only to find out a part is oversold. replacement_job_parts links
  // back to the exact stock_movements row it produced, same idiom as repair_job_parts.
  const partsToConsume: Array<{ sku_id: string; quantity: number }> = Array.isArray(parts)
    ? parts.filter((p: any) => p?.sku_id && p?.quantity > 0)
    : []
  if (partsToConsume.length > 0) {
    const { data: skuRows } = await supabaseAdmin
      .from('sku_master')
      .select('id, full_sku_code, quantity_in_stock')
      .in('id', partsToConsume.map((p) => p.sku_id))
    const skuById = new Map((skuRows || []).map((s) => [s.id, s]))
    for (const part of partsToConsume) {
      const sku = skuById.get(part.sku_id)
      if (!sku) return NextResponse.json({ error: 'Part not found.' }, { status: 404 })
      if (sku.quantity_in_stock < part.quantity) {
        return NextResponse.json({ error: `Only ${sku.quantity_in_stock} of ${sku.full_sku_code} in stock.` }, { status: 400 })
      }
    }
  }

  // Backdate support: an employee logging a job that actually happened earlier can
  // supply job_date; defaults to today.
  const resolvedJobDate: string = job_date || new Date().toISOString().slice(0, 10)

  // Pre-check the replacement unit is currently sellable -- read-only, no lock yet. The
  // actual atomic lock-to-sold happens inside processSingleSaleItem further down (once the
  // job row and the old unit's return are both settled), so a failure here never leaves
  // anything partially committed.
  const { data: replacement } = await supabaseAdmin
    .from('asset_ledger')
    .select('id, status')
    .eq('id', replacement_asset_id)
    .single()
  if (!replacement) return NextResponse.json({ error: 'Replacement unit not found.' }, { status: 404 })
  if (!SELLABLE_STATUSES.includes(replacement.status)) {
    return NextResponse.json({ error: `Replacement unit is '${replacement.status}' and not available.` }, { status: 400 })
  }

  // Price fields only depend on the request body, not on the old unit's return -- computed
  // here, before that return runs, so the overpayment pre-check below can reject cleanly
  // with nothing committed yet.
  const resolvedSaleType = sale_type === 'Cash' ? 'Cash' : 'GST'
  const gstPct = resolvedSaleType === 'GST' ? (gst_percentage ?? 18) : 0
  const saleBasePrice = Number(amount_charged) || 0
  const gstAmount = Math.round(saleBasePrice * gstPct) / 100
  const saleTotal = saleBasePrice + gstAmount
  const topUp = Number(additional_amount_paid) || 0

  // Read-only pre-check of what the old sale has already paid -- same query
  // lib/rma.ts's processCustomerReturn itself uses -- purely to gate the overpayment
  // guard below before that return (which voids the old sale and reverses inventory)
  // actually commits anything. The authoritative value used for the real payment insert
  // still comes from processCustomerReturn's own result further down.
  let precheckCarriedOverPaid = 0
  if (is_own_stock && asset_id) {
    const { data: oldSale } = await supabaseAdmin
      .from('sales')
      .select('id, amount_paid')
      .eq('asset_ledger_id', asset_id)
      .eq('is_deleted', false)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    precheckCarriedOverPaid = Number(oldSale?.amount_paid) || 0
    // Checked here as well as in processCustomerReturn so a blocked job
    // doesn't burn a job number first.
    const tradeIns = oldSale ? await activeTradeInsForSale(oldSale.id) : []
    if (tradeIns.length) {
      return NextResponse.json({
        error: `Trade-in ${tradeIns.map((t) => t.trade_in_number).join(', ')} is applied to the old unit's sale. Undo the trade-in first (Trade-ins page), then open the replacement.`,
        error_code: 'has_trade_in',
      }, { status: 409 })
    }
  }
  if (!body.confirm_overpayment && precheckCarriedOverPaid + topUp > saleTotal + 0.5) {
    return NextResponse.json({
      error: `Carried-over (₹${precheckCarriedOverPaid.toFixed(2)}) + top-up (₹${topUp.toFixed(2)}) = ₹${(precheckCarriedOverPaid + topUp).toFixed(2)}, above the new sale's total of ₹${saleTotal.toFixed(2)}. Submit again to confirm and record the excess as credit owed.`,
      error_code: 'exceeds_sale_total',
    }, { status: 409 })
  }

  let jobNumber: string
  try {
    jobNumber = await generateReplacementJobNumber()
  } catch (err: any) {
    return NextResponse.json({ error: `Failed to generate job number: ${err.message}` }, { status: 500 })
  }

  // The old unit (asset_id) is physically coming back -- reverse its inventory effects (and
  // any bundled accessories from its own sale) and send it back to QC, the same mechanism a
  // bare customer Return uses (lib/rma.ts). This runs before the job row is created so a
  // failure here leaves nothing committed.
  let carriedOverPaid = 0
  let carriedOverPaymentDate: string | null = null
  // The old sale whose payments are copied across (see the payment rows below).
  let carriedFromSaleId: string | null = null
  let resolvedOriginalSoldDate: string | null = null
  if (is_own_stock && asset_id) {
    const returnResult = await processCustomerReturn(asset_id, {
      reason: 'Replaced with another unit',
      notes: `Replacement job ${jobNumber}`,
      userId: sessionUser.id,
      eventDate: resolvedJobDate,
      // The old sale's paid amount is folded forward into the new replacement sale
      // below (carriedOverPaid), not refunded -- this is a swap, not a return, so it
      // skips the Refund/Credit Note prompt that a plain RMA return now requires.
      skipResolution: true,
    })
    if (returnResult.error) {
      return NextResponse.json({ error: returnResult.error }, { status: returnResult.status || 500 })
    }
    carriedOverPaid = returnResult.saleAmountPaid || 0
    carriedOverPaymentDate = returnResult.earliestPaymentRecordedAt || null
    carriedFromSaleId = returnResult.saleId || null
    // Propagates the earliest date in the chain -- if the old unit was itself a
    // replacement, its own original_sold_date wins over its (already-a-replacement)
    // sale_date.
    resolvedOriginalSoldDate = returnResult.originalSoldDate || returnResult.saleDate || null
  }

  const { data: customer } = await supabaseAdmin
    .from('customers')
    .select('customer_name')
    .eq('id', customer_id)
    .single()

  // No clamp -- matches sales/[id]/payments' own behavior once confirmed, so an
  // overpaid replacement becomes naturally queryable as amount_paid > sale_total, same
  // signal as any other sale (see GET /api/sales?credit_owed=true). The pre-check above
  // already rejected this combination unless explicitly confirmed.
  const amountPaidForItem = carriedOverPaid + topUp

  const { data: job, error: jobErr } = await supabaseAdmin
    .from('replacement_jobs')
    .insert({
      job_number: jobNumber,
      customer_id,
      is_own_stock: !!is_own_stock,
      asset_id: is_own_stock ? asset_id : null,
      customer_device_description: is_own_stock ? null : customer_device_description,
      customer_device_serial: is_own_stock ? null : customer_device_serial,
      replacement_asset_id,
      problem_description,
      amount_charged: saleTotal,
      payment_account: payment_account || null,
      entered_by: sessionUser.id,
      job_date: resolvedJobDate,
    })
    .select('id, job_number')
    .single()

  if (jobErr) return NextResponse.json({ error: jobErr.message }, { status: 500 })

  const saleDateObj = new Date(`${resolvedJobDate}T12:00:00.000Z`)
  const baseSaleFields: BaseSaleFields = {
    sale_date: resolvedJobDate,
    sale_month: MONTHS[saleDateObj.getUTCMonth()],
    sale_year: saleDateObj.getUTCFullYear(),
    customer_id,
    customer_name: customer?.customer_name || null,
    sale_type: resolvedSaleType,
    entered_by: sessionUser.id,
    sold_by: sold_by || null,
    payment_account: payment_account || null,
    notes: null,
    finalized: false,
    original_sold_date: resolvedOriginalSoldDate,
  }
  const item: CartItemInput = {
    asset_ledger_id: replacement_asset_id,
    sale_base_price: saleBasePrice,
    bundled_accessories: Array.isArray(bundled_accessories) && bundled_accessories.length > 0 ? bundled_accessories : undefined,
  }

  // amount_paid/payment_status are no longer set directly on the sales insert -- see
  // lib/sales-cart.ts. The carried-over amount and any top-up are ledgered as
  // sale_payments rows (carry-over and top-up kept apart, see below) right after the
  // sale commits, same as the Sell form's cart
  // checkout, so trg_sync_sale_payment_totals derives the summary fields and a later
  // installment never silently wipes this one out.
  const result = await processSingleSaleItem(item, baseSaleFields, gstPct, sessionUser.id)
  if (!result.ok) {
    await supabaseAdmin.from('replacement_jobs').delete().eq('id', job.id)
    return NextResponse.json({ error: result.message }, { status: result.status })
  }

  if (amountPaidForItem > 0) {
    // Carried-over money and the top-up are separate payments (2026-12-30): the old
    // sale's money was received when it was received, into the account it went to;
    // only the top-up is new money on the replacement day. One lump row used to be
    // dated the replacement day whenever a top-up came with it, and the Sales Ledger
    // couldn't tell how much of it was fresh (see GET /api/sales/[id]/replacement,
    // which still reads old lump rows by subtracting the carry-over).
    const paymentRows: Array<Record<string, unknown>> = []
    if (carriedOverPaid > 0) {
      const carryNote = `Carried over from replaced sale (${jobNumber})`
      const { data: oldPayments } = carriedFromSaleId
        ? await supabaseAdmin.from('sale_payments').select('amount, payment_account, recorded_at')
            .eq('sale_id', carriedFromSaleId).order('recorded_at', { ascending: true })
        : { data: null }
      const oldSum = (oldPayments || []).reduce((a, p) => a + (Number(p.amount) || 0), 0)
      if (oldPayments?.length && Math.abs(oldSum - carriedOverPaid) < 0.01) {
        // One row per payment on the old sale, same amount, account and date.
        for (const p of oldPayments) {
          paymentRows.push({ amount: p.amount, payment_account: p.payment_account, recorded_at: p.recorded_at, note: carryNote })
        }
      } else {
        // The old sale's ledger doesn't add up to its amount_paid (rows from before
        // the ledger existed) -- carry it as one row, dated its earliest payment.
        paymentRows.push({
          amount: carriedOverPaid,
          payment_account: payment_account || 'Digitalbluez',
          note: carryNote,
          ...(carriedOverPaymentDate ? { recorded_at: carriedOverPaymentDate } : {}),
        })
      }
    }
    if (topUp > 0) {
      // A backdated job's top-up was received on the job's date, not today.
      const backdated = !!job_date && job_date !== new Date().toISOString().slice(0, 10)
      paymentRows.push({
        amount: topUp,
        payment_account: payment_account || 'Digitalbluez',
        note: carriedOverPaid > 0 ? `Top-up at replacement ${jobNumber}` : 'Recorded at replacement job creation',
        ...(backdated ? { recorded_at: `${resolvedJobDate}T12:00:00.000Z` } : {}),
      })
    }
    // One insert, so the rows land together or not at all.
    const { error: paymentErr } = await supabaseAdmin.from('sale_payments').insert(
      paymentRows.map((r) => ({ ...r, sale_id: result.saleRow.id, recorded_by: sessionUser.id }))
    )
    if (paymentErr) {
      await reverseSaleInventoryEffects(result.saleRow, {
        reason: 'Replacement job rolled back -- payment ledger insert failed',
        userId: sessionUser.id,
        assetRevertStatus: result.saleRow.priorAssetStatus,
      })
      await supabaseAdmin.from('sales').delete().eq('id', result.saleRow.id)
      await supabaseAdmin.from('replacement_jobs').delete().eq('id', job.id)
      return NextResponse.json({ error: `Job created but recording payment failed: ${paymentErr.message}. Rolled back.` }, { status: 500 })
    }
  }

  // A newly-typed staff name is saved back into custom_options so it shows up in the
  // dropdown next time (same idiom as app/api/sales-entry/route.ts).
  if (typeof sold_by === 'string' && sold_by.trim()) {
    await supabaseAdmin
      .from('custom_options')
      .upsert({ category: 'staff_names', value: sold_by.trim() }, { onConflict: 'category,value', ignoreDuplicates: true })
  }

  for (const part of partsToConsume) {
    const { data: movement, error: moveErr } = await supabaseAdmin
      .from('stock_movements')
      .insert({
        sku_id: part.sku_id,
        movement_type: 'sale',
        quantity_change: -part.quantity,
        notes: `Used in replacement job ${jobNumber}`,
        created_by: sessionUser.id,
      })
      .select('id')
      .single()
    if (!moveErr && movement) {
      await supabaseAdmin.from('replacement_job_parts').insert({
        replacement_job_id: job.id,
        sku_id: part.sku_id,
        quantity: part.quantity,
        stock_movement_id: movement.id,
      })
    }
  }

  await logAuditEvent({
    actor: { id: sessionUser.id, email: sessionUser.email, role: sessionUser.role },
    actionType: 'create',
    module: 'replacement_jobs',
    tableName: 'replacement_jobs',
    recordId: job.id,
    recordLabel: job.job_number,
  })

  return NextResponse.json({ success: true, id: job.id, job_number: job.job_number }, { status: 201 })
}
