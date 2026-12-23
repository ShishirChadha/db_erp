// Indian phone numbers in one shape, so the same person typed as
// "+91 98111 22334", "098111-22334" or "9811122334" is recognised as one.
//
// MUST stay identical to public.normalize_in_phone() / lead_phone_kind() in
// supabase/migrations/20261224_lead_bank.sql -- the Lead Bank's "one number
// lives once" rule depends on both sides agreeing.

export type PhoneKind = 'mobile' | 'landline' | 'tollfree'

/** 10-digit national number (mobile, or STD code + number), an 11-digit 1800 number, or null. */
export function normalizeIndianPhone(input: string | null | undefined): string | null {
  const d = String(input ?? '').replace(/\D/g, '')
  let n: string | null = null
  if (d.length === 12 && d.startsWith('91')) n = d.slice(2)
  else if (d.length === 13 && d.startsWith('091')) n = d.slice(3)
  else if (d.length === 11 && d.startsWith('1800')) n = d
  else if (d.length === 11 && d.startsWith('0')) n = d.slice(1)
  else if (d.length === 10) n = d
  if (!n) return null
  return /^[6-9]\d{9}$/.test(n) || /^[1-5]\d{9}$/.test(n) || /^1800\d{7}$/.test(n) ? n : null
}

export function phoneKind(normalized: string | null | undefined): PhoneKind | null {
  if (!normalized) return null
  if (normalized.startsWith('1800')) return 'tollfree'
  return /^[6-9]/.test(normalized) ? 'mobile' : 'landline'
}

/** "919811122334" for wa.me links -- mobiles only, since WhatsApp needs one. */
export function whatsappNumberFor(input: string | null | undefined): string | null {
  const n = normalizeIndianPhone(input)
  return n && phoneKind(n) === 'mobile' ? `91${n}` : null
}
