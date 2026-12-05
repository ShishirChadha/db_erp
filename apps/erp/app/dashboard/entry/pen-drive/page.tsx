'use client'

// New Entry -> Make Pen Drive. One click makes a one-time line; pasted in
// Terminal (Mac) or PowerShell (Windows) it erases the chosen USB pen drive and
// copies the office server's Windows 11/10 Pro, Chrome and Microsoft 365
// installer onto it, plus this pen drive's own key. See lib/qc-agent/usb/writer.ts.

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Usb } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api-client'
import RequirePageAccess from '@/components/RequirePageAccess'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CopyLine } from '@/components/qc-agent/UpdatePanels'
import { UsefulCommands } from '@/components/qc-agent/UsefulCommands'

interface Status {
  bundle: { reachable: boolean; built_at: string | null; windows: string[]; total_gb: number | null; error?: string }
  wifi_ssid: string | null
  can_edit_wifi: boolean
}
interface Made { mode: 'make' | 'update'; label?: string; mac: string; windows: string; expires_in_minutes: number }

function PenDrivePage() {
  const router = useRouter()
  const [status, setStatus] = useState<Status | null>(null)
  const [office, setOffice] = useState<'home' | 'business'>('home')
  const [making, setMaking] = useState(false)
  const [made, setMade] = useState<Made | null>(null)
  const [os, setOs] = useState<'mac' | 'windows'>('mac')
  const [wifiEdit, setWifiEdit] = useState(false)
  const [ssid, setSsid] = useState('')
  const [pw, setPw] = useState('')

  const load = async () => {
    const res = await apiFetch('/api/pen-drive/status')
    const json = await res.json().catch(() => null)
    if (res.ok) setStatus(json)
  }
  useEffect(() => {
    load()
    if (typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)) setOs('windows')
  }, [])

  const make = async (mode: 'make' | 'update') => {
    setMaking(true)
    try {
      const res = await apiFetch('/api/pen-drive/make', { method: 'POST', body: JSON.stringify({ office, mode }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not start')
      setMade(json)
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setMaking(false)
    }
  }

  const saveWifi = async () => {
    const res = await apiFetch('/api/pen-drive/status', { method: 'PUT', body: JSON.stringify({ ssid, password: pw }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(json.error || 'Could not save'); return }
    toast.success(ssid ? 'Shop Wi-Fi saved — new pen drives carry it.' : 'Shop Wi-Fi removed.')
    setWifiEdit(false); setPw('')
    load()
  }

  const b = status?.bundle
  const ready = !!b?.reachable && !!b?.built_at

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <button onClick={() => router.push('/dashboard/entry')} className="text-sm text-muted-foreground hover:text-foreground">← Back</button>
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2"><Usb className="size-6" /> Make Pen Drive</h1>
        <p className="text-sm text-muted-foreground mt-1">
          A pen drive that installs <b>Windows 11 Pro or 10 Pro</b> on a laptop, then Chrome and Microsoft 365 (not activated), joins the shop Wi-Fi and starts <b>Auto Check</b> by itself.
          It also works on laptops that already have Windows (Auto Check, check only, troubleshoot). One pen drive can do many laptops.
        </p>
      </div>

      <div className="rounded-md border bg-card p-4 text-sm space-y-1">
        <div className="font-semibold">On the office server</div>
        {!status ? <Loader2 className="size-4 animate-spin" /> : ready ? (
          <>
            <div>{b!.windows.join(' · ') || 'Windows images'} — {b!.total_gb} GB</div>
            <div className="text-xs text-muted-foreground">Prepared {new Date(b!.built_at!).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}. Each laptop also gets every Windows update from Auto Check after installing.</div>
          </>
        ) : <div className="text-warning">{b?.error || 'Not ready yet.'}</div>}
        <div className="pt-2">
          Shop Wi-Fi on new pen drives: <b>{status?.wifi_ssid || 'none'}</b>
          {status?.can_edit_wifi && !wifiEdit && <button type="button" className="ml-2 underline text-xs" onClick={() => { setSsid(status?.wifi_ssid || ''); setWifiEdit(true) }}>Change</button>}
        </div>
        {wifiEdit && (
          <div className="flex flex-wrap gap-2 pt-1">
            <Input className="max-w-48" placeholder="Wi-Fi name" value={ssid} onChange={(e) => setSsid(e.target.value)} />
            <Input className="max-w-48" placeholder="Password" type="password" value={pw} onChange={(e) => setPw(e.target.value)} />
            <Button size="sm" onClick={saveWifi}>Save</Button>
            <Button size="sm" variant="outline" onClick={() => setWifiEdit(false)}>Cancel</Button>
          </div>
        )}
      </div>

      {!made ? (
        <div className="rounded-md border bg-card p-4 space-y-3 text-sm">
          <div className="font-semibold">Microsoft 365 for</div>
          <div className="flex gap-2">
            {(['home', 'business'] as const).map((k) => (
              <button key={k} type="button" onClick={() => setOffice(k)}
                className={`px-3 h-8 rounded-md border text-sm ${office === k ? 'bg-primary text-primary-foreground border-primary' : 'bg-card hover:bg-muted'}`}>
                {k === 'home' ? 'Home users (Personal / Family)' : 'Business'}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => make('make')} disabled={making || !ready}>
              {making ? <Loader2 className="size-4 animate-spin" /> : <Usb className="size-4" />} Make a new pen drive
            </Button>
            <Button variant="outline" onClick={() => make('update')} disabled={making || !ready}>Update a pen drive</Button>
          </div>
          <div className="text-xs text-muted-foreground space-y-1">
            <p><b>Fastest (2–5 minutes):</b> a computer that keeps a copy of the Windows files, or plug an <b>existing DB pen drive</b> in next to the new one — it copies drive to drive. Otherwise the first pen drive downloads from the office server (about 35 minutes on the office network, hours over the internet) and offers to keep a copy for next time. On Windows you can also use Windows ISO files on that PC.</p>
            <p><b>Update</b> keeps the pen drive&apos;s key and only replaces what changed — usually seconds.</p>
          </div>
          {!ready && status && <div className="text-xs text-muted-foreground">Available once the office server has the Windows files.</div>}
        </div>
      ) : (
        <div className="rounded-md border border-primary/40 bg-card p-4 space-y-3 text-sm">
          <div className="font-semibold">{made.mode === 'update' ? 'Plug in the DB pen drive to update, then:' : 'Plug in a pen drive (16 GB or more, USB 3) — and, for speed, an existing DB pen drive next to it — then:'}</div>
          <div className="flex gap-2">
            {(['mac', 'windows'] as const).map((k) => (
              <button key={k} type="button" onClick={() => setOs(k)}
                className={`px-3 h-8 rounded-md border text-sm ${os === k ? 'bg-primary text-primary-foreground border-primary' : 'bg-card hover:bg-muted'}`}>
                {k === 'mac' ? 'Mac' : 'Windows'}
              </button>
            ))}
          </div>
          {os === 'mac' ? (
            <ol className="list-decimal pl-5 space-y-2">
              <li>Press <b>Command + Space</b>, type <b>Terminal</b>, press Enter.</li>
              <li>Paste this line and press Enter:<div className="mt-1.5"><CopyLine text={made.mac} /></div></li>
            </ol>
          ) : (
            <ol className="list-decimal pl-5 space-y-2">
              <li>Press <b>Win + X</b> and choose <b>Terminal (Admin)</b> or <b>Windows PowerShell (Admin)</b>. Click Yes.</li>
              <li>Paste this line and press Enter:<div className="mt-1.5"><CopyLine text={made.windows} /></div></li>
            </ol>
          )}
          {made.mode === 'update' ? (
            <ol className="list-decimal pl-5 space-y-1 text-muted-foreground" start={3}>
              <li>It finds the DB pen drive, replaces the small files and copies only Windows files that changed. Its key stays the same.</li>
            </ol>
          ) : (
            <ol className="list-decimal pl-5 space-y-1 text-muted-foreground" start={3}>
              <li>It lists the USB disks. Type the one to use, then its size to confirm — <b>it erases that disk</b>. (An existing DB pen drive is marked, so you don&apos;t pick it by mistake.)</li>
              <li>It copies the Windows files from the fastest place it finds and says when the pen drive is ready.</li>
            </ol>
          )}
          <div className="text-xs text-muted-foreground">
            This line works {made.mode === 'update' ? '' : 'once, '}for {made.expires_in_minutes / 60} hours. <button type="button" className="underline" onClick={() => setMade(null)}>Back</button>
            {made.label && <> · Lost a pen drive? The owner can revoke &quot;{made.label}&quot; in Settings → Auto Check Pen Drives.</>}
          </div>
        </div>
      )}

      <div className="rounded-md border bg-card p-4 text-sm space-y-1 text-muted-foreground">
        <div className="font-semibold text-foreground">Using it on a laptop</div>
        <p><b>To install Windows:</b> plug it in, power on, press the boot-menu key (Lenovo / Dell F12, HP F9) and pick the pen drive. Press <b>1</b> for Windows 11 Pro or <b>2</b> for Windows 10 Pro — this erases the laptop&apos;s disk — and pull the pen drive out when it beeps. The laptop finishes by itself (account <b>DB</b>, password <b>1234</b>) and shows up in Auto Check as &quot;from pen drive&quot;.</p>
        <p><b>Laptop already has Windows:</b> plug it in, open Terminal (Admin), type the usual Auto Check line and choose 1, 2 or 3.</p>
        <p className="text-xs">Laptops must start in UEFI mode (the normal setting). No disk found on a newer Intel laptop? In the BIOS set storage to AHCI.</p>
      </div>
      <UsefulCommands />
    </div>
  )
}

export default function PenDrivePageGuarded() {
  return <RequirePageAccess pageKey="new_entry"><PenDrivePage /></RequirePageAccess>
}
