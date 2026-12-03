'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { apiFetch } from '@/lib/api-client'
import { useRole } from '@/lib/auth/useRole'
import { useAsyncAction } from '@/lib/useAsyncAction'
import { ArrowLeft, Building2, Users, SlidersHorizontal, Paintbrush, Zap, Search } from 'lucide-react'

// Exactly one of these renders at a time (see the category === 'x' checks
// below), but all 15 used to ship in every visitor's initial bundle regardless
// of which tab they open -- 9 of them owner-only, so every employee downloaded
// admin-only code (WebsiteAdminManager alone is 883 lines) they can never see.
// next/dynamic code-splits each into its own chunk, fetched only on first
// click, matching the pattern already used for on-click dialogs elsewhere
// (e.g. app/dashboard/sales/page.tsx).
const DropdownOptionsManager = dynamic(() => import('@/components/DropdownOptionsManager'), { ssr: false })
const SkuCategoryTemplatesManager = dynamic(() => import('@/components/SkuCategoryTemplatesManager'), { ssr: false })
const SacCodesManager = dynamic(() => import('@/components/SacCodesManager'), { ssr: false })
const UserManager = dynamic(() => import('@/components/UserManager'), { ssr: false })
const AttendanceSettingsManager = dynamic(() => import('@/components/AttendanceSettingsManager'), { ssr: false })
const ActiveSessionsManager = dynamic(() => import('@/components/ActiveSessionsManager'), { ssr: false })
const BusinessProfileManager = dynamic(() => import('@/components/BusinessProfileManager'), { ssr: false })
const TagsManager = dynamic(() => import('@/components/TagsManager'), { ssr: false })
const WebsiteAdminManager = dynamic(() => import('@/components/WebsiteAdminManager'), { ssr: false })
const WebsiteSeoManager = dynamic(() => import('@/components/WebsiteSeoManager'), { ssr: false })
const FieldRedactionManager = dynamic(() => import('@/components/FieldRedactionManager'), { ssr: false })
const DigestsManager = dynamic(() => import('@/components/DigestsManager'), { ssr: false })
const MarketingSettingsManager = dynamic(() => import('@/components/MarketingSettingsManager'), { ssr: false })
const AppearanceManager = dynamic(() => import('@/components/AppearanceManager'), { ssr: false })
const NavigationManager = dynamic(() => import('@/components/NavigationManager'), { ssr: false })
const AuditLogPage = dynamic(() => import('./audit-log/page'), { ssr: false })
const BackupPageGuarded = dynamic(() => import('./backup/page'), { ssr: false })
const ListPageSizeManager = dynamic(() => import('@/components/ListPageSizeManager'), { ssr: false })
const UsbKeysManager = dynamic(() => import('@/components/qc-agent/UsbKeysManager'), { ssr: false })
const AssistantSettingsManager = dynamic(() => import('@/components/assistant/AssistantSettingsManager'), { ssr: false })

interface AssetCounter {
  prefix: string
  year: string
  last_number: number
  year_suffix: string
}

const ENTITY_LABELS: Record<string, string> = {
  DBAS: 'Digitalbluez',
  TTAS: 'Techtenth',
  CSAS: 'Cash',
  OTHR: 'Other',
}

// ownerOnly defaults to true when omitted -- only the 3 self-service tabs below
// explicitly opt out. Settings itself is open to every signed-in role (see
// SettingsPageGuarded); this is what actually gates the admin tabs now that the
// outer <RequireOwner> is gone. Audit Log and Backup moved in here from being
// standalone top-level nav items (components/sidebar.tsx, 2026-09 regroup) --
// their underlying page components are reused as-is via direct import, not
// duplicated; the original /dashboard/settings/audit-log and .../backup routes
// still work if linked directly, they're just no longer in the sidebar.
const CATEGORIES = [
  { key: 'appearance', label: 'Appearance', ownerOnly: false },
  { key: 'navigation', label: 'My Navigation', ownerOnly: false },
  { key: 'audit_log', label: 'Audit Log', ownerOnly: false },
  { key: 'asset_numbering', label: 'Asset Numbering', ownerOnly: true },
  { key: 'dropdown_options', label: 'Dropdown Options', ownerOnly: true },
  { key: 'sku_categories', label: 'SKU Categories', ownerOnly: true },
  { key: 'sac_codes', label: 'SAC Codes', ownerOnly: true },
  { key: 'business_profiles', label: 'Business Profiles', ownerOnly: true },
  { key: 'users', label: 'Users & Access', ownerOnly: true },
  { key: 'active_sessions', label: 'Active Devices', ownerOnly: true },
  { key: 'activity_tags', label: 'Activity Tags', ownerOnly: true },
  { key: 'attendance', label: 'Attendance & Staff', ownerOnly: true },
  { key: 'website_admin', label: 'Website Admin', ownerOnly: true },
  { key: 'website_seo', label: 'Website SEO', ownerOnly: true },
  { key: 'field_redaction', label: 'Field Redaction', ownerOnly: true },
  { key: 'digests', label: 'Digests', ownerOnly: true },
  { key: 'marketing', label: 'Marketing', ownerOnly: true },
  { key: 'backup', label: 'Backup', ownerOnly: true },
  { key: 'list_page_size', label: 'List Page Size', ownerOnly: true },
  { key: 'usb_keys', label: 'Auto Check Pen Drives', ownerOnly: true },
  // Shown only to DB's master -- see dbMaster below, not just ownerOnly.
  { key: 'db_assistant', label: 'DB Assistant', ownerOnly: true },
] as const

