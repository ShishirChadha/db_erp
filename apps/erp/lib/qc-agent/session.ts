// Auto Check session helpers shared by the routes.
//
// The 6-character code is the only credential the laptop being checked ever
// holds -- it never logs into the ERP. Everything a code can do is write into
// its own qc_agent_sessions row; stock and QC are only ever written by the
// engineer's own logged-in save. A shop run's code dies 3 days after it was
// made (a customer's Troubleshoot line: 2 hours), or as soon as that save completes. 32^6 ≈ 1.07 billion possible codes against a
// handful live at once makes guessing one impractical.

import { randomInt } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/service'
import { hasPageAccess, isManagerOrAbove, type SessionUser } from '@/lib/auth/session'
import type { SessionRow } from './evaluate'
import { publicOrigin } from './origin'

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no 0/O/1/I
// Who can open a run at all: new_entry (stock in + QC) or Live Stock / Stock
// (Auto Test of a unit already in stock). The start route narrows it per kind.
// repair_jobs: Troubleshoot runs on customers' computers (started from a repair job).
export const AUTO_CHECK_PAGES = ['new_entry', 'live_stock', 'stock', 'repair_jobs']

/** Shop runs (typed line or pen drive) stay open 3 days (owner, 2026-12-06: a run that
 *  expired mid-test vanished from Unfinished checks). Saving still ends the run at once. */
export const CODE_TTL_MS = 3 * 24 * 60 * 60 * 1000
/** A Troubleshoot line typed on a customer's computer: 2 hours, so our script never
 *  keeps running on their machine for days. */
export const CUSTOMER_CODE_TTL_MS = 2 * 60 * 60 * 1000
export const MAX_BODY_BYTES = 256 * 1024

/** The one line the engineer types into PowerShell on the laptop. */
export function agentCommand(origin: string, code: string) {
  return `irm ${publicOrigin(origin)}/q/${code} | iex`
}

export function newCode(): string {
  let s = ''
  for (let i = 0; i < 6; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return s
}

export function normalizeCode(raw: string): string | null {
  const c = (raw || '').trim().toUpperCase()
  return /^[A-Z2-9]{6}$/.test(c) ? c : null
}

export const SESSION_COLUMNS =
  'id, code, created_by, created_at, expires_at, status, options, hardware_report, reported_at, background_results, live, live_at, interactive_results, asset_id, completed_at'

export const isExpired = (row: Pick<SessionRow, 'expires_at'>) => new Date(row.expires_at).getTime() < Date.now()

/**
 * Look up a live (not expired, not completed) session by its code. Returns a
 * ready NextResponse on failure so code-only routes stay short.
 */
export async function liveSessionByCode(rawCode: string): Promise<{ row: SessionRow } | { error: NextResponse }> {
  const code = normalizeCode(rawCode)
  if (!code) return { error: NextResponse.json({ error: 'Unknown code' }, { status: 404 }) }
  const { data, error } = await supabaseAdmin.from('qc_agent_sessions').select(SESSION_COLUMNS).eq('code', code).maybeSingle()
  if (error) return { error: NextResponse.json({ error: error.message }, { status: 500 }) }
  if (!data) return { error: NextResponse.json({ error: 'Unknown code' }, { status: 404 }) }
  const row = data as SessionRow
  if (row.status === 'completed') return { error: NextResponse.json({ error: 'This check is already saved. Start a new one.', status: 'completed' }, { status: 410 }) }
  if (isExpired(row)) return { error: NextResponse.json({ error: 'This code has expired. Start a new check in the ERP.', status: 'expired' }, { status: 410 }) }
  return { row }
}

/** Parse a JSON body, refusing anything over MAX_BODY_BYTES. */
export async function readJsonLimited(req: NextRequest): Promise<{ body: any } | { error: NextResponse }> {
  const declared = Number(req.headers.get('content-length') || 0)
  if (declared > MAX_BODY_BYTES) return { error: NextResponse.json({ error: 'Too large' }, { status: 413 }) }
  const text = await req.text()
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return { error: NextResponse.json({ error: 'Too large' }, { status: 413 }) }
  try {
    const body = JSON.parse(text.replace(/^﻿/, ''))
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object')
    return { body }
  } catch {
    return { error: NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  }
}

/** Pen-drive runs stay open 3 days: a laptop installed in the evening can be finished the next day. Saving still ends the run at once. */
export const USB_CODE_TTL_MS = CODE_TTL_MS // 3 days (owner, 2026-12-05): finish tomorrow without starting over

/**
 * Insert a new run with a fresh code (retrying on the rare code collision).
 * Shared by the ERP's Start button and the pen drive's /q/usb/start.
 */
export async function createRun(userId: string, options: Record<string, unknown>, ttlMs = CODE_TTL_MS):
  Promise<{ row: { id: string; code: string; expires_at: string; options: Record<string, unknown> } } | { error: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode()
    const { data, error } = await supabaseAdmin
      .from('qc_agent_sessions')
      .insert({ code, created_by: userId, expires_at: new Date(Date.now() + ttlMs).toISOString(), options })
      .select('id, code, expires_at, options')
      .single()
    if (!error) return { row: data as any }
    if (error.code !== '23505') return { error: error.message }
  }
  return { error: 'Could not allocate a code, try again.' }
}

/**
 * Who may open a run in the ERP: its starter, a manager/owner, or -- for a run
 * started by a shop pen drive (nobody logged in started it) -- anyone with the
 * page that run belongs to (New Entry for QC; Repair Jobs/New Entry for Troubleshoot).
 */
export function canSeeRun(user: SessionUser, row: { created_by: string; options?: any }): boolean {
  if (row.created_by === user.id || isManagerOrAbove(user)) return true
  if (row.options?.source !== 'usb') return false
  return hasPageAccess(user, row.options?.mode === 'troubleshoot' ? ['repair_jobs', 'new_entry'] : 'new_entry')
}

