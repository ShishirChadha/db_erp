---
slug: lead-bank
title: Lead Bank (finding leads)
kind: module
audience: [owner, manager, employee]
routes: ['/dashboard/leads/bank', '/dashboard/leads/signals']
keywords: [lead bank, scraper, scraping, lead finder, fetch leads, google maps, openstreetmap, osm, apify, mca, new companies, udyam, msme, win-back, customer win-back, buying signals, intent signals, reddit, quora, linkedin, youtube, google alerts, campaign, get next batch, dedupe, duplicate, already in bank, do not contact, suppression, dnd, trai, dpdp, erase, cooldown, rest period, score, turnover, size band, category, locality, pitch, whatsapp, outcome]
sources:
  - apps/erp/lib/lead-bank/**
  - apps/erp/app/api/lead-bank/**
  - apps/erp/app/api/leads/[id]/touches/**
  - apps/erp/app/dashboard/leads/bank/**
  - apps/erp/app/dashboard/leads/signals/**
  - apps/erp/components/lead-bank/**
  - packages/shared/src/phone.ts
  - supabase/migrations/20261224_lead_bank.sql
updated: 2026-12-24
---

## What this covers

One deduplicated pool of prospects (**the bank**, `lead_contacts`) behind the
existing Lead Sets. Managers fetch businesses and people into it from free
sources, and callers get them through **campaigns** with a "Get next batch"
button. Every call/WhatsApp/email outcome is logged and decides when a number
comes back. Built 2026-12-23 at the owner's request: free sources only in
Phase 1 (Claude API is the one paid thing), and **no scheduled jobs**, so every
fetch is a button a person presses.

## One number lives once

- `lead_contacts.phone_norm` is unique. `normalize_in_phone()` (SQL) and
  `normalizeIndianPhone()` (`packages/shared/src/phone.ts`) must stay
  identical. They reduce "+91 98111 22334", "098111-22334" and "9811122334"
  to `9811122334`; landlines become STD code + number, and 1800 numbers stay
  11 digits.
- Contacts without a phone (new companies from the registers) are unique by
  `place_key` (`osm:node/…`, `cin:…`, `udyam:…`, `gmaps:…`, `web:<domain>`,
  `cust:<id>`).
- **`ingest_lead_contacts()` is the only way in.** It drops suppressed
  numbers, matches phone, then place key, then email, and flags numbers that
  are already customers. A number it already has only gets a new
  `lead_contact_sources` row: that is what "already in bank" in each
  fetch's result card means. Its blank fields are filled in; existing values
  are never overwritten.
- Leads uploaded or typed straight into a Lead Set also join the bank
  (`linkLeadsToBank()`), and the Set then holds that contact.
  `findDuplicatePhones()` now matches on the normalised number.
- The migration backfilled every existing lead: 1,715 leads became 885
  contacts. Contacts in active Sets stay held by those Sets until a manager
  presses **Return unworked to bank** on the Set.

## No schedules

There is no pg_cron job here (owner, 2026-12-23).
- **Rest periods are derived.** A contact is available when
  `bank_status = 'available'`, or when it is `'cooling'` and its
  `cooldown_until` has passed (`lead_contact_available()`).
- **Stale leads** (drawn and untouched for `release_after_days`) go back
  to the bank inside `draw_lead_batch()` when the caller asks for more, when
  a Set is archived, or by the manager's button.
- **Long fetches are driven by the open page.** `POST /api/lead-bank/fetch`
  creates a `lead_fetches` row and runs one short step (under 50 s). The page
  keeps calling `…/fetch/[id]` `continue`, with a Stop button. "Unfinished
  fetches" can be continued later.
- **YouTube's 30-day rule** is applied whenever Signals is opened or
  searched (`expireYoutubeSignals()`).
- The **purge** of untouched contacts older than 12 months is an owner button
  that shows the count first.
- The Overview has no "What to fetch next" list any more (removed by the
  owner, 2026-12-24: the Fetch panel already shows every source). Each
  Overview number has an (i) that explains it: Ready to call, With a caller,
  Resting (and the rest days), No phone/email yet, Bought, Do not contact,
  Calls today and Claude today.

## Sources

**Fetch is by area; campaigns narrow** (owner, 2026-12-24). The Fetch panel's
"Fetch an area" box takes areas plus one or more ticked area sources
(OpenStreetMap, Google Maps, and the Claude hiring/startups/associations/LinkedIn
searches), which run one after another as separate `lead_fetches` rows. Every
category is fetched and every detail kept; category, size, source and type are
chosen later in a campaign. The one exception is Google Maps, which searches by
words: it searches every category unless "Save credit: search only some
categories" is used, and shows the estimated free Apify credit before it starts.
Registers by date, win-back, website reading, "Find phone" and expo lists sit in
"Other sources", one at a time.

**Areas & categories** (adding an area, its radius in km, pincodes, map point;
category search words and weights) is not in the Lead Bank menu. It opens from
Fetch leads → "Manage areas & categories", with a back link to Fetch.

**A map place with nothing to act on is not saved** (owner, 2026-12-24). An
OpenStreetMap or Google Maps result with no phone, no email and no website is
skipped (`ingestReachable()` in `fetch-runner.ts`). It still counts as found
and shows as "skipped" (the fetch's `invalid` count). One with a website is
kept, because the website reader looks for its number. Register companies
(MCA/Udyam) are kept without a phone on purpose: "Find phone for companies
with none" exists for them.

Each source has an (i) button on the Fetch panel, plus an "All sources explained" view: what it is, where the data comes from, which account it uses, cost, what it gives. The text lives in `lib/lead-bank/source-info.ts`; keep it true when a source changes.

| Source | Cost | What comes in |
|---|---|---|
| OpenStreetMap (`sources/osm.ts`) | free | Businesses in a locality circle by category tags (no category picked = all active ones). About 1 in 5 has a phone and a third have a website. A locality's map point is looked up once (Nominatim); the answer must carry the locality's number or its Roman form ("Techzone IV"), and a range ("Sector 125-127") is retried as its first sector. If it still can't be found, set lat/lng under Manage areas & categories. |
| Business websites (`sources/website.ts`) | free | The phone/email/WhatsApp a business publishes on its own site (tel:, mailto:, wa.me, JSON-LD, text). Respects robots.txt and uses `guardedFetch`. Runs automatically after any fetch for new contacts with a website. |
| Google Maps via Apify (`sources/apify-maps.ts`) | Apify free credit only | Refuses to start unless the account is on the FREE plan and the run fits under `apify_monthly_usd_cap − apify_reserve_usd` (the reserve keeps credit for GST lookups). |
| MCA company register (`sources/datagov.ts`) | free | New companies by state and registration day: name, CIN, class, paid-up capital (gives the size estimate), address. **No phone.** |
| Udyam MSME register (`sources/datagov.ts`) | free | New MSMEs by district and day: name, address, pincode, NIC activity. **No phone, no micro/small tier.** |
| Customer win-back (`sources/winback.ts`) | free | Customers whose last purchase was 18–48 months ago, with what they bought (never cost). |
| Hiring / startups / associations / exhibitors / LinkedIn company pages (`sources/claude-discovery.ts`) | Claude, per click | Companies from public pages found by web search, each with its evidence URL. The phone then comes from the company's own site. |
| Find phone for companies with none (`claude_enrich`) | Claude, per click | 5 register companies per call. |
| CSV import | free | `BulkImportDialog mode="bank"` → `/api/lead-bank/import`. |

data.gov.in runs on the site's public sample key (10 rows per call) until
`DATA_GOV_IN_API_KEY` is set (free). The Overview shows a notice about it.

**Never a source:** Justdial, IndiaMART, Sulekha, TradeIndia
(`NEVER_SOURCE_DOMAINS`, sent as `blocked_domains` on every Claude search).
Justdial won Delhi High Court relief against copying its listings.

**Why there is no LinkedIn / Instagram / Facebook / Reddit scraping:**
- Their terms ban it, and LinkedIn restricts or shuts down accounts that use
  scraping tools (hiQ paid LinkedIn $500,000 in 2022).
- They don't show phone numbers anyway.
- What we use instead: public pages through search engines, hiring signals,
  the official YouTube API, and staff pasting links they found by hand.

## Claude and money

- Every Claude call is a person's click. Before each call,
  `assertClaudeBudget()` checks today's spend: the sum of `lead_fetches.cost_inr`
  for Claude sources since IST midnight, against `claude_daily_inr_cap`
  (default ₹50). Cost = tokens at `CLAUDE_PRICES` plus $10 per 1,000 searches.
- `lib/lead-bank/claude.ts` runs `web_search_20260209` (and `web_fetch` for
  directory pages). Structured outputs can't be combined with search
  citations, so Claude writes JSON in `<json>` tags, validated with zod.
  **Only URLs that came back in a real search/fetch result are kept.**
- Model: `claude_model` (Opus 5.5 default, Sonnet 5.5 is about half the cost),
  with server-side fallback.

## Campaigns and "Get next batch"

- A campaign (`lead_campaigns`) is saved filters plus member callers. The
  filters are localities, categories, sources, estimated size, business or
  individual, must-have phone/mobile/email, minimum score, and past customers
  only or included.
- In the campaign editor each area tag shows how many contacts that area
  would add with the other filters (`POST /api/lead-bank/campaigns/preview`
  with `by_locality`, one `lead_campaign_available_count` call per locality).
  Areas with none yet are faded: fetch them first.
- `draw_lead_batch()` locks contacts with `FOR UPDATE SKIP LOCKED`, so two
  callers never get the same number. It tops up the caller's single
  running Set for that campaign (`lead_sets.source_type = 'bank'`,
  `campaign_id`).
- An employee may draw only once 80% of what they hold from that campaign is
  worked, and only up to `employee_daily_draw_cap` a day. A manager can hand
  a batch to any member ("Give 25 to …").
- **Scoring** (`lead_contact_score_trg`, explained in
  `lib/lead-bank/constants.ts`):

  | Signal | Points |
  |---|---|
  | Mobile | +30 |
  | Landline | +15 |
  | Email | +10 |
  | Website | +5 |
  | Business | +10 |
  | Registered within 90 days, or hiring | +15 |
  | Consented or from a signal | +25 |
  | Past customer | +20 |
  | Each unanswered try | −5 |

  The total is multiplied by the category weight (0–3), which the owner sets
  from the "Which sources work" table. Contacts has a "How the score works"
  (i) listing these points; it mirrors `lead_contact_score_trg()`, so change
  both together.

## Calling, outcomes, rest periods

The lead detail view (`components/lead-bank/LeadOutreach.tsx`) offers:
- **Call**, plus **WhatsApp** (`wa.me`, mobile numbers only) and **Email**
  (`mailto:`) with the pitch templates from Settings.
- **One-tap outcomes**, each a `lead_touches` row.
- **Where we found them** (source badge, the page we found them on, their
  website link), **for managers and the owner only** (owner, 2026-12-24).
  A caller's `GET /api/leads/[id]/touches` gets no source, website or source
  URLs. The note, and a bank lead's Identifier in `GET /api/leads`, go
  through `callerNote()` (`lib/lead-bank/constants.ts`), which drops parts that
  name the source ("17 Google reviews", "MSME registered…") and links.
- A personal-number badge.
- A **daily cold-call warning**, because of TRAI: many complaints get the
  calling SIM blocked.

The trigger `trg_lead_touch_rollup` moves the lead's status and the
contact's state. **App code never writes these fields itself.**

| Outcome | Lead status | Bank |
|---|---|---|
| no answer / switched off | Contacted | +1 try; after `max_no_answer_attempts`, rests `no_answer_final` days |
| call back later | Follow-up Scheduled | stays with the caller |
| interested | Interested | stays with the caller |
| bought | Converted | `converted` |
| not interested / bought elsewhere | Not Interested | rests 120 / 180 days |
| wrong number | Dead | suppressed (phone hash) |
| do not contact | Dead | suppressed (phone + email hash) |

## Do not contact, erase

- `lead_suppressions` keeps only sha256 hashes, and every ingest and draw
  checks them.
- **Erase on request** (`erase_lead_contact()`) wipes the name, number, email
  and address from the bank and from every Lead Set row, keeping only the
  hashes, so the person is never fetched again.
- Only the owner can remove a suppression, and an erased one never.

## Buying signals

`lead_signals` holds public posts where someone asks for a laptop: a link and
a snippet, **never a scraped number**. They are found by:
- Claude web search over Reddit, Quora, X, OLX, Facebook, LinkedIn and
  Instagram public pages.
- **YouTube comments** (official API, free key `YOUTUBE_API_KEY`).
- Google Alerts RSS links pasted in Settings (Reddit RSS is off by
  default).
- **Add a post I found** (anyone).

Handling a signal:
- **Assigning** one creates an `activities` row, related_type
  `'lead_signal'` (the Activity Hub stays the one task system), and notifies
  the person.
- When the person replies and shares a number, **"They shared a number"**
  ingests them as a consented contact into the caller's own "Signal leads"
  Set.

## Who can do what

| Action | Who |
|---|---|
| The Lead Bank page and every `/api/lead-bank/*` admin route (fetch, contacts, campaigns, grid, suppressions) | manager or owner (`requireBankManager`) |
| Settings changes (money limits), purge, removing a suppression | owner |
| Get next batch | members of the campaign |
| Outcomes on a lead | its Set's holder or a manager (same as remarks) |
| Signals | employees see the ones assigned to them or added by them, and can add a post |
| Export the bank | nobody, by design |

## Related

**leads** (the Sets the bank feeds), **activities-notifications**
(signal tasks), **customers-vendors** (win-back source).
