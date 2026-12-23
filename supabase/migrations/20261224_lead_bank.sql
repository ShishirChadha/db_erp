-- Lead Bank (owner, 2026-12-23): one deduplicated pool of prospects behind
-- the existing Lead Sets module. Sources are fetched ONLY when a person
-- presses a Fetch button. There are deliberately no pg_cron jobs here:
-- cooldown expiry is derived at read time, stale leads are released when an
-- employee asks for the next batch, and the purge is an owner button.
--
-- * One real number lives once: lead_contacts.phone_norm is unique. A
--   re-found number only adds a lead_contact_sources row ("already in bank").
-- * Never-call-again lives in lead_suppressions as sha256 hashes, so it
--   survives erasing the person's data and blocks a later re-fetch.
-- * Every call / WhatsApp / email outcome is a lead_touches row; the trigger
--   rolls it up onto the lead and the contact. App code never writes those
--   rolled-up fields itself (same idea as stock_movements -> quantity_in_stock).
-- * Assigning an intent signal is an activities row (related_type
--   'lead_signal'), never an assignee column.
-- Every table is manager-or-above read under RLS; all writes go through the
-- API on the service role. SECURITY DEFINER functions are service-role only.

begin;

-- ---------------------------------------------------------------------------
-- Phone normalisation. Must stay identical to normalizeIndianPhone() in
-- packages/shared/src/phone.ts. Result: 10-digit national number (mobile
-- 6-9xxxxxxxxx, or STD code + number for a landline), an 11-digit 1800
-- toll-free number, or null.
-- ---------------------------------------------------------------------------
create or replace function public.normalize_in_phone(p text)
returns text language sql immutable parallel safe as $$
  select case
    when n ~ '^[6-9][0-9]{9}$' or n ~ '^[1-5][0-9]{9}$' or n ~ '^1800[0-9]{7}$' then n
    else null end
  from (
    select case
      when length(d) = 12 and left(d, 2) = '91' then right(d, 10)
      when length(d) = 13 and left(d, 3) = '091' then right(d, 10)
      when length(d) = 11 and left(d, 4) = '1800' then d
      when length(d) = 11 and left(d, 1) = '0' then right(d, 10)
      when length(d) = 10 then d
      else null end as n
    from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
  ) y
$$;

create or replace function public.lead_phone_kind(n text)
returns text language sql immutable parallel safe as $$
  select case
    when n is null then null
    when n ~ '^1800' then 'tollfree'
    when n ~ '^[6-9]' then 'mobile'
    else 'landline' end
$$;

create or replace function public.lead_hash(v text)
returns text language sql immutable parallel safe as $$
  select case when v is null or v = '' then null else encode(sha256(convert_to(v, 'UTF8')), 'hex') end
$$;

create index if not exists customers_phone_norm_idx
  on public.customers (public.normalize_in_phone(phone))
  where is_deleted = false and phone is not null;

-- ---------------------------------------------------------------------------
-- Localities and categories (the grid a Fetch is made of)
-- ---------------------------------------------------------------------------
create table if not exists public.lead_localities (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  city         text,
  state        text,
  pincodes     text[] not null default '{}',
  lat          double precision,
  lng          double precision,
  radius_m     integer not null default 2500,
  active       boolean not null default true,
  -- per source: last time someone fetched this locality, e.g. {"osm": "2026-12-23T..."}
  last_fetched jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);
create unique index if not exists lead_localities_name_city_unique on public.lead_localities (lower(name), lower(coalesce(city, '')));

