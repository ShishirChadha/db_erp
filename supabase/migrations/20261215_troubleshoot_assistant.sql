-- Troubleshoot assistant (2026-12-15): a typed request on a troubleshoot run
-- ("camera not working", "install chrome and excel only"), the solution bank
-- that remembers what actually fixed a problem, and Claude for problems the
-- bank doesn't know yet.
--
-- Both tables are service-role only (like qc_agent_sessions): the ERP's API
-- routes read and write them; anon/authenticated get nothing.

create table if not exists public.troubleshoot_solutions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- the complaint(s) it fixed (troubleshoot-features keys, comma-joined, sorted) or 'other'
  problem_key text not null,
  -- the words the technician used, the first time it worked
  problem_text text not null,
  manufacturer text,
  model text,
  -- 'fixes' = whitelisted fix kinds; 'script' = a PowerShell fix a person approved; 'advice' = by-hand steps / a part
  kind text not null check (kind in ('fixes', 'script', 'advice')),
  -- machine-independent fix keys (lib/qc-agent/solution-bank.ts genericFixKey)
  fix_keys text[] not null default '{}',
  script text,
  script_sha text,
  diagnosis text,
  steps text[] not null default '{}',
  hardware_part text,
  source text not null default 'technician' check (source in ('rules', 'claude', 'technician')),
  worked_count integer not null default 0,
  failed_count integer not null default 0,
  last_worked_at timestamptz,
  created_by uuid,
  -- one row per (problem, kind, what was done, maker)
  dedupe_key text not null unique
);
create index if not exists troubleshoot_solutions_problem_idx on public.troubleshoot_solutions (problem_key);

create table if not exists public.troubleshoot_asks (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.qc_agent_sessions(id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid,
  source text not null default 'erp' check (source in ('erp', 'usb')),
  text text not null,
  -- suggestion ids it matched (lib/qc-agent/intents.ts)
  intents text[] not null default '{}',
  complaints text[] not null default '{}',
  allow_script boolean not null default false,
  -- waiting_scan: unknown words, waiting for the laptop's scans before looking them up
  status text not null default 'answered' check (status in ('waiting_scan', 'thinking', 'answered', 'failed')),
  bank_hits jsonb,
  answer jsonb,
  ai_model text,
  ai_input_tokens integer,
  ai_output_tokens integer,
  ai_cost_inr numeric(10, 2),
  solution_id uuid references public.troubleshoot_solutions(id) on delete set null,
  script text,
  script_state text check (script_state in ('proposed', 'approved', 'running', 'done', 'failed')),
  script_approved_by uuid,
  script_approved_at timestamptz,
  script_result jsonb,
  outcome text check (outcome in ('worked', 'not_worked')),
  outcome_by uuid,
  outcome_at timestamptz,
  saved_solution_id uuid references public.troubleshoot_solutions(id) on delete set null,
  error text
);
create index if not exists troubleshoot_asks_session_idx on public.troubleshoot_asks (session_id, created_at);
create index if not exists troubleshoot_asks_waiting_idx on public.troubleshoot_asks (status) where status in ('waiting_scan', 'thinking');
-- the daily Claude cap counts these
create index if not exists troubleshoot_asks_ai_idx on public.troubleshoot_asks (created_at) where ai_model is not null;

alter table public.troubleshoot_solutions enable row level security;
alter table public.troubleshoot_asks enable row level security;
revoke all on public.troubleshoot_solutions from anon, authenticated;
revoke all on public.troubleshoot_asks from anon, authenticated;
