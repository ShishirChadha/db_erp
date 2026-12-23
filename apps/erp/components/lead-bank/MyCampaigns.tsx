'use client'

// "Get next N" buttons: one per Lead Bank campaign this person is a member
// of. Drawing puts the next best numbers into their own running Set for that
// campaign (and returns their untouched old ones to the bank).

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { apiFetch } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Download } from 'lucide-react'
import { toast } from 'sonner'

interface MyCampaign { id: string; name: string; description: string | null; batch_size: number }

export async function drawNext(campaignId: string): Promise<{ set_id: string; added: number } | null> {
  const res = await apiFetch(`/api/lead-bank/campaigns/${campaignId}/next-batch`, { method: 'POST', body: JSON.stringify({}) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) { toast.error(json.error || 'Could not get leads.'); return null }
  if (json.added === 0) toast.warning(json.cap_reached ? 'You have reached today\'s limit of new leads.' : 'No more leads match this campaign right now. Ask your manager to fetch more.')
  else toast.success(`${json.added} new leads added${json.released ? `, ${json.released} untouched old ones returned to the bank` : ''}.`)
  return json
}

export function MyCampaigns({ onDrawn }: { onDrawn: () => void }) {
  const router = useRouter()
  const [campaigns, setCampaigns] = useState<MyCampaign[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    apiFetch('/api/lead-bank/campaigns?mine=1').then((r) => (r.ok ? r.json() : [])).then((d) => setCampaigns(Array.isArray(d) ? d : []))
  }, [])
  if (campaigns.length === 0) return null
  return (
    <div className="rounded-md border p-3 space-y-2">
      <div className="text-sm font-medium">Lead Bank campaigns</div>
      <div className="flex flex-wrap gap-2">
        {campaigns.map((c) => (
          <Button key={c.id} size="sm" variant="outline" loading={busy === c.id} disabled={!!busy} onClick={async () => {
            setBusy(c.id)
            const r = await drawNext(c.id)
            setBusy(null)
            if (r?.set_id) { onDrawn(); if (r.added > 0) router.push(`/dashboard/leads?set=${r.set_id}`) }
          }}>
            <Download className="h-4 w-4 mr-1" />{c.name}: get {c.batch_size ?? 25}
          </Button>
        ))}
      </div>
    </div>
  )
}
