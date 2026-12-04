// The install pen drive's big files (Windows images, boot files, Chrome) live
// on the office server, not in the ERP: /srv/pendrive/www/bundle, served by a
// small nginx (scripts/pendrive/) that only answers links the ERP signed.
//
//   /pendrive/<md5 base64url of "<expires> <secret>">/<expires>/<path>
//
// Reached through the Cloudflare tunnel (db.digitalbluez.com/pendrive/...) and,
// faster when the computer has Tailscale, the server's Tailscale address.
// The secret is app_settings 'pendrive_link_secret' (RLS on, no policies:
// service role only), the same value as in the server's nginx.conf.

import { createHash, createHmac, timingSafeEqual } from 'crypto'
import { supabaseAdmin } from '@/lib/supabase/service'

export const BUNDLE_PUBLIC_ORIGIN = 'https://db.digitalbluez.com'
export const BUNDLE_TAILSCALE_ORIGIN = 'http://100.74.71.92:8099'
const LINK_TTL_S = 24 * 3600

async function getSetting(key: string): Promise<string | null> {
  const { data } = await supabaseAdmin.from('app_settings').select('value').eq('key', key).maybeSingle()
  return data?.value ?? null
}

/** Signed base URLs (append "/manifest.txt", "/db/images/..."), valid for a day. */
export async function signedBundleBases(): Promise<{ public: string; tailscale: string } | null> {
  const secret = (await getSetting('pendrive_link_secret'))?.trim()
  if (!secret) return null
  const exp = Math.floor(Date.now() / 1000) + LINK_TTL_S
  const tok = createHash('md5').update(`${exp} ${secret}`).digest('base64url')
  const path = `/pendrive/${tok}/${exp}`
  return { public: BUNDLE_PUBLIC_ORIGIN + path, tailscale: BUNDLE_TAILSCALE_ORIGIN + path }
}

/**
 * "Update a pen drive" lines need no key (the drive keeps its own), so they are
 * a stateless signed token instead of a stored ticket: <expires>-<h|b>-<hmac>,
 * valid 2 hours. All they unlock is a script that refreshes files on a pen
 * drive the person already has.
 */
export async function signUpdateToken(office: 'home' | 'business'): Promise<string | null> {
  const secret = (await getSetting('pendrive_link_secret'))?.trim()
  if (!secret) return null
  const exp = Math.floor(Date.now() / 1000) + 2 * 3600
  const o = office === 'business' ? 'b' : 'h'
  const sig = createHmac('sha256', secret).update(`update:${exp}:${o}`).digest('base64url').slice(0, 24)
  return `${exp}-${o}-${sig}`
}

export async function verifyUpdateToken(token: string): Promise<{ office: 'home' | 'business' } | { error: string }> {
  const m = /^(\d{10})-([hb])-([A-Za-z0-9_-]{24})$/.exec(token || '')
  if (!m) return { error: 'This line is not valid. Click New Entry > Make Pen Drive > Update for a new one.' }
  if (Number(m[1]) < Date.now() / 1000) return { error: 'This line has expired (lines last 2 hours). Click Update again for a new one.' }
  const secret = (await getSetting('pendrive_link_secret'))?.trim()
  if (!secret) return { error: 'The office server is not set up for pen drives yet.' }
  const want = createHmac('sha256', secret).update(`update:${m[1]}:${m[2]}`).digest('base64url').slice(0, 24)
  if (!timingSafeEqual(Buffer.from(want), Buffer.from(m[3]))) return { error: 'This line is not valid. Click Update again for a new one.' }
  return { office: m[2] === 'b' ? 'business' : 'home' }
}

export interface BundleInfo { reachable: boolean; built_at: string | null; windows: string[]; total_gb: number | null; error?: string }

/**
 * What the server currently holds, from its manifest.txt:
 *   # built 2026-12-03T15:00:00Z
 *   # image win11pro Windows 11 Pro 26100.1742
 *   <bytes> <path>
 */
export async function readBundleInfo(): Promise<BundleInfo> {
  const bases = await signedBundleBases()
  if (!bases) return { reachable: false, built_at: null, windows: [], total_gb: null, error: 'Not set up on the server yet.' }
  try {
    const res = await fetch(`${bases.public}/manifest.txt`, { cache: 'no-store', signal: AbortSignal.timeout(8000) })
    if (res.status === 404) return { reachable: true, built_at: null, windows: [], total_gb: null, error: 'The server has no Windows files yet.' }
    if (!res.ok) return { reachable: false, built_at: null, windows: [], total_gb: null, error: `The office server answered ${res.status}.` }
    const lines = (await res.text()).split('\n')
    const built = lines.find((l) => l.startsWith('# built '))?.slice(8).trim() || null
    const windows = lines.filter((l) => l.startsWith('# image ')).map((l) => l.slice(8).trim().split(' ').slice(1).join(' '))
    const bytes = lines.filter((l) => /^\d+ /.test(l)).reduce((s, l) => s + Number(l.split(' ')[0]), 0)
    return { reachable: true, built_at: built, windows, total_gb: Math.round((bytes / 1e9) * 10) / 10 }
  } catch (e: any) {
    return { reachable: false, built_at: null, windows: [], total_gb: null, error: 'The office server could not be reached.' }
  }
}

export interface ShopWifi { ssid: string; password: string }

export async function getShopWifi(): Promise<ShopWifi | null> {
  const raw = await getSetting('pendrive_wifi')
  if (!raw) return null
  try { const w = JSON.parse(raw); return w?.ssid ? { ssid: String(w.ssid), password: String(w.password || '') } : null } catch { return null }
}

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** A Windows WLAN profile (what `netsh wlan add profile` takes) for the shop Wi-Fi. */
export function wlanProfileXml(w: ShopWifi): string {
  const open = !w.password
  return `<?xml version="1.0"?>
<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">
  <name>${xmlEsc(w.ssid)}</name>
  <SSIDConfig><SSID><name>${xmlEsc(w.ssid)}</name></SSID></SSIDConfig>
  <connectionType>ESS</connectionType>
  <connectionMode>auto</connectionMode>
  <MSM>
    <security>
      <authEncryption>
        <authentication>${open ? 'open' : 'WPA2PSK'}</authentication>
        <encryption>${open ? 'none' : 'AES'}</encryption>
        <useOneX>false</useOneX>
      </authEncryption>
${open ? '' : `      <sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>${xmlEsc(w.password)}</keyMaterial></sharedKey>\n`}    </security>
  </MSM>
</WLANProfile>
`
}
