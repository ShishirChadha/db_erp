import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser, hasPageAccess, isManagerOrAbove, isOwner, type SessionUser } from '@/lib/auth/session'

type Gate = { user: SessionUser; error?: undefined } | { user?: undefined; error: NextResponse }

/** Leads page access + manager or owner. The whole bank is never shown to a plain employee. */
export async function requireBankManager(req: NextRequest): Promise<Gate> {
  const user = await getSessionUser(req)
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  if (!hasPageAccess(user, 'leads') || !isManagerOrAbove(user)) return { error: NextResponse.json({ error: 'Only a manager or the owner can use the Lead Bank.' }, { status: 403 }) }
  return { user }
}

/** Money settings (Claude cap, Apify), purge and un-suppressing are owner-only. */
export async function requireBankOwner(req: NextRequest): Promise<Gate> {
  const user = await getSessionUser(req)
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  if (!isOwner(user)) return { error: NextResponse.json({ error: 'Only the owner can change this.' }, { status: 403 }) }
  return { user }
}

/** Anyone with the Leads page (employees work their own Sets and Signals). */
export async function requireLeadsUser(req: NextRequest): Promise<Gate> {
  const user = await getSessionUser(req)
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  if (!hasPageAccess(user, 'leads')) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 403 }) }
  return { user }
}

export function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status })
}
