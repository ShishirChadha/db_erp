// Shop pen-drive keys for Auto Check.
//
// A pen drive carries a random key in \db\key.txt. Sent to POST /q/usb/start it
// may only START an Auto Check run -- QC for a stock entry, a check with no
// entry, or a troubleshoot run -- never save stock or QC (that stays behind the
// engineer's logged-in save). Only the key's sha256 is stored (qc_usb_keys,
// service-role only); the raw key is shown once to the owner. A lost pen drive
// is revoked on its own.

import { createHash, randomInt } from 'crypto'
import { supabaseAdmin } from '@/lib/supabase/service'
import { CODE_ALPHABET } from './session'

export const USB_KEY_PREFIX = 'DBK-'
export const USB_RUNS_PER_HOUR = 40
export const USB_PURPOSES = ['entry', 'check', 'troubleshoot'] as const
export type UsbPurpose = (typeof USB_PURPOSES)[number]

export function newUsbKey(): string {
  let s = ''
  for (let i = 0; i < 32; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return USB_KEY_PREFIX + s
}

export function hashUsbKey(raw: string): string {
  return createHash('sha256').update(raw.trim().toUpperCase()).digest('hex')
}

export function looksLikeUsbKey(raw: unknown): raw is string {
  return typeof raw === 'string' && /^DBK-[A-Z2-9]{32}$/.test(raw.trim().toUpperCase())
}

export interface UsbKeyRow { id: string; label: string; created_by: string; revoked_at: string | null; runs_started: number; office_kind: string | null }

/** The live (not revoked) key row for a raw key, or null. */
export async function findUsbKey(raw: unknown): Promise<UsbKeyRow | null> {
  if (!looksLikeUsbKey(raw)) return null
  const { data } = await supabaseAdmin
    .from('qc_usb_keys').select('id, label, created_by, revoked_at, runs_started, office_kind')
    .eq('token_hash', hashUsbKey(raw)).maybeSingle()
  if (!data || data.revoked_at) return null
  return data as UsbKeyRow
}

/** A BIOS serial that isn't a real serial (blank / OEM filler) can't identify a laptop. */
export function usableSerial(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase().replace(/\s+/g, ' ').slice(0, 60) : ''
  if (s.length < 4) return null
  if (/^(TO BE FILLED|DEFAULT STRING|SYSTEM SERIAL|NONE|N\/A|0+|1234567890?|123456789|CHASSIS SERIAL)/.test(s)) return null
  return s
}

/** The options a pen-drive run is created with, per purpose. */
/** The stick's own files, as the pen drive's menu refreshed them before
 * starting the run (lib/qc-agent/launcher.ts STICK_FILES): kept on the run as
 * options.stick_refresh and shown on its page. */
export const STICK_FILE_NAMES = ['deploy.cmd', 'go.ps1', 'firstlogon.ps1', 'unattend.xml', 'chrome-assoc.xml', 'line.txt', 'fix.cmd'] as const
export interface StickRefresh { state: 'updated' | 'current' | 'offline'; updated: string[]; failed: string[]; at: string }
export function parseStickRefresh(raw: unknown): StickRefresh | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const state = r.state === 'updated' || r.state === 'current' || r.state === 'offline' ? r.state : null
  if (!state) return null
  const names = (v: unknown) => [...new Set(String(v ?? '').split(',').map((x) => x.trim()))]
    .filter((x): x is (typeof STICK_FILE_NAMES)[number] => (STICK_FILE_NAMES as readonly string[]).includes(x))
  return { state, updated: names(r.updated), failed: names(r.failed), at: new Date().toISOString() }
}

export function usbRunOptions(purpose: UsbPurpose, keyId: string, serial: string | null, complaints: string[], officeKind?: string | null, macs?: string): Record<string, unknown> {
  const base = { source: 'usb', usb_key_id: keyId, usb_purpose: purpose, ...(serial ? { usb_serial: serial } : {}), ...(macs ? { usb_mac: macs } : {}), ...(officeKind === 'business' || officeKind === 'home' ? { office_kind: officeKind } : {}) }
  if (purpose === 'troubleshoot') {
    // The person at the laptop chose the problems: that is the consent for the
    // safe fixes to run by themselves (see /api/qc-agent/[code]/live).
    return { ...base, mode: 'troubleshoot', complaints, auto_fix: true, stress: false, heat_test: false, install_drivers: false }
  }
  if (purpose === 'check') {
    // Just looking (e.g. a vendor's laptop before buying): change nothing on it.
    return { ...base, check_only: true, heat_test: true, install_drivers: false }
  }
  return { ...base, heat_test: true, install_drivers: true }
}
