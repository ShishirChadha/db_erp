'use client'

// The caller's panel inside a lead: where the number came from, Call /
// WhatsApp / Email buttons (pre-filled pitch), and one-tap outcomes. Each
// outcome is a lead_touches row; the database moves the lead's status and
// the bank contact's rest period / do-not-contact from it.

import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Loader2, Phone, MessageCircle, Mail, ExternalLink, AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'
import { normalizeIndianPhone, whatsappNumberFor } from '@db/shared'
import {
  CHANNEL_LABELS, OUTCOME_BUTTONS, OUTCOME_LABELS, SIZE_EST_LABELS, SOURCE_LABELS, fillPitch,
  type TouchChannel, type TouchOutcome,
} from '@/lib/lead-bank/constants'
import { cn } from '@/lib/utils'

interface TouchRow { id: string; channel: TouchChannel; outcome: TouchOutcome; note: string | null; created_at: string; author_name: string | null }
interface ContactInfo {
  id: string; source: string | null; note: string | null; bought_before: boolean; website: string | null; party_type: string; phone_kind: string | null
  attempts: number; size_est: string | null; size_basis: string | null; size_band_actual: string | null
  existing_customer_id: string | null; consented: boolean
  locality: { name: string; city: string | null } | null; category: { name: string } | null
  sources: { source: string; url: string | null; seen_at: string }[]
}
interface OutreachData {
  touches: TouchRow[]; contact: ContactInfo | null; show_source: boolean
  pitch: { whatsapp: string; email_subject: string; email_body: string } | null
  staff_name: string | null; calls_today: number; call_cap: number | null
}

const TONE: Record<string, string> = {
  neutral: '', good: 'border-green-300 text-green-800 hover:bg-green-50', warn: 'border-amber-300 text-amber-800 hover:bg-amber-50', bad: 'border-red-300 text-red-700 hover:bg-red-50',
}

