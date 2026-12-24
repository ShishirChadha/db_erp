import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { createRun, readJsonLimited, USB_CODE_TTL_MS } from '@/lib/qc-agent/session'
import { findUsbKey, parseStickRefresh, usableSerial, usbRunOptions, USB_PURPOSES, USB_RUNS_PER_HOUR, type UsbPurpose } from '@/lib/qc-agent/usb-keys'
import { FEATURE_BY_KEY, featuresFromText } from '@/lib/qc-agent/troubleshoot-features'
import { normalizeMacList } from '@/lib/qc-agent/parse'

// POST /q/usb/start -- a shop pen drive starting an Auto Check run by itself.
//
// No login: the pen drive's key (\db\key.txt) is the credential, and all it can
// do is START a run -- QC for a stock entry, a check with no entry, or a
// troubleshoot run. Saving stock or QC still needs the engineer's own login.
// Body: { key, purpose, serial, manufacturer, model, complaints?, macs?, stick? }
// stick = what the menu just refreshed on the pen drive (state + file names
// only), kept as options.stick_refresh for the run page.
// macs = the network cards' burned-in addresses, so machines whose BIOS all
// carry the same serial (it happens in some batches) never share a run.
// Answers { code } (or { error }) for the laptop's script.
export async function POST(req: NextRequest) {
  const parsed = await readJsonLimited(req)
  if ('error' in parsed) return parsed.error
  const body = parsed.body

  const key = await findUsbKey(body.key)
  if (!key) return NextResponse.json({ error: 'This pen drive is not allowed any more (unknown or revoked key). Ask the owner for a new one.' }, { status: 401 })

  const purpose = (USB_PURPOSES as readonly string[]).includes(body.purpose) ? (body.purpose as UsbPurpose) : null
  if (!purpose) return NextResponse.json({ error: 'Choose 1, 2 or 3.' }, { status: 400 })
  const complaints = purpose === 'troubleshoot'
    ? [...new Set((Array.isArray(body.complaints) ? body.complaints : typeof body.complaints === 'string' ? body.complaints.split(',') : [])
        .map((k: unknown) => String(k).trim()).filter((k: string) => k in FEATURE_BY_KEY))].slice(0, 20) as string[]
    : []
  // Option 6 (typed words, 2026-12-15): the words go onto the run as a request
  // for the solution bank / Claude once the scans finish; "check everything"
  // (all) needs no complaint.
  const ask = purpose === 'troubleshoot' ? String(body.ask || '').replace(/\s+/g, ' ').trim().slice(0, 500) : ''
  for (const k of ask ? featuresFromText(ask) : []) if (!complaints.includes(k)) complaints.push(k)
  if (purpose === 'troubleshoot' && !complaints.length && !ask && body.all !== true) return NextResponse.json({ error: 'Pick at least one problem.' }, { status: 400 })
  const addAsk = async (sessionId: string, options: Record<string, unknown>) => {
    if (!ask) return
    await supabaseAdmin.from('troubleshoot_asks').insert({ session_id: sessionId, source: 'usb', text: ask, complaints, allow_script: body.allow_script === true, status: 'waiting_scan' })
    await supabaseAdmin.from('qc_agent_sessions').update({ options: { ...options, ask_waiting: true } }).eq('id', sessionId)
  }
  const serial = usableSerial(body.serial)
  const stick = parseStickRefresh(body.stick)
  const macs = normalizeMacList(body.macs).slice(0, 200)
  const now = Date.now()

  // Re-run on the same laptop (reboot, window closed): hand back its open run.
  // Same serial AND same network cards when the script sent them.
  if (serial || macs) {
    let q = supabaseAdmin
      .from('qc_agent_sessions').select('id, code, options')
      .eq('options->>source', 'usb').eq('options->>usb_purpose', purpose)
      .neq('status', 'completed').gt('expires_at', new Date(now).toISOString())
    q = serial ? q.eq('options->>usb_serial', serial) : q.is('options->>usb_serial', null)
    if (macs) q = q.eq('options->>usb_mac', macs)
    const { data: open } = await q.order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (open && stick) {
      // The newest refresh is the one that counts.
      const merged = { ...((open.options as Record<string, unknown>) || {}), stick_refresh: stick }
      await supabaseAdmin.from('qc_agent_sessions').update({ options: merged }).eq('id', open.id)
      open.options = merged
    }
    if (open) {
      if (purpose !== 'troubleshoot') return NextResponse.json({ code: open.code, reused: true })
      // Troubleshoot: same problems -> same run; different problems -> a new run.
      const had = [...((open.options as any)?.complaints || [])].sort().join(',')
      if (had === [...complaints].sort().join(',')) {
        await addAsk(open.id, (open.options as Record<string, unknown>) || {})
        return NextResponse.json({ code: open.code, reused: true })
      }
    }
  }

  // A stolen key can't flood the ERP with runs.
  const { count } = await supabaseAdmin
    .from('qc_agent_sessions').select('id', { count: 'exact', head: true })
    .eq('options->>usb_key_id', key.id).gt('created_at', new Date(now - 3600_000).toISOString())
  if ((count || 0) >= USB_RUNS_PER_HOUR) return NextResponse.json({ error: 'Too many checks started from this pen drive in the last hour. Try again later.' }, { status: 429 })

  const made = await createRun(key.created_by, { ...usbRunOptions(purpose, key.id, serial, complaints, key.office_kind, macs), ...(stick ? { stick_refresh: stick } : {}) }, USB_CODE_TTL_MS)
  if ('error' in made) return NextResponse.json({ error: made.error }, { status: 500 })
  await addAsk(made.row.id, (made.row.options as Record<string, unknown>) || {})
  await supabaseAdmin.from('qc_usb_keys')
    .update({ last_used_at: new Date().toISOString(), runs_started: key.runs_started + 1 })
    .eq('id', key.id)
  return NextResponse.json({ code: made.row.code, reused: false }, { status: 201 })
}
