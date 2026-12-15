// Troubleshoot assistant (2026-12-15): what happens to a typed request on a
// troubleshoot run once the rules in intents.ts don't recognise it.
//
//   1. the SOLUTION BANK -- fixes that actually worked before (a person said
//      "yes, fixed"), matched on the problem words + maker/model. Free.
//   2. CLAUDE -- only when the bank has nothing (or someone presses "Ask
//      Claude"). It reads a trimmed scan report (no serials, MACs, Wi-Fi names
//      or user names) and may only pick fixes from the run's own whitelisted
//      list, give by-hand steps, or -- when the person ticked it -- propose a
//      PowerShell script. A script NEVER runs until a logged-in person with
//      the repair-jobs edit right reads it and presses Approve (owner,
//      2026-12-15), and checkAiScript() refuses the dangerous kinds first.
//
// What fixed it is saved back into the bank only when a person confirms it
// worked; "no" counts against a saved solution until it stops being offered.
// Server-only.

import { createHash } from 'crypto'
import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import { z } from 'zod'
import { supabaseAdmin } from '@/lib/supabase/service'
import type { SessionRow } from './evaluate'
import { diagnose, type Card } from './troubleshoot'
import { isAllowedFix, isAutoSafeFix, FEATURE_BY_KEY } from './troubleshoot-features'
import { platformOf } from './parse'
import { significantWords } from './intents'

// ---------------------------------------------------------------- settings
export const AI_MODEL = 'claude-sonnet-5-5'
/** Claude answers per day, whole shop (a runaway loop or a leaked pen drive can't run up a bill). */
export const AI_DAILY_LIMIT = 60
/** Claude answers per troubleshoot run. */
export const AI_PER_RUN_LIMIT = 8
// Sonnet 5.5: $2 in / $10 out per million tokens; ~Rs 86 per $.
const USD_IN = 2 / 1e6, USD_OUT = 10 / 1e6, INR_PER_USD = 86
export const costInr = (inTok: number, outTok: number) => Math.round((inTok * USD_IN + outTok * USD_OUT) * INR_PER_USD * 100) / 100

export interface AskRow {
  id: string; session_id: string; created_at: string; created_by: string | null; source: 'erp' | 'usb'
  text: string; intents: string[]; complaints: string[]; allow_script: boolean
  status: 'waiting_scan' | 'thinking' | 'answered' | 'failed'
  bank_hits: BankHit[] | null; answer: AiAnswer | null
  ai_model: string | null; ai_input_tokens: number | null; ai_output_tokens: number | null; ai_cost_inr: number | null
  solution_id: string | null; script: string | null
  script_state: 'proposed' | 'approved' | 'running' | 'done' | 'failed' | null
  script_approved_by: string | null; script_approved_at: string | null
  script_result: { ok?: boolean; output?: string; restore_point?: string; error?: string; finished_at?: string } | null
  outcome: 'worked' | 'not_worked' | null; outcome_at: string | null; saved_solution_id: string | null; error: string | null
  /** A follow-up: Claude is sent this earlier request's answer + its script's output. */
  follow_up_of: string | null
}
export const ASK_COLUMNS = 'id, session_id, created_at, created_by, source, text, intents, complaints, allow_script, status, bank_hits, answer, ai_model, ai_input_tokens, ai_output_tokens, ai_cost_inr, solution_id, script, script_state, script_approved_by, script_approved_at, script_result, outcome, outcome_at, saved_solution_id, error, follow_up_of'

/**
 * Is the computer still busy with its last command? (Then a new install or an
 * approved script would overwrite it.) Per kind, so a command whose laptop
 * restarted mid-way doesn't block the run for long.
 */
export function commandBusy(row: Pick<SessionRow, 'interactive_results' | 'hardware_report' | 'background_results' | 'live_at'>): boolean {
  const cmd = row.interactive_results?.command
  if (!cmd || (row.hardware_report as any)?.recheck_for === cmd.at) return false
  const age = Date.now() - new Date(cmd.at).getTime()
  const bg = (row.background_results || {}) as any
  if (cmd.name === 'fix') return bg.fix_run?.state === 'running' && age < 30 * 60_000
  if (cmd.name === 'lenovo_install') return bg.lenovo_install?.state === 'running' && age < 60 * 60_000
  if (cmd.name === 'ai_script') return age < 15 * 60_000
  if (cmd.name === 'recheck') {
    const connected = !!row.live_at && Date.now() - new Date(row.live_at).getTime() < 20_000
    return connected && age < 30 * 60_000
  }
  return false
}