create table if not exists public.lead_categories (
  id           uuid primary key default gen_random_uuid(),
  key          text not null unique,
  name         text not null,
  -- [["office","^(it|telecommunication)$"], ...] -- OpenStreetMap key + value regex
  osm_tags     jsonb not null default '[]'::jsonb,
  -- NIC 2008 code prefixes (company/Udyam activity codes)
  nic_prefixes text[] not null default '{}',
  -- words for Google Maps / Claude searches
  search_terms text[] not null default '{}',
  weight       numeric not null default 1 check (weight >= 0 and weight <= 3),
  active       boolean not null default true,
  sort_order   integer not null default 0,
  last_fetched jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Settings (one row)
-- ---------------------------------------------------------------------------
create table if not exists public.lead_bank_config (
  id                         boolean primary key default true check (id),
  claude_daily_inr_cap       numeric not null default 50,
  claude_model               text not null default 'claude-opus-5-5',
  apify_monthly_usd_cap      numeric not null default 5,
  apify_reserve_usd          numeric not null default 1,
  apify_actor                text not null default 'compass/crawler-google-places',
  cooldown_days              jsonb not null default '{"no_answer":3,"no_answer_final":30,"not_interested":120,"already_bought":180,"released":0}'::jsonb,
  max_no_answer_attempts     integer not null default 3,
  employee_daily_draw_cap    integer not null default 150,
  employee_daily_call_cap    integer not null default 120,
  signal_keywords            text[] not null default array['refurbished laptop','second hand laptop','used laptop','used thinkpad','dell latitude','laptop on rent','laptop for office','bulk laptops'],
  alert_feeds                text[] not null default '{}',
  youtube_keywords           text[] not null default array['refurbished laptop delhi','refurbished laptop review india','dell latitude 5320 review','thinkpad t480 review hindi'],
  reddit_rss_enabled         boolean not null default false,
  pitch_whatsapp             text not null default 'Hi {name}, this is {staff} from DigitalBluez, Noida. We supply certified refurbished business laptops (Dell, Lenovo, HP) with warranty and GST invoice, on sale or rent. We found your business listed publicly online. Could we share a quick price list? Reply STOP and we will not message again.',
  pitch_email_subject        text not null default 'Refurbished business laptops with warranty, for {name}',
  pitch_email_body           text not null default E'Hi {name},\n\nI am {staff} from DigitalBluez, Noida. We supply certified refurbished business laptops (Dell Latitude, Lenovo ThinkPad, HP EliteBook) with warranty and GST invoice, for purchase or monthly rent.\n\nWe found your business listed publicly online. If laptops are on your list this quarter, may I send a price list?\n\nIf you would rather not hear from us, just reply and we will remove you.\n\nRegards,\n{staff}\nDigitalBluez',
  updated_at                 timestamptz not null default now(),
  updated_by                 uuid references public.profiles(id)
);
insert into public.lead_bank_config (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- The bank
-- ---------------------------------------------------------------------------
create table if not exists public.lead_contacts (
  id                   uuid primary key default gen_random_uuid(),
  name                 text not null,
  contact_person       text,
  phone_norm           text,
  phone_display        text,
  phone_kind           text check (phone_kind in ('mobile','landline','tollfree')),
  email_norm           text,
  website              text,
  address              text,
  pincode              text,
  city                 text,
  locality_id          uuid references public.lead_localities(id) on delete set null,
  lat                  double precision,
  lng                  double precision,
  place_key            text,
  party_type           text not null default 'business' check (party_type in ('business','individual')),
  category_id          uuid references public.lead_categories(id) on delete set null,
  size_est             text check (size_est in ('micro','small','medium','large')),
  size_basis           text,
  size_band_actual     text,
  paid_up_capital      numeric,
  registered_on        date,
  source               text not null,
  -- one line of context for the caller: "Last bought Dell Latitude 5420 on
  -- 2023-04-10", "Hiring 12 roles (Naukri)", "Registered 2026-11-02, paid-up Rs 1 L"
  note                 text,
  enriched_at          timestamptz,
  claude_enriched_at   timestamptz,
  consented            boolean not null default false,
  existing_customer_id uuid references public.customers(id) on delete set null,
  bank_status          text not null default 'available' check (bank_status in ('available','in_set','cooling','converted','suppressed')),
  cooldown_until       timestamptz,
  attempts             integer not null default 0,
  last_outcome         text,
  last_contacted_at    timestamptz,
  current_set_id       uuid references public.lead_sets(id) on delete set null,
  in_set_since         timestamptz,
  score                integer not null default 0,
  first_seen_at        timestamptz not null default now(),
  last_seen_at         timestamptz not null default now(),
  erased_at            timestamptz,
  updated_at           timestamptz not null default now()
);
create unique index if not exists lead_contacts_phone_unique on public.lead_contacts (phone_norm) where phone_norm is not null;
create unique index if not exists lead_contacts_place_unique on public.lead_contacts (place_key) where place_key is not null;
create index if not exists lead_contacts_email_idx on public.lead_contacts (email_norm) where email_norm is not null;
create index if not exists lead_contacts_pool_idx on public.lead_contacts (bank_status, score desc);
create index if not exists lead_contacts_set_idx on public.lead_contacts (current_set_id) where current_set_id is not null;
create index if not exists lead_contacts_locality_idx on public.lead_contacts (locality_id);
create index if not exists lead_contacts_category_idx on public.lead_contacts (category_id);
create index if not exists lead_contacts_name_idx on public.lead_contacts (lower(name), pincode);

create table if not exists public.lead_fetches (
  id                uuid primary key default gen_random_uuid(),
  source            text not null,
  params            jsonb not null default '{}'::jsonb,
  status            text not null default 'running' check (status in ('running','done','stopped','failed')),
  cursor            jsonb,
  found             integer not null default 0,
  new_count         integer not null default 0,
  already_in_bank   integer not null default 0,
  suppressed        integer not null default 0,
  existing_customer integer not null default 0,
  invalid           integer not null default 0,
  cost_inr          numeric not null default 0,
  external_run_id   text,
  message           text,
  error             text,
  started_by        uuid not null references public.profiles(id),
  started_at        timestamptz not null default now(),
  finished_at       timestamptz
);
create index if not exists lead_fetches_started_idx on public.lead_fetches (started_at desc);

create table if not exists public.lead_contact_sources (
  id         uuid primary key default gen_random_uuid(),
  contact_id uuid not null references public.lead_contacts(id) on delete cascade,
  source     text not null,
  url        text,
  fetch_id   uuid references public.lead_fetches(id) on delete set null,
  seen_at    timestamptz not null default now(),
  raw        jsonb
);
create index if not exists lead_contact_sources_contact_idx on public.lead_contact_sources (contact_id, seen_at desc);

create table if not exists public.lead_suppressions (
  id         uuid primary key default gen_random_uuid(),
  phone_hash text,
  email_hash text,
  reason     text not null check (reason in ('opted_out','wrong_number','dnd','competitor','staff','erased','other')),
  note       text,
  added_by   uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check (phone_hash is not null or email_hash is not null)
);
create unique index if not exists lead_suppressions_phone_unique on public.lead_suppressions (phone_hash) where phone_hash is not null;
create unique index if not exists lead_suppressions_email_unique on public.lead_suppressions (email_hash) where email_hash is not null;

create table if not exists public.lead_campaigns (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null,
  description        text,
  filters            jsonb not null default '{}'::jsonb,
  member_ids         uuid[] not null default '{}',
  batch_size         integer not null default 25 check (batch_size between 1 and 200),
  release_after_days integer not null default 7 check (release_after_days between 1 and 90),
  active             boolean not null default true,
  created_by         uuid not null references public.profiles(id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

alter table public.lead_sets add column if not exists campaign_id uuid references public.lead_campaigns(id) on delete set null;
alter table public.lead_sets drop constraint if exists lead_sets_source_type_check;
alter table public.lead_sets add constraint lead_sets_source_type_check
  check (source_type in ('upload','manual','scrape','customers_snapshot','bank'));
create index if not exists lead_sets_campaign_idx on public.lead_sets (campaign_id, current_assignee_id) where campaign_id is not null;

alter table public.leads add column if not exists contact_id uuid references public.lead_contacts(id) on delete set null;
create index if not exists leads_contact_idx on public.leads (contact_id) where contact_id is not null;

create table if not exists public.lead_touches (
  id         uuid primary key default gen_random_uuid(),
  lead_id    uuid not null references public.leads(id),
  contact_id uuid references public.lead_contacts(id) on delete set null,
  channel    text not null check (channel in ('call','whatsapp','email','visit','other')),
  outcome    text not null check (outcome in ('no_answer','switched_off','busy_call_back','interested','not_interested','already_bought','converted','wrong_number','do_not_contact','sent')),
  note       text,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists lead_touches_lead_idx on public.lead_touches (lead_id, created_at desc);
create index if not exists lead_touches_by_day_idx on public.lead_touches (created_by, created_at desc);

create table if not exists public.lead_signals (
  id             uuid primary key default gen_random_uuid(),
  url            text not null unique,
  platform       text not null,
  kind           text not null default 'intent' check (kind in ('intent','hiring','directory','manual')),
  title          text,
  snippet        text,
  company        text,
  author_handle  text,
  keyword        text,
  locality_guess text,
  posted_at      timestamptz,
  found_at       timestamptz not null default now(),
  intent_score   integer,
  reason         text,
  status         text not null default 'new' check (status in ('new','working','replied','converted','ignored')),
  contact_id     uuid references public.lead_contacts(id) on delete set null,
  activity_id    uuid references public.activities(id) on delete set null,
  fetch_id       uuid references public.lead_fetches(id) on delete set null,
  expires_at     timestamptz,
  created_by     uuid references public.profiles(id),
  updated_at     timestamptz not null default now()
);
create index if not exists lead_signals_found_idx on public.lead_signals (found_at desc);
create index if not exists lead_signals_status_idx on public.lead_signals (status);

-- related_type 'lead_signal'. Keep in step with ACTIVITY_RELATED_TYPES
-- (apps/erp/lib/activities.ts) and the ActivityList.tsx maps.
alter table public.activities drop constraint if exists activities_related_type_check;
alter table public.activities add constraint activities_related_type_check
  check ((related_type is null) or (related_type = any (array[
    'customer','sale','purchase_order','asset','repair_job','invoice','vendor',
    'recurring_expense','marketing_asset','rental_agreement','leave_request','lead','lead_signal'
  ]::text[])));

-- ---------------------------------------------------------------------------
-- Scoring (kept in step with apps/erp/lib/lead-bank/score.ts, which only
-- explains the numbers to people; the database is the one that computes it)
-- ---------------------------------------------------------------------------
create or replace function public.lead_contact_score_trg()
returns trigger language plpgsql set search_path to 'public' as $$
declare
  w numeric := 1;
  s numeric := 0;
begin
  if new.phone_norm is not null then new.phone_kind := lead_phone_kind(new.phone_norm); else new.phone_kind := null; end if;
  if new.category_id is not null then
    select weight into w from lead_categories where id = new.category_id;
    w := coalesce(w, 1);
  end if;
  s := case new.phone_kind when 'mobile' then 30 when 'landline' then 15 when 'tollfree' then 10 else 0 end
     + case when new.email_norm is not null then 10 else 0 end
     + case when new.website is not null then 5 else 0 end
     + case when new.party_type = 'business' then 10 else 0 end
     + case when new.registered_on is not null and new.registered_on > current_date - 90 then 15 else 0 end
     + case when new.source = 'hiring' then 15 else 0 end
     + case when new.consented or new.source = 'signal' then 25 else 0 end
     + case when new.source = 'customer' then 20 else 0 end
     - 5 * new.attempts;
  new.score := greatest(0, least(100, round(s * w)))::int;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trg_lead_contact_score on public.lead_contacts;
create trigger trg_lead_contact_score before insert or update on public.lead_contacts
  for each row execute function public.lead_contact_score_trg();

-- ---------------------------------------------------------------------------
-- Availability + campaign filter (one definition, used by counts and draws)
-- ---------------------------------------------------------------------------
create or replace function public.lead_contact_available(c public.lead_contacts)
returns boolean language sql stable as $$
  select c.erased_at is null and (
    c.bank_status = 'available'
    or (c.bank_status = 'cooling' and (c.cooldown_until is null or c.cooldown_until <= now()))
  )
$$;

-- filters: locality_ids[], category_ids[], party_type, sources[], size_est[],
-- contact_via ('phone' default | 'mobile' | 'email' | 'any'), min_score,
-- include_customers (default false: an existing customer only comes through a
-- campaign whose sources include 'customer')
create or replace function public.lead_contact_matches(c public.lead_contacts, f jsonb)
returns boolean language sql stable as $$
  select
    (coalesce(jsonb_array_length(f->'locality_ids'), 0) = 0 or c.locality_id::text in (select jsonb_array_elements_text(f->'locality_ids')))
    and (coalesce(jsonb_array_length(f->'category_ids'), 0) = 0 or c.category_id::text in (select jsonb_array_elements_text(f->'category_ids')))
    and (coalesce(jsonb_array_length(f->'sources'), 0) = 0 or c.source in (select jsonb_array_elements_text(f->'sources')))
    and (coalesce(jsonb_array_length(f->'size_est'), 0) = 0 or c.size_est in (select jsonb_array_elements_text(f->'size_est')))
    and (coalesce(f->>'party_type', '') = '' or c.party_type = f->>'party_type')
    and (coalesce((f->>'min_score')::int, 0) = 0 or c.score >= (f->>'min_score')::int)
    and (case coalesce(f->>'contact_via', 'phone')
           when 'phone'  then c.phone_norm is not null
           when 'mobile' then c.phone_kind = 'mobile'
           when 'email'  then c.email_norm is not null
           else c.phone_norm is not null or c.email_norm is not null end)
    and (c.existing_customer_id is null or c.source = 'customer'
         or coalesce((f->>'include_customers')::boolean, false)
         or coalesce((f->>'customers_only')::boolean, false))
    and (not coalesce((f->>'customers_only')::boolean, false) or c.existing_customer_id is not null)
$$;

create or replace function public.lead_campaign_available_count(p_filters jsonb)
returns integer language sql stable security definer set search_path to 'public' as $$
  select count(*)::int from lead_contacts c
  where lead_contact_available(c) and lead_contact_matches(c, coalesce(p_filters, '{}'::jsonb))
$$;

-- ---------------------------------------------------------------------------
-- Ingest: the only way contacts enter the bank
-- rows: [{name, phone, email, website, address, pincode, city, locality_id,
--         category_id, party_type, place_key, lat, lng, contact_person,
--         size_est, size_basis, paid_up_capital, registered_on, consented,
--         url, raw}]
-- ---------------------------------------------------------------------------
create or replace function public.ingest_lead_contacts(p_rows jsonb, p_source text, p_fetch uuid)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  r jsonb;
  v_phone text; v_email text; v_place text; v_name text; v_site text;
  v_id uuid; v_cust uuid;
  n_new int := 0; n_dup int := 0; n_sup int := 0; n_cust int := 0; n_bad int := 0;
  v_new_ids uuid[] := '{}';
  v_dup_ids uuid[] := '{}';
begin
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_name  := nullif(btrim(r->>'name'), '');
    v_phone := normalize_in_phone(r->>'phone');
    v_email := lower(nullif(btrim(r->>'email'), ''));
    if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then v_email := null; end if;
    v_place := nullif(btrim(r->>'place_key'), '');
    v_site  := nullif(btrim(r->>'website'), '');
    if v_name is null or (v_phone is null and v_email is null and v_place is null) then
      n_bad := n_bad + 1; continue;
    end if;

    if (v_phone is not null and exists (select 1 from lead_suppressions where phone_hash = lead_hash(v_phone)))
       or (v_email is not null and exists (select 1 from lead_suppressions where email_hash = lead_hash(v_email))) then
      n_sup := n_sup + 1; continue;
    end if;

    v_id := null;
    if v_phone is not null then select id into v_id from lead_contacts where phone_norm = v_phone; end if;
    if v_id is null and v_place is not null then select id into v_id from lead_contacts where place_key = v_place; end if;
    if v_id is null and v_email is not null then select id into v_id from lead_contacts where email_norm = v_email and erased_at is null limit 1; end if;

    if v_id is not null then
      -- Already in the bank: record that it was seen again and fill only blanks.
      update lead_contacts set
        last_seen_at = now(),
        phone_norm   = coalesce(phone_norm, case when v_phone is not null and not exists (select 1 from lead_contacts x where x.phone_norm = v_phone) then v_phone end),
        phone_display = coalesce(phone_display, case when v_phone is not null then nullif(btrim(r->>'phone'), '') end),
        email_norm   = coalesce(email_norm, v_email),
        website      = coalesce(website, v_site),
        address      = coalesce(address, nullif(btrim(r->>'address'), '')),
        pincode      = coalesce(pincode, nullif(btrim(r->>'pincode'), '')),
        city         = coalesce(city, nullif(btrim(r->>'city'), '')),
        locality_id  = coalesce(locality_id, nullif(r->>'locality_id', '')::uuid),
        category_id  = coalesce(category_id, nullif(r->>'category_id', '')::uuid),
        place_key    = coalesce(place_key, case when v_place is not null and not exists (select 1 from lead_contacts x where x.place_key = v_place) then v_place end),
        contact_person = coalesce(contact_person, nullif(btrim(r->>'contact_person'), '')),
        note         = coalesce(nullif(btrim(r->>'note'), ''), note),
        existing_customer_id = coalesce(existing_customer_id, nullif(r->>'existing_customer_id', '')::uuid),
        consented    = consented or coalesce((r->>'consented')::boolean, false)
      where id = v_id and erased_at is null;
      insert into lead_contact_sources (contact_id, source, url, fetch_id, raw)
        values (v_id, p_source, nullif(r->>'url', ''), p_fetch, r->'raw');
      n_dup := n_dup + 1;
      v_dup_ids := v_dup_ids || v_id;
      continue;
    end if;

    v_cust := nullif(r->>'existing_customer_id', '')::uuid;
    if v_cust is null and v_phone is not null then
      select id into v_cust from customers
        where is_deleted = false and phone is not null and normalize_in_phone(phone) = v_phone limit 1;
    end if;

    insert into lead_contacts (
      name, contact_person, phone_norm, phone_display, email_norm, website, address, pincode, city,
      locality_id, category_id, lat, lng, place_key, party_type, size_est, size_basis, paid_up_capital,
      registered_on, source, note, consented, existing_customer_id
    ) values (
      left(v_name, 200), nullif(btrim(r->>'contact_person'), ''), v_phone,
      case when v_phone is not null then nullif(btrim(r->>'phone'), '') end,
      v_email, v_site, nullif(btrim(r->>'address'), ''), nullif(btrim(r->>'pincode'), ''), nullif(btrim(r->>'city'), ''),
      nullif(r->>'locality_id', '')::uuid, nullif(r->>'category_id', '')::uuid,
      nullif(r->>'lat', '')::double precision, nullif(r->>'lng', '')::double precision,
      v_place, coalesce(nullif(r->>'party_type', ''), 'business'),
      nullif(r->>'size_est', ''), nullif(r->>'size_basis', ''), nullif(r->>'paid_up_capital', '')::numeric,
      nullif(r->>'registered_on', '')::date, p_source, left(nullif(btrim(r->>'note'), ''), 300),
      coalesce((r->>'consented')::boolean, false), v_cust
    )
    on conflict do nothing
    returning id into v_id;

    if v_id is null then
      -- Lost a race with a parallel fetch of the same number: count it as a duplicate.
      n_dup := n_dup + 1; continue;
    end if;
    insert into lead_contact_sources (contact_id, source, url, fetch_id, raw)
      values (v_id, p_source, nullif(r->>'url', ''), p_fetch, r->'raw');
    v_new_ids := v_new_ids || v_id;
    if v_cust is not null and p_source <> 'customer' then n_cust := n_cust + 1; else n_new := n_new + 1; end if;
  end loop;

  if p_fetch is not null then
    update lead_fetches set
      -- Qualified: a bare "found" is PL/pgSQL's FOUND variable.
      found = lead_fetches.found + jsonb_array_length(coalesce(p_rows, '[]'::jsonb)),
      new_count = lead_fetches.new_count + n_new, already_in_bank = lead_fetches.already_in_bank + n_dup,
      suppressed = lead_fetches.suppressed + n_sup, existing_customer = lead_fetches.existing_customer + n_cust,
      invalid = lead_fetches.invalid + n_bad
    where id = p_fetch;
  end if;

  return jsonb_build_object('new', n_new, 'already_in_bank', n_dup, 'suppressed', n_sup,
    'existing_customer', n_cust, 'invalid', n_bad, 'new_ids', to_jsonb(v_new_ids), 'dup_ids', to_jsonb(v_dup_ids));
end $$;

-- ---------------------------------------------------------------------------
-- Release: contacts go back to the bank. Untouched leads (no touch, no
-- remark, still 'New') are soft-deleted from the Set -- they have no
-- history to keep. Worked leads stay in the Set as history.
-- ---------------------------------------------------------------------------
create or replace function public.lead_release_contacts(p_contact_ids uuid[])
returns integer language plpgsql security definer set search_path to 'public' as $$
declare cfg lead_bank_config; n int;
begin
  select * into cfg from lead_bank_config where id = true;
  update leads l set is_deleted = true, updated_at = now()
    from lead_contacts c
   where c.id = any(p_contact_ids) and l.contact_id = c.id and l.set_id = c.current_set_id
     and l.is_deleted = false and l.activity_id is null and l.status = 'New'
     and not exists (select 1 from lead_touches t where t.lead_id = l.id);
  update lead_contacts set
    bank_status = case when last_outcome in ('no_answer','switched_off') then 'cooling' else 'available' end,
    cooldown_until = case when last_outcome in ('no_answer','switched_off')
      then coalesce(last_contacted_at, now()) + make_interval(days => coalesce((cfg.cooldown_days->>'no_answer')::int, 3)) end,
    current_set_id = null, in_set_since = null
  where id = any(p_contact_ids) and bank_status = 'in_set';
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.lead_release_set(p_set_id uuid)
returns integer language sql security definer set search_path to 'public' as $$
  select lead_release_contacts(coalesce(array_agg(id), '{}')) from lead_contacts where current_set_id = p_set_id and bank_status = 'in_set'
$$;

-- ---------------------------------------------------------------------------
-- Draw: "Get next N" for one employee from one campaign. Two parallel draws
-- never share a contact (FOR UPDATE SKIP LOCKED).
-- ---------------------------------------------------------------------------
create or replace function public.draw_lead_batch(p_campaign uuid, p_assignee uuid, p_limit int, p_actor uuid)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  camp lead_campaigns; cfg lead_bank_config;
  v_set uuid; v_name text; v_released int := 0; v_today int; v_room int; v_added int := 0;
  v_stale uuid[];
begin
  select * into camp from lead_campaigns where id = p_campaign and active;
  if camp.id is null then raise exception 'Campaign not found or not active.'; end if;
  select * into cfg from lead_bank_config where id = true;

  select id into v_set from lead_sets
   where campaign_id = p_campaign and current_assignee_id = p_assignee and status = 'active' and is_deleted = false
   order by created_at desc limit 1;
  if v_set is null then
    select coalesce(full_name, 'staff') into v_name from profiles where id = p_assignee;
    insert into lead_sets (name, description, source_type, current_assignee_id, campaign_id, created_by)
      values (left(camp.name || ' · ' || coalesce(v_name, 'staff'), 120), 'From the Lead Bank campaign "' || camp.name || '"', 'bank', p_assignee, p_campaign, p_actor)
      returning id into v_set;
    insert into lead_set_assignment_history (set_id, assignee_id, assigned_by) values (v_set, p_assignee, p_actor);
  end if;

  -- Stale: drawn more than release_after_days ago and nobody touched them since.
  select coalesce(array_agg(c.id), '{}') into v_stale from lead_contacts c
   where c.current_set_id = v_set and c.bank_status = 'in_set'
     and c.in_set_since < now() - make_interval(days => camp.release_after_days)
     and not exists (select 1 from lead_touches t join leads l on l.id = t.lead_id
                     where l.contact_id = c.id and l.set_id = v_set and t.created_at >= c.in_set_since);
  if array_length(v_stale, 1) > 0 then v_released := lead_release_contacts(v_stale); end if;

  select count(*) into v_today from leads l join lead_sets s on s.id = l.set_id
   where s.current_assignee_id = p_assignee and s.source_type = 'bank'
     and l.created_at >= (date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata');
  v_room := greatest(0, least(p_limit, cfg.employee_daily_draw_cap - v_today));
  if v_room = 0 then
    return jsonb_build_object('set_id', v_set, 'added', 0, 'released', v_released, 'cap_reached', true);
  end if;

  with picked as (
    select c.id from lead_contacts c
     where lead_contact_available(c) and lead_contact_matches(c, camp.filters)
       and not exists (select 1 from lead_suppressions s where s.phone_hash = lead_hash(c.phone_norm))
       and not exists (select 1 from lead_suppressions s where s.email_hash = lead_hash(c.email_norm))
     order by c.score desc, c.first_seen_at desc
     limit v_room
     for update skip locked
  ), moved as (
    update lead_contacts c set bank_status = 'in_set', current_set_id = v_set, in_set_since = now(), cooldown_until = null
      from picked where c.id = picked.id
    returning c.*
  ), ins as (
    insert into leads (set_id, name, phone, email, address, external_identifier, status, created_by, contact_id)
    select v_set, m.name, coalesce(m.phone_display, m.phone_norm), m.email_norm,
           nullif(concat_ws(', ', m.address, m.pincode), ''), coalesce(m.note, m.website), 'New', p_actor, m.id
      from moved m
    returning 1
  )
  select count(*) into v_added from ins;

  update lead_sets set updated_at = now() where id = v_set;
  return jsonb_build_object('set_id', v_set, 'added', v_added, 'released', v_released, 'cap_reached', v_room < p_limit);
end $$;

-- ---------------------------------------------------------------------------
-- Touch roll-up
-- ---------------------------------------------------------------------------
create or replace function public.lead_touch_rollup_trg()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  cfg lead_bank_config; c lead_contacts; v_status text; v_attempts int; v_days int;
begin
  select * into cfg from lead_bank_config where id = true;

  v_status := case new.outcome
    when 'no_answer' then 'Contacted' when 'switched_off' then 'Contacted' when 'sent' then 'Contacted'
    when 'busy_call_back' then 'Follow-up Scheduled'
    when 'interested' then 'Interested'
    when 'not_interested' then 'Not Interested' when 'already_bought' then 'Not Interested'
    when 'converted' then 'Converted'
    when 'wrong_number' then 'Dead' when 'do_not_contact' then 'Dead' end;
  update leads set status = v_status, updated_at = now() where id = new.lead_id;

  if new.contact_id is null then return new; end if;
  select * into c from lead_contacts where id = new.contact_id;
  if c.id is null then return new; end if;

  v_attempts := c.attempts + case when new.outcome in ('no_answer','switched_off') then 1 else 0 end;
  update lead_contacts set attempts = v_attempts, last_outcome = new.outcome, last_contacted_at = new.created_at
   where id = c.id;

  if new.outcome in ('wrong_number','do_not_contact') then
    if c.phone_norm is not null then
      insert into lead_suppressions (phone_hash, reason, added_by, note)
        values (lead_hash(c.phone_norm), case when new.outcome = 'wrong_number' then 'wrong_number' else 'opted_out' end, new.created_by, left(new.note, 300))
        on conflict do nothing;
    end if;
    if new.outcome = 'do_not_contact' and c.email_norm is not null then
      insert into lead_suppressions (email_hash, reason, added_by) values (lead_hash(c.email_norm), 'opted_out', new.created_by) on conflict do nothing;
    end if;
    update lead_contacts set bank_status = 'suppressed', current_set_id = null, in_set_since = null where id = c.id;
  elsif new.outcome = 'converted' then
    update lead_contacts set bank_status = 'converted', current_set_id = null, in_set_since = null where id = c.id;
  elsif new.outcome in ('not_interested','already_bought')
     or (new.outcome in ('no_answer','switched_off') and v_attempts >= cfg.max_no_answer_attempts) then
    v_days := case
      when new.outcome = 'not_interested' then coalesce((cfg.cooldown_days->>'not_interested')::int, 120)
      when new.outcome = 'already_bought' then coalesce((cfg.cooldown_days->>'already_bought')::int, 180)
      else coalesce((cfg.cooldown_days->>'no_answer_final')::int, 30) end;
    update lead_contacts set bank_status = 'cooling', cooldown_until = new.created_at + make_interval(days => v_days),
      current_set_id = null, in_set_since = null,
      attempts = case when new.outcome in ('no_answer','switched_off') then 0 else attempts end
     where id = c.id;
  end if;
  return new;
end $$;
drop trigger if exists trg_lead_touch_rollup on public.lead_touches;
create trigger trg_lead_touch_rollup after insert on public.lead_touches
  for each row execute function public.lead_touch_rollup_trg();

-- ---------------------------------------------------------------------------
-- Erase a person on request: wipe the data, keep the hashes.
-- ---------------------------------------------------------------------------
create or replace function public.erase_lead_contact(p_id uuid, p_actor uuid)
returns void language plpgsql security definer set search_path to 'public' as $$
declare c lead_contacts;
begin
  select * into c from lead_contacts where id = p_id;
  if c.id is null then return; end if;
  if c.phone_norm is not null then
    insert into lead_suppressions (phone_hash, reason, added_by) values (lead_hash(c.phone_norm), 'erased', p_actor) on conflict do nothing;
  end if;
  if c.email_norm is not null then
    insert into lead_suppressions (email_hash, reason, added_by) values (lead_hash(c.email_norm), 'erased', p_actor) on conflict do nothing;
  end if;
  delete from lead_contact_sources where contact_id = p_id;
  update leads set name = '(erased)', phone = null, email = null, address = null, external_identifier = null, updated_at = now()
   where contact_id = p_id;
  update lead_signals set contact_id = null where contact_id = p_id;
  update lead_contacts set name = '(erased)', contact_person = null, phone_norm = null, phone_display = null,
    email_norm = null, website = null, address = null, pincode = null, lat = null, lng = null, place_key = null, note = null,
    bank_status = 'suppressed', current_set_id = null, erased_at = now()
   where id = p_id;
end $$;

-- Owner button: delete fetched contacts nobody ever worked, older than N months.
create or replace function public.purge_untouched_lead_contacts(p_months int, p_dry_run boolean)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare n int;
begin
  if p_dry_run then
    select count(*) into n from lead_contacts c
     where c.first_seen_at < now() - make_interval(months => p_months) and c.bank_status = 'available'
       and c.last_contacted_at is null and c.current_set_id is null and c.source <> 'customer'
       and not exists (select 1 from leads l where l.contact_id = c.id and l.is_deleted = false);
    return n;
  end if;
  delete from lead_contacts c
   where c.first_seen_at < now() - make_interval(months => p_months) and c.bank_status = 'available'
     and c.last_contacted_at is null and c.current_set_id is null and c.source <> 'customer'
     and not exists (select 1 from leads l where l.contact_id = c.id and l.is_deleted = false);
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- RLS: manager-or-above read; no direct writes for anyone (API only)
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['lead_localities','lead_categories','lead_bank_config','lead_contacts','lead_fetches',
                           'lead_contact_sources','lead_suppressions','lead_campaigns','lead_touches','lead_signals'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_manager_read', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.is_manager_or_above()))', t || '_manager_read', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

revoke all on function public.lead_campaign_available_count(jsonb) from public, anon, authenticated;
revoke all on function public.ingest_lead_contacts(jsonb, text, uuid) from public, anon, authenticated;
revoke all on function public.lead_release_contacts(uuid[]) from public, anon, authenticated;
revoke all on function public.lead_release_set(uuid) from public, anon, authenticated;
revoke all on function public.draw_lead_batch(uuid, uuid, int, uuid) from public, anon, authenticated;
revoke all on function public.erase_lead_contact(uuid, uuid) from public, anon, authenticated;
revoke all on function public.purge_untouched_lead_contacts(int, boolean) from public, anon, authenticated;
revoke all on function public.lead_touch_rollup_trg() from public, anon, authenticated;
grant execute on function public.lead_campaign_available_count(jsonb) to service_role;
grant execute on function public.ingest_lead_contacts(jsonb, text, uuid) to service_role;
grant execute on function public.lead_release_contacts(uuid[]) to service_role;
grant execute on function public.lead_release_set(uuid) to service_role;
grant execute on function public.draw_lead_batch(uuid, uuid, int, uuid) to service_role;
grant execute on function public.erase_lead_contact(uuid, uuid) to service_role;
grant execute on function public.purge_untouched_lead_contacts(int, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- Seeds
-- ---------------------------------------------------------------------------
insert into public.custom_options (category, value, sort_order) values
  ('lead_size_band', 'Up to ₹2 L', 0), ('lead_size_band', '₹2–5 L', 1), ('lead_size_band', '₹5–10 L', 2),
  ('lead_size_band', '₹10–20 L', 3), ('lead_size_band', '₹20–40 L', 4), ('lead_size_band', '₹40–50 L', 5),
  ('lead_size_band', '₹50 L–1 Cr', 6), ('lead_size_band', '₹1–5 Cr', 7), ('lead_size_band', 'Above ₹5 Cr', 8)
on conflict do nothing;

insert into public.lead_categories (key, name, osm_tags, nic_prefixes, search_terms, weight, sort_order) values
  ('it', 'IT / Software', '[["office","^(it|telecommunication|software)$"]]', '{62,63,58}', '{"IT company","software company"}', 1.5, 1),
  ('bpo', 'BPO / Call centre', '[["office","^(call_centre|call_center)$"]]', '{82}', '{"BPO","call center"}', 1.5, 2),
  ('cowork', 'Startups / Co-working', '[["amenity","^coworking_space$"],["office","^(coworking|coworking_space)$"]]', '{}', '{"coworking space","startup office"}', 1.5, 3),
  ('school', 'Schools', '[["amenity","^(school|prep_school|kindergarten)$"]]', '{851,852}', '{"school"}', 1.3, 4),
  ('college', 'Colleges / Universities', '[["amenity","^(college|university)$"]]', '{853}', '{"college","university"}', 1.3, 5),
  ('coaching', 'Coaching / Training', '[["amenity","^(training|language_school|music_school)$"],["office","^(educational_institution|tutoring)$"]]', '{8549,855}', '{"coaching institute","computer training institute"}', 1.4, 6),
  ('ca_legal', 'CA / Tax / Legal', '[["office","^(accountant|lawyer|tax_advisor|notary)$"]]', '{691,692}', '{"chartered accountant","tax consultant","law firm"}', 1.4, 7),
  ('consulting', 'Consulting / Agencies', '[["office","^(consulting|advertising_agency|marketing|employment_agency|research)$"]]', '{70,73,74,78}', '{"consultancy","digital marketing agency","placement agency"}', 1.3, 8),
  ('health', 'Clinics / Hospitals / Labs', '[["amenity","^(clinic|hospital|dentist|doctors)$"],["healthcare","^(laboratory|centre|clinic)$"]]', '{86}', '{"clinic","diagnostic lab","hospital"}', 1.1, 9),
  ('real_estate', 'Real estate / Builders', '[["office","^(estate_agent|construction_company|property_management)$"]]', '{68,41,42,43}', '{"real estate agent","builder office"}', 1.1, 10),
  ('finance', 'Finance / Insurance', '[["office","^(insurance|financial|financial_advisor|bank)$"]]', '{64,65,66}', '{"insurance agency","loan agent","financial services"}', 1.1, 11),
  ('manufacturing', 'Manufacturing / Factories', '[["man_made","^works$"],["industrial","."]]', '{10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33}', '{"manufacturer","factory"}', 1.2, 12),
  ('logistics', 'Logistics / Courier', '[["office","^(courier|logistics|moving_company)$"]]', '{49,52,53}', '{"logistics company","courier service"}', 1.0, 13),
  ('hospitality', 'Hotels / Travel', '[["tourism","^(hotel|guest_house|hostel)$"],["office","^travel_agent$"],["shop","^travel_agency$"]]', '{55,79}', '{"hotel","travel agency"}', 0.9, 14),
  ('ngo', 'NGOs / Associations', '[["office","^(ngo|association|foundation|charity|religion)$"]]', '{94}', '{"NGO","association office"}', 0.9, 15),
  ('design_media', 'Architects / Design / Media', '[["office","^(architect|graphic_design|designer|media|newspaper)$"],["craft","^photographer$"]]', '{71,59,60,90}', '{"architect","interior designer","photo studio"}', 1.1, 16),
  ('retail', 'Retail shops', '[["shop","^(supermarket|department_store|furniture|hardware|clothes|optician|jewelry|stationery)$"]]', '{47}', '{"showroom"}', 0.8, 17),
  ('office', 'Other offices / Companies', '[["office","^(company|yes|government|administrative)$"]]', '{}', '{"office"}', 1.0, 18)
on conflict (key) do nothing;

insert into public.lead_localities (name, city, state, pincodes) values
  ('Sector 2-3-4', 'Noida', 'Uttar Pradesh', '{201301}'), ('Sector 16-18', 'Noida', 'Uttar Pradesh', '{201301}'),
  ('Sector 62', 'Noida', 'Uttar Pradesh', '{201309,201307}'), ('Sector 63', 'Noida', 'Uttar Pradesh', '{201301,201307}'),
  ('Sector 125-127', 'Noida', 'Uttar Pradesh', '{201303,201313}'), ('Sector 132-136', 'Noida', 'Uttar Pradesh', '{201304,201305}'),
  ('Sector 138', 'Noida', 'Uttar Pradesh', '{201305}'), ('Sector 142-144', 'Noida', 'Uttar Pradesh', '{201304,201305}'),
  ('Knowledge Park', 'Greater Noida', 'Uttar Pradesh', '{201310,201308}'), ('Indirapuram', 'Ghaziabad', 'Uttar Pradesh', '{201014}'),
  ('Vaishali', 'Ghaziabad', 'Uttar Pradesh', '{201010}'), ('Paschim Vihar', 'Delhi', 'Delhi', '{110063,110087}'),
  ('Rajouri Garden', 'Delhi', 'Delhi', '{110027}'), ('Janakpuri', 'Delhi', 'Delhi', '{110058}'),
  ('Nehru Place', 'Delhi', 'Delhi', '{110019}'), ('Connaught Place', 'Delhi', 'Delhi', '{110001}'),
  ('Okhla Industrial Area', 'Delhi', 'Delhi', '{110020}'), ('Lajpat Nagar', 'Delhi', 'Delhi', '{110024}'),
  ('Karol Bagh', 'Delhi', 'Delhi', '{110005}'), ('Laxmi Nagar', 'Delhi', 'Delhi', '{110092}'),
  ('Preet Vihar', 'Delhi', 'Delhi', '{110092}'), ('Pitampura', 'Delhi', 'Delhi', '{110034}'),
  ('Netaji Subhash Place', 'Delhi', 'Delhi', '{110034}'), ('Dwarka', 'Delhi', 'Delhi', '{110075,110077,110078}'),
  ('Mayur Vihar', 'Delhi', 'Delhi', '{110091}'), ('Saket', 'Delhi', 'Delhi', '{110017}'),
  ('Cyber City', 'Gurugram', 'Haryana', '{122002}'), ('Udyog Vihar', 'Gurugram', 'Haryana', '{122015,122016}'),
  ('Sohna Road', 'Gurugram', 'Haryana', '{122018}')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Backfill: every existing Lead Set lead becomes a bank contact, so past
-- calls count and the same numbers are not fetched as "new".
-- ---------------------------------------------------------------------------
insert into public.lead_contacts (name, phone_norm, phone_display, email_norm, address, party_type, source,
                                  bank_status, current_set_id, in_set_since, cooldown_until, last_outcome, first_seen_at)
select distinct on (normalize_in_phone(l.phone))
  left(l.name, 200), normalize_in_phone(l.phone), l.phone,
  case when lower(btrim(l.email)) ~ '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then lower(btrim(l.email)) end,
  l.address, 'business', coalesce(ls.source_type, 'upload'),
  case
    when l.status = 'Converted' or l.converted_customer_id is not null then 'converted'
    when l.status = 'Dead' then 'suppressed'
    when l.status = 'Not Interested' then 'cooling'
    when ls.status = 'active' then 'in_set'
    else 'available' end,
  case when ls.status = 'active' and l.status in ('New','Contacted','Follow-up Scheduled','Interested') then l.set_id end,
  case when ls.status = 'active' and l.status in ('New','Contacted','Follow-up Scheduled','Interested') then l.created_at end,
  case when l.status = 'Not Interested' then l.updated_at + interval '120 days' end,
  case when l.status = 'Not Interested' then 'not_interested' when l.status = 'Dead' then 'wrong_number' end,
  l.created_at
from public.leads l join public.lead_sets ls on ls.id = l.set_id
where l.is_deleted = false and ls.is_deleted = false and normalize_in_phone(l.phone) is not null
order by normalize_in_phone(l.phone), l.updated_at desc
on conflict do nothing;

-- A contact marked in_set whose lead was not one of the active-set statuses above
update public.lead_contacts set bank_status = 'available' where bank_status = 'in_set' and current_set_id is null;

update public.leads l set contact_id = c.id
  from public.lead_contacts c
 where l.contact_id is null and l.is_deleted = false and c.phone_norm = normalize_in_phone(l.phone);

update public.lead_contacts c set existing_customer_id = cu.id
  from public.customers cu
 where c.existing_customer_id is null and cu.is_deleted = false and cu.phone is not null
   and normalize_in_phone(cu.phone) = c.phone_norm;

commit;

-- New tables must be visible to the API right away.
notify pgrst, 'reload schema';
