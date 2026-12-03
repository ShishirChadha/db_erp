-- Auto Check pen drives: one key per shop pen drive.
--
-- A pen drive carries a random key in \db\key.txt. The laptop's script sends it
-- to POST /q/usb/start, which may ONLY start an Auto Check run (QC for entry,
-- check only, or a troubleshoot run) -- never save stock or QC, which stays
-- behind the engineer's logged-in save. Only the sha256 of the key is stored;
-- the raw key is shown once when the owner makes it. A lost pen drive is
-- revoked on its own (revoked_at).
--
-- Service-role only, like qc_agent_sessions: the route is the boundary.

create table if not exists public.qc_usb_keys (
  id uuid primary key default gen_random_uuid(),
  label text not null check (length(label) between 1 and 60),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_used_at timestamptz,
  runs_started integer not null default 0
);

alter table public.qc_usb_keys enable row level security;
revoke all on public.qc_usb_keys from anon, authenticated;
grant all on public.qc_usb_keys to service_role;

-- Pen-drive runs are looked up by serial to reuse an open run after a reboot.
create index if not exists qc_agent_sessions_usb_serial_idx
  on public.qc_agent_sessions ((options->>'usb_serial'))
  where options ? 'usb_serial';
