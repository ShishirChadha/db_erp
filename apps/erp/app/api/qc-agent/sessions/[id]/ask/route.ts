import { NextRequest, NextResponse, after } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { getSessionUser, hasPageAccess } from '@/lib/auth/session'
import { isExpired, SESSION_COLUMNS, canSeeRun } from '@/lib/qc-agent/session'
import type { SessionRow } from '@/lib/qc-agent/evaluate'
import { platformOf } from '@/lib/qc-agent/parse'
import { INTENT_BY_ID, parseRequest, planFor, officeAppsFrom, type OfficeApp } from '@/lib/qc-agent/intents'
import { featuresFromText } from '@/lib/qc-agent/troubleshoot-features'
import { ASK_COLUMNS, commandBusy, findSolutions, processAsk } from '@/lib/qc-agent/assistant'

export const maxDuration = 90

const PAGES = ['repair_jobs', 'new_entry', 'live_stock', 'stock']

/**
 * POST { text, intent_ids?, allow_script? } -- the typed request box on a
 * troubleshoot run. Picked suggestions (intent_ids) and words the rules
 * recognise cost nothing: installs go to the computer as one command,
 * complaints are added to the run's diagnosis (+ any saved solutions for
 * them). Anything else goes to the solution bank, then Claude -- after the
 * response, because Claude takes 5-20 seconds; the page sees the answer on
 * its next refresh.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const user = await getSessionUser(req)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasPageAccess(user, PAGES)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { data } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('id', id).maybeSingle()
  const row = data as SessionRow | null
  if (!row || !canSeeRun(user, row)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.options?.mode !== 'troubleshoot') return NextResponse.json({ error: 'Typed requests are for troubleshoot runs.' }, { status: 400 })
  if (row.status === 'completed' || isExpired(row)) return NextResponse.json({ error: 'This run has ended.' }, { status: 409 })

  const body = await req.json().catch(() => ({}))
  const text = String(body?.text || '').replace(/\s+/g, ' ').trim().slice(0, 500)
  const picked = (Array.isArray(body?.intent_ids) ? body.intent_ids : []).map(String).filter((x: string) => x in INTENT_BY_ID).slice(0, 12)
  if (!text && !picked.length) return NextResponse.json({ error: 'Type what you want.' }, { status: 400 })
  const parsed = parseRequest(text)
  const ids: string[] = picked.length ? picked : parsed.ids
  const officeApps: OfficeApp[] | null = picked.length ? officeAppsFrom(text) : parsed.officeApps
  const plan = planFor(ids, officeApps)
  const label = text || ids.map((i) => INTENT_BY_ID[i].text).join(' + ')
  const messages: string[] = []

  // Auto Check / just-check are separate runs (they stock in / QC a unit).
  if (plan.run === 'auto_check' || plan.run === 'check_only') {
    messages.push(plan.run === 'auto_check'
      ? 'Auto Check (QC + stock entry) is its own run: New Entry → Auto Check, or pen drive option 1.'
      : 'A check without stock entry is its own run: pen drive option 2, or New Entry → Auto Check.')
  }

  const update: Record<string, unknown> = {}
  const opts = { ...(row.options || {}) }

  // Complaints: add to the diagnosis (typed words count too).
  const complaints = [...new Set([...plan.complaints, ...(ids.length ? [] : featuresFromText(text))])]
  if (complaints.length) {
    opts.complaints = [...new Set([...(opts.complaints || []), ...complaints])]
    update.options = opts
  }

  // Installs: one command for the computer.
  if (plan.installs.length) {
    if (platformOf(row.hardware_report) === 'mac') return NextResponse.json({ error: 'Installs from here are for Windows computers.' }, { status: 400 })
    if (commandBusy(row)) {
      return NextResponse.json({ error: 'The computer is still doing the last request. Try again when it finishes.' }, { status: 409 })
    }
    const at = new Date().toISOString()
    const i = new Set(plan.installs)
    update.interactive_results = {
      ...(row.interactive_results || {}),
      command: {
        name: 'recheck', at,
        ...(i.has('chrome') ? { install_chrome: true } : {}),
        ...(i.has('office') ? { install_office: (opts.office_kind === 'business' ? 'business' : 'home'), ...(plan.officeApps?.length ? { office_apps: plan.officeApps } : {}) } : {}),
        ...(i.has('updates') ? { install_updates: true } : {}),
        ...(i.has('drivers') ? { scan_updates: true, install_drivers: true, maker: true } : {}),
        ...(i.has('activate') ? { activate: true } : {}),
      },
    }
    messages.push(`Sent to the computer: ${ids.filter((x) => INTENT_BY_ID[x].install).map((x) => INTENT_BY_ID[x].text).join(', ')}${plan.officeApps?.length ? ` (${plan.officeApps.join(', ')} only)` : ''}.`)
  }

  // Unknown words: the bank, then Claude, once the scans are in.
  const unknown = !ids.length
  const scansDone = !!row.hardware_report && (platformOf(row.hardware_report) === 'mac' || (row.background_results as any)?.stage === 'done')
  if (unknown && !scansDone) { opts.ask_waiting = true; update.options = opts }

  if (Object.keys(update).length) {
    const { error } = await supabaseAdmin.from('qc_agent_sessions').update(update).eq('id', row.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }

  // Saved solutions for picked complaints are free to show straight away.
  const hits = !unknown && complaints.length && row.hardware_report ? await findSolutions({ ...row, options: opts } as SessionRow, text || label, complaints) : null
  const { data: ask, error } = await supabaseAdmin.from('troubleshoot_asks').insert({
    session_id: row.id, created_by: user.id, source: 'erp', text: label, intents: ids, complaints,
    allow_script: !!body?.allow_script, status: unknown ? (scansDone ? 'thinking' : 'waiting_scan') : 'answered', bank_hits: hits,
  }).select(ASK_COLUMNS).single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  if (unknown && scansDone) after(() => processAsk(ask.id))
  if (unknown) messages.push(scansDone ? 'Looking it up in the solution bank, then asking Claude if needed…' : 'It will be looked up once the computer has finished its scans.')
  if (!unknown && complaints.length) messages.push(`Added to the diagnosis: ${complaints.length} problem(s).`)
  return NextResponse.json({ ask, messages })
}
