'use client'

import { CopyLine } from '@/components/qc-agent/UpdatePanels'
import { USEFUL_COMMANDS } from '@/lib/qc-agent/commands'

// "Useful commands" -- serial number, model, activation, BitLocker, restart into
// BIOS... to copy, or to send a customer. Same list as the pen drive's Notepad file.
export function UsefulCommands({ open = false }: { open?: boolean }) {
  return (
    <details className="rounded-md border bg-card p-4 text-sm" open={open}>
      <summary className="cursor-pointer font-semibold">Useful commands (serial number, model, activation, BitLocker, restart into BIOS…)</summary>
      <div className="mt-3 space-y-4">
        {USEFUL_COMMANDS.map((g) => (
          <div key={g.title} className="space-y-2">
            <div>
              <div className="font-medium">{g.title}</div>
              <div className="text-xs text-muted-foreground">{g.where}</div>
            </div>
            {g.items.map((c) => (
              <div key={c.label} className="space-y-1">
                <div className="text-xs">{c.label}{c.note && <span className="text-muted-foreground"> — {c.note}</span>}</div>
                <CopyLine text={c.cmd} />
              </div>
            ))}
          </div>
        ))}
        <p className="text-xs text-muted-foreground">Read-only unless a note says it changes something. Safe to send to a customer.</p>
      </div>
    </details>
  )
}
