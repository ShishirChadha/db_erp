'use client'

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import { useRole } from '@/lib/auth/useRole'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from 'sonner'
import { Field } from './ui'

const REASONS: Record<string, string> = { opted_out: 'Asked not to be contacted', wrong_number: 'Wrong number', dnd: 'On DND', competitor: 'Competitor', staff: 'Our staff / family', erased: 'Data erased on request', other: 'Other' }

export function BankSuppressions() {
  const { isOwner } = useRole()
  const [rows, setRows] = useState<{ id: string; reason: string; note: string | null; created_at: string; by: string | null; kind: string }[]>([])
  const [total, setTotal] = useState(0)
  const [value, setValue] = useState('')
  const [reason, setReason] = useState('opted_out')
  const [note, setNote] = useState('')
  const [check, setCheck] = useState('')
  const [checked, setChecked] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await apiFetch('/api/lead-bank/suppressions')
    if (res.ok) { const d = await res.json(); setRows(d.data); setTotal(d.total) }
  }, [])
  useEffect(() => { load() }, [load])

  const add = async () => {
    const isEmail = value.includes('@')
    const res = await apiFetch('/api/lead-bank/suppressions', { method: 'POST', body: JSON.stringify({ [isEmail ? 'email' : 'phone']: value.trim(), reason, note }) })
    if (res.ok) { toast.success('Added. This number/email will never be fetched or handed out.'); setValue(''); setNote(''); load() }
    else toast.error((await res.json().catch(() => ({}))).error || 'Could not add.')
  }
  const doCheck = async () => {
    const res = await apiFetch(`/api/lead-bank/suppressions?check=${encodeURIComponent(check.trim())}`)
    if (res.ok) { const d = await res.json(); setChecked(d.suppressed ? `On the list (${REASONS[d.rows[0]?.reason] || d.rows[0]?.reason}).` : 'Not on the list.') }
  }

  return (
    <div className="space-y-4 max-w-2xl">
      <p className="text-sm text-muted-foreground">Numbers and emails here are never fetched, imported or handed to a caller again. Only a one-way hash is stored, not the number itself. Callers add to it with the &quot;Do not contact&quot; / &quot;Wrong number&quot; buttons.</p>
      <div className="rounded-md border p-3 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Phone or email"><Input value={value} onChange={(e) => setValue(e.target.value)} /></Field>
          <Field label="Reason">
            <Select value={reason} onValueChange={setReason}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(REASONS).filter(([k]) => k !== 'erased').map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
        </div>
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <Button size="sm" onClick={add} disabled={!value.trim()}>Add to do-not-contact</Button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Check a number or email"><Input value={check} onChange={(e) => { setCheck(e.target.value); setChecked(null) }} className="w-64" /></Field>
        <Button size="sm" variant="outline" onClick={doCheck} disabled={!check.trim()}>Check</Button>
        {checked && <span className="text-sm">{checked}</span>}
      </div>
      <div className="space-y-1">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{total} entries (latest 200)</div>
        {rows.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm">
            <div>
              <div className="text-xs text-muted-foreground tabular-nums">{new Date(r.created_at).toLocaleDateString()}{r.by ? ` · ${r.by}` : ''}</div>
              <div>{r.kind === 'phone' ? 'Phone' : 'Email'}: {REASONS[r.reason] || r.reason}{r.note ? ` · ${r.note}` : ''}</div>
            </div>
            {isOwner && r.reason !== 'erased' && (
              <Button size="sm" variant="ghost" onClick={async () => {
                if (!confirm('Allow contacting this number/email again?')) return
                const res = await apiFetch(`/api/lead-bank/suppressions?id=${r.id}`, { method: 'DELETE' })
                if (res.ok) load(); else toast.error('Could not remove.')
              }}>Remove</Button>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