type CategoryKey = typeof CATEGORIES[number]['key']

// Zoho Books' own "All Settings" landing page groups its ~40 settings into 5
// labeled card sections (Organization / Users & Roles / Setup & Configurations
// / Customization / Automation) instead of one long alphabetized list -- this
// re-buckets our 20 CATEGORIES the same way, by what they actually configure,
// not alphabetically. A category's ownerOnly/visibility rule still lives once
// on CATEGORIES above; this only controls which card it's grouped under.
const GROUPS: { key: string; label: string; icon: typeof Building2; iconClass: string; items: CategoryKey[] }[] = [
  {
    key: 'organization', label: 'Organization', icon: Building2,
    iconClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400',
    items: ['appearance', 'navigation', 'business_profiles', 'backup', 'audit_log'],
  },
  {
    key: 'users_access', label: 'Users & Access', icon: Users,
    iconClass: 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-400',
    items: ['users', 'active_sessions', 'field_redaction'],
  },
  {
    key: 'setup', label: 'Setup & Configurations', icon: SlidersHorizontal,
    iconClass: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-400',
    items: ['asset_numbering', 'dropdown_options', 'sku_categories', 'sac_codes', 'attendance', 'list_page_size', 'usb_keys'],
  },
  {
    key: 'customization', label: 'Customization', icon: Paintbrush,
    iconClass: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-400',
    items: ['website_admin', 'website_seo', 'marketing', 'activity_tags'],
  },
  {
    key: 'automation', label: 'Automation', icon: Zap,
    iconClass: 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-400',
    items: ['digests', 'db_assistant'],
  },
]

