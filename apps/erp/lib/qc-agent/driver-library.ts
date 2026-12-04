// Driver library: remember the maker drivers a laptop installed OK, per model,
// so the office server can keep a copy and pen drives can carry it (see the
// driver_library migration and scripts/pendrive/driverlib-sync.sh).
//
// Called from the laptop's code-gated routes, so everything is checked: only
// the three maker catalogs, only their own HTTPS download hosts, a plain file
// name and a SHA-1 / SHA-256 checksum. The server re-verifies the checksum on
// download, and every laptop re-verifies it against the maker's own catalog
// before installing -- a bad entry can't reach a laptop.

import { supabaseAdmin } from '@/lib/supabase/service'

const HOSTS: Record<string, RegExp> = {
  lenovo: /^(download\.lenovo\.com|pcsupport\.lenovo\.com)$/i,
  hp: /^([a-z0-9-]+\.)*hp\.com$/i,
  dell: /^(downloads\.dell\.com|dl\.dell\.com)$/i,
}

export interface InstalledDriver { id: string; title?: string; result?: string; file?: string; url?: string; hash?: string; version?: string }

export function libraryEntries(vendor: unknown, modelKey: unknown, modelName: unknown, results: unknown) {
  const v = typeof vendor === 'string' ? vendor.toLowerCase() : ''
  const key = typeof modelKey === 'string' ? modelKey.toUpperCase().replace(/[^A-Z0-9]/g, '') : ''
  if (!HOSTS[v] || !/^[A-Z0-9]{2,12}$/.test(key) || !Array.isArray(results)) return []
  const out: Record<string, unknown>[] = []
  for (const r of results.slice(0, 80) as InstalledDriver[]) {
    if (r?.result !== 'ok' || typeof r.url !== 'string' || typeof r.file !== 'string' || typeof r.hash !== 'string') continue
    let host = ''
    try { const u = new URL(r.url); if (u.protocol !== 'https:') continue; host = u.hostname } catch { continue }
    const hash = r.hash.trim().toUpperCase()
    if (!HOSTS[v].test(host) || !/^[A-Za-z0-9._-]{1,120}$/.test(r.file) || !/^([0-9A-F]{40}|[0-9A-F]{64})$/.test(hash)) continue
    out.push({
      vendor: v, model_key: key,
      model_name: typeof modelName === 'string' ? modelName.slice(0, 120) : null,
      package_id: String(r.id || '').slice(0, 80) || r.file,
      title: typeof r.title === 'string' ? r.title.slice(0, 200) : null,
      version: typeof r.version === 'string' ? r.version.slice(0, 60) : null,
      file: r.file, url: r.url.slice(0, 500), hash,
    })
  }
  return out
}

/** Add new library entries (an existing model + package is just marked as seen again). */
export async function recordInstalledDrivers(vendor: unknown, modelKey: unknown, modelName: unknown, results: unknown): Promise<number> {
  const rows = libraryEntries(vendor, modelKey, modelName, results)
  if (!rows.length) return 0
  await supabaseAdmin.from('driver_library').upsert(rows, { onConflict: 'vendor,model_key,package_id', ignoreDuplicates: true })
  const now = new Date().toISOString()
  for (const r of rows) {
    await supabaseAdmin.from('driver_library').update({ last_seen_at: now })
      .eq('vendor', r.vendor as string).eq('model_key', r.model_key as string).eq('package_id', r.package_id as string)
  }
  return rows.length
}
