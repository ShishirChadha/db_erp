-- Driver library: maker drivers (Lenovo / HP / Dell) that Auto Check installed
-- successfully, per model, so the next laptop of that model gets them from the
-- pen drive instead of searching and downloading again.
--
-- A row is recorded when a laptop reports a maker driver installed OK (with the
-- maker's download URL and checksum from the maker's catalog). The office
-- server then fetches that exact file from the maker -- only from the makers'
-- own HTTPS download hosts -- checks the checksum and stores it in
-- /srv/pendrive/www/driverlib (scripts/pendrive/driverlib-sync.sh). Pen drives
-- copy the library; each laptop still re-checks every file against the maker's
-- catalog checksum before installing it. Service-role only.

create table if not exists public.driver_library (
  id uuid primary key default gen_random_uuid(),
  vendor text not null check (vendor in ('lenovo', 'hp', 'dell')),
  model_key text not null check (model_key ~ '^[A-Z0-9]{2,12}$'),
  model_name text,
  package_id text not null check (length(package_id) between 1 and 80),
  title text,
  version text,
  file text not null check (file ~ '^[A-Za-z0-9._-]{1,120}$'),
  url text not null check (url ~ '^https://'),
  hash text not null check (hash ~ '^[0-9A-F]{40}$|^[0-9A-F]{64}$'),
  size bigint,
  status text not null default 'pending' check (status in ('pending', 'stored', 'failed')),
  error text,
  attempts integer not null default 0,
  times_installed integer not null default 1,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  stored_at timestamptz,
  unique (vendor, model_key, package_id)
);
create index if not exists driver_library_pending_idx on public.driver_library (status) where status = 'pending';

alter table public.driver_library enable row level security;
revoke all on public.driver_library from anon, authenticated;
grant all on public.driver_library to service_role;
