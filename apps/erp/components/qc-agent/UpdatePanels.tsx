'use client'

// Shared by Auto Check (our stock) and Troubleshoot (customers' computers):
// the copy-to-clipboard line, the Windows Update box and the maker updates box.
import { useState } from 'react'
import { Copy, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '@/lib/api-client'
import { Checkbox } from '@/components/ui/checkbox'
import { VENDOR_LABEL } from '@/lib/qc-agent/vendors'

export interface WuItem { title: string; mb?: number; severity?: string; categories?: string }
export interface WindowsUpdateBox {
  from: 'background' | 'check_again'
  skipped_reason: string | null
  error: string | null
  installed: { title: string; ok: boolean }[]
  available_drivers: WuItem[]
  software: WuItem[]
  firmware: WuItem[]
  restart_needed: boolean
}

export interface LenovoPkg { id: string; title: string; version: string; kind: 'driver' | 'bios' | 'firmware'; status: 'available' | 'up_to_date' | 'unknown' | 'installed'; installed?: string | null; reason?: string | null }
export interface LenovoBox {
  vendor?: 'lenovo' | 'hp' | 'dell' | 'other'
  manufacturer?: string | null
  support?: { name: string; url: string } | null
  mt: string | null; error: string | null; bios: string | null
  packages: LenovoPkg[]
  background_results: { id: string; title: string; result: string }[]
  install: { at: string; state: 'running' | 'done' | 'bios'; progress?: string | null; results: { id: string; title: string; result: string }[]; reboot_required?: boolean; error?: string | null } | null
}

export function CopyLine({ text }: { text: string }) {
  return (
    <div className="flex items-stretch gap-2">
      <code className="flex-1 min-w-0 break-all rounded bg-muted px-3 py-2 font-mono text-sm">{text}</code>
      <button
        type="button"
        onClick={() => navigator.clipboard?.writeText(text).then(() => toast.success('Copied'))}
        className="rounded border px-3 hover:bg-muted"
        title="Copy"
      >
        <Copy className="size-4" />
      </button>
    </div>
  )
}

// What Windows Update did on this laptop: drivers installed, drivers still
// available, Windows updates pending and BIOS/firmware (never auto-installed).
export function WindowsUpdatePanel({ wu }: { wu: WindowsUpdateBox }) {
  const list = (items: { title: string }[], max = 8) => (
    <ul className="list-disc pl-5 space-y-0.5">
      {items.slice(0, max).map((x, i) => <li key={i}>{x.title}</li>)}
      {items.length > max && <li className="list-none text-muted-foreground">…and {items.length - max} more</li>}
    </ul>
  )
  const ok = wu.installed.filter((x) => x.ok)
  const bad = wu.installed.filter((x) => !x.ok)
  return (
    <div className="rounded-md border bg-card p-4 text-sm space-y-2">
      <div className="font-semibold">Windows Update {wu.from === 'check_again' && <span className="text-xs font-normal text-muted-foreground">(from Check again)</span>}</div>
      {wu.skipped_reason && <p className="text-muted-foreground">Not searched: {wu.skipped_reason}.</p>}
      {wu.error && <p className="text-warning">Could not search Windows Update: {wu.error}</p>}
      {wu.restart_needed && <p className="rounded border border-warning bg-warning/10 px-2 py-1 font-medium">Restart needed to finish installing. Restart the laptop, run the line again to reconnect, then press Check again.</p>}
      {ok.length > 0 && <div><div className="font-medium text-success">Drivers installed ({ok.length})</div>{list(ok)}</div>}
      {bad.length > 0 && <div><div className="font-medium text-destructive">Failed to install ({bad.length})</div>{list(bad)}</div>}
      {wu.available_drivers.length > 0 && <div><div className="font-medium">Drivers available, not installed ({wu.available_drivers.length})</div>{list(wu.available_drivers)}</div>}
      {wu.software.length > 0 && <div><div className="font-medium">Windows updates pending ({wu.software.length}) — not installed by Auto Check</div>{list(wu.software)}</div>}
      {wu.firmware.length > 0 && (
        <div>
          <div className="font-medium">BIOS / firmware available — never installed automatically</div>
          {list(wu.firmware)}
          <p className="text-xs text-muted-foreground mt-1">Install it yourself only with the charger plugged in; a power cut during a BIOS update can kill the board.</p>
        </div>
      )}
      {!wu.skipped_reason && !wu.error && !wu.installed.length && !wu.available_drivers.length && !wu.software.length && !wu.firmware.length && !wu.restart_needed && (
        <p className="text-muted-foreground">Nothing pending on Windows Update.</p>
      )}
    </div>
  )
}

// Lenovo's own updates for this model (catalog the laptop read itself):
// drivers/utilities were installed automatically when that option was on;
// anything still available, BIOS and firmware included, can be ticked and
// installed here. The laptop re-checks fit, checksum and (BIOS) power first.
export function LenovoPanel({ lenovo, sessionId, connected, onRefresh }: { lenovo: LenovoBox; sessionId: string; connected: boolean; onRefresh: () => Promise<void> | void }) {
  const available = lenovo.packages.filter((p) => p.status === 'available')
  const [picked, setPicked] = useState<Set<string>>(() => new Set(available.filter((p) => p.kind === 'driver').map((p) => p.id)))
  const [busy, setBusy] = useState(false)
  const pickedBios = available.some((p) => p.kind !== 'driver' && picked.has(p.id))
  const running = lenovo.install?.state === 'running'
  const install = async () => {
    if (pickedBios && !confirm('A BIOS / firmware update rewrites the laptop\'s firmware and restarts it.\n\nKeep the charger plugged in and do NOT switch it off until Windows is back.\n\nInstall now?')) return
    setBusy(true)
    try {
      const res = await apiFetch(`/api/qc-agent/sessions/${sessionId}/lenovo-install`, { method: 'POST', body: JSON.stringify({ ids: Array.from(picked) }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not start the install.')
      toast.success('Sent to the laptop. Installing…')
      await onRefresh()
    } catch (e: any) { toast.error(e.message) } finally { setBusy(false) }
  }
  const bgOk = lenovo.background_results.filter((r) => r.result === 'ok')
  const bgBad = lenovo.background_results.filter((r) => r.result !== 'ok')
  const tag = (p: LenovoPkg) => p.kind === 'bios' ? 'BIOS' : p.kind === 'firmware' ? 'Firmware' : 'Driver'
  const maker = VENDOR_LABEL[lenovo.vendor || 'lenovo'] || 'Maker'
  if (lenovo.vendor === 'other') {
    return (
      <div className="rounded-md border bg-card p-4 text-sm space-y-1">
        <div className="font-semibold">Maker updates</div>
        <p className="text-muted-foreground">{lenovo.manufacturer || 'This maker'} has no public update catalog, so drivers come from Windows Update (box above).</p>
        {lenovo.support
          ? <p>For BIOS or anything Windows Update lacks: <a className="underline text-primary" href={lenovo.support.url} target="_blank" rel="noreferrer">{lenovo.support.name} support downloads</a> (search by the serial number).</p>
          : <p>For BIOS or anything Windows Update lacks, use the maker&apos;s support website with the serial number.</p>}
      </div>
    )
  }
  return (
    <div className="rounded-md border bg-card p-4 text-sm space-y-2">
      <div className="font-semibold">{maker} updates {lenovo.mt && <span className="text-xs font-normal text-muted-foreground">({lenovo.vendor === 'hp' ? 'board' : lenovo.vendor === 'dell' ? 'system ID' : 'machine type'} {lenovo.mt}{lenovo.bios ? ` · BIOS ${lenovo.bios}` : ''})</span>}</div>
      {lenovo.error && <p className="text-warning">Could not read {maker}&apos;s update list: {lenovo.error}</p>}
      {bgOk.length > 0 && <div><div className="font-medium text-success">Installed automatically ({bgOk.length})</div><ul className="list-disc pl-5">{bgOk.map((r) => <li key={r.id}>{r.title}</li>)}</ul></div>}
      {bgBad.length > 0 && <div><div className="font-medium text-destructive">Could not install</div><ul className="list-disc pl-5">{bgBad.map((r) => <li key={r.id}>{r.title} — {r.result}</li>)}</ul></div>}
      {lenovo.install && (
        <div className={`rounded border px-2 py-1.5 ${lenovo.install.state === 'running' ? 'border-primary/40 bg-primary/5' : lenovo.install.state === 'bios' ? 'border-warning bg-warning/10' : ''}`}>
          {lenovo.install.state === 'running' && <div className="flex items-center gap-2"><Loader2 className="size-4 animate-spin" /> {lenovo.install.progress || 'Installing on the laptop…'}</div>}
          {lenovo.install.state === 'bios' && <div className="font-medium">The BIOS is updating and the laptop restarts by itself. Do not switch it off. After Windows is back, run the line again and press Check again.</div>}
          {lenovo.install.results.length > 0 && <ul className="list-disc pl-5 mt-1">{lenovo.install.results.map((r) => <li key={r.id} className={r.result === 'ok' ? 'text-success' : r.result.startsWith('flashing') ? '' : 'text-destructive'}>{r.title}: {r.result === 'ok' ? 'installed' : r.result}</li>)}</ul>}
          {lenovo.install.state === 'done' && lenovo.install.reboot_required && <div className="mt-1 font-medium">Restart the laptop to finish, run the line again, then press Check again.</div>}
          {lenovo.install.error && <div className="text-destructive">{lenovo.install.error}</div>}
        </div>
      )}
      {available.length > 0 ? (
        <div className="space-y-1.5">
          <div className="font-medium">Available for this laptop ({available.length})</div>
          {available.map((p) => (
            <label key={p.id} className="flex items-start gap-2">
              <Checkbox checked={picked.has(p.id)} disabled={running} onCheckedChange={(v) => setPicked((s) => { const n = new Set(s); if (v) n.add(p.id); else n.delete(p.id); return n })} className="mt-0.5" />
              <span>
                <span className={`text-[10px] uppercase font-semibold mr-1 ${p.kind === 'driver' ? 'text-muted-foreground' : 'text-warning'}`}>{tag(p)}</span>
                {p.title} <span className="text-muted-foreground">v{p.version}{p.installed ? ` (now ${p.installed})` : ' (not installed)'}</span>
              </span>
            </label>
          ))}
          {available.some((p) => p.kind !== 'driver') && <p className="text-xs text-muted-foreground">BIOS / firmware are never ticked for you. The laptop checks the charger is in and the battery is at least 30% before flashing, and pauses BitLocker so it won&apos;t ask for a recovery key.</p>}
          <button type="button" onClick={install} disabled={busy || running || !picked.size || !connected}
            className="rounded bg-primary text-primary-foreground px-3 py-1.5 font-medium disabled:opacity-50">
            {busy ? 'Sending…' : `Install ${picked.size} on the laptop`}
          </button>
          {!connected && <span className="ml-2 text-xs text-muted-foreground">Laptop not connected — reconnect it first.</span>}
        </div>
      ) : (
        !lenovo.error && <p className="text-muted-foreground">Everything {maker} has for this computer is installed and current.</p>
      )}
    </div>
  )
}
