'use client'

// Lead Bank (manager / owner): one deduplicated pool of prospects behind the
// Lead Sets. Every fetch is started here by a person; nothing runs on a
// schedule. Server-side every /api/lead-bank route re-checks the role --
// this page's gating is only for the menu.

import { useState } from 'react'
import Link from 'next/link'
import RequirePageAccess from '@/components/RequirePageAccess'
import { useRole } from '@/lib/auth/useRole'
import { Panes, ListItem } from '@/components/MasterDetail'
import { Button } from '@/components/ui/button'
import { ArrowLeft, Database } from 'lucide-react'
import { useGrid } from '@/components/lead-bank/ui'
import { BankOverview } from '@/components/lead-bank/BankOverview'
import { BankFetch } from '@/components/lead-bank/BankFetch'
import { BankContacts } from '@/components/lead-bank/BankContacts'
import { BankCampaigns } from '@/components/lead-bank/BankCampaigns'
import { BankGrid } from '@/components/lead-bank/BankGrid'
import { BankSuppressions } from '@/components/lead-bank/BankSuppressions'
import { BankSettings } from '@/components/lead-bank/BankSettings'
import { SignalsInbox } from '@/components/lead-bank/SignalsInbox'
import BulkImportDialog from '@/components/BulkImportDialog'

const SECTIONS = [
  { key: 'overview', title: 'Overview', sub: 'Levels, campaigns, what converts' },
  { key: 'fetch', title: 'Fetch leads', sub: 'Maps, registers, customers, Claude' },
  { key: 'contacts', title: 'Contacts', sub: 'Search the bank' },
  { key: 'campaigns', title: 'Campaigns', sub: 'Who gets which leads' },
  { key: 'signals', title: 'Buying signals', sub: 'Posts asking for laptops' },
  // Not in the menu: opened from Fetch leads ("Manage areas & categories").
  { key: 'grid', title: 'Areas & categories', sub: 'The fetch grid and weights', hidden: true },
  { key: 'suppressions', title: 'Do not contact', sub: 'Never fetched or called again' },
  { key: 'settings', title: 'Settings', sub: 'Limits, pitch, keywords' },
] as const
type SectionKey = (typeof SECTIONS)[number]['key']

function LeadBankInner() {
  const { isManagerOrAbove } = useRole()
  const grid = useGrid()
  const [section, setSection] = useState<SectionKey>('overview')
  const [open, setOpen] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [importing, setImporting] = useState(false)

  if (!isManagerOrAbove) return <p className="text-sm text-muted-foreground">The Lead Bank is for managers and the owner. Your leads are on the Leads page.</p>

  const go = (k: SectionKey) => { setSection(k); setOpen(true) }
  const current = SECTIONS.find((s) => s.key === section)!

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Link href="/dashboard/leads" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"><ArrowLeft className="h-4 w-4" />Lead Sets</Link>
          <h1 className="text-lg font-semibold flex items-center gap-2"><Database className="h-5 w-5" />Lead Bank</h1>
          <p className="text-sm text-muted-foreground">Every number lives here once. Fetch, then hand out through campaigns.</p>
        </div>
        <Button variant="outline" onClick={() => setImporting(true)}>Import CSV into the bank</Button>
      </div>

      <Panes
        open={open}
        onBack={() => setOpen(false)}
        backLabel="Lead Bank menu"
        list={
          <div className="space-y-1">
            {SECTIONS.filter((s) => !('hidden' in s)).map((s) => <ListItem key={s.key} selected={s.key === section || (section === 'grid' && s.key === 'fetch')} onClick={() => go(s.key)} title={s.title} sub={s.sub} />)}
          </div>
        }
      >
        {section === 'grid' && (
          <button type="button" onClick={() => go('fetch')} className="mb-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"><ArrowLeft className="h-4 w-4" />Fetch leads</button>
        )}
        <h2 className="mb-3 text-base font-semibold">{current.title}</h2>
        {section === 'overview' && <BankOverview refreshKey={refreshKey} />}
        {section === 'fetch' && <BankFetch grid={grid} onChanged={() => setRefreshKey((k) => k + 1)} onManageGrid={() => go('grid')} />}
        {section === 'contacts' && <BankContacts grid={grid} />}
        {section === 'campaigns' && <BankCampaigns grid={grid} />}
        {section === 'signals' && <SignalsInbox />}
        {section === 'grid' && <BankGrid grid={grid} />}
        {section === 'suppressions' && <BankSuppressions />}
        {section === 'settings' && <BankSettings />}
      </Panes>

      <BulkImportDialog mode="bank" open={importing} onOpenChange={setImporting} endpoint="/api/lead-bank/import" onImported={() => setRefreshKey((k) => k + 1)} />
    </div>
  )
}

export default function LeadBankPage() {
  return (
    <RequirePageAccess pageKey="leads">
      <LeadBankInner />
    </RequirePageAccess>
  )
}