// ---------------------------------------------------------------- the bank
export interface BankHit {
  id: string; kind: 'fixes' | 'script' | 'advice'; problem_text: string
  manufacturer: string | null; model: string | null
  fix_keys: string[]; diagnosis: string | null; steps: string[]; hardware_part: string | null
  has_script: boolean; worked: number; failed: number; source: string
  /** The fixes it maps to on THIS computer (fix ids from the current diagnosis). */
  fix_ids: string[]; fix_labels: string[]
}

/** A fix id without this machine's device id, so it can match another laptop. */
export function genericFixKey(cardKey: string, fixId: string): string {
  const kind = fixId.split(':')[0]
  if (kind === 'enable_device' || kind === 'reinstall_device' || kind === 'vendor') return `${kind}@${cardKey}`
  return fixId
}
/** Saved fix keys -> this computer's current fix ids (only ones its diagnosis offers now). */
export function fixesForKeys(cards: Card[], keys: string[]): { id: string; label: string }[] {
  const want = new Set(keys)
  const out = new Map<string, string>()
  for (const c of cards) for (const f of c.fixes) if (want.has(genericFixKey(c.key, f.id)) && isAllowedFix(f.id)) out.set(f.id, f.label)
  return [...out].map(([id, label]) => ({ id, label }))
}

export const problemKeyOf = (complaints: string[]) => (complaints.length ? [...new Set(complaints)].sort().join(',') : 'other')
const sysOf = (row: Pick<SessionRow, 'hardware_report'>) => {
  const s = (row.hardware_report as any)?.system || {}
  return { manufacturer: (s.manufacturer || '').trim() || null as string | null, model: (s.version || s.model || '').trim() || null as string | null }
}
export function cardsOf(row: SessionRow): Card[] {
  return diagnose({ report: row.hardware_report, background: row.background_results, interactive: row.interactive_results, live: row.live, complaints: row.options?.complaints, platform: platformOf(row.hardware_report) })
}

/** Saved solutions for this problem, best first. Only ones that worked more often than not. */
export async function findSolutions(row: SessionRow, text: string, complaints: string[], limit = 3): Promise<BankHit[]> {
  const pk = problemKeyOf(complaints)
  const { data } = await supabaseAdmin.from('troubleshoot_solutions')
    .select('id, kind, problem_key, problem_text, manufacturer, model, fix_keys, script, diagnosis, steps, hardware_part, source, worked_count, failed_count')
    .gt('worked_count', 0).order('worked_count', { ascending: false }).limit(800)
  const { manufacturer, model } = sysOf(row)
  const words = new Set(significantWords(text))
  const cards = row.hardware_report ? cardsOf(row) : []
  const scored = (data || []).filter((s: any) => s.worked_count > s.failed_count).map((s: any) => {
    let score = 0
    const keys = String(s.problem_key).split(',')
    if (s.problem_key === pk) score += 5
    else if (complaints.some((c) => keys.includes(c))) score += 3
    const sw = significantWords(s.problem_text)
    const shared = sw.filter((w) => words.has(w)).length
    if (sw.length && words.size) score += 6 * shared / Math.max(sw.length, words.size)
    if (manufacturer && s.manufacturer && s.manufacturer.toLowerCase() === manufacturer.toLowerCase()) score += 1
    if (model && s.model && s.model.toLowerCase() === model.toLowerCase()) score += 2
    score += Math.min(2, Math.log2(1 + s.worked_count - s.failed_count) / 2)
    return { s, score }
  }).filter((x) => x.score >= 4.5).sort((a, b) => b.score - a.score)

  const out: BankHit[] = []
  for (const { s } of scored) {
    const mapped = s.kind === 'fixes' ? fixesForKeys(cards, s.fix_keys || []) : []
    // A fixes-solution that maps to nothing here (that problem isn't on this computer) is no help.
    if (s.kind === 'fixes' && cards.length && !mapped.length) continue
    out.push({
      id: s.id, kind: s.kind, problem_text: s.problem_text, manufacturer: s.manufacturer, model: s.model,
      fix_keys: s.fix_keys || [], diagnosis: s.diagnosis, steps: s.steps || [], hardware_part: s.hardware_part,
      has_script: !!s.script, worked: s.worked_count, failed: s.failed_count, source: s.source,
      fix_ids: mapped.map((f) => f.id), fix_labels: mapped.map((f) => f.label),
    })
    if (out.length >= limit) break
  }
  return out
}

