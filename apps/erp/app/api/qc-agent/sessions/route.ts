import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess, isManagerOrAbove } from '@/lib/auth/session'
import { agentCommand, createRun, AUTO_CHECK_PAGES, CUSTOMER_CODE_TTL_MS } from '@/lib/qc-agent/session'
import { RE_QC_STATUSES } from '@/lib/qc-agent/checklist'
import { resolveEffectiveSkuId } from '@/lib/effective-sku'
import { FEATURE_BY_KEY } from '@/lib/qc-agent/troubleshoot-features'

// Auto Check runs, started from the engineer's own ERP screen.
// A new unit (stock in + QC) needs new_entry, the grant /api/stock-intake checks.
// "Auto Test" of a unit already in stock (asset_id given, QC only) needs
// Live Stock or Stock, the grant /api/asset-ledger/[id]/qc checks.

// ---------- POST: start a run, get a code ----------
export async function POST(req: NextRequest) {
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))

  // Troubleshoot: a customer's computer (repair job or walk-in). Never stocked
  // in or QC'd; nothing changes on it until the technician presses Fix.
  if (body?.mode === 'troubleshoot') {
    if (!hasPageAccess(user, ['repair_jobs', 'new_entry'])) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const complaints = (Array.isArray(body.complaints) ? body.complaints : []).map(String).filter((k: string) => FEATURE_BY_KEY[k as keyof typeof FEATURE_BY_KEY]).slice(0, 20)
    const tOptions: Record<string, unknown> = { mode: 'troubleshoot', complaints, stress: body.stress === true, heat_test: body.stress === true, install_drivers: false }
    if (typeof body.repair_job_id === 'string' && body.repair_job_id) {
      const { data: job } = await supabaseAdmin.from('repair_jobs').select('id').eq('id', body.repair_job_id).maybeSingle()
      if (!job) return NextResponse.json({ error: 'Repair job not found' }, { status: 404 })
      tOptions.repair_job_id = job.id
    }
    return insertRun(req, user.id, tOptions, CUSTOMER_CODE_TTL_MS)
  }

  const assetId = typeof body?.asset_id === 'string' && body.asset_id ? body.asset_id : null
  if (!hasPageAccess(user, assetId ? ['live_stock', 'stock'] : 'new_entry')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const options: { heat_test: boolean; install_drivers: boolean; asset_id?: string } = { heat_test: body?.heat_test !== false, install_drivers: body?.install_drivers !== false }
  if (assetId) {
    const { data: unit } = await supabaseAdmin
      .from('asset_ledger').select('id, status, sku_id, current_sku_id').eq('id', assetId).maybeSingle()
    if (!unit) return NextResponse.json({ error: 'Unit not found' }, { status: 404 })
    if (!RE_QC_STATUSES.includes(unit.status)) {
      return NextResponse.json({ error: `A unit that is "${unit.status.replace(/_/g, ' ')}" can't be QC'd — it isn't with us.` }, { status: 400 })
    }
    const skuId = resolveEffectiveSkuId(unit)
    const { data: sku } = skuId ? await supabaseAdmin.from('sku_master').select('category').eq('id', skuId).maybeSingle() : { data: null }
    if (sku && !['LAP', 'DES'].includes(sku.category)) {
      return NextResponse.json({ error: 'Auto Test works on laptops and desktops only.' }, { status: 400 })
    }
    options.asset_id = assetId
  }
  return insertRun(req, user.id, options)
}

async function insertRun(req: NextRequest, userId: string, options: Record<string, unknown>, ttlMs?: number) {
  const made = await createRun(userId, options, ttlMs)
  if ('error' in made) return NextResponse.json({ error: made.error }, { status: 500 })
  return NextResponse.json({ ...made.row, command: agentCommand(req.nextUrl.origin, made.row.code) }, { status: 201 })
}

// ---------- GET: my recent unfinished runs (to resume after a reload) ----------
export async function GET(req: NextRequest) {
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, AUTO_CHECK_PAGES)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  let query = supabaseAdmin
    .from('qc_agent_sessions')
    .select('id, code, created_at, expires_at, status, reported_at, hardware_report->system->>manufacturer, hardware_report->system->>model, hardware_report->bios->>serial, asset_id:options->>asset_id, repair_job_id:options->>repair_job_id, source:options->>source, check_only:options->>check_only')
    .neq('status', 'completed')
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(10)
  const troubleshootList = req.nextUrl.searchParams.get('mode') === 'troubleshoot'
  // Your own runs, plus runs a shop pen drive started (nobody logged in started
  // those) when you have the page they belong to -- the same rule as canSeeRun.
  if (!isManagerOrAbove(user)) {
    const seesUsb = hasPageAccess(user, troubleshootList ? ['repair_jobs', 'new_entry'] : 'new_entry')
    query = seesUsb ? query.or(`created_by.eq.${user.id},options->>source.eq.usb`) : query.eq('created_by', user.id)
  }
  // Auto Check and Troubleshoot keep separate lists.
  query = troubleshootList
    ? query.eq('options->>mode', 'troubleshoot')
    : query.or('options->>mode.is.null,options->>mode.neq.troubleshoot')
  const { data, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json((data || []).map((s: any) => ({ ...s, command: agentCommand(req.nextUrl.origin, s.code) })))
}
