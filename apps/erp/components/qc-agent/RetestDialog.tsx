'use client'

// "Test again" (2026-12-19): pick a few checks and the laptop tests only those --
// e.g. after a fan swap, just the fan (under the heat test's load) -- while every
// other result of the run stays. lib/qc-agent/retest.ts decides what each check
// needs on the laptop; /api/qc-agent/sessions/[id]/retest does it.
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { RotateCcw } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import { SimpleModal } from '@/components/SimpleModal'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

type V = { key: string; label: string; area: string; kind?: string; state: string }

const STATE_TEXT: Record<string, string> = { fail: 'Failed', warn: 'Warning', unknown: "Couldn't check", missing: 'Not answered', pending: 'Running' }
const STATE_TONE: Record<string, string> = { fail: 'text-destructive', warn: 'text-warning', unknown: 'text-warning', missing: 'text-muted-foreground', pending: 'text-muted-foreground' }
// What testing again means for a check, in one line.
const HOW: Record<string, string> = {
  ram_test: 'runs the RAM test again (4 min)',
  heat: 'runs the heat test again (3 min)',
  fan: 'heat test again (3 min), then answer on the laptop',
  disk_test: 'runs the disk test again (1–2 min)',
  drivers: 'searches Windows Update and installs missing drivers',
  feature_drivers: 'searches Windows Update and installs missing drivers',
  windows_updates: 'searches and installs Windows updates in the background',
  office: 'installs Microsoft 365 if missing',
  activation: 'tries to activate Windows',
}

export function RetestButton({ sessionId, verdicts, saved, onDone, className }: {
  sessionId: string
  verdicts: V[]
  /** The run is already saved: a new code is made for the same unit. */
  saved?: boolean
  onDone: (r: { id: string; code: string; new_run: boolean }) => void
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  // Owner's own template items aren't tested by the laptop; leave them to the review.
  const list = useMemo(() => verdicts.filter((v) => v.kind === 'auto' || v.kind === 'guided'), [verdicts])
  const areas = useMemo(() => [...new Set(list.map((v) => v.area))], [list])
  const problems = list.filter((v) => ['fail', 'warn', 'unknown'].includes(v.state)).map((v) => v.key)
  const toggle = (k: string) => setPicked((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n })

  const send = async () => {
    setBusy(true)
    try {
      const res = await apiFetch(`/api/qc-agent/sessions/${sessionId}/retest`, { method: 'POST', body: JSON.stringify({ keys: [...picked] }) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Could not ask the laptop.')
      toast.success(json.new_run ? `New code ${json.code} made for this unit.` : 'Sent to the laptop.')
      setOpen(false); setPicked(new Set())
      onDone(json)
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (!list.length) return null
  return (
    <>
      <Button type="button" variant="outline" size="sm" className={className} onClick={() => setOpen(true)}>
        <RotateCcw className="size-3.5" /> {saved ? 'Test some checks again' : 'Test again…'}
      </Button>
      <SimpleModal isOpen={open} onClose={() => setOpen(false)} title="Test again on the laptop" wide>
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            Pick what to test again, e.g. after replacing a part. Only these are tested; every other result stays.
            The hands-on ones open on the laptop&apos;s test page.
            {saved ? ' This check is saved, so a new code is made for the same unit; on the laptop run the line and type that code.' : ' If the laptop is off, start it and run the same line again: it reconnects and tests only these.'}
          </p>
          {problems.length > 0 && (
            <button type="button" className="text-xs underline" onClick={() => setPicked(new Set(problems))}>
              Pick the {problems.length} failed / warning / unchecked one{problems.length === 1 ? '' : 's'}
            </button>
          )}
          {areas.map((area) => (
            <div key={area}>
              <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1">{area}</div>
              <div className="rounded-md border divide-y">
                {list.filter((v) => v.area === area).map((v) => (
                  <label key={v.key} className="flex items-start gap-2 px-3 py-2 cursor-pointer hover:bg-muted/50">
                    <Checkbox checked={picked.has(v.key)} onCheckedChange={() => toggle(v.key)} className="mt-0.5" />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{v.label}</span>
                      {STATE_TEXT[v.state] && <span className={`ml-2 text-xs ${STATE_TONE[v.state] || ''}`}>{STATE_TEXT[v.state]}</span>}
                      <span className="block text-xs text-muted-foreground">{HOW[v.key] || (v.kind === 'guided' ? 'answer it again on the laptop' : 'read again from the laptop')}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          ))}
          <div className="flex justify-end gap-2 pt-1 sticky bottom-0 bg-card">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" disabled={!picked.size || busy} onClick={send}>
              {busy ? 'Sending…' : `Test ${picked.size || ''} on the laptop`}
            </Button>
          </div>
        </div>
      </SimpleModal>
    </>
  )
}