export function LeadOutreach({ leadId, name, phone, email, onStatus }: {
  leadId: string; name: string; phone: string | null; email: string | null
  onStatus: (status: string) => void
}) {
  const [data, setData] = useState<OutreachData | null>(null)
  const [loading, setLoading] = useState(true)
  const [channel, setChannel] = useState<TouchChannel>('call')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState<TouchOutcome | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await apiFetch(`/api/leads/${leadId}/touches`)
    if (res.ok) setData(await res.json())
    setLoading(false)
  }, [leadId])
  useEffect(() => { load() }, [load])

  const record = async (outcome: TouchOutcome) => {
    if ((outcome === 'do_not_contact' || outcome === 'wrong_number') && !confirm(`Mark "${name}" as ${OUTCOME_LABELS[outcome].toLowerCase()}? This number will never be handed out again.`)) return
    setSaving(outcome)
    const res = await apiFetch(`/api/leads/${leadId}/touches`, { method: 'POST', body: JSON.stringify({ channel, outcome, note: note.trim() || undefined }) })
    const json = await res.json().catch(() => ({}))
    setSaving(null)
    if (!res.ok) { toast.error(json.error || 'Could not save.'); return }
    toast.success(`${CHANNEL_LABELS[channel]}: ${OUTCOME_LABELS[outcome]}`)
    setNote('')
    if (json.status) onStatus(json.status)
    load()
  }

  const vars = { name: data?.contact?.party_type === 'individual' ? name.split(' ')[0] : name, staff: data?.staff_name }
  const wa = whatsappNumberFor(phone)
  const dial = normalizeIndianPhone(phone)
  const c = data?.contact
  const overCap = data?.call_cap != null && data.calls_today >= data.call_cap
  const firstUrl = c?.sources.find((s) => s.url)?.url

  return (
    <div className="rounded-md border p-3 space-y-3">
      {loading && !data ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : (
        <>
          {c && (
            <div className="text-xs text-muted-foreground space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {data?.show_source && c.source && <Badge variant="outline">{SOURCE_LABELS[c.source] || c.source}</Badge>}
                {c.category && <Badge variant="outline">{c.category.name}</Badge>}
                {c.locality && <Badge variant="outline">{c.locality.name}{c.locality.city ? `, ${c.locality.city}` : ''}</Badge>}
                {c.party_type === 'individual' && <Badge variant="outline" className="border-amber-300 text-amber-800">Personal number: be brief, stop if asked</Badge>}
                {c.phone_kind === 'landline' && <Badge variant="outline">Landline (no WhatsApp)</Badge>}
                {c.existing_customer_id && <Badge>Already a customer</Badge>}
                {c.consented && !c.bought_before && <Badge variant="outline" className="border-green-300 text-green-800">Shared their number with us</Badge>}
                {c.size_band_actual ? <Badge variant="outline">Size: {c.size_band_actual}</Badge> : c.size_est && <Badge variant="outline" title={c.size_basis || ''}>{SIZE_EST_LABELS[c.size_est]}</Badge>}
              </div>
              {c.note && <div>{c.note}</div>}
              <div className="flex flex-wrap gap-3">
                {data?.show_source && c.website && <a href={c.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-info hover:underline"><ExternalLink className="h-3 w-3" />Website</a>}
                {data?.show_source && firstUrl && <a href={firstUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-info hover:underline"><ExternalLink className="h-3 w-3" />Where we found them</a>}
                {c.attempts > 0 && <span>{c.attempts} unanswered tries</span>}
              </div>
              <div className="italic">Say who you are (DigitalBluez, Noida) and that their number is listed publicly{c.bought_before ? ' (they bought from us before)' : ''}.</div>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {dial && <a href={`tel:${dial.length === 10 && /^[6-9]/.test(dial) ? `+91${dial}` : `0${dial}`}`} onClick={() => setChannel('call')}><Button size="sm" variant="outline"><Phone className="h-4 w-4 mr-1" />Call</Button></a>}
            {wa && data?.pitch && (
              <a href={`https://wa.me/${wa}?text=${encodeURIComponent(fillPitch(data.pitch.whatsapp, vars))}`} target="_blank" rel="noreferrer" onClick={() => setChannel('whatsapp')}>
                <Button size="sm" variant="outline"><MessageCircle className="h-4 w-4 mr-1" />WhatsApp</Button>
              </a>
            )}
            {email && data?.pitch && (
              <a href={`mailto:${email}?subject=${encodeURIComponent(fillPitch(data.pitch.email_subject, vars))}&body=${encodeURIComponent(fillPitch(data.pitch.email_body, vars))}`} onClick={() => setChannel('email')}>
                <Button size="sm" variant="outline"><Mail className="h-4 w-4 mr-1" />Email</Button>
              </a>
            )}
          </div>

          {overCap && (
            <div className="flex items-start gap-2 rounded-md bg-amber-50 p-2 text-xs text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              You have made {data!.calls_today} calls today (limit {data!.call_cap}). Too many cold calls from one number get it reported and blocked by the telecom regulator: switch to WhatsApp/email or continue tomorrow.
            </div>
          )}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">What happened on this</span>
              <Select value={channel} onValueChange={(v) => setChannel(v as TouchChannel)}>
                <SelectTrigger className="h-8 w-[130px]"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(['call', 'whatsapp', 'email', 'visit'] as TouchChannel[]).map((ch) => <SelectItem key={ch} value={ch}>{CHANNEL_LABELS[ch]}</SelectItem>)}
                </SelectContent>
              </Select>
              <span className="text-muted-foreground">?</span>
            </div>
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional note (e.g. wants 5 laptops in March)" />
            <div className="flex flex-wrap gap-1.5">
              {(channel === 'call' ? OUTCOME_BUTTONS : [{ outcome: 'sent' as TouchOutcome, label: 'Sent, no reply yet', tone: 'neutral' as const }, ...OUTCOME_BUTTONS.filter((b) => !['no_answer', 'switched_off'].includes(b.outcome))]).map((b) => (
                <Button key={b.outcome} size="sm" variant="outline" className={cn(TONE[b.tone])} loading={saving === b.outcome} disabled={!!saving} onClick={() => record(b.outcome)}>{b.label}</Button>
              ))}
            </div>
          </div>

          {data && data.touches.length > 0 && (
            <div className="space-y-1 border-t pt-2">
              {data.touches.slice(0, 8).map((t) => (
                <div key={t.id} className="text-xs">
                  <span className="tabular-nums text-muted-foreground">{new Date(t.created_at).toLocaleString()}</span>{' '}
                  <span className="font-medium">{CHANNEL_LABELS[t.channel]}: {OUTCOME_LABELS[t.outcome]}</span>
                  {t.author_name && <span className="text-muted-foreground"> · {t.author_name}</span>}
                  {t.note && <div className="text-muted-foreground">{t.note}</div>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
