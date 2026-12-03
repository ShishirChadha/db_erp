'use client'

import { useEffect, useState } from 'react'
import { Loader2, Download, KeyRound } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CopyLine } from '@/components/qc-agent/UpdatePanels'
import { windowsCommand, publicOrigin } from '@/lib/qc-agent/origin'

// Settings → Auto Check pen drive (owner-only). One key per shop pen drive:
// the stick carries it in \db\key.txt and can then start Auto Check / Check only /
// Troubleshoot runs on any laptop with no code typed. Revoke a lost stick here.

interface UsbKey { id: string; label: string; created_at: string; revoked_at: string | null; last_used_at: string | null; runs_started: number }

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—')

function downloadKeyFile(key: string) {
  const blob = new Blob([key + '\r\n'], { type: 'text/plain' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'key.txt'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

export default function UsbKeysManager() {
  const [keys, setKeys] = useState<UsbKey[] | null>(null)
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [fresh, setFresh] = useState<{ label: string; key: string } | null>(null)

  const load = async () => {
    const res = await apiFetch('/api/settings/usb-keys')
    const json = await res.json().catch(() => [])
    setKeys(Array.isArray(json) ? json : [])
  }
  useEffect(() => { load() }, [])

  const make = async () => {
    setBusy(true)
    try {
      const res = await apiFetch('/api/settings/usb-keys', { method: 'POST', body: JSON.stringify({ label: label.trim() || `Pen drive ${(keys?.length || 0) + 1}` }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not make the key')
      setFresh({ label: json.label, key: json.key })
      setLabel('')
      load()
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (k: UsbKey) => {
    if (!confirm(`Revoke "${k.label}"? That pen drive stops working at once. This can't be undone.`)) return
    const res = await apiFetch(`/api/settings/usb-keys/${k.id}`, { method: 'DELETE' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(json.error || 'Could not revoke'); return }
    toast.success(`"${k.label}" revoked`)
    load()
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : null

  return (
    <div className="space-y-5 max-w-2xl">
      <div className="text-sm text-muted-foreground space-y-2">
        <p>
          A shop pen drive lets anyone check a laptop with <b>no code to type</b>. On a laptop with Windows: plug the pen drive in,
          open <b>Terminal (Admin)</b> and type the usual line. It finds the pen drive and asks:
          <b> 1</b> QC for stock entry, <b>2</b> just check this laptop (no entry), <b>3</b> troubleshoot a problem (it fixes what it safely can by itself).
        </p>
        <div><CopyLine text={windowsCommand(origin)} /></div>
        <p>The pen drive can only <i>start</i> checks. Saving a laptop into stock still needs someone logged in to the ERP.</p>
      </div>

      <div className="rounded-md border bg-card p-4 space-y-3">
        <div className="text-sm font-semibold">Make a key for a pen drive</div>
        <div className="flex gap-2">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={`Pen drive ${(keys?.length || 0) + 1}`} maxLength={60} />
          <Button onClick={make} disabled={busy}>{busy ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />} Make key</Button>
        </div>
        {fresh && (
          <div className="rounded-md border border-warning bg-warning/10 p-3 space-y-2 text-sm">
            <div className="font-medium">Key for &quot;{fresh.label}&quot; — shown only now</div>
            <ol className="list-decimal pl-5 space-y-1">
              <li>On the pen drive, make a folder named <b className="font-mono">db</b>.</li>
              <li>Download <b className="font-mono">key.txt</b> and put it in that folder (so it is <span className="font-mono">db\key.txt</span>).</li>
            </ol>
            <div className="flex flex-wrap gap-2 items-center">
              <Button size="sm" onClick={() => downloadKeyFile(fresh.key)}><Download className="size-4" /> Download key.txt</Button>
              <span className="font-mono text-xs break-all">{fresh.key}</span>
            </div>
            <div className="text-xs text-muted-foreground">Keep the pen drive safe. If it is lost, revoke it below.</div>
          </div>
        )}
      </div>

      <details className="rounded-md border bg-card p-4 text-sm">
        <summary className="cursor-pointer font-semibold">Full install pen drive: Windows 10/11 Pro + Microsoft 365 + Chrome, then Auto Check</summary>
        <div className="mt-3 space-y-2 text-muted-foreground">
          <p>Makes a pen drive that installs Windows on a blank or wiped laptop, then installs Microsoft 365 (not activated) and Chrome (as the default browser), joins the shop Wi-Fi and starts Auto Check by itself. The shop account is <b>DB</b>, password <b>1234</b>.</p>
          <ol className="list-decimal pl-5 space-y-1.5">
            <li>On a shop Windows PC, download the <b>Windows 11 ISO</b> (and, for older laptops, the <b>Windows 10 ISO</b>) from microsoft.com/software-download.</li>
            <li>Make a key above. Plug in a <b>32 GB or bigger USB 3 pen drive</b>.</li>
            <li>Open <b>Terminal (Admin)</b> and type this line. It asks for the key, the ISO files and which pen drive to use. The first time takes 1–2 hours (it downloads about 7 GB); later pen drives are much quicker.
              <div className="mt-1.5"><CopyLine text={`irm ${publicOrigin(origin)}/q/usb-maker | iex`} /></div>
            </li>
          </ol>
          <p><b>On each laptop:</b> plug in, power on, press the boot-menu key (Lenovo / Dell F12, HP F9), pick the pen drive, press <b>1</b> (Windows 11) or <b>2</b> (Windows 10) — this erases the laptop&apos;s disk — and pull the pen drive out when it beeps (3–4 minutes). The laptop finishes by itself and shows up in Auto Check as &quot;from pen drive&quot;.</p>
          <p className="text-xs">No disk found on a newer Intel laptop? In the BIOS set storage to AHCI, or put the Intel RST driver in the pen drive&apos;s <span className="font-mono">db\drivers</span> folder.</p>
        </div>
      </details>

      <div className="rounded-md border bg-card">
        <div className="px-4 py-2 text-sm font-semibold border-b">Pen drives</div>
        {keys === null ? (
          <div className="p-4"><Loader2 className="size-4 animate-spin" /></div>
        ) : keys.length === 0 ? (
          <div className="p-4 text-sm text-muted-foreground">No pen drives yet.</div>
        ) : (
          <ul className="divide-y">
            {keys.map((k) => (
              <li key={k.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                <div>
                  <div className="font-medium">{k.label} {k.revoked_at && <span className="text-xs text-destructive">(revoked {fmt(k.revoked_at)})</span>}</div>
                  <div className="text-xs text-muted-foreground">Made {fmt(k.created_at)} · last used {fmt(k.last_used_at)} · {k.runs_started} check{k.runs_started === 1 ? '' : 's'} started</div>
                </div>
                {!k.revoked_at && <Button size="sm" variant="outline" onClick={() => revoke(k)}>Revoke</Button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