function AssetNumberingSection() {
  const [counters, setCounters] = useState<AssetCounter[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<string | null>(null)
  const savingRef = useRef<Set<string>>(new Set())

  // Edit state
  const [editValues, setEditValues] = useState<Record<string, { last: number; suffix: string }>>({})

  const fetchCounters = async () => {
    setLoading(true)
    const res = await apiFetch('/api/settings/asset-counters')
    if (res.ok) {
      const data = await res.json()
      setCounters(data)
      const init: any = {}
      data.forEach((c: AssetCounter) => {
        init[c.prefix] = { last: c.last_number, suffix: c.year_suffix || '' }
      })
      setEditValues(init)
    }
    setLoading(false)
  }

  useEffect(() => {
    fetchCounters()
  }, [])

  // Save acts on one prefix row at a time -- guard re-entrancy per-prefix so a
  // double click on the same row's Save button can't fire a duplicate update.
  const handleSave = async (prefix: string) => {
    if (savingRef.current.has(prefix)) return
    savingRef.current.add(prefix)
    setSaving(prefix)
    try {
      const vals = editValues[prefix]
      const res = await apiFetch('/api/settings/asset-counters', {
        method: 'PUT',
        body: JSON.stringify({
          prefix,
          last_number: vals.last,
          year_suffix: vals.suffix || null,
        }),
      })
      if (res.ok) {
        alert(`Counter for ${prefix} updated.`)

        fetchCounters()
      } else {
        const err = await res.json().catch(() => ({}))
        alert(err.error || 'Failed to update')
      }
    } finally {
      savingRef.current.delete(prefix)
      setSaving(prev => (prev === prefix ? null : prev))
    }
  }

  const { run: handleRecalculate, pending: refreshing } = useAsyncAction(async () => {
    const res = await apiFetch('/api/settings/asset-counters', { method: 'POST' })
    if (res.ok) {
      alert('Counters recalculated from existing assets.')
      fetchCounters()
    } else {
      const err = await res.json().catch(() => ({}))
      alert(err.error || 'Recalculate failed')
    }
  })

  const updateEdit = (prefix: string, field: 'last' | 'suffix', value: string) => {
    setEditValues(prev => ({
      ...prev,
      [prefix]: {
        ...prev[prefix],
        [field]: field === 'last' ? parseInt(value) || 0 : value,
      },
    }))
  }

  if (loading) return <p className="text-sm text-muted-foreground">Loading...</p>

  return (
    <div>
      <p className="text-sm text-muted-foreground mb-4">
        Set the last used number and year suffix. After saving, the counter is automatically refreshed from actual assets.
      </p>

      <table className="min-w-full border mb-4">
        <thead>
          <tr>
            <th className="border p-2">Entity</th>
            <th className="border p-2">Prefix</th>
            <th className="border p-2">Year Suffix (e.g., 26)</th>
            <th className="border p-2">Last Used Seq</th>
            <th className="border p-2">Preview</th>
            <th className="border p-2">Action</th>
          </tr>
        </thead>
        <tbody>
          {counters.map(counter => {
            const vals = editValues[counter.prefix] || { last: 0, suffix: '' }
            const nextNum = vals.last + 1
            const suffix = vals.suffix || new Date().getFullYear().toString().slice(-2) // fallback to current year if empty
            const preview = `${counter.prefix}${suffix}-${nextNum}`

            return (
              <tr key={counter.prefix}>
                <td className="border p-2">{ENTITY_LABELS[counter.prefix]}</td>
                <td className="border p-2 font-mono">{counter.prefix}</td>
                <td className="border p-2">
                  <input
                    type="text"
                    maxLength={2}
                    value={vals.suffix}
                    onChange={(e) => updateEdit(counter.prefix, 'suffix', e.target.value)}
                    className="border p-1 w-16 rounded"
                    placeholder="YY"
                  />
                </td>
                <td className="border p-2">
                  <input
                    type="number"
                    min={0}
                    value={vals.last}
                    onChange={(e) => updateEdit(counter.prefix, 'last', e.target.value)}
                    className="border p-1 w-24 rounded"
                  />
                </td>
                <td className="border p-2 font-mono text-muted-foreground">{preview}</td>
                <td className="border p-2">
                  <button
                    onClick={() => handleSave(counter.prefix)}
                    disabled={saving === counter.prefix}
                    className="bg-primary text-primary-foreground px-3 py-1 rounded disabled:opacity-50"
                  >
                    {saving === counter.prefix ? 'Saving…' : 'Save'}
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>

      <button
        onClick={handleRecalculate}
        disabled={refreshing}
        className="bg-secondary text-secondary-foreground px-4 py-2 rounded disabled:opacity-50"
      >
        {refreshing ? 'Recalculating…' : 'Refresh Counters from Database'}
      </button>
    </div>
  )
}

function SettingsPage() {
  const { isOwner, loading } = useRole()
  // Sorted A-Z for the tab list -- CATEGORIES above stays in its own
  // (unsorted) order since that's a more readable grouping to read as code.
  // DB answers to one person, so her tab is hidden from other owners too: the
  // config route says 403 to anyone but her master.
  // Remembered from the last visit so the tab shows at once (the check below
  // still runs and hides it if access was removed).
  const [dbMaster, setDbMaster] = useState(() => { try { return localStorage.getItem('db_master') === '1' } catch { return false } })
  useEffect(() => {
    if (!isOwner) return
    apiFetch('/api/assistant/config?lite=1').then(r => {
      setDbMaster(r.ok)
      try { r.ok ? localStorage.setItem('db_master', '1') : localStorage.removeItem('db_master') } catch { /* private mode */ }
    }).catch(() => {})
  }, [isOwner])
  const visibleCategories = CATEGORIES
    .filter(cat => isOwner || !cat.ownerOnly)
    .filter(cat => cat.key !== 'db_assistant' || dbMaster)
  const catByKey = useMemo(() => new Map(visibleCategories.map(c => [c.key, c])), [visibleCategories])

  // 'landing' is the Zoho-style grouped-cards index (the default); 'detail' is
  // the single open section, same inline-render mechanism this page already
  // had -- only the chrome around it (a Back link instead of an always-visible
  // side list) changed. No activeCategory is selected until a card link is
  // clicked, so there is no "first owner-only tab" to fall back to anymore.
  const [view, setView] = useState<'landing' | 'detail'>('landing')
  const [activeCategory, setActiveCategory] = useState<CategoryKey | null>(null)
  const [search, setSearch] = useState('')

  const openCategory = (key: CategoryKey) => { setActiveCategory(key); setView('detail') }

  // Search narrows the landing grid to matching items only (and hides a whole
  // group once none of its items match) -- mirrors the "/" search box on
  // Zoho's own All Settings page, minus the global command-palette behavior.
  const q = search.trim().toLowerCase()
  const visibleGroups = GROUPS
    .map(g => ({ ...g, items: g.items.filter(k => catByKey.has(k) && (!q || catByKey.get(k)!.label.toLowerCase().includes(q))) }))
    .filter(g => g.items.length > 0)

  // Avoids a one-frame flicker of the owner-only tabs disappearing/reappearing
  // while useRole() resolves (isOwner defaults to false before it loads).
  if (loading) {
    return <div className="p-4 text-sm text-muted-foreground">Loading...</div>
  }

  if (view === 'landing' || !activeCategory) {
    return (
      <div className="p-4 mx-auto max-w-6xl">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-6">
          <h1 className="text-2xl font-bold text-foreground">All Settings</h1>
          <div className="relative w-full sm:w-72">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search settings"
              className="w-full rounded-xl border bg-background pl-8 pr-3 py-2 text-sm"
            />
          </div>
        </div>

        {visibleGroups.length === 0 ? (
          <p className="text-sm text-muted-foreground">No settings match &ldquo;{search}&rdquo;.</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
            {visibleGroups.map(g => {
              const Icon = g.icon
              return (
                <div key={g.key} className="rounded-xl border p-4">
                  <div className="flex items-center gap-2 mb-3">
                    <span className={`flex size-7 items-center justify-center rounded-lg ${g.iconClass}`}>
                      <Icon className="size-4" />
                    </span>
                    <h2 className="font-semibold text-sm text-foreground">{g.label}</h2>
                  </div>
                  <div className="flex flex-col gap-2">
                    {g.items.map(key => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => openCategory(key)}
                        className="text-left text-sm text-muted-foreground hover:text-foreground hover:underline"
                      >
                        {catByKey.get(key)?.label}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  const category = activeCategory

  return (
    // Website Admin / Website SEO are list + detail screens inside this list + content
    // layout, so they get the wider container (see components/MasterDetail.tsx).
    <div className={`p-4 mx-auto ${category === 'website_admin' || category === 'website_seo' ? 'max-w-7xl' : 'max-w-5xl'}`}>
      <button
        type="button"
        onClick={() => setView('landing')}
        className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-4"
      >
        <ArrowLeft className="size-4" /> All Settings
      </button>

      <h2 className="text-lg font-semibold mb-3 text-foreground">{catByKey.get(category)?.label}</h2>
      {category === 'appearance' && <AppearanceManager />}
      {category === 'navigation' && <NavigationManager />}
      {category === 'audit_log' && <AuditLogPage />}
      {category === 'asset_numbering' && <AssetNumberingSection />}
      {category === 'dropdown_options' && <DropdownOptionsManager />}
      {category === 'sku_categories' && <SkuCategoryTemplatesManager />}
      {category === 'sac_codes' && <SacCodesManager />}
      {category === 'business_profiles' && <BusinessProfileManager />}
      {category === 'users' && <UserManager />}
      {category === 'active_sessions' && <ActiveSessionsManager />}
      {category === 'activity_tags' && <TagsManager />}
      {category === 'website_admin' && <WebsiteAdminManager />}
      {category === 'website_seo' && <WebsiteSeoManager />}
      {category === 'field_redaction' && <FieldRedactionManager />}
      {category === 'digests' && <DigestsManager />}
      {category === 'marketing' && <MarketingSettingsManager />}
      {category === 'backup' && <BackupPageGuarded />}
      {category === 'list_page_size' && <ListPageSizeManager />}
      {category === 'usb_keys' && <UsbKeysManager />}
      {category === 'db_assistant' && <AssistantSettingsManager />}
      {category === 'attendance' && <AttendanceSettingsManager />}
    </div>
  )
}

// Settings is no longer owner-exclusive -- every signed-in, active user can load
// this page (the layout above it already redirects anonymous visitors to
// /login). Per-tab access is enforced by `visibleCategories` above; the 9
// admin tabs stay owner-gated there, mirroring sidebar.tsx's own canSee().
export default function SettingsPageGuarded() {
  return <SettingsPage />
}
