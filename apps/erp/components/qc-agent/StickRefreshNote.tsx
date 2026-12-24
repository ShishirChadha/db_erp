'use client'

import { Usb } from 'lucide-react'

// What the pen drive's menu refreshed on the stick before it started this run
// (options.stick_refresh, from POST /q/usb/start; see STICK_FILES in
// lib/qc-agent/launcher.ts). Runs started any other way have none and show nothing.

const LABEL: Record<string, string> = {
  'deploy.cmd': 'Windows installer',
  'go.ps1': 'menu',
  'firstlogon.ps1': 'first sign-in setup',
  'unattend.xml': 'Windows setup answers',
  'chrome-assoc.xml': 'Chrome settings',
  'line.txt': 'instructions file',
}

export interface StickRefreshInfo { state?: string; updated?: string[]; failed?: string[]; at?: string }

const names = (xs?: string[]) => (xs || []).map((x) => LABEL[x] || x).join(', ')

export function StickRefreshNote({ info }: { info?: StickRefreshInfo | null }) {
  if (!info?.state) return null
  const when = info.at ? new Date(info.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''
  let text: string
  let tone: string
  if (info.state === 'updated') {
    const n = info.updated?.length || 0
    text = `Pen drive updated: ${n} file${n === 1 ? '' : 's'} brought up to date (${names(info.updated)}).`
    tone = 'border-success bg-success/10'
  } else if (info.state === 'current') {
    text = 'Pen drive checked: already up to date.'
    tone = 'border-border bg-muted/40'
  } else {
    text = 'Pen drive not checked: the ERP could not be reached when the menu started.'
    tone = 'border-border bg-muted/40'
  }
  return (
    <div className={`rounded-md border px-3 py-2 text-sm mb-3 flex items-start gap-2 ${tone}`}>
      <Usb className="size-4 mt-0.5 shrink-0" />
      <div>
        <div>{text}{when && <span className="text-xs text-muted-foreground ml-2">{when}</span>}</div>
        {!!info.failed?.length && (
          <div className="text-warning text-xs mt-0.5">Could not update: {names(info.failed)}. Is the pen drive write-protected? Use Update a pen drive.</div>
        )}
      </div>
    </div>
  )
}
