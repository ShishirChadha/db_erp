import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { createRun, readJsonLimited, USB_CODE_TTL_MS } from '@/lib/qc-agent/session'
import { findUsbKey, usableSerial, usbRunOptions, USB_PURPOSES, USB_RUNS_PER_HOUR, type UsbPurpose } from '@/lib/qc-agent/usb-keys'
import { FEATURE_BY_KEY } from '@/lib/qc-agent/troubleshoot-features'
import { normalizeMacList } from '@/lib/qc-agent/parse'

// POST /q/usb/start -- a shop pen drive starting an Auto Check run by itself.
//
// No login: the pen drive's key (\db\key.txt) is the credential, and all it can
// do is START a run -- QC for a stock entry, a check with no entry, or a
// troubleshoot run. Saving stock or QC still needs the engineer's own login.
// Body: { key, purpose, serial, manufacturer, model, complaints?, macs? }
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
  if (purpose === 'troubleshoot' && !complaints.length) return NextResponse.json({ error: 'Pick at least one problem.' }, { status: 400 })
  const serial = usableSerial(body.serial)
  const macs = normalizeMacList(body.macs).slice(0, 200)
  const now = Date.now()

  // Re-run on the same laptop (reboot, window closed): hand back its open run.
  // Same serial AND same network cards when the script sent them.
  if (serial || macs) {
    let q = supabaseAdmin
      .from('qc_agent_sessions').select('code, options')
      .eq('options->>source', 'usb').eq('options->>usb_purpose', purpose)
      .neq('status', 'completed').gt('expires_at', new Date(now).toISOString())
    q = serial ? q.eq('options->>usb_serial', serial) : q.is('options->>usb_serial', null)
    if (macs) q = q.eq('options->>usb_mac', macs)
    const { data: open } = await q.order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (open) {
      if (purpose !== 'troubleshoot') return NextResponse.json({ code: open.code, reused: true })
      // Troubleshoot: same problems -> same run; different problems -> a new run.
      const had = [...((open.options as any)?.complaints || [])].sort().join(',')
      if (had === [...complaints].sort().join(',')) return NextResponse.json({ code: open.code, reused: true })
    }
  }

  // A stolen key can't flood the ERP with runs.
  const { count } = await supabaseAdmin
    .from('qc_agent_sessions').select('id', { count: 'exact', head: true })
    .eq('options->>usb_key_id', key.id).gt('created_at', new Date(now - 3600_000).toISOString())
  if ((count || 0) >= USB_RUNS_PER_HOUR) return NextResponse.json({ error: 'Too many checks started from this pen drive in the last hour. Try again later.' }, { status: 429 })

  const made = await createRun(key.created_by, usbRunOptions(purpose, key.id, serial, complaints, key.office_kind, macs), USB_CODE_TTL_MS)
  if ('error' in made) return NextResponse.json({ error: made.error }, { status: 500 })
  await supabaseAdmin.from('qc_usb_keys')
    .update({ last_used_at: new Date().toISOString(), runs_started: key.runs_started + 1 })
    .eq('id', key.id)
  return NextResponse.json({ code: made.row.code, reused: false }, { status: 201 })
}