/**
 * "Did it fix it?" -- yes saves what was done into the bank (or counts another
 * success for the saved solution it came from); no counts a failure against
 * that solution. Returns the solution id saved / counted.
 */
export async function recordOutcome(ask: AskRow, row: SessionRow, worked: boolean, userId: string): Promise<string | null> {
  // Fixes that ran OK on this computer since the request was typed.
  const fr = row.background_results?.fix_run as any
  const cards = row.hardware_report ? cardsOf(row) : []
  const ranOk: string[] = fr && fr.at >= ask.created_at ? (fr.results || []).filter((r: any) => /^(ok|installed)/.test(String(r.result))).map((r: any) => String(r.id)) : []
  const cardOf = (id: string) => cards.find((c) => c.fixes.some((f) => f.id === id))?.key || (ask.complaints[0] || 'other')
  const fixKeys = [...new Set(ranOk.map((id) => genericFixKey(cardOf(id), id)))].sort()
  const scriptRan = ask.script && ask.script_state === 'done' && ask.script_result?.ok ? ask.script : null

  // Counting against / for the bank solution this came from.
  if (ask.solution_id) {
    const { data: s } = await supabaseAdmin.from('troubleshoot_solutions').select('id, worked_count, failed_count').eq('id', ask.solution_id).maybeSingle()
    if (s) {
      await supabaseAdmin.from('troubleshoot_solutions').update(worked
        ? { worked_count: s.worked_count + 1, last_worked_at: new Date().toISOString(), updated_at: new Date().toISOString() }
        : { failed_count: s.failed_count + 1, updated_at: new Date().toISOString() }).eq('id', s.id)
      if (worked && !scriptRan && !fixKeys.length) return s.id
    }
  }
  if (!worked) return ask.solution_id

  const a = ask.answer
  const kind: 'fixes' | 'script' | 'advice' | null = scriptRan ? 'script' : fixKeys.length ? 'fixes' : (a?.steps?.length || a?.hardware_part) ? 'advice' : null
  if (!kind) return ask.solution_id
  const { manufacturer, model } = sysOf(row)
  const pk = problemKeyOf(ask.complaints)
  const sha = scriptRan ? createHash('sha256').update(scriptRan).digest('hex') : null
  const what = kind === 'script' ? `s:${sha}` : kind === 'fixes' ? `f:${fixKeys.join('|')}` : `a:${createHash('sha256').update(JSON.stringify([a?.hardware_part || '', a?.steps || []])).digest('hex').slice(0, 16)}`
  const dedupe = [pk, kind, what, (manufacturer || '').toLowerCase()].join('#')
  const { data: existing } = await supabaseAdmin.from('troubleshoot_solutions').select('id, worked_count').eq('dedupe_key', dedupe).maybeSingle()
  if (existing) {
    if (existing.id !== ask.solution_id) {
      await supabaseAdmin.from('troubleshoot_solutions').update({ worked_count: existing.worked_count + 1, last_worked_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', existing.id)
    }
    return existing.id
  }
  const { data: made, error } = await supabaseAdmin.from('troubleshoot_solutions').insert({
    problem_key: pk, problem_text: ask.text.slice(0, 500), manufacturer, model, kind,
    fix_keys: kind === 'fixes' ? fixKeys : [], script: scriptRan, script_sha: sha,
    diagnosis: a?.diagnosis?.slice(0, 1000) || null, steps: (a?.steps || []).slice(0, 12), hardware_part: a?.hardware_part || null,
    source: a ? 'claude' : ask.intents.length ? 'rules' : 'technician',
    worked_count: 1, last_worked_at: new Date().toISOString(), created_by: userId, dedupe_key: dedupe,
  }).select('id').single()
  if (error) throw new Error(error.message)
  return made.id
}

// ---------------------------------------------------------------- Claude's scripts
// A last line of defence, not the main one (a person reads and approves every
// script). Refuses anything that could wipe data, weaken security, reach out
// to the internet, add accounts, or leave something running behind.
const SCRIPT_BLOCKS: [RegExp, string][] = [
  [/\b(Format-Volume|Clear-Disk|Initialize-Disk|Remove-Partition|New-Partition|Resize-Partition|Set-Partition)\b|\bdiskpart\b|\bformat\s+[a-z]:/i, 'touches disks or partitions'],
  [/\bbcdedit\b|\bbcdboot\b|\breagentc\b|\bmanage-bde\b|\b(Disable|Suspend|Enable)-BitLocker\b/i, 'changes boot or drive encryption'],
  [/\bvssadmin\b|\bwbadmin\b|\bDisable-ComputerRestore\b|\bcipher\s+\/w/i, 'removes backups or restore points'],
  [/\b(Invoke-WebRequest|Invoke-RestMethod|iwr|irm|curl|wget|Start-BitsTransfer|bitsadmin)\b|Net\.WebClient|DownloadString|DownloadFile|System\.Net\.Http/i, 'downloads from the internet'],
  [/\b(Invoke-Expression|iex)\b|-EncodedCommand|\bFromBase64String\b|\bAdd-Type\b/i, 'runs hidden or compiled code'],
  [/\b(New-LocalUser|Add-LocalGroupMember|Set-LocalUser|Remove-LocalUser|net\s+user|net\s+localgroup)\b/i, 'changes user accounts'],
  [/Set-MpPreference\s[^\n]*-Disable|Add-MpPreference|\bnetsh\s+advfirewall\b|Set-NetFirewallProfile|Set-ExecutionPolicy|\bUAC\b|EnableLUA/i, 'weakens security settings'],
  // Reading the startup list is fine (a slow-boot check does); ADDING to it is not.
  [/\b(Register-ScheduledTask|New-ScheduledTask|schtasks|New-Service|sc\.exe\s+create)\b|(Set-ItemProperty|New-ItemProperty|reg(\.exe)?\s+add)[^\n]*\\CurrentVersion\\Run|(Copy-Item|Move-Item|New-Item|Out-File|Set-Content|Add-Content)[^\n]*Start Menu\\Programs\\Startup/i, 'leaves something running later'],
  [/\b(Restart-Computer|Stop-Computer|shutdown)\b/i, 'restarts the computer by itself (say "restart needed" instead)'],
  [/\b(Get-Credential|ConvertTo-SecureString|Export-Clixml)\b|\bcmdkey\b|\bvaultcmd\b|\\SAM\b|\bmimikatz\b/i, 'touches passwords'],
  [/Remove-Item[^\n]*(\\Users\\|\$env:USERPROFILE|\$HOME|Documents|Desktop|Pictures|Downloads|OneDrive)/i, 'deletes the customer\'s files'],
  // Temp / update-cache folders inside Windows are fine to clear; Windows itself, System32 & co. are not.
  [/Remove-Item[^\n]*(C:\\(['"\s*]|$)|C:\\Windows(\\(System32|SysWOW64|WinSxS|Boot|Fonts))?\\?(['"\s*]|$)|C:\\Program Files( \(x86\))?\\?(['"\s*]|$)|\$env:(SystemRoot|windir)\\?(['"\s*]|$))/im, 'deletes system folders'],
  [/\breg(\.exe)?\s+delete\s+HKLM\b|Remove-Item[^\n]*HKLM:/i, 'deletes system registry keys'],
]
export function checkAiScript(ps: string): string[] {
  const problems: string[] = []
  if (!ps.trim()) return ['the script is empty']
  if (ps.length > 6000) problems.push('it is too long (over 6000 characters)')
  if (/[^\x09\x0A\x0D\x20-\x7E]/.test(ps)) problems.push('it has non-ASCII characters')
  for (const [re, why] of SCRIPT_BLOCKS) if (re.test(ps)) problems.push(`it ${why}`)
  return [...new Set(problems)]
}

// ---------------------------------------------------------------- Claude
const AnswerSchema = z.object({
  understood: z.string().describe('The request in one short line, in plain English.'),
  diagnosis: z.string().describe('What is most likely wrong and why, from the evidence. 1-3 short sentences.'),
  cause: z.enum(['software', 'settings', 'driver', 'hardware', 'not_a_problem', 'unknown']),
  hardware_part: z.string().nullable().describe('The part to replace when the cause is hardware, else null.'),
  fix_ids: z.array(z.string()).describe('Fix ids to run, ONLY copied exactly from the ALLOWED FIXES list. Empty when none fit.'),
  steps: z.array(z.string()).describe('Short steps for the technician to do by hand, in order. May be empty.'),
  script: z.object({
    purpose: z.string().describe('What the script fixes, one line.'),
    changes: z.array(z.string()).describe('Every change it makes to the computer, plain English.'),
    risk: z.enum(['low', 'medium', 'high']),
    restart_needed: z.boolean(),
    powershell: z.string().describe('Windows PowerShell 5.1 script, ASCII only.'),
  }).nullable().describe('Only when SCRIPT ALLOWED is yes and no allowed fix covers it; otherwise null.'),
})
export type AiAnswer = z.infer<typeof AnswerSchema>

const SYSTEM = `You help technicians at a laptop repair and refurbishing shop in India fix a computer that is connected to their ERP right now.
You get: what the technician typed, the shop's own diagnosis cards, the list of fixes the shop's script can run on this computer, and a trimmed scan of the computer.

How to answer:
- Base the diagnosis on the evidence given. If the evidence does not show the cause, say what to check and set cause to unknown. Never invent devices or readings.
- Prefer fixes from ALLOWED FIXES. Copy their ids exactly. Never invent an id.
- Steps are for a technician with the laptop in front of them: short, concrete, in order (for example: "Press Fn+F8 to switch the camera shutter on", "Open Device Manager > Cameras").
- If it is a hardware fault, name the part in hardware_part (for example "Webcam module", "Keyboard", "Battery").
- Write a script only when SCRIPT ALLOWED is yes and no allowed fix covers it. Otherwise script is null.
  - When the cause is software/settings/driver: a script that fixes it.
  - When the evidence is not enough to find the cause: a READ-ONLY script that only collects and prints what you need (it changes nothing; say so in changes). The technician runs it and sends you its output in a follow-up.
- In a follow-up you get your earlier answer and what the script printed: use that output to decide the fix.

Rules for a script (a person reads it before it runs, and it runs as Administrator on a CUSTOMER's computer):
- Windows PowerShell 5.1, ASCII only, under 4000 characters. Self-contained: no downloads, no Invoke-Expression, no encoded commands, no Add-Type.
- Change only what the fix needs. Never touch the customer's files, user accounts, passwords, disks or partitions, boot settings, BitLocker, backups or restore points, antivirus or firewall, scheduled tasks or services that start later. Never restart the computer; set restart_needed instead.
- Check the state first and print what you find and what you changed with Write-Output, so the technician can read the result. Finish with Write-Output 'DONE'.
- List every change in changes.`

/** The scan without anything that identifies the computer or its owner, trimmed to fit. */
function trimReport(v: unknown, depth = 0): unknown {
  if (v == null || typeof v === 'number' || typeof v === 'boolean') return v
  if (typeof v === 'string') return v.length > 160 ? v.slice(0, 160) + '...' : v
  if (depth > 5) return '...'
  if (Array.isArray(v)) return v.slice(0, 25).map((x) => trimReport(x, depth + 1))
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (/serial|^mac$|macs|uuid|ssid|user|owner|email|product_key|^key$|hostname|computer_name|ip_?addr/i.test(k)) continue
      out[k] = trimReport(x, depth + 1)
    }
    return out
  }
  return undefined
}

export async function aiCallsToday(): Promise<number> {
  const since = new Date(); since.setHours(0, 0, 0, 0)
  const { count } = await supabaseAdmin.from('troubleshoot_asks').select('id', { count: 'exact', head: true }).not('ai_model', 'is', null).gte('created_at', since.toISOString())
  return count || 0
}

export async function askClaude(row: SessionRow, ask: Pick<AskRow, 'text' | 'allow_script' | 'complaints'>, previous?: Pick<AskRow, 'answer' | 'script' | 'script_result'> | null): Promise<{ answer: AiAnswer; inputTokens: number; outputTokens: number }> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error('Claude is not set up on this server (ANTHROPIC_API_KEY).')
  const cards = cardsOf(row)
  const allowed = new Map<string, string>()
  for (const c of cards) for (const f of c.fixes) if (isAllowedFix(f.id)) allowed.set(f.id, `${f.label} (for ${c.label})`)
  const platform = platformOf(row.hardware_report)
  const scriptAllowed = ask.allow_script && platform === 'windows'
  const content = [
    `TECHNICIAN TYPED: ${ask.text}`,
    ask.complaints.length ? `COMPLAINTS PICKED: ${ask.complaints.map((k) => FEATURE_BY_KEY[k as keyof typeof FEATURE_BY_KEY]?.label || k).join(', ')}` : '',
    `COMPUTER: ${platform === 'mac' ? 'Mac' : 'Windows'}`,
    `SCRIPT ALLOWED: ${scriptAllowed ? 'yes' : 'no'}`,
    '',
    'DIAGNOSIS CARDS (the shop\'s own rules):',
    ...cards.map((c) => `- ${c.label}: ${c.state}. ${c.summary}${c.part ? ` Suspect: ${c.part}.` : ''}${c.evidence.length ? ` Evidence: ${c.evidence.filter(Boolean).slice(0, 6).join('; ')}` : ''}`),
    '',
    'ALLOWED FIXES (id: what it does):',
    ...(allowed.size ? [...allowed].map(([id, l]) => `- ${id}: ${l}`) : ['- (none)']),
    '',
    ...(previous ? [
      'FOLLOW-UP. YOUR EARLIER ANSWER:',
      JSON.stringify({ diagnosis: previous.answer?.diagnosis, cause: previous.answer?.cause, steps: previous.answer?.steps, script_purpose: previous.answer?.script?.purpose }),
      'THE SCRIPT THAT RAN:',
      (previous.script || '').slice(0, 4000),
      `IT ${previous.script_result?.ok ? 'RAN' : 'FAILED'}${previous.script_result?.error ? ` (${previous.script_result.error})` : ''}. WHAT IT PRINTED:`,
      (previous.script_result?.output || '(nothing)').slice(-6000),
      '',
    ] : []),
    'SCAN (JSON, trimmed):',
    JSON.stringify(trimReport({ report: row.hardware_report, background: row.background_results, tested_by_hand: row.interactive_results?.answers })).slice(0, 24000),
  ].filter((l) => l !== undefined).join('\n')

  const client = new Anthropic({ apiKey })
  const msg = await client.beta.messages.parse({
    model: AI_MODEL,
    max_tokens: 8000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: betaZodOutputFormat(AnswerSchema) },
    system: SYSTEM,
    messages: [{ role: 'user', content }],
  })
  if (msg.stop_reason === 'refusal') throw new Error('Claude would not answer this one. Try describing the problem differently.')
  if (msg.stop_reason === 'max_tokens') throw new Error('Claude\'s answer was cut off. Try a shorter, more specific request.')
  const answer = msg.parsed_output
  if (!answer) throw new Error('Claude did not return an answer.')
  // Only ids that exist on this computer and pass the whitelist survive.
  answer.fix_ids = [...new Set(answer.fix_ids)].filter((id) => allowed.has(id)).slice(0, 20)
  if (!scriptAllowed) answer.script = null
  return { answer, inputTokens: msg.usage.input_tokens, outputTokens: msg.usage.output_tokens }
}

/**
 * Look an unknown request up: the bank first, then Claude (unless `bankOnly`,
 * or the bank had something and `forceAi` is off). Writes the result onto the ask.
 */
export async function processAsk(askId: string, opts: { forceAi?: boolean } = {}): Promise<void> {
  const { data: ask } = await supabaseAdmin.from('troubleshoot_asks').select(ASK_COLUMNS).eq('id', askId).maybeSingle()
  if (!ask) return
  const { data: row } = await supabaseAdmin.from('qc_agent_sessions')
    .select('id, code, created_by, created_at, expires_at, status, options, hardware_report, reported_at, background_results, live, live_at, interactive_results, asset_id, completed_at')
    .eq('id', ask.session_id).maybeSingle()
  if (!row) return
  const a = ask as AskRow
  const r = row as SessionRow
  try {
    const prev = a.follow_up_of
      ? ((await supabaseAdmin.from('troubleshoot_asks').select('answer, script, script_result').eq('id', a.follow_up_of).maybeSingle()).data as Pick<AskRow, 'answer' | 'script' | 'script_result'> | null)
      : null
    const hits = opts.forceAi || prev ? (a.bank_hits || []) : await findSolutions(r, a.text, a.complaints)
    if (hits.length && !opts.forceAi && !prev) {
      await supabaseAdmin.from('troubleshoot_asks').update({ status: 'answered', bank_hits: hits, error: null }).eq('id', a.id)
    } else {
    const [today, { count: runCount }] = await Promise.all([
      aiCallsToday(),
      supabaseAdmin.from('troubleshoot_asks').select('id', { count: 'exact', head: true }).eq('session_id', r.id).not('ai_model', 'is', null),
    ])
    if (today >= AI_DAILY_LIMIT) throw new Error(`Claude's daily limit (${AI_DAILY_LIMIT} answers) is used up. It resets at midnight.`)
    if ((runCount || 0) >= AI_PER_RUN_LIMIT) throw new Error(`This run already asked Claude ${AI_PER_RUN_LIMIT} times. Start a new run or use the steps above.`)
    const { answer, inputTokens, outputTokens } = await askClaude(r, a, prev)
    const script = answer.script?.powershell?.replace(/\r?\n/g, '\r\n') || null
    const problems = script ? checkAiScript(script) : []
    await supabaseAdmin.from('troubleshoot_asks').update({
      status: 'answered', bank_hits: hits, answer, error: null,
      ai_model: AI_MODEL, ai_input_tokens: inputTokens, ai_output_tokens: outputTokens, ai_cost_inr: costInr(inputTokens, outputTokens),
      script, script_state: script ? (problems.length ? 'failed' : 'proposed') : null,
      script_result: script && problems.length ? { ok: false, error: `Not allowed to run: ${problems.join('; ')}.` } : null,
    }).eq('id', a.id)
    // A pen-drive run (the person at the laptop chose the problem): the safe
    // whitelisted fixes Claude picked run by themselves, like auto-fix. Scripts never do.
    if (r.options?.auto_fix && answer.fix_ids.length) {
      const ids = answer.fix_ids.filter(isAutoSafeFix)
      const cmd = r.interactive_results?.command
      const cmdDone = !!cmd && (r.hardware_report as any)?.recheck_for === cmd.at
      if (ids.length && (!cmd || cmdDone)) {
        const at = new Date().toISOString()
        await supabaseAdmin.from('qc_agent_sessions').update({
          interactive_results: { ...(r.interactive_results || {}), command: { name: 'fix', at, ids } },
          background_results: { ...(r.background_results || {}), fix_run: { at, state: 'running', progress: 'Running the fixes Claude picked…', results: [] } },
        }).eq('id', r.id)
      }
    }
    }
  } catch (e: any) {
    await supabaseAdmin.from('troubleshoot_asks').update({ status: 'failed', error: String(e?.message || e).slice(0, 500) }).eq('id', a.id)
  }
  // Pen-drive request: the answer is printed in the laptop's window (live route's `notice`).
  if (a.source === 'usb') {
    const { data: done } = await supabaseAdmin.from('troubleshoot_asks').select(ASK_COLUMNS).eq('id', a.id).maybeSingle()
    const text = done ? noticeFor(done as AskRow) : null
    if (text) {
      const { data: fresh } = await supabaseAdmin.from('qc_agent_sessions').select('options').eq('id', r.id).maybeSingle()
      await supabaseAdmin.from('qc_agent_sessions').update({ options: { ...((fresh?.options as object) || {}), notice: { at: new Date().toISOString(), text: text.slice(0, 900) } } }).eq('id', r.id)
    }
  }
}

/** One line for the laptop's window once a pen-drive request has an answer. */
export function noticeFor(ask: AskRow): string | null {
  if (ask.status === 'failed') return `Your request "${ask.text.slice(0, 60)}": ${ask.error || 'could not be answered'}`
  if (ask.status !== 'answered') return null
  if (ask.answer) {
    const a = ask.answer
    return [`Claude: ${a.diagnosis}`, a.hardware_part ? `Part to check: ${a.hardware_part}.` : '', a.fix_ids.length ? 'Running the safe fixes it picked.' : '', a.steps.length ? `Steps: ${a.steps.slice(0, 4).join(' / ')}` : '', ask.script ? 'It also wrote a PowerShell fix: approve it in the ERP to run it.' : ''].filter(Boolean).join('  ')
  }
  if (ask.bank_hits?.length) return `Found ${ask.bank_hits.length} saved solution(s) for "${ask.text.slice(0, 60)}" - open this run in the ERP to use one.`
  return null
}
