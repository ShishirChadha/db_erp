# Current Progress

Last updated: 2026-12-23 — Lead Bank: one deduplicated pool of prospects behind the Lead Sets, fetched only by button (OpenStreetMap, business websites, MCA/Udyam registers, customer win-back, Apify free credit, Claude per click), campaigns with Get next batch, one-tap call outcomes, do-not-contact, buying-signals inbox. See "Lead Bank (2026-12-23)" below. Prior entry: 2026-11-13 — Leads module: empty-Set creation (no CSV needed) with direct assignment and per-Set custom column labels, "Worked" count fixed to also catch status-only changes, status editing moved into the lead detail view only. See "Leads: empty-Set creation, custom column labels, Worked-count fix (2026-11-13)" below. Prior entry: 2026-10-27 — Leads module: master/working-copy split, merge-with-dedupe, contact-field editing, delete lockdown. See "Leads: master/working copies, merge, contact-field editing (2026-10-27)" below for full detail. Prior entry: 2026-10-13 — Leads module follow-up fixes: a real-world CSV with a blank header row crashed the import dialog (Radix Select forbids an empty-string item value), the New Lead Set dialog was clipped on desktop (shadcn's built-in `sm:max-w-sm` beating an unprefixed override), and "Add Lead" is now gated on view access instead of the edit grant so an owner can hand out a narrower "can add, can't edit" right. Prior entry: 2026-10-12 — GST Returns rebuilt as a guided 10-step monthly checklist with computed green/yellow/red tiles, owner sign-offs, hash-frozen approvals, Zoho tax-head matching and a daily GST news feed; bank reconciliation removed from the GST module; GST tables locked down with RLS.


## Lead Bank (2026-12-23)

Built from the owner's request for a lead "scraper"; the full design is in `docs/bible/modules/lead-bank.md` and the ADR in `docs/decisions.md`.
- **Migration:** `supabase/migrations/20261224_lead_bank.sql`, covering 10 tables, the RPCs, 2 triggers, seeds (18 categories, 29 NCR localities, size bands) and a backfill of existing leads (applied to production 2026-12-23: 888 contacts, 1,558 leads linked). Verified end to end with 30 live HTTP checks (dedupe across formats, suppression, customer flag, parallel draws with no overlap, outcomes and rest periods, release, erase, signals, employee 403s, Claude ₹ cap); all test rows removed and re-queried.
- **Pages:** `/dashboard/leads/bank` (manager/owner) and `/dashboard/leads/signals`. The Leads page gets Get next batch, outreach buttons, outcomes and Return unworked to bank.
- **Free keys still to add:** `DATA_GOV_IN_API_KEY` (until then the public sample key, 10 rows per call) and `YOUTUBE_API_KEY`.

## Leads: empty-Set creation, custom column labels, Worked-count fix (2026-11-13)

Three real gaps from using the module:

1. **Creating a Set always required a CSV, even when the admin just wants to
   hand a staff member a blank Set to fill in themselves.** `BulkImportDialog`'s
   file input is now optional -- leaving it blank changes the submit button to
   "Create empty Set" and `POST /api/lead-sets` accepts `rows` empty/omitted.
   The same creation request can now also set `assignee_id` directly (a
   manager/owner creates it already assigned to someone else, instead of
   self-assign-then-Reassign) and `field_labels` (relabel Phone/Email/Address/
   Identifier for what this list actually needs, e.g. "Flat No." for a society
   list -- blank/omitted keys fall back to the defaults). New column
   `lead_sets.field_labels` (jsonb, nullable).
2. **"Worked" only counted a logged remark, never a status change** -- an
   employee working entirely by changing status (no typed remark) saw the
   Worked/Total counter stuck at 0 the whole time despite real engagement.
   `isLeadWorked()` now also counts any status change off the default.
3. **Status could be changed from two different places** (the Set-detail
   row's own dropdown, and nowhere obviously else) -- moved into
   `LeadDetailModal` only; the outer list/card now shows a read-only
   `StatusBadge` reflecting whatever was last set there.

Migration: `backups/20261113_lead_sets_field_labels.sql` (one nullable jsonb
column). Applied to production 2026-11-13 (fresh backup, SSH+base64+stdin,
`NOTIFY pgrst, 'reload schema';` -- confirmed live). `npx tsc --noEmit -p .`
and `npx next build` both clean; `npm run bible:check` clean (86 chapters).

## Leads: master/working copies, merge, contact-field editing (2026-10-27)

Four real gaps surfaced from using the module day-to-day:

1. **Editing a lead's contact fields (phone/email/address/name/identifier) was
   impossible anywhere in the UI**, for anyone including the owner — the backend
   `PATCH /api/leads/[id]` already accepted those fields, but `LeadDetailModal`
   only ever rendered them as read-only text. Fixed by adding an edit affordance
   in the modal, wired to the existing route — no backend change needed.
2. **Assigning a Set handed over the only copy** (Reassign mutates the same
   rows in place). The owner wanted the opposite: the original/raw data always
   stays owner-controlled, and each employee works a disposable copy. New: a
   Set is a **master** by default; `POST /api/lead-sets/[id]/assign`
   (manager-or-above) forks a **working copy** for a chosen employee
   (`lead_sets.working_copy_of_set_id`), copying every lead with
   `source_lead_id`/`source_snapshot` for later diffing — the master itself is
   never touched. Reassign (transfer-with-history, for handing off an
   in-progress working copy during staff turnover) is unchanged.
3. **No way to fold an employee's edits or new referrals back into the
   original.** New: `GET/POST /api/lead-sets/[id]/merge-preview` and
   `/merge-commit` (manager-or-above) — a review-then-approve flow (never
   silent auto-apply). Existing-lead edits are diffed three-way (master's
   live value / fork-time snapshot / working copy's current value) so a
   conflict (master changed independently since fork) is flagged rather than
   silently decided. New referrals get a broadened duplicate check
   (`findLeadMatches()`, extends the existing phone-only check to email/name)
   and either land in the master as a new lead or get folded into a matched
   duplicate (same pick-one-keep-one shape as `customers/merge`, filling only
   the duplicate's blank fields). New `MergeReviewModal` UI; the Sets list for
   manager/owner's "All Sets" view now groups each master immediately above
   its own working copies instead of a shuffled flat list.
4. **Delete wasn't locked to manager/owner** — it ran on the same edit grant as
   every other mutation. Given the owner's explicit framing ("that user can
   edit/add but no delete"), the whole module's edit-grant axis was dropped:
   every per-lead/per-Set mutation now runs on view access + being the Set's
   current holder (`isCurrentHolderOrManager`), not `canEditPage` — this also
   fixes the earlier narrow "Add Lead" carve-out by generalizing it instead of
   leaving it as a one-off. `DELETE` on a lead or a Set is the one exception
   pulled the other way: manager/owner only, with no holder exception at all.
   The now-unused Leads "Can edit" checkbox was removed from Settings → Users
   & Access.

Migration: `backups/20261027_lead_sets_working_copies.sql` (nullable/backward-
compatible additions only — every pre-existing Set/lead keeps working
unchanged as a master with nothing pending to merge). Applied to production
2026-10-27 (fresh backup first, then the usual SSH+base64+stdin method, then
`NOTIFY pgrst, 'reload schema';`) — all four new columns, constraints and
indexes confirmed live.

Bible: `docs/bible/modules/leads.md`, `docs/bible/rules/roles-permissions.md`
updated. `npm run bible:check` clean (86 chapters). `npx tsc --noEmit -p .`
and `npx next build` both clean.

2026-10-06 — Leads / Calling Lists module shipped (owner-assignable "Lead Sets" for sales-pitch calling, CSV import with auto-detected column mapping, transfer-with-history vs. fresh-copy clone reassignment, per-lead remarks + follow-up date reusing the Activity Hub's due-date/notification machinery, status and follow-up filters, manual single-lead entry for referrals). Prior entry: 2026-10-03 — Attendance & Leave module shipped (staff roster separate from logins, self-service punch in/out restricted to the office network, supervisor corrections over an append-only punch log, leave request→approve through the Activity Hub, shop holidays on the shared festival calendar, nightly materialize + missing-punch-out nudge). Prior entry: 2026-09-16 — Laptop Rentals module shipped (agreements, per-unit handover/return/buyout, per-agreement billing cycle, security deposits, overdue + billing reminders, rental income reported separately). Prior entry: 2026-09-16 — DB Guide shipped, expanded same-day from 27 to 67 chapters after a real content gap was reported and a full module-by-module audit followed, then "Ask DB" (the ⌘K Q&A palette) was removed entirely in favor of DB Guide as the sole reading surface; see the "DB" internal advisor section below. Prior entry (2026-09-11): Marketing Content Studio, Phase 0/1 (foundations + generation) COMPLETE, plus fourteen rounds of same-week follow-up from real usage. The old P1-P4 "Today's Picks" priority-suggestion engine and the standalone "Product List" tab are both gone -- Today's Picks is now the one filterable, brand-grouped, CPU-tier-sorted, multi-select current-stock browser (Single Product remains separate, for one-item generation with a free-text search picker).



## Attendance & Leave — COMPLETE (2026-10-03)

Full plan: `~/.claude/plans/i-need-to-add-encapsulated-emerson.md`.
Decision record: `docs/decisions.md` (2026-10-03 × 8).
Bible: `docs/bible/modules/attendance.md` + six process chapters
(`punch-in-and-out`, `correct-someones-attendance`, `apply-for-leave`,
`approve-or-reject-leave`, `set-up-shifts-work-week-and-holidays`,
`configure-office-punch-networks`).

Built because the ERP had no attendance concept at all — verified greenfield, zero
schema or code hits for attendance/timesheet/shift/punch/leave/payroll. The nearest
existing things were deliberately unusable as a roster: `profiles` *is* a login and
most staff here have none, and `custom_options.staff_names` is free text with no FK.

### Schema

Six new tables, applied in four ordered files (`backups/20261005_attendance_*.sql`),
each preceded by a fresh backup:

- `staff` — the canonical roster, `profile_id` NULL for staff with no login. Additive;
  `custom_options.staff_names` untouched and unmigrated.
- `staff_shifts` — times, grace, half/full-day worked-minute thresholds, weekly offs.
- `attendance_punches` — append-only event log; `work_date` stamped by trigger from
  `Asia/Kolkata`; `client_ip`/`ip_check` for provenance; voided, never deleted.
- `attendance_days` — derived daily summary, unique on `(staff_id, work_date)`;
  `status_source` guards recomputation.
- `leave_requests` — request→approve, linked to its `activities` row.
- `attendance_networks` — owner-managed office-IP allowlist (`cidr` column).

Plus `festival_calendar.is_business_holiday` (shared with Marketing), and these
functions: `set_attendance_punch_work_date()`, `recompute_attendance_day()`,
`sync_attendance_day()`, `attendance_month_summary()`, `scan_attendance_days()`,
`decide_leave_request()`, `revoke_leave_from_days()`, `attendance_ip_allowed()`,
`is_manager_or_above()`.

Widened constraints: both page-key CHECKs (`attendance`),
`activities_related_type_check` (`leave_request`), `audit_log_action_type_check`
(`blocked`).

### Key invariants

- A "day" is the **IST** calendar day, stamped by trigger — never in app code, never
  from `current_date`. A punch-out inherits its open punch-in's day.
- Punches are append-only; a correction is a new row plus a void.
- `status_source = 'derived'` is the only state in which status is recomputed.
- Late/early-exit/overtime are **minute columns**, not statuses.
- Punching your own card needs **no page key**; see-all is gated on **role**, not the key.
- Office-IP enforcement **fails open** on an empty allowlist, exempts supervisors, and
  is a deterrent rather than a guarantee.
- No payroll or money output anywhere in this module.

### Reminders

`scan-attendance-days` at `15 22 * * *` UTC (03:45 IST) — appended to
`migration/20260929/07_cron_jobs.sql`, the only copy of the schedules. Materializes
yesterday's rows (week-off / holiday / absent) and raises one missing-punch-out task
per open day, both idempotent. It never writes a punch, the same way
`scan_rental_cycles()` never writes a `sales` row.

### Verification

`scripts/verify-attendance.mjs` (disposable, since deleted): **72 assertions, all
passing**, against real HTTP endpoints with real signed-in owner/employee users —
covering the IST timezone edge cases, the own-only boundary across seven read
endpoints, see-all semantics, leave approval idempotency, override precedence, punch
voiding, the cron's atomic claims, and office-IP enforcement including a spoofed
`X-Forwarded-For`. Cleanup re-queried and independently confirmed from the database.

Four real bugs were caught by it rather than by review: an ambiguous `profiles` embed
(`staff` has two FKs to it), a missing `punch_pair_count` in the punch response, a
**spoofable** `x-forwarded-for` used for the access decision, and a module-level cache
whose cross-route invalidation could never work on Vercel. All fixed; see
`docs/decisions.md`.

### Not built

Payroll/salary output, leave balances and accrual, the `on_duty` status UI, a morning
"not punched in yet" nudge, biometric/geofenced punching, CSV export of the monthly
grid. Whether `sales.sold_by` / `expenses.paid_by_staff` should eventually point at
`staff.id` is deliberately left open.

## Laptop Rentals — COMPLETE (2026-09-16)

Full plan: `~/.claude/plans/i-have-given-few-abstract-popcorn.md`.
Decision record: `docs/decisions.md` (2026-09-16 × 4).
Bible: `docs/bible/modules/rentals.md` + three process chapters
(`rent-out-a-laptop`, `bill-a-rental-cycle`, `return-a-rented-laptop`).

Built because the owner started renting laptops out and the ERP had no concept of it —
a rented unit still counted as sellable stock (and was reservable on the website) while
sitting on a customer's desk, and the rent had nowhere to be recorded.

**Schema.** New `rental_agreements` + `rental_agreement_items` (both `is_staff()`-gated
RLS, matching `asset_ledger`), `rental_agreement_counter` +
`generate_rental_agreement_number()` (the `generate_repair_job_number` upsert template,
`RNT-26-001`). `sales` gained `rental_agreement_id`/`rental_period_start`/
`rental_period_end`. Extended CHECKs: `asset_ledger.status` (+`on_rent`),
`activities.related_type` (+`rental_agreement`), `invoice_items.item_type` (+`rental`),
and both page-key constraints (+`rentals`). A partial unique index on
`rental_agreement_items(asset_id) WHERE item_status='on_rent'` makes it impossible for
one unit to be on two live rentals. `movement_type_enum` deliberately untouched.

**Key invariants (see decisions.md for the why):** a rent charge is a `sales` row with
`asset_ledger_id` NULL; a buyout sets it and keeps real COGS; handover writes
`adjustment −1`, return `+1`, buyout nothing; the deposit is never a sales row while
held; overdue is always derived, never stored.

**Reporting.** `v_report_sale_lines.line_kind` gained `'rental'` (placed after the
`unit` branch, which is what keeps buyouts correct). New `report_rentals(p_from, p_to)`
RPC — service-role only, EXECUTE revoked from anon/authenticated after
`get_advisors` flagged it. New dashboard "Rent Billed" tile.

**Reminders.** `scan_rental_cycles()` pg_cron job (`scan-rental-cycles`, daily 22:00
UTC) raises `activities` tasks + `notifications` for billing-due and overdue-return,
using the mandatory atomic-claim idiom. It never creates a `sales` row — money stays
human-initiated, same as `scan_recurring_expenses`.

**UI.** `/dashboard/rentals` (repair-jobs template: date-first default-desc sort,
stat-card filters, server pagination, `RentalRow` with a `variant` prop for the phone
card layout), `/dashboard/rentals/[id]` (units, billing history, owner-only deposit
panel — reusing `AddPaymentDialog`/`RecordZohoInvoiceDialog` directly),
`NewRentalDialog`, `RentalActionDialogs`. Two new Pending Tasks sections.

**Verification.** Disposable live-HTTP script, 51/51 assertions passing against a
running dev server, including: the buyout net-stock check (−1 across handover+buyout,
not −2), zero GST for Cash/Techtenth vs 18% for Digitalbluez, `line_kind`/`cogs_known`
for both rent and buyout, cron run twice with no duplicate tasks, the four access-control
tiers, and no cost/vendor leakage into employee responses. Every created row and auth
user deleted, then re-queried to confirm — an FK-ordering bug in the script's own
cleanup (`rental_agreement_items.buyout_sale_id` blocking the buyout sale's delete) was
caught by that re-query and fixed. The agreement counter was reset to 0 afterwards so
the first real rental is `RNT-26-001`.

**Not built (deliberate):** renting fungible accessories, auto-generating the rent
charge without a human, rental agreement PDFs, automatic late fees, rentals on the
website.

## Marketing Content Studio — Phase 0/1 of a 5-phase growth-engine plan

Full plan: `~/.claude/plans/wild-soaring-pie.md`. Decision record: `docs/decisions.md` (2026-09-09 × 2, 2026-09-10 × 1). The owner wants to generate WhatsApp/Instagram/Facebook/blog promotional content directly from the ERP, grounded in real inventory (e.g. "all i5 laptops in stock" → a broadcast message with real prices and links; a single laptop → a post with its real USPs and a branded photo card).

**Follow-up 1 (2026-09-09)**: the owner shared their actual real WhatsApp broadcast examples — a terse emoji-bulleted template (🚨title🚨 / 💫 spec bullets / 🕊 warranty+box / 📞 contact / 🏪 shop name; a "Bonanza"-style multi-product variant with 👉 bullets and "Price:- Call for best") — which didn't match the Phase 1 AI-authored prose. WhatsApp generation was switched to a **deterministic template** (`lib/marketing/whatsapp-template.ts`, zero AI cost, exact byte-for-byte reproducible), built from real spec data with a clean `brand + model (+ screen size/year)` title (deliberately not `web_title`, which turned out to be auto-populated with the verbose config-summary string on most SKUs — a real data-quality gap this design routes around rather than propagates). Also added `GET /api/marketing/suggest` + a "Today's Picks" tab (`lib/marketing/suggest.ts`) — 4 live-computed priority buckets. Instagram/Facebook/GBP still use the original AI caption path. Verified: 27/27 checks. **(Superseded 2026-09-11 by Follow-up 12 below — the priority-bucket engine and this route/file no longer exist.)**

**Follow-up 2 (2026-09-10)**: P1 (New Arrivals) was ranked off `sku_master.published_at`, which was almost always empty against the owner's real publish cadence. Re-ranked by real **stock-receipt date** (`stock_movements`, same effective-date logic `/api/sku-master`'s date-range filter already uses, reused via new `getLatestReceiptDatesBySkuId()`) — deduped per SKU, no hard cutoff, so it's never empty; P3 (Aging Stock) now shares the same receipt-date source. Generated output (`GeneratedResult`'s textarea) is now editable with a "Save edits" button (reuses the already-existing `PATCH /api/marketing/assets/[id]`, no API change needed) — plus an owner-only "Save as flavor line" quick action that appends a liked phrase to `marketing_settings.whatsapp_flavor_lines` for future generations (the scoped, owner-controlled version of "the ERP learns from my input"). A `NoPhotoWarning` now surfaces wherever a photo-dependent action is offered, since publishing doesn't require a photo (warns, doesn't block — owner's explicit choice). New `ShareButton` uses the Web Share API's file-sharing capability to hand the card photo + message text to the OS's native share sheet together in one action, feature-detected (mobile-only today) with the existing copy/download/`wa.me` controls as the fallback everywhere else. Verified: 17/17 checks across two scripts — P1's exact order was independently cross-checked against a direct SQL-equivalent computation and caught a real tie-breaking bug (date-only slicing lost same-day ordering) before it shipped.

**Follow-up 3 (2026-09-10)**: Product List generation could only filter by one free-text spec field/value pair (in practice always CPU), so "all Dell i5 laptops" wasn't expressible. `lib/marketing/product-data.ts`'s `ProductFilter` gained a top-level `brand` field (matched against `sku_master.brand` directly, combined via AND with `category`/`spec`/price filters); the Product List tab's UI replaced the generic spec text inputs with dedicated Brand + CPU `SearchableSelect` dropdowns backed by the existing `custom_options` vocabulary, each with a Clear affordance. Verified: a combined brand=Lenovo + cpu=i5 filter returned exactly the 3 real matching laptops (cross-checked against direct SQL).

**Follow-up 14 (2026-09-11)**: the owner asked for the WhatsApp message's own i3-then-i5-then-i7 (generation ascending) sort to also apply to Today's Picks' browse grid itself. The ranking logic was extracted from `whatsapp-template.ts` into a shared `lib/marketing/cpu-sort.ts`; `findInStockProducts()`'s row sort now uses it in place of a raw-string CPU comparison, so `/api/marketing/products` (and therefore the grid) already returns items in the same order the generated message groups them into -- one definition, not two. Verified: a Dell-filtered browse request returns i3 (10th, 11th) then i5 (3rd x4, 5th, 7th, 8th, 10th) then i7, matching the message text order exactly; full-catalogue generation re-checked as a regression test, unchanged.

**Follow-up 13 (2026-09-11)**: with Today's Picks now covering everything Product List did, the owner asked to fold in Product List's one remaining unique control (a custom "Broadcast theme" text override) and then remove that now-redundant tab, plus group Today's Picks' picker grid by brand (ascending) to match how the generated message itself is grouped. `TodaysPicksTab` gained the theme override and a new `groupByBrand()` grouping pass (Apple heading + its items, then Dell, and so on); `ProductListTab` and its tab entry are deleted (`mode: 'product_list'` itself is unchanged, still powering Today's Picks). Verified: brand order matches the message's own grouping, a custom theme string round-trips correctly into a selected-items broadcast; `npx eslint` shows fewer problems than the pre-change baseline, no new error categories.

**Follow-up 12 (2026-09-11)**: the owner asked whether Today's Picks and Single Product also reflected current stock the way Product List now does -- they didn't (both still read the publish-gated `public_products` view). Also asked to replace Today's Picks' fixed P1-P4 bucket ranking with the same Brand/CPU filters Product List has, add a "Generate WhatsApp" for all filtered laptops, drop everything else, add multi-select, and build a cross-item photo collage when multiple items are selected. `findInStockProducts()` gained `skuIds`/`search` filters, a real `web_price` (falls back to `selling_price_default`) and a real `primary_image_path` (new batch `getPrimaryImagePathsBySkuIds()`, reading `product_images` directly rather than the publish-gated view); new `getInStockProductById()` backs Single Product's WhatsApp generation and the card route (both now work for any in-stock item, published or not -- WhatsApp's template has no product link, so publishing was never actually required there; Instagram/Facebook/GBP keep the publish requirement since they end in a real deep link). The old priority-bucket engine (`lib/marketing/suggest.ts`, `/api/marketing/suggest`) is deleted, replaced by a new browse endpoint `/api/marketing/products` (category/brand/cpu/search/in_stock filters) backing both Today's Picks' new filterable photo grid and Single Product's search picker. New `/api/marketing/collage` + `renderMultiItemCollage()`/`GridCollage()` render an equal-weight N-photo grid (one real photo per selected item, capped at 9, phone-number-only footer) for the multi-select case. `TodaysPicksTab` rewritten: Category/Brand/CPU filters, a checkbox-per-item photo grid, "Generate WhatsApp" scoped to ticked items (or the whole filtered set if none ticked), "Download collage" at 2+ selections, the normal single-item card download at exactly 1. Verified: browse for LAP returned 34 in-stock SKUs (vs. ~6-9 under the old publish-gated view) with real photos populated; generating for 3 explicitly-selected items returned exactly those 3; 2- and 3-photo collages rendered correctly (visually confirmed); an unpublished in-stock SKU correctly generated WhatsApp + a card but correctly failed Instagram generation; existing Product List behavior (brand headings, CPU-tier sort, dedup) re-verified unaffected.

**Follow-up 11 (2026-09-11)**: the owner asked whether the same broadcast method applied uniformly across all categories -- tested every category directly rather than assuming, and found it didn't: the live-stock/dedup/grouping/brand-heading logic is generic, but the bullet content was hardcoded to laptop CPU/RAM/SSD vocabulary, so Monitors and Accessories rendered a fabricated "8GB / 256GB" line (the earlier missing-data fallback firing on categories with no RAM/SSD fields at all), and Accessory headers showed brand-only with no item identity (Accessory/Other use `item_name`, not `model`). New `config_diff` on `MarketingProduct` builds a generic spec line from each category's own real field schema; a `CPU_AWARE_CATEGORIES = {LAP, DES}` split keeps the laptop-style CPU/RAM/SSD template only where it's actually correct (those two categories genuinely have cpu/ram/ssd fields), routes every other category through `config_diff` with no fabricated defaults, and fixes the Accessory/Other title fallback. Applies to both single_product and product_list generation. Verified against real inventory across LAP/DES/MON/ACC/RAM: Monitor now shows real sizes, Accessory shows real item names with no fake spec line, RAM shows real capacity/type/speed instead of a fabricated laptop spec.

**Follow-up 10 (2026-09-11)**: the owner asked for a brand heading above the model list -- Apple with its laptops, then Dell with its laptops, and so on -- brands sorted first, with the existing model/CPU-tier rules kept as the sub-sort within each brand. The model-grouping/CPU-tier-sort logic was extracted into a reusable `buildModelSections()` helper; `buildProductListWhatsAppMessage()` now groups by brand first, sorts brands alphabetically, and renders each as a `*Brand*` heading followed by its model sections. Verified against real inventory: brand headings render alphabetically (Apple, Dell, HP, Lenovo), each once, and the i3->i5->i7->i9 ordering still holds inside each brand's block.

**Follow-up 9 (2026-09-11)**: the owner asked for Product List to sort i3 (by generation ascending) before i5, before i7, before i9, and flagged two data artifacts spotted in real output: "No Generation" text (some SKUs have `generation: "No"`, a legacy placeholder) and "No / N" for RAM/SSD (both fields never captured at intake). `whatsapp-template.ts` gained `isMissingSpecValue()` (treats null/empty/literal-"No" as unset) plus `cpuTierRank()`/`generationRank()` to order both the model headers and the variant bullets within a multi-tier header (e.g. a MacBook Pro sold in both i7 and i9). Missing/"No" generation now renders nothing; RAM+SSD both missing now defaults display to the owner's stated "8GB / 256GB" (a single missing field just omits itself, no guessing). Verified against real inventory: zero "No Generation"/unhandled-"No" text anywhere in a full LAP broadcast, i3 mentions precede i5 precede i7 precede i9, generation ascends correctly within each tier, and the previously-broken Dell Latitude 5430 now reads "8GB / 256GB".

**Follow-up 8 (2026-09-11)**: the owner asked why "Apple 1466 13.3\"" showed up in a broadcast when it wasn't in Live Stock's current stock. Traced to a real definitional mismatch: `findInStockProducts()` used `sku_master.quantity_in_stock`, which sums units from every `asset_ledger.source` (legacy_purchase/purchase_order/employee_intake), but Live Stock deliberately shows only `source='employee_intake'` units — confirmed directly that Apple 1466's 2 units were both `legacy_purchase`, genuinely in stock but not on that page. For serialized categories, `findInStockProducts()` now computes live per-SKU quantity straight from `asset_ledger` (`source='employee_intake'`, the same `CURRENT_STATUSES` list `StockView.tsx`'s Current tab uses, attributed via `current_sku_id ?? sku_id` matching `/api/stock`'s own resolution) instead of the all-sources cache; fungible/accessory categories are unchanged since Live Stock's own Accessories tab has no source split either. Verified against a real independent direct-SQL computation: expected 35 in-stock LAP SKUs, API correctly returned 34 (one expected dedup merge — two identical-config HP ProBook 440 G8 rows); Apple 1466 confirmed excluded.

**Follow-up 7 (2026-09-11)**: the owner's follow-up correction to Follow-up 6 -- don't show a quantity count, instead group by laptop model (e.g. "Dell Latitude 5310 13.3\"") with every real RAM/SSD/CPU combination it comes in listed underneath as separate bullets. `buildProductListWhatsAppMessage()` now groups by `templateTitle()` and renders each model header once with one bullet per distinct config variant beneath it; the "(N available)" suffix is gone from the message entirely (the data-layer exact-config dedup that feeds it is unchanged and still needed to prevent identical bullet lines within one header). Verified against real inventory: "Dell Latitude 5310 13.3\"" (the owner's own example) renders as one header with its two real RAM/SSD variants as two bullets underneath; a 4-variant model (ThinkPad T14) renders as one header with 4 distinct bullets; no header block has two identical bullet lines.

**Follow-up 6 (2026-09-11)**: the owner reported literal-looking duplicate entries in a Product List broadcast (same "Lenovo ThinkPad T14 14" / i5 / 16GB / 256GB" block 3x) and asked if the list could be shortened. Two real bugs, not literal duplicate SKUs: `cpuBullet()`'s generation check only matched a bare-number `generation` value, but real data stores it already-suffixed ("10th"/"11th"), so generation silently never rendered and two genuinely different-generation units printed identical bullets; separately, some truly-identical configs differed only by an empty-string vs. absent `model_year` key and so weren't recognized as the same config. Fixed both: `generationLabel()` now handles either format, and `findInStockProducts()` groups rows by a normalized signature (empty/null spec values dropped before comparing), summing quantity into a new `available_count` field that the WhatsApp template shows as "(N available)" on genuinely-identical configs — fixing the duplicate-reading problem and shortening the list at the same time. Verified: 70 raw in-stock LAP rows correctly collapse to 68 unique groups; previously-identical-looking different-generation units now render distinctly; a genuinely-identical pair correctly merges into one "(2 available)" line.

**Follow-up 5 (2026-09-11)**: Product List with Category=LAP and Brand/CPU both blank was expected to show "all the listed unique laptops present," ordered by brand then CPU, but showed only ~6. Cause: `findPublishedProducts` (reading `public_products`, publish-gated by design for `single_product`/`blog`) was also being used for the list broadcast, but only 9 of 71 in-stock laptop SKUs were published — and the broadcast template carries no product links to justify that gate. New `findInStockProducts()` queries `sku_master` directly for `product_list` mode only (explicit safe column list, no cost/vendor columns ever selected), filtered by category/brand/spec/in-stock, sorted brand → CPU → model; the route's hard `limit: 20` became a bounded default of 60. `CardDownloadButton` now only shows for `single_product` results, since a list broadcast has no single representative SKU and some of its SKUs may be unpublished (no card/link). Verified: no-filter LAP request returned 60 of 70 real in-stock SKUs in brand order (direct-SQL cross-check), confirmed unpublished SKUs are now included, brand=Lenovo narrowed to exactly 22 (matching direct SQL), response scanned for zero cost/vendor leakage.

**Follow-up 4 (2026-09-11)**: the owner downloaded a real card and flagged it as unprofessional — `objectFit: 'cover'` cropped the laptop photo, and the card carried price/discount-badge/condition-badge/review-count clutter they didn't want, wanting only the photo(s), the laptop's specification, and the DigitalBluez number. `lib/marketing/card-templates.tsx` was rewritten: every photo cell now uses `objectFit: 'contain'` (never crops), a new `Collage` layout shows up to 4 real product photos (1/2/3/4-photo layouts: full-bleed, side-by-side, one-large-plus-two-stacked, 2x2 grid) instead of a single hero shot, sourced via a new `getProductImagePaths()` reading the same `public_product_images` view the storefront gallery uses. The text footer is now just two lines — a `brand + model_name` title (not `web_title`, which duplicates the spec line below it) and the config summary — plus the phone line; price, percent-off badge, condition badge, and the review strip were removed from the card entirely (unaffected everywhere else). Verified: all 4 card formats render at correct PNG dimensions for a real published SKU; a real 4-photo SKU and a real 1-photo SKU were rendered and visually inspected — correct collage grid, no cropping on any side, minimal footer as specified.

**Built this session (Phase 0 + Phase 1)**:
- New `/dashboard/marketing` page (Single Product / Product List / Blog Draft / Drafts tabs), new `marketing` page key wired through every existing page-access surface (allowed_pages, profile_page_actions, UserManager, sidebar, Settings).
- AI generation (`lib/marketing/generate.ts`, `@anthropic-ai/sdk`, same forced-tool structured-output pattern as `lib/recon/ai-extract.ts`) grounded in the `public_products` view — the model only ever supplies phrasing; every price/spec/availability fact is injected from real data, so cost/vendor fields are structurally unleakable and numbers can't be invented.
- Branded PNG card rendering (`lib/marketing/card-templates.tsx`, `next/og`'s `ImageResponse`, no new dependency) in 4 formats: WhatsApp square, Instagram portrait/story, Facebook link.
- wa.me share/direct links with UTM tagging baked in from day one (`lib/marketing/share-links.ts`) so a future attribution phase can read history retroactively.
- `GET /api/sku-master` gained `spec=field:value`/`price_min`/`price_max`/`in_stock` filtering — this is what makes "all i5 laptops in stock" queryable for the first time (previously only free-text search existed).
- New tables `marketing_assets`/`marketing_settings` (RLS enabled, no policies — service-role-only, same posture as `digest_channel_config`).
- Verified: disposable script, 28/28 checks (auth gating, spec-filter correctness against a direct SQL count, zero cost/vendor leakage, UTM/share-link round-trip, all 4 card formats render valid PNGs, audit logging, status-change permission split, full cleanup with zero residue re-confirmed). `npx tsc --noEmit` and `npx next build` clean for both apps; `get_advisors` shows no new WARN/ERROR findings.
- **Not built yet**: blog-post publishing UI on the website side, programmatic SEO landing pages, Google Merchant/Meta Catalog product feeds, Meta Pixel/Conversions API, UTM-to-sale attribution reporting, retention sends (abandoned cart / review requests / warranty upsell), and auto-publish to IG/FB (needs Meta Business verification — deliberately deferred to Phase 5).

## "DB" internal advisor — no-LLM, deterministic query/response layer over live data + a versioned manual

Full rationale/decision record: `docs/decisions.md` (2026-08-29 entry). The
owner asked for an AI advisor (report numbers, revenue, how-to/step-by-step,
"where is X") plus a living "bible" of every feature/process. Two follow-up
constraints — zero recurring cost, zero added latency to the ERP — led to a
deliberate design choice: **no LLM in v1.** Every question in scope is
retrieval, not reasoning, so a deterministic intent router (Phase 1, not yet
built) answering from the same `report_*` RPCs and Bible chapters below will
be faster and more accurate than a model, at zero ongoing cost. The
resolver/registry shape is left open for an LLM layer later if a Phase 1 miss
log ever shows real demand for open-ended reasoning that the deterministic
router can't cover.

**Phase 0 — COMPLETE.** The Bible (`docs/bible/**`) and its drift-prevention tooling:
- **8 generators** (`scripts/bible/generate.ts`, run via `npm run bible:generate`) rebuild `docs/bible/generated/**` from live truth: `schema.md` (via 3 new `SECURITY DEFINER` introspection RPCs — `bible_introspect_schema/rpcs/status_values`, `EXECUTE` revoked from `PUBLIC`), `api-routes.md` (every `app/api/**/route.ts`'s methods + auth helper + role guards, via a source-text scan), `nav-map.md` (parsed from `components/sidebar.tsx`'s `menuGroups`, including correct ownerOnly-inheritance from parent group to child — a bug caught and fixed during this session: a parent group's `ownerOnly` wasn't being propagated to children that had no flag of their own, even though `sidebar.tsx`'s own `canSee()` filters that way), `permissions.md` (page/edit-grant/redaction matrix from `profile_page_actions` + `redaction_rules`), `categories.md` (`sku_category_templates.field_schema`), `dropdowns.md` (`custom_options`), `rpcs.md`, `status-values.md` (every CHECK constraint). Verified idempotent (byte-identical across 3 consecutive runs with nothing changed — `schema.md`'s `row_estimate` is a live Postgres planner statistic and can drift independent of real changes, which is expected and doesn't affect the drift check below).
- **23 hand-written chapters**: 2 rules (`business-rules.md` — the `CLAUDE.md` invariants with worked examples; `roles-permissions.md`), 12 modules (one per major functional area), 9 processes (sell-a-unit, receive-stock, qc-a-unit, attach-units-to-po, raise-a-gst-invoice, record-a-part-payment, open-a-repair-job, return-to-vendor-rma, publish-a-sku-to-website). Each carries YAML frontmatter with a `sources` glob list and `keywords` including deliberate Hinglish synonyms (e.g. "bech"/"bechna" alongside "sell"). **Remaining ~16 planned process chapters are a deliberate, tracked backlog** — Phase 1's miss log (unmatched advisor questions, not yet built) is meant to surface which ones are actually needed before writing them speculatively.
- **`npm run bible:check`** (`scripts/bible/check.ts`) maps each chapter's `sources` globs against `git diff` and fails (non-zero exit, names the stale chapter) when a source changed without the chapter's `updated` date being bumped. Installed as a warn-only `pre-push` hook (`scripts/bible/pre-push-hook.sh`, wired via a new `postinstall` script since `.git/hooks/**` is never cloned). New `.claude/skills/bible/SKILL.md` (`/bible`) drafts the actual content fix, not just the date bump.
- **`npm run bible:sync`** (`scripts/bible/sync.ts`) content-hashes each chapter and upserts changed ones into new tables `kb_chapters`/`kb_chapter_sections` (full-text search via a trigger-maintained `tsvector` — not a generated column, since `to_tsvector('english', ...)` is only STABLE and Postgres rejects that in a generated column — plus `pg_trgm`, newly enabled on the project, for fuzzy/Hinglish fallback). Runs on `postbuild` so a deploy can never ship code newer than the Bible.
- Verified end-to-end: a real chapter round-trips through Postgres with sections correctly split by heading; an English query ("sold") and a Hinglish keyword ("bechna") both resolve the same chapter; `bible:check` correctly passes on 23 fresh chapters and correctly fails when a real source file is modified in a committed change (tested via a throwaway commit against `apps/erp/lib/sales-entry.ts`, reverted with `git reset --soft` + `git restore`, not `--hard`, to avoid discarding unrelated uncommitted work).
- `get_advisors` (security) run after the migration and again after all chapter authoring: 2 real findings from the new work (mutable search_path on the tsvector trigger; `EXECUTE` revoked from `anon`/`authenticated` directly instead of `PUBLIC`, which those roles inherit — both fixed in-session). Every other finding in both scans is pre-existing (`repair_job_counter`'s disabled RLS, the pre-existing `SECURITY DEFINER` public views, etc.), cross-checked against this file's own prior entries.
- `npx tsc --noEmit -p .` clean for `apps/erp` (one unrelated pre-existing error in the untracked, in-progress `app/api/digests/run/route.ts`, confirmed via `git status` to not be this session's work). No `next build` run — no application code changed this pass (only `scripts/`, `docs/`, and root `package.json` devDependencies), and a dev server was live at the time; `scripts/bible/**` runs standalone via `tsx`, entirely outside the Next.js build.
- `tsx`/`js-yaml`/`glob`/`minimatch` promoted from incidentally-hoisted transitive dependencies to explicit root `devDependencies` (build tooling only — zero runtime, zero production, zero recurring cost) so the `bible:*` scripts don't depend on hoisting luck.

**Phase 1 — COMPLETE.** The deterministic query/response layer (`apps/erp/lib/advisor/**`) — the actual "DB" feature, still zero LLM:
- **Intent router** (`router.ts`), priority order record → metric → process → locate → fallback, each resolver tried in a try/catch so one resolver's failure falls through to the next rather than 500ing the whole request.
- **Record resolver** (`resolvers/record.ts`) — a broad "alphanumeric token with a digit" regex, tried against invoices/purchase_orders/repair_jobs/replacement_jobs/asset_ledger in priority order via `.ilike()`, each gated by the *exact same* guard the record's own page uses (`hasPageAccess`/`isOwner`) and, for assets, the *exact same* `redactManyForRole(..., 'stock_list', role)` call `/api/stock` uses — verified an employee asset lookup never includes `cost_price` while an owner lookup does, same record, same request shape.
- **Metric resolver** (`resolvers/metric.ts`) — keyword → `report_kpis`/`report_inventory`/`report_receivables`/`report_gst_summary`, `period-parse.ts` mapping phrases ("last fortnight", "this FY") straight onto the existing `lib/reports.ts` helpers. `p_include_financials` mirrors `/api/reports/route.ts` exactly (owner only). Verified byte-for-byte identical to a direct RPC call for the same range.
- **Process resolver** (`resolvers/process.ts`) — "how do I / kaise" → a Bible process chapter's numbered `## Steps`, rendered verbatim.
- **Locate resolver** (`resolvers/locate.ts`) — "where is / kahan" → `generated-nav.json`, a new JSON artifact `scripts/bible/generate.ts` now also writes (into `apps/erp/lib/advisor/`, not `docs/bible/generated/`, so it's a plain bundled import — zero runtime fs read, per the performance contract).
- **Fallback resolver** + **`advisor_queries` miss log** — every question logs `{raw_text, matched_resolver|null, duration_ms, role}`, owner-readable only (`is_owner()` RLS policy).
- **New `kb_search` Postgres RPC** — fixes a real bug caught during verification: PostgREST's `.textSearch()` filters but doesn't rank, so "how do I sell a laptop" was resolving to `live-stock-qc.md` instead of `sell-a-unit.md` (an arbitrary match, not the best one). `kb_search` does the `ts_rank()` ordering PostgREST can't express, used by both the process and fallback resolvers.
- **UI**: `⌘K` opens `AdvisorPalette` (a `CommandDialog`, reusing the existing `shouldFilter={false}` cmdk idiom from `AsyncCombobox.tsx`), debounced 250ms, lazy-loaded via `next/dynamic({ssr:false})` from inside `AdvisorLauncher` (a Client Component — `ssr:false` isn't legal directly inside the Server Component `dashboard/layout.tsx`, confirmed against `node_modules/next/dist/docs/`) so the dashboard's initial bundle is unaffected until first open. A minimal Bible chapter reader page (`/dashboard/advisor/bible/[slug]`) backs the process/fallback resolvers' deep links, using a small hand-written markdown-to-JSX renderer (`lib/advisor/simple-markdown.tsx`) rather than a new dependency, since Bible chapters only ever use headings/bold/lists.
- **Two real bugs caught and fixed by disposable-script verification** (not just typecheck): the asset record resolver's `sku_master` join referenced columns that don't exist (`model`/`description` — the real columns are `model_name`/`sku_description`), and `sell-a-unit.md` had no "laptop" in its keywords/body at all, so a completely reasonable phrasing ("how do I sell a laptop") lost to a chapter that only incidentally mentioned laptops in a list. Fixed by adding `laptop`/`desktop`/`monitor`/`tablet`/`device` to its keywords — exactly the kind of gap the miss log is meant to catch over time.
- **A real security finding caught by `get_advisors`, not just the two from Phase 0**: `kb_search` initially remained callable by `anon` after a first attempt at locking it down (`revoke ... from public` only) — Supabase auto-grants `EXECUTE` on every new public-schema function to `anon`/`authenticated` directly via project-level default privileges, independent of the `PUBLIC` pseudo-role grant, so revoking from `PUBLIC` alone didn't touch it. This mattered because `kb_search` takes `p_role` as a caller-supplied parameter used for audience filtering — an anon caller could otherwise pass `p_role='owner'` directly via `/rest/v1/rpc/kb_search` and read owner-restricted chapter content. Fixed by revoking from `anon, authenticated, public` explicitly and confirmed via a direct anon-key RPC call (`permission denied for function kb_search`) and `information_schema.role_routine_grants` (only `service_role`/`postgres` remain).
- Verified end-to-end via a disposable script: real owner + employee test users, real HTTP against the running dev server, 29/29 checks passing (metric numbers cross-checked against a direct RPC call, redaction verified both ways, PO lookup fully refused for an employee since Purchases is an owner-only nav group, injection-shaped text produces no write since Phase 1 has no write path at all, miss log confirmed via re-query) — cleaned up and re-queried for zero residue (advisor_queries rows, profiles rows, and the auth users themselves all confirmed actually deleted, not just "should be"). `npx tsc --noEmit` clean (same one pre-existing, unrelated error in the owner's own untracked `digests/run/route.ts`). `get_advisors` clean of anything introduced by this phase after the `kb_search` fix. No `next build` run — dev server was live; all new code is either pure-function/route (no build-time coupling) or lazy-loaded client code.

**Not yet built, flagged as follow-ups**: Phase 2 (Settings → AI Advisor tone/voice/Hinglish config), Phase 3-4 (draft/execute tiers + confirm-card UI), Phase 5 (proactive briefings). Full phase plan in the approved plan doc (`~/.claude/plans/model-ids-pricing-tool-peaceful-thacker.md`). The miss log built this phase is exactly the mechanism that flagged the one real content gap (a replacement job against an already-PO'd unit) that DB Guide's build below closed. The note that a standalone browsable page was "deliberately not built" is now superseded — see DB Guide immediately below; a real use case (browsing without knowing what to search for) did show up.

## DB Guide — a browsable Help page over the same Bible data "DB" already searches

Full rationale/decision record: `docs/decisions.md` (2026-09-16 entry). Not a
new content system — a third read surface over `kb_chapters`/`kb_chapter_sections`,
for browsing on purpose (`/dashboard/help`, sidebar entry "DB Guide" below
Settings) rather than only reachable by typing a question into `⌘K`.

- **`kb_chapters.module`** (new, nullable text column, no FK) + a matching
  `module:` frontmatter field, hand-added to all 10 existing process
  chapters. Rejected inferring this from `routes`/`keywords` overlap —
  concretely wrong on 2 of 10 (`qc-a-unit`, `publish-a-sku-to-website`), see
  decisions.md for the specifics. `scripts/bible/sync.ts` now validates every
  non-null `module` reference against a real module slug after its sync
  loop, failing loudly on a bad reference.
- **`GET /api/advisor/bible`** (new, sibling to the existing `[slug]` route) —
  lists every chapter visible to the caller's role (`slug, title, kind,
  module, summary, routes, keywords, updated_at`), same
  `.contains('audience', [role])` server-side filter as the detail route.
  `kb_chapters`' own RLS is `SELECT`-open with no audience filter at all, so
  this route's filter is the real boundary, not RLS.
- **`/dashboard/help` page** — fetches the list once, groups client-side into
  14 module sections (each showing its nested how-to chapters), a "Rules &
  policies" section, and a defensive "Other how-to guides" catch-all for any
  future process chapter that forgets its `module:` tag. One text input
  filters all three client-side (title/summary/keywords) — no server
  round-trip, since the whole list is ~30 rows.
- **Sidebar entry** — no `pageKey`, no `ownerOnly` (mirrors `settings`),
  visible to every signed-in role with zero admin action required.
- **`SimpleMarkdown` fixed in place** (`lib/advisor/simple-markdown.tsx`) —
  numbered `## Steps` lines were being collapsed into the same buffer as
  bulleted lines and always rendered as `<ul>`; now tracks list type and
  renders `<ol>` for numbered runs. Benefits the existing `⌘K`
  process-resolver card too, not just this page.
- **New chapter written now, not deferred**: `open-a-replacement-job.md` —
  the one real, repeated question in the miss log (replacement against an
  already-PO'd unit) had zero coverage. Confirmed from the actual
  `replacement-jobs` API routes that PO/asset-number state never affects the
  swap logic, and that a replacement can be any sellable unit regardless of
  spec (upgrade/downgrade pricing is a manual entry, not calculated).
  Remaining backlog, not written this pass: `reconcile-a-vendor-invoice` /
  `reconcile-a-bank-statement` (Reconciliation module has zero process
  chapters), `log-an-expense` / `settle-staff-reimbursements` (Expenses,
  same gap), `create-a-purchase-order` (only the two correction/retroactive
  PO chapters exist today), `create-a-quotation` (documented only in
  CHANGELOG prose so far).
- Verified: `scripts/bible/sync.ts` run directly (all 27 chapters, zero
  FAILED/bad-module-reference lines); SQL read confirmed every process row's
  `module` resolves and every module/rule row's is null; `tsc --noEmit`
  clean; `bible:generate` idempotent (byte-identical second run) with the
  new nav entry showing in `nav-map.md`/`generated-nav.json`/`permissions.md`;
  `bible:check` clean at 27 chapters; disposable script (real
  owner/manager/employee Supabase users, real HTTP) — 10/10 checks passed,
  including the two security-shaped ones (employee/manager list responses
  exclude all 7 owner-only slugs; a raw `authenticated`-key query against
  `kb_chapters` *does* leak them, proving the route's filter — not RLS — is
  the real boundary), cleanup verified by re-query. `get_advisors` after the
  `kb_chapters.module` migration showed no new findings.
- **Not verified**: actual browser rendering (search-box filtering, the
  numbered-list fix, the sidebar entry) — no browser automation tool was
  available in this environment (no `chromium-cli`, no Playwright, and
  installing one would contradict this feature's own no-new-dependencies
  posture). Flagged for the owner to check directly rather than claimed.

**Same-day follow-up — 27 → 67 chapters.** The owner searched "upgrade"
right after shipping and found nothing (the "Change SKU" upgrade/downgrade
dialog was completely undocumented), then asked for comprehensive coverage
of "every functionality." Full rationale/decision record:
`docs/decisions.md` (2026-09-16, "same day follow-up" entry).
- Two chapters (`change-a-units-sku`, `manage-upgrade-pricing`) answered the
  reported gap directly and immediately. A separate Explore-agent audit then
  covered all 14 then-existing modules against real dashboard pages/
  components (not just page.tsx files), producing a file-path-specific gap
  list, which drove two waves of parallel writing agents (3 then 4 agents).
- **New module: `marketing`** — the WhatsApp/social content generator
  (Today's Picks, Single Product, cards/collages) had zero bible presence
  despite being a full sidebar feature; judged to deserve its own module
  since it's independent of website-publish status.
- **41 new process chapters** across every module — user management (incl.
  the owner's "view password" tool), backup/restore (selective, not
  all-or-nothing), field redaction, digests, business profiles, asset
  numbering, activity tags, nav/appearance self-service, reconciliation
  (vendor invoices, bank statements, sessions), vendor payments, PO/Purchase
  Invoice creation, SKU create/edit/merge, SKU category templates,
  accessory receipt/quantity correction, accessory archiving, Quotations,
  Zoho invoice recording, sale editing, Price Cockpit, the Reports page's 10
  tabs, task/activity management, calendar-feed subscription, Pending Tasks,
  audit log, customers, vendors, expense logging, staff reimbursements,
  recurring expenses.
- **Real bug hit twice during writing**: an unquoted `[id]`/`@mention` token
  inside a YAML `[...]` flow sequence breaks `js-yaml` parsing (both are
  reserved flow indicators) — the `[id]`-in-routes case was already a known
  gotcha in `.claude/skills/bible/SKILL.md`, but general-purpose writing
  agents don't consult it, so it recurred 6 times. Fixed each time; added a
  standalone pre-sync `js-yaml` validation pass over every chapter's
  frontmatter as the standing pre-flight step for any future bulk-authoring
  pass, since `sync.ts`'s own mid-run failure aborts the batch partway
  through instead of validating everything up front.
- **Three real product findings, deliberately not fixed (a docs task, not a
  patch task) — flagged to the owner**: (1) `/api/settings/asset-counters`
  PUT/POST has no `isOwner()` check server-side, unlike every sibling
  Settings-admin write route — only the UI hides the tab; (2)
  `POST /api/sku-master/[id]/stock-movement` with `movement_type:
  'adjustment'` (accessory "Correct Quantity") has the same gap — UI-hidden
  from non-owners, not server-enforced; (3) `SkuCategoryTemplatesManager.tsx`
  is fully built but mounted nowhere, and its create-category action
  wouldn't work even if mounted (`POST /api/sku-category-templates` was
  never implemented — only `GET` and per-category `PATCH` exist).
- Verified: standalone `js-yaml` frontmatter validation (0 bad across 67
  files); `sync.ts` run to completion (0 FAILED, 0 bad-module-reference
  lines); SQL confirmed 0 process rows with a null/dangling `module` across
  all 50; `bible:generate` clean; `bible:check` clean at 67 chapters;
  `tsc --noEmit` clean; live `curl` against the running dev server confirmed
  `GET /api/advisor/bible` still 401s with no token. Role-differentiated
  access re-verification wasn't re-run for this batch — the route/auth code
  is unchanged from earlier today's build, already proven with 10/10 passing
  checks; only chapter content changed. Browser rendering still not
  verified, same reason as above.

**Same-day follow-up #2 — "Ask DB" removed, DB Guide is now the sole
reading surface.** Full rationale: `docs/decisions.md` (2026-09-16, "third
pass" entry). Deleted (not disabled): `AdvisorLauncher.tsx`,
`AdvisorPalette.tsx`, `api/advisor/ask/route.ts`, `lib/advisor/router.ts`,
all 5 resolvers, `period-parse.ts`, `types.ts`; DB: `kb_search` RPC and
`advisor_queries` table both dropped (backed up first). Renamed rather than
deleted, since DB Guide depends on them: `simple-markdown.tsx` and
`generated-nav.json` moved out of `lib/advisor/` into `lib/`;
`api/advisor/bible/**` → `api/db-guide/**`;
`dashboard/advisor/bible/[slug]` → `dashboard/help/[slug]` (folded into the
existing DB Guide route tree — its back-link simplified from a `?from=`
param to a hardcoded `/dashboard/help` now that `⌘K` isn't a second entry
point). New, replacing the deleted palette for the one thing kept:
`NavSearch.tsx` + `NavSearchPalette.tsx` — `⌘K` still opens something, but
now it's a plain client-side page-jump search (fuzzy filter over
`generated-nav.json`, no server call, no Bible content), the same feature
the sidebar's own "Search..." button already exposed, kept because removing
it would've broken the only way to reach a nav item hidden via My
Navigation without going into Settings to un-hide it.
- Verified: full-repo grep for every deleted symbol/path clean outside
  historical doc prose; `bible:generate`/`bible:check` clean at 67 chapters
  (code-only change, no chapter content touched); `get_advisors` post-
  migration clean, confirmed `kb_search`/`advisor_queries` no longer appear
  in any finding; `tsc --noEmit` clean on all real source (one unrelated
  pre-existing error in untracked `api/rentals/[id]/deposit/route.ts` —
  confirmed via `git status` as concurrent unrelated work, not touched).
- **Known non-blocking issue**: a currently-running dev server's own
  `.next/types/validator.ts` (Next's typed-routes cache) still references
  the deleted routes until that process does a full restart/rebuild —
  deliberately not forced, since a second concurrent session may be
  actively using that server (the untracked `rentals` work surfaced
  mid-build, confirming live concurrent activity).

## E-commerce website — Test Reports, Upgrade Options, Promotions, Cross-sell, SEO

Full architecture: `~/.claude/plans/i-want-to-design-wondrous-kurzweil.md`; approval + rationale: `docs/decisions.md` (2026-07-30 entries). Five feature areas, phased:

**Phase 0 — COMPLETE.** Fixed `asset_qc_checks`' RLS policy (was `USING(true)`/`WITH CHECK(true)` for `authenticated`, now `is_staff()`, matching `asset_ledger`'s policy) and added the missing role check to `PUT /api/asset-ledger/[id]/qc` (previously had no auth check on GET at all, and only a bare-session check on PUT — both endpoints now go through `getSessionUser()`, which resolves to `null` for a web customer since they have no `profiles` row). Verified via a 9-check disposable script: unauthenticated and non-staff (web customer) requests correctly rejected (401) on both GET and PUT, direct customer INSERT/SELECT on `asset_qc_checks` blocked by RLS, real owner session still works correctly (regression check). Zero residue re-confirmed. `get_advisors` unchanged except the one fixed finding.

**Phase 1 — COMPLETE.** Technical Test Report, built almost entirely by reusing existing infrastructure rather than new schema:
- `apps/erp/app/dashboard/stock/[id]/page.tsx`'s `DEFAULT_CHECK_ITEMS` extended with Camera/Audio/WiFi/Charging/Stress Test (zero migration — `asset_qc_checks.check_item` is free text).
- New nullable `asset_ledger` columns: `battery_health_percent`, `estimated_backup_hours`, `screen_condition`/`keyboard_condition`/`body_condition` (the latter three `custom_options`-backed dropdowns, new `condition_grade` category seeded Excellent/Good/Fair/Poor — applying the same lesson as the RAM/SSD free-text-to-dropdown migration), `included_accessories`. Captured on the same QC-submit form as the existing checklist.
- LAP `field_schema` gained `resolution`, `has_webcam`, `has_fingerprint_reader`, `has_backlit_keyboard` (jsonb edit, no migration — confirmed `SkuFormModal` already renders any `field_schema` field dynamically, zero code change needed there).
- New `public_asset_test_report` view (per-unit keyed by `serial_number`, not rolled up to `sku_id` — two units of one SKU can have different QC results) + `public_product_units` extended with the new condition/warranty columns (existing `compute_warranty_expiry` trigger now has a real writer for the first time — QC submission sets `warranty_start_date`/`warranty_duration_months` when a duration is recorded).
- `apps/web`'s `ProductUnitCard` extended (same "exactly one sellable unit" ambiguity guard as before) to show battery/backup, condition sub-grades, the pass/fail testing checklist, warranty, and included accessories.
- SEO: `Product` JSON-LD gained `additionalProperty` (from the existing spec-row computation, zero new data collection); new `/faq` page with real content + `FAQPage` JSON-LD, linked from the footer and sitemap; category pages gained `ItemList` JSON-LD (search stays un-indexed, so skipped there — no SEO value on a `noindex` page).
- Wishlist: new `wishlist_items` table (same shape/RLS pattern as `cart_items`), `WishlistButton` (heart icon) on `ProductCard` and the PDP, new `/account/wishlist` page.
- Verified via a 19-check disposable script (public view data correctness and redaction, ambiguity-guard data state, wishlist RLS isolation between customers) + zero-residue re-query. `get_advisors` shows exactly one new expected `security_definer_view` entry (`public_asset_test_report`), nothing else changed. `npx tsc --noEmit` clean for both apps; full `npm run build` (both apps) passed clean (dev servers stopped for the build, cleanly restarted after).

**Phase 2 — COMPLETE.** Upgrade Options + admin-configurable pricing:
- New `sku_upgrade_rules` (`field_name` constrained to `ram`/`ssd`/`warranty_months` — the only physically fulfillable set; explicit pairwise `from_value`→`to_value` paths only, no transitive chaining) + `public_upgrade_options` view (active rules only). Deliberately named apart from the pre-existing, unrelated `asset_cost_adjustments`.
- New Settings → **Website Admin** section (`components/WebsiteAdminManager.tsx`, tab-strip scaffold for this and future Phase 3/4 tabs), first tab "Upgrade Pricing" — owner-only CRUD (`/api/website-admin/upgrade-rules[/id]`), RAM/SSD dropdowns backed by the existing `custom_options` categories so upgrade values stay consistent with real catalog specs.
- `cart_items`/`order_items` gained `selected_upgrades jsonb` (native jsonb equality used for the new `cart_items` uniqueness constraint — `UNIQUE(customer_id, sku_id, selected_upgrades)`, replacing the old `UNIQUE(customer_id, sku_id)` — no synthetic key column needed; every write path inserts the array pre-sorted by `rule_id` since jsonb array equality is order-sensitive). `AddToCartButton` extended to accept and match on a selection. `order_items` also gained `is_promotional_gift` (added now, consolidated with this migration, for Phase 3).
- New `apps/web/components/UpgradeSelector.tsx` + `PurchaseUpgradeArea.tsx` (holds selection state, shared by the selector and Add to Cart) on the PDP — **known, documented scope cut**: the sticky mobile buy bar still adds the plain base product only, not the customer's upgrade selection (the fully upgrade-aware button lives in the main content, next to the selector itself).
- `POST /api/checkout/start` re-validates every selected upgrade against live `sku_upgrade_rules` (never trusts the client's `price_delta`) and bakes the total straight into `order_items.unit_price` before the Razorpay call — per the correctness rule from the validation pass, this keeps `order-to-sale.ts`'s GST math (which only ever looks at `unit_price × quantity`) accurate with zero awareness that upgrades exist.
- `order-to-sale.ts` gained `fulfillSelectedUpgrades()`: a RAM/SSD upgrade creates a real `activities` task (assigned to an owner for now — assigning to specific fulfillment staff is a flagged follow-up, not yet built) so the physical upgrade actually gets done before shipping; a warranty upgrade writes `asset_ledger.warranty_duration_months`/`warranty_start_date` directly (first real writer of those columns via this path too).
- Verified via a 10-check disposable script (owner-only gate, field_name validation, duplicate-rule rejection, public view active-filtering, cart uniqueness constraint behavior in both directions) + zero-residue re-query. `get_advisors` shows exactly one new expected `security_definer_view` entry (`public_upgrade_options`). `npx tsc --noEmit` clean for both apps; full `npm run build` (both apps) passed clean.

**Phase 3 — COMPLETE.** Promotions/Freebies:
- New `promotions` (one generic table — `promo_type` ∈ percent_off/flat_off/free_gift/coupon_code, `scope_type` ∈ product/brand/category/sitewide, `is_stackable`, `min_order_value`, a CHECK tying `promo_type` to its required column, a partial unique index on `code` so two coupons can't share one) + append-only `promotion_redemptions` + `public_promotions` view (active + within-date-window only, never exposes `created_by`).
- Second "Website Admin" tab, **Promotions** — owner-only CRUD (`/api/website-admin/promotions[/id]`).
- `POST /api/checkout/start` now resolves applicable promotions (`apps/web/lib/promotions.ts`) server-side against the live table — never trusts the client for anything beyond which coupon code was typed. Combinability: at most one non-stackable promotion applies (best discount wins), any number of stackable ones combine. The discount is distributed proportionally across order lines and baked directly into `unit_price` (never left only in the new `orders.discount_amount`/`applied_promotion_ids` audit columns), matching the same GST-correctness rule from Phase 2. A free-gift promotion adds a real `$0` `order_items` row (`is_promotional_gift`) that flows through the identical reservation/stock-decrement path as any paid line; if the gift SKU goes out of stock in the moment between the eligibility check and reservation, only that line is dropped — a real paid item still fails the whole checkout, a lost freebie doesn't.
- Verified via an 11-check disposable script (owner-only gate, CHECK-constraint validation, date-window filtering on the public view, coupon-code uniqueness, activate/deactivate) + zero-residue re-query. `get_advisors` shows exactly one new expected `security_definer_view` entry (`public_promotions`) — also surfaced, and confirmed unrelated/pre-existing: a `prevent_self_tier_change()` customer-tier-guard function that simply hadn't been scrutinized in earlier advisor scans. `npx tsc --noEmit` clean for both apps (including through two concurrent, unrelated changes landing mid-session — a `manager` role/per-page-edit-permissions addition to `lib/auth/session.ts`, and a new Field Redaction settings tab); full `npm run build` (both apps) passed clean.

**Phase 4 — COMPLETE. This closes the full second website architecture pass (Phases 0-4).** Cross-sell config:
- New `sku_cross_sell_rules` (`source_category` → `suggested_category`, `sort_order`) + `public_cross_sell_rules` view. Seeded to exactly match the previous hardcoded behavior (every real category → `ACC`) so nothing regressed on rollout — the owner can now add more specific rules (e.g. Laptops → Adapters) beyond that default.
- Third "Website Admin" tab, **Cross-sell** — owner-only CRUD (`/api/website-admin/cross-sell-rules[/id]`).
- `getPublishedProducts()`'s `category` param now also accepts an array (additive — every existing single-category caller unaffected); the product page's "Complete your setup" section reads the owner's configured suggested categories instead of a hardcoded `category='ACC'` pull.
- Verified via a 9-check disposable script — including a real end-to-end check: a live LAP SKU's actual rendered product page HTML confirmed to show the correct real ACC product under "Complete your setup" — + zero-residue re-query. `get_advisors` shows exactly one new expected `security_definer_view` entry (`public_cross_sell_rules`). `npx tsc --noEmit` clean for both apps; full `npm run build` (both apps) passed clean.

**Also flagged, unrelated to this feature, not yet acted on**: `public.repair_job_counter` has RLS disabled (remediation SQL ready, pending the owner's policy decision); `supabase/migrations/` is empty locally despite 70+ remote-applied migrations; a `prevent_self_tier_change()` customer-tier-guard function (pre-existing, unrelated to any of this pass's work) surfaced during Phase 3's advisor check.

**Not yet built, flagged as follow-ups rather than silently dropped**: assigning RAM/SSD upgrade fulfillment tasks to specific staff (currently always assigned to an owner); the sticky mobile buy bar doesn't carry the customer's upgrade selection (only the main content's Add to Cart does); a live end-to-end Razorpay checkout run with a real promotion/upgrade applied (verified at the schema/API/logic level this session, not via a full live payment).

## Product Detail Page overhaul — COMPLETE (2026-07-29)

Sibling-configuration chips, a per-unit QC/serial card (`public_product_units` view, ambiguity-guarded to exactly-one-sellable-unit), related products + accessories rail, a buyback guarantee (`/buyback`, flat-window model, placeholder percent/window pending real numbers), a sticky mobile buy bar, share buttons, and a reused Google rating badge — full detail in `docs/decisions.md` (2026-07-29 entry). Verified via a 13-check disposable script + independent zero-residue re-query; `get_advisors` clean (one expected new view entry).

## Accessories: visibility, purchase history, and reconciliation clarity — COMPLETE

The accessories purchasing/selling model (`stock_movements` ledger, no per-unit
`asset_ledger` row, "employee receives now, owner attaches PO/vendor/cost later" via
`/api/purchase-orders/from-accessory-stock`) was already correct and holds all
pre-existing data untouched — the gap was **visibility**, not the workflow:

- **New**: `GET /api/sku-master/[id]/history` + `app/dashboard/accessories/[id]/page.tsx`
  — per-accessory reconciliation summary (received/sold/adjusted/in-stock, all derived
  live from `stock_movements`, never a stored counter), full purchase history
  (PO/vendor/cost per purchase, owner-only), and the raw movement ledger. Answers "what
  did I pay whom, when" — previously only a single overwritten `sku_master.base_cost`.
- **New**: `GET /api/stock/accessories` + an **"Accessories" tab on the main Stock page**
  (`components/StockView.tsx`) — accessories were entirely invisible there before (that
  page is `asset_ledger`-only). Cost + last vendor owner-only, matching
  `lib/auth/redact.ts` convention elsewhere.
- **New**: `lib/purchase-utils.ts`'s `getLastVendorsBySku()` + a small
  `GET /api/sku-master/last-vendors` endpoint — the Accessories management page
  (`app/dashboard/accessories/page.tsx`) now shows a **Last Vendor** column and links
  each row to its detail/history page. The "Needs PO" backlog control is relabeled
  ("N received, awaiting PO", with a tooltip) since "In stock 9 / awaiting PO 10" reads
  as contradictory even though it's correct (backlog counts purchases, independent of
  sales — confirmed via full trace this was never actually buggy).
- **Hardened**: `/api/sales-entry`'s bundled-accessory path (accessories attached to a
  laptop/desktop sale) now gets the same stock-availability precheck the standalone
  accessory sale already had — previously it could silently drive an accessory's
  quantity negative.
- No schema changes; every new endpoint is read-only except the sales-entry guard,
  which only rejects previously-unchecked invalid input.

## App-wide responsive UI/UX & design-system pass — Stages 1-6 COMPLETE

Full app-wide audit (3 parallel research passes: global foundations, the 10
main data-dense table pages, Activity Hub/Settings/Dashboard/Notifications)
found: only ~50% shadcn-primitive adoption (rest hand-rolled), no shared
`Checkbox`, zero pagination anywhere, inconsistent currency alignment, 3 pages
missing `overflow-x-auto`, 3 different modal implementations, 3 near-duplicate
searchable-combobox components, and status/priority rendered 3 different ways
app-wide. Two scope decisions confirmed with the owner before building: real
server-side pagination (not client-side-only), and card-per-row mobile layouts
specifically for Live Stock + Repair Jobs (the two pages most likely checked
from a phone), horizontal-scroll+hidden-columns everywhere else.

**Stage 1 (global layout/typography)**: `app/dashboard/layout.tsx` gained a
`max-w-screen-2xl mx-auto` container and `pt-14 md:pt-0` (fixes real content
hidden under the sidebar's mobile top bar, previously uncompensated). Settings
page's category-sidebar+content layout gained `flex-col md:flex-row` (was
unconditionally side-by-side, unusable on mobile).

**Stage 2 (shared components)**: `components/ui/checkbox.tsx` (new Radix
primitive — no `Checkbox` existed before); `components/Pagination.tsx`,
`components/EmptyTableRow.tsx`, `components/ErrorBanner.tsx`; `components/StatusBadge.tsx`
+ `lib/status-styles.ts` (one `Tone`→color map system replacing 3 ad-hoc status-color
patterns); `components/AsyncCombobox.tsx` (shared scaffold behind
`SearchableCustomerSelect`/`SearchableItemSelect`, zero call-site changes to
either's public API — `SearchableSelect.tsx` stayed separate, genuinely
different sync-list+free-text-fallback behavior).

**Stage 3 (checkboxes)**: every raw `<input type="checkbox">` app-wide (31+
sites across ~20 files — bulk-select in Stock/Sales, filter toggles, form
checkboxes in `AddCustomerDialog`/`AddPurchaseDialog`/`EditPurchaseDialog`/
`BusinessProfileManager`/`SkuFormModal`/`EditCustomerDialog`/`UserManager`/
`ActivityList`, etc.) migrated to the shared `Checkbox`. Fixed a real
asymmetry: Sales Ledger had row checkboxes but no header "select all" (Stock
did) — added, with proper indeterminate state on both.

**Stage 4 (navigation/notifications)**: `NotificationBell` dropdown width is
now `w-80 max-w-[calc(100vw-2rem)]` (was a fixed 320px, real off-screen risk on
narrow phones); notification body text gained `line-clamp-3` (was unbounded,
could expand a row's height unpredictably for a long comment). Two arbitrary
sub-xs font sizes (`text-[10px]`/`text-[11px]`) bumped to the `text-xs` floor.

**Stage 5 (forms/dialogs)**: extracted Activity Hub's local `SimpleModal` into
a shared `components/SimpleModal.tsx`; migrated `FixSkuDialog` off its
hand-rolled `fixed inset-0` overlay (was missing both the `mx-4` edge gutter
and the `max-h`/scroll cap — real overflow risk on short mobile viewports) onto
it. Unified `UserManager`/`BusinessProfileManager` form-label styling to the
one documented convention (`text-xs font-medium text-gray-600`, was
`text-xs text-gray-500` in those two, `text-sm font-medium` elsewhere).

**Stage 6 (tables, indexing, pagination, mobile)** — the largest stage, across
all 10 audited table pages:
- **Pagination**: added `lib/pagination.ts`'s opt-in `parsePagination()` to 6
  API routes (`/api/stock`, `/api/sales`, `/api/repair-jobs`, `/api/sku-master`,
  `/api/purchase-orders`, `/api/sales-documents`) — a `page` param switches the
  response to `{ data, total }` via `.range()` + `{ count: 'exact' }`; omitting
  it keeps the old unbounded array, so every existing non-list-page caller
  (`SearchableItemSelect`'s `/api/stock` search, RMA's picker, etc.) is
  unaffected. Wired into Stock/Live Stock (`components/StockView.tsx`, one
  shared component for both routes), Repair Jobs, SKU Master, Accessories
  (shares `/api/sku-master`), Purchase Orders list, Quotations. The 3
  client-direct-Supabase pages (Customers, Vendors, Invoices) got the same
  treatment via `.range()` on their own queries — **Vendors was the worst case
  found in the audit** (search/sort/filter all client-side over one unfiltered
  full-table fetch on mount) and is now fully server-side.
  **Sales Ledger deliberately stays unpaginated** — its StatCardsRow computes
  aggregate counts (payment-pending/partial/awaiting-invoice) from the full
  fetched list; paginating the table without first moving those counts to a
  server-side aggregate query would have silently made them wrong, so this was
  scoped out rather than rushed. It still got its `#` column and alignment
  fixes.
  **Known interaction, not a bug**: pages with client-side column-header sort
  (Purchase Orders, SKU Master, Sales Ledger) now only sort within the current
  page post-pagination — a real, minor, documented scope reduction, not
  something this pass fixed (would need sort to become a server param too).
- **Alignment/indexing**: currency/numeric columns are now consistently
  `text-right tabular-nums` everywhere (previously only the PO wizard did this
  correctly); every table has an `overflow-x-auto` wrapper (3 pages — Purchase
  Orders list, SKU Master, Accessories — were missing it entirely, a real
  mobile page-level-overflow risk, not just a table one); every list-page table
  has a `#` row-index column (`(page-1)*pageSize + rowIndex + 1`, never
  conflated with `asset_number`/`invoice_number`/PO/job numbers, which stay
  their own column).
- **Status rendering**: Stock, Repair Jobs, Purchase Orders, Quotations,
  Invoices all switched to `StatusBadge` + a per-domain tone map instead of
  hand-rolled spans or plain unstyled text (Quotations' and Invoices' own local
  `STATUS_COLORS`/`statusColors` maps retired in favor of the shared one).
- **Empty/error states**: Purchase Orders list and SKU Master (previously
  silently rendered nothing when empty) now show a proper empty row; SKU
  Master's full-page error replacement became an inline `ErrorBanner` so the
  header/filters/Add button stay usable during a transient fetch failure.
- **Mobile card views**: `components/StockView.tsx` and
  `app/dashboard/repair-jobs/page.tsx` gained a real `md:hidden` card-per-row
  layout alongside the existing `hidden md:block` table. Repair Jobs' `JobRow`
  took a `variant: 'row' | 'card'` prop so the owner's inline payment-editing
  state/handlers are shared, not duplicated, between the two render paths.

**Verification**: `npx tsc --noEmit -p .` and `npm run build` both run clean
after every stage (7 checkpoints total across this pass); dev server stopped
for each build and cleanly restarted after. No business-logic, schema, or
workflow changes anywhere in this pass — pagination is the only
backend-touching item, and it's query-params + `.range()` only, no migration.

**Not done — deliberately scoped out, tracked here rather than silently
dropped:**
1. **Stage 7, the full-app raw-input/button sweep**: the audit found roughly
   150+ remaining hand-rolled `<input>`/`<button>`/`<select>` elements (ad-hoc
   Tailwind classes) across forms this pass didn't touch — `AddPurchaseDialog`/
   `EditPurchaseDialog` (the two biggest concentrations), `InvoiceForm`,
   Repair/Sell/Service entry forms, most filter-row inputs across the 10 table
   pages, etc. Migrating every one onto `components/ui/{Input,Button,Select}`
   is real, valuable, mechanical work, but at this volume (~150+ individual
   elements across 20+ files) it needs its own careful pass rather than being
   rushed at the end of this one. Not started.
2. **Redundant page-container padding**: ~24 pages/components (`components/StockView.tsx`,
   `components/ActivityList.tsx`, `app/dashboard/{accessories,entry/*,invoices/*,
   purchase-orders/*,purchase-invoices/*,quotations,repair-jobs,rma,sales,
   settings,sku-master,stock/[id]}/page.tsx`) already set their own `p-4`/`p-6`
   root-container padding, which now doubles up with `app/dashboard/layout.tsx`'s
   new centralized `p-4 md:p-6`. Not a visible bug (just somewhat more outer
   whitespace on those pages than pages without their own padding), but not
   the single source of truth the design system calls for. Flagged during
   Stage 1, deliberately deferred rather than rushing a 24-file sweep with less
   care than it deserves — natural to fold into the Stage 7 pass above, since
   both touch the same files.
3. Manual/visual verification at the 5 target viewport sizes (mobile portrait/
   landscape, tablet, laptop, desktop) was reasoned through against the actual
   CSS/breakpoints applied, not captured via live browser screenshots — there's
   no browser automation tool available in this environment. If anything looks
   off in practice, it's a fast, targeted fix against a now-consistent system
   rather than a from-scratch audit.

---

Prior update, 2026-07-24 — Activity Hub → internal task/collaboration system,
**Phases 1, 2 & 3 COMPLETE**. The full plan from the original architectural
review is now built: assignment/shared visibility, comments/@mentions, in-app
+ email notifications, and due-soon/overdue reminders (pg_cron) + attachments
+ reactions/pinning. See the ADRs in `docs/decisions.md` (2026-07-24, "Activity
Hub redesign" / "Phase 1 built" / "Phase 2 built" / "Phase 3 built") and the
full plan at `~/.claude/plans/stateless-shimmying-pearl.md`.

## Activity Hub collaboration redesign — Phase 3 COMPLETE

Owner's scope decision: build everything remaining in one pass (due-soon/
overdue automation + attachments + reactions/pinning), with `pg_cron`
(Supabase-native, decided over hosting-platform cron since it runs regardless
of where/how the app is deployed) as the scheduler.

**Schema** (backed up first — `..._phase3_schema_backup.sql` and a second
backup before a same-day bugfix, `..._phase3b_scan_function_race_fix_schema_backup.sql`;
migrations `activity_hub_phase3_reminders_attachments_reactions` +
`fix_scan_activity_due_dates_race_condition`): `activities` gained
`due_soon_notified_at`/`overdue_notified_at` (dedup markers, reset to `NULL`
whenever `due_date` changes or a done/cancelled task is reopened, via the
existing `PUT /api/activities/[id]`, so a changed or reopened task gets a
fresh reminder cycle instead of staying silent forever). `activity_comments`
gained `attachments jsonb` (`[{key,name,size}]`, same shape as the existing
`/api/storage/*` signed-URL pattern already used by `FileUpload.tsx`/
`RecordZohoInvoiceDialog.tsx` — reused as-is, no new storage mechanism) and
`pinned`/`pinned_by`/`pinned_at`. New `activity_comment_reactions`
(`comment_id`, `user_id`, `emoji`, `UNIQUE(comment_id,user_id,emoji)` — toggle
on/off). `pg_cron` extension enabled; new `scan_activity_due_dates()`
(SECURITY DEFINER plpgsql) scheduled `30 21 * * *` (once daily) (`cron.schedule`),
inserting `due_soon` (due within 24h) / `overdue` notifications for a task's
creator + all assignees, in-app only.

**A real concurrency bug found and fixed during verification, not just a test
flake:** the function's original shape (SELECT candidates → loop-insert →
UPDATE the dedup marker at the end) had a check-then-act race — two
overlapping executions (a manual test call happened to overlap the real
scheduled tick) could both pass the "marker IS NULL" check before either
committed, producing duplicate notifications. Fixed by making the dedup
marker itself the atomic claim: `UPDATE activities ... WHERE ... marker IS
NULL RETURNING ...` inside the `FOR act IN` loop — the row lock a concurrent
second execution's UPDATE takes naturally excludes any row the first run
already claimed. Confirmed via `cron.job_run_details` that the real scheduled
job was in fact independently executing during the debugging session,
confirming this wasn't a hypothetical risk.

**Deliberate, documented scope cut:** cron-driven `due_soon`/`overdue`
notifications are **in-app only, no email**. Emailing them would need `pg_net`
(available as an extension, not enabled) calling out to the app's public URL
— not reachable/verifiable from this dev environment (`localhost:3000` isn't
internet-routable), and Resend isn't even configured yet. Every other
notification type still emails normally since those are triggered from the
Next.js app itself (`lib/notifications.ts`), not from SQL.

**API:** `POST /api/activities/[id]/comments/[commentId]/reactions` (toggle:
insert if absent, delete if present) — visibility-gated the same way as
comments, `emoji` validated against a fixed server-side palette
(`lib/activities.ts`'s `ALLOWED_REACTIONS`). Comment `PATCH` extended to
handle `pinned` as an independent, separately-permissioned operation from
editing the body text — pinning is a **task-level curation action** (owner or
the task's creator), not something any comment author can do to their own
comment. `GET /api/activities/[id]/comments` now returns pinned-first
ordering, per-comment reaction aggregates (`{emoji, count, reactedByMe}`), and
`attachments`. `POST` accepts an `attachments` array, filtering out any
malformed entry (missing `key`) rather than rejecting the whole comment.

**UI:** `components/ActivityCommentThread.tsx` gained a paperclip button
(uploads via the existing signed-URL flow, attaches on comment submit),
inline attachment links (opens a fresh signed download URL), a pin/unpin
button (visible only to the task's creator/owner), and an emoji reaction row
per comment (existing reactions as toggleable pills + a small palette picker
for a new one). `NotificationBell.tsx` composes `due_soon`/`overdue` messages
alongside the existing 5 types.

**Verified live** (disposable script, 24 checks, all passing, 1 owner + 3
employees, real HTTP + a direct `admin.rpc('scan_activity_due_dates')` call to
exercise the cron function without waiting 15 minutes): malformed attachment
entries correctly dropped, well-formed ones stored; invalid reaction emoji
rejected (400); an unrelated employee blocked from reacting (403); reaction
toggle-on/toggle-off both correct with accurate count/`reactedByMe`; a
non-creator assignee blocked from pinning (403) while the creator and owner
both can; pinned comment correctly sorts first despite being older;
due-soon/overdue notifications correctly fire for both creator and assignee;
re-running the scan does **not** duplicate `due_soon`/`overdue` rows (the race
fix holds); changing `due_date` correctly resets the marker and produces a
fresh reminder; reopening a done+overdue task correctly resets its overdue
marker. Cleaned up and re-queried, zero leftover rows (including reactions).
`npx tsc --noEmit` + `npm run build` clean (dev server stopped for the build,
`/api/activities/[id]/comments/[commentId]/reactions` confirmed present in
the route list, dev server cleanly restarted after). `get_advisors` confirmed
the new `scan_activity_due_dates` SECURITY DEFINER RPC exposure matches the
exact same already-accepted risk class as the app's other RPCs
(`generate_po_number`, `is_owner`, etc.) — nothing new.

**This closes the Activity Hub redesign** described in
`~/.claude/plans/stateless-shimmying-pearl.md`. No further phases remain from
that plan. Any future extension (channels/DMs, real-time presence, threaded
replies, client/external sharing) would be a new request, not a continuation.

## Activity Hub collaboration redesign — Phase 2 COMPLETE

Added comments, `@mentions`, and notifications on top of Phase 1's assignment
core.

**Schema** (backed up first, `backups/20260724_activity_hub_phase2_schema_backup.sql`;
migration `activity_hub_phase2_comments_and_notifications`): new
`activity_comments` (`activity_id`, `author_id`, `body`, `mentioned_user_ids
uuid[]`, `is_deleted`, `edited`) and a **generic**, not activity-specific,
`notifications` table (`recipient_id`, `type`, `actor_id`, nullable
`activity_id`/`comment_id`, `title`, `body`, `link`, `read_at`) — any future
module can enqueue a row via `link` + its own nullable refs, no new
notification mechanism needed. Both tables use the same permissive-RLS/
API-layer-is-the-boundary pattern as every other table added this session
(`get_advisors` confirmed only the expected `rls_policy_always_true` WARN
class, nothing new).

**API:**
- `GET/POST /api/activities/[id]/comments`, `PATCH/DELETE
  /api/activities/[id]/comments/[commentId]` — comment CRUD, gated by the same
  `canSeeActivity()` visibility check as the parent task. Edit/delete is
  author-or-owner only. **Mentions are restricted to people who can already
  see the task** (its assignees, its creator, or any owner) — rejected with
  400 otherwise. This closes a real gap: without it, `@mentioning` an
  unrelated employee would notify them with a link they'd get a 403 opening.
- `lib/notifications.ts` (`notify`/`notifyMany`) — the single fan-out point:
  inserts the in-app row, then best-effort emails the recipient via the new
  `sendEmail()` (`lib/email.ts`, no-attachment variant of the existing Resend
  wrapper). Email failures/missing config are swallowed by design — the in-app
  row is the reliable record regardless. Never notifies the actor about their
  own action.
- Wired as a producer into the existing activity routes: `POST
  /api/activities` (new assignees → `task_assigned`), `PUT
  /api/activities/[id]` (status change → `status_changed` to current
  assignees + creator; newly-added assignees on an existing task →
  `task_reassigned`, distinct from `task_assigned` on creation), and the new
  comment route (`comment_added` to assignees+creator, upgraded to `mention`
  for anyone actually `@mentioned` — a recipient gets exactly one notification
  even if both apply).
- `GET /api/notifications` (mine, newest first, `?unread=true`/`?limit=`),
  `GET /api/notifications/unread-count`, `PATCH /api/notifications/[id]`
  (mark read, recipient-only), `POST /api/notifications/mark-all-read`.
- `lib/activities.ts` gained `areValidAssignees()` — assignees must now be
  active users who actually have Activity Hub page access (previously only
  checked `is_active`), closing a gap where a task could be "assigned" to
  someone who could never open it to see it.

**UI:** `components/NotificationBell.tsx` (new) — mounted in the sidebar
header (both desktop and mobile, since they share one memoized
`SidebarContent`), polls unread count every 30s, dropdown panel with
mark-read-on-click and mark-all-read, composes a plain-language sentence per
notification type client-side from `type` + `actor_name` + `title`/`body`.
`components/ActivityCommentThread.tsx` (new) — mounted in the task Detail
view: comment list, an `@`-triggered mention autocomplete restricted to the
task's own assignees + creator (matches the server-side allowed-mention
pool), inline delete (author/owner). `ActivityList.tsx`'s `DetailModal` now
also reads a `?open=<id>` query param on mount (what a notification's `link`
points at) and opens that task's detail directly — works even if the task is
filtered out of the current list view, since the detail fetch is independent.

**Not done in Phase 2 (Phase 3, per the approved plan):** due-soon/overdue
scheduler-driven notifications (needs a cron mechanism, still `PENDING USER
DECISION` per the original ADR), attachments, reactions/pins, threaded
replies.

**Verified live** (disposable script, 34 checks, all passing, 1 owner + 4
employees, real HTTP against the running dev server): task-assigned
notification fires on creation; an unrelated employee is blocked from both
reading and posting comments (403); mentioning someone outside the visible
pool is rejected (400); mentioning the creator produces exactly one
notification (`mention`, not also `comment_added`); mentioning the owner
(who's neither assignee nor creator) is allowed and notifies them; comment
thread returns correct author/mentioned names; unread-count and list both
correct; a user cannot mark another user's notification read (403); recipient
mark-read and owner mark-all-read both work; status change notifies the
assignee but never self-notifies the actor; reassignment correctly fires
`task_reassigned` to the new assignee; comment edit is author-only, delete is
author-or-owner; **Resend confirmed unconfigured in this dev environment and
every email-triggering action still completed successfully** (no-op path
verified, not just assumed). Cleaned up and re-queried, zero leftover rows.
`npx tsc --noEmit` + `npm run build` clean throughout (dev server stopped for
the build; `/api/activities/[id]/comments`, `/api/activities/[id]/comments/
[commentId]`, `/api/notifications`, `/api/notifications/[id]`,
`/api/notifications/unread-count`, `/api/notifications/mark-all-read` all
confirmed present in the route list; dev server cleanly restarted after).

## Activity Hub collaboration redesign — Phase 1 COMPLETE

Replaced the old private single-user to-do list (RLS-enforced, `user_id`-
scoped on every route — the only feature in the app whose real boundary was
RLS rather than API-layer checks) with a shared, assignable task model
matching the rest of the app's enforcement style.

**Schema** (backed up first, `backups/20260724_activity_hub_phase1_schema_backup.sql`;
migration `activity_hub_phase1_assignment_and_visibility`): extended `activities`
with `created_by` (backfilled from `user_id`), `priority` (`low`/`normal`/`high`/`urgent`),
`related_type`/`related_id` (optional loose link to customer/sale/purchase_order/
asset/repair_job/invoice/vendor — both-or-neither enforced by a CHECK), `completed_at`/
`completed_by`, `reviewed_at`/`reviewed_by` (owner acknowledgement), `is_deleted`
(soft-delete), and expanded `status` to add `'cancelled'`. New `activity_assignees`
(multi-assignee, `UNIQUE(activity_id, user_id)`). Both tables' RLS moved from
restrictive per-user policies to the same "permissive policy, API layer is the
real boundary" idiom already used by `purchase_orders`/`asset_ledger`/
`field_corrections` (confirmed via `get_advisors`: only the expected, already-
accepted `rls_policy_always_true` WARNs, nothing new).

**Confirmed decisions this session** (via clarifying questions, recorded in the
ADR): any user with activities access can assign a task to any other active
user (not self-assign-only); delete is soft (`is_deleted=true`, row + its
comments/history survive).

**API** (`lib/activities.ts` — single source for priorities/statuses/related-types
+ shared visibility-filter/profile-lookup helpers):
- `GET/POST /api/activities` — owner sees every non-deleted task; employees see
  only what they created or are assigned to (`created_by.eq.me OR id.in.(my
  assignments)`, computed server-side, not trusted from the client). Enriches
  each row with `assignee_ids`/`assignee_names`/`created_by_name`.
- `GET/PUT/DELETE /api/activities/[id]` — GET returns full detail + assignees +
  a `field_corrections`-sourced change history. PUT diffs assignee changes
  (insert/delete `activity_assignees` rows, logs a summary correction) and
  tracked-field changes (title/description/status/priority/due_date/related_*)
  via `logFieldCorrections()` (`lib/field-corrections.ts`, reused as-is — no
  new audit table). Status→`done` sets `completed_at/by`; leaving `done` clears
  them. `mark_reviewed: true` is owner-only (403 for employees) and sets
  `reviewed_at/by`. DELETE (soft) is creator-or-owner only — an assignee who
  isn't the creator gets 403.
- `GET /api/activities/assignable-users` (new) — minimal active-user list
  (`id, full_name, role`) for the assignee picker; deliberately narrower than
  the owner-only `GET /api/users` (no email/allowed_pages exposure needed here).
- `GET /api/tags`, `app/actions/reminders.ts` — repointed off the old
  `user_id`-only filter to the same "created by me or assigned to me"
  visibility rule (`buildOwnVisibilityFilter()`).

**UI** (`components/ActivityList.tsx` rewritten, `components/ActivityCalendar.tsx`
patched): all activity fetches now go through `apiFetch` (Bearer token,
`lib/api-client.ts`) instead of a bare `fetch()`, since the API moved off
cookie/RLS auth — this was a required change, not optional, or every existing
call would have started 401ing. Add/Edit forms gained Priority, a multi-select
assignee picker (checkbox list from `assignable-users`, self excluded), and an
optional "Link to a record" type+ID pair. The table gained Priority, Assigned
To, and (owner-only) Created By columns, plus an overdue highlight. Detail view
now fetches the full single-activity payload and shows assignees, the related
record (as a clickable deep link where a known detail route exists — asset/
purchase_order/invoice; plain text otherwise), completion/review state, an
owner-only "Mark Reviewed" action, and the change-history timeline. Delete is
only offered to the creator or the owner (matches the API's own check — this
is UX convenience, the server still enforces it).

**Not done in Phase 1 (explicit, per the approved plan):** comments/@mentions,
notifications (in-app or email), due-soon/overdue automation, attachments,
reactions/pins — all Phase 2/3. The related-record picker is a plain type
dropdown + a pasted ID, not a per-type search widget (customer search, asset
search, etc.) — a usability follow-up, not a correctness gap, flagged rather
than built to keep this pass scoped to the approved core.

**Verified live** (disposable script, 32 checks, all passing, real Supabase
auth users — 1 owner + 3 employees — real HTTP against the running dev
server, cleaned up and re-queried): pre-existing 15 rows survived the
migration correctly backfilled and un-deleted; a personal (unassigned) task is
invisible to other employees but visible to the owner; an assigned task is
visible to its assignee and invisible to an unrelated employee; status changes
and reassignment both correctly write `field_corrections` rows; marking
`done`/undone correctly sets/clears `completed_at/by`; `mark_reviewed` is
owner-only; soft-delete is creator/owner-only and the row survives with
`is_deleted=true`; invalid/inactive assignee ids and a `related_type` without
`related_id` are both rejected with 400; an employee with no `activities` page
access is blocked with 403. `npx tsc --noEmit` clean throughout. Production
build passed clean (dev server stopped for the build, `/api/activities`,
`/api/activities/[id]`, and `/api/activities/assignable-users` all confirmed
present in the route list; dev server cleanly restarted after).

**Next (Phase 2, not started):** `activity_comments` (+ `@mention` parsing) and
a generic `notifications` table; in-app notification center (unread count,
mark-read) + email via the existing Resend wrapper (`lib/email.ts` — no-ops
safely until `RESEND_API_KEY`/`RESEND_FROM_EMAIL` are configured, same posture
as invoice email today).

---

Prior update, 2026-07-24 — Data-integrity hardening pass (10-item priority list
from the architectural review that previously lived in
`~/.claude/plans/stateless-shimmying-pearl.md`, now recorded in the ADRs in
`docs/decisions.md`). See `docs/decisions.md` (2026-07-23, "Data-integrity
hardening pass") for the full per-item rationale. Summary below, then the
earlier Sales/Invoice/Quotation redesign history.

## Data-integrity hardening pass — COMPLETE (except deferred items)

Nine of ten priority items built and verified end-to-end (disposable script, 34
checks all passing, cleanup re-queried, Digitalbluez legal invoice counter
confirmed untouched at 680); `npx tsc --noEmit` + `npm run build` clean. The tenth
(repair/replacement GST invoicing) was deliberately left unbuilt pending an owner
decision — it's new feature work, not a data-integrity gap.

- **Duplicate-serial prevention** (`lib/duplicate-serial.ts`): warn-then-confirm on
  Stock Intake / PO Receive / Stock edit; hard block for employees on a `sold`
  duplicate. DB-level partial unique index **deferred** — 7 real legacy duplicate
  serials already exist and need the owner's manual reconciliation (a dedup sweep)
  before a live constraint can be added safely. **Owner action item.**
- **Post-invoice correction guards** on `reassign-sku` and sale-price edit
  (`already_invoiced` → confirm to override).
- **PO wizard accessory landmine** closed (UI category filter + server-side reject
  in `submit`). Also fixed a live regression: `lib/invoice-finalize.ts` still
  queried the dropped `accessories` table (would have crashed accessory-sale
  invoicing) — repointed to `sku_master`.
- **`repair_job_parts` rebuilt** on `sku_master`/`stock_movements`; "Parts Used"
  picker added to the Service form (oversell-guarded).
- **Configuration summary** (`lib/sku-config-summary.ts`) now shown on Stock, SKU
  Master, and the Sell unit picker; warranty fields surfaced on the asset detail
  page. Pure function, no schema change.
- **New `ADP` (Adapter/Charger) structured category**; accessory-category lists are
  now `RAM,SSD,CPU,GPU,KBD,MOUSE,ACC,ADP`.
- **Accessory correction UI**: "Correct Quantity" (adjustment movement) + archive/
  reactivate (`sku_master.status`, previously unwritable via the API).
- **"Under Repair" badge** on Stock/Live Stock (derived from open `repair_jobs`).
- **Zoho historical invoice import** (`POST /api/invoices/import`, owner-only, new
  `invoices.source`/`imported_by`/`imported_at`) — real numbers preserved verbatim,
  never touches the live counter. New "Import Historical Invoice" screen.
- **Generalized `field_corrections` audit table** (`lib/field-corrections.ts`) wired
  into serial/sale/SKU-master edits.

Open follow-ups from this pass (all previously flagged, none blocking):
1. Owner to reconcile the 7 pre-existing duplicate serials, then a live partial
   unique index on `asset_ledger.serial_number` can be added.
2. Repair/replacement GST invoicing — build if/when the owner wants it.

---

## Sales/Invoice/Quotation redesign — COMPLETE (earlier, same session)

(see `~/.claude/plans/stateless-shimmying-pearl.md` — note that plan file has since
been overwritten with the architectural-review analysis; the redesign history below
is the record.) **All 5 phases complete** (Foundation, Sales↔Invoice
lifecycle, Quotation/Proforma, Sharing, Cleanup). Each closed with a clean
production build. **Phase 4's email sending needs one thing from the owner
before it can send a real email — see that section below.** Status further
down (Phase 5 first, then 4, 3, 2, 1).

## Phase 5 (Optional cleanup) — COMPLETE

**Scope**: only the specific cleanup items the plan named (dead trigger
functions, unused `sale_items` table, redundant `invoices.invoice_number`
constraint). The plan's "extras" (credit notes for returns, service/repair
GST invoices) were **not** built — those are new features, not cleanup, and
weren't explicitly agreed for this pass.

Re-verified every item immediately before touching anything (a live trigger
listing, a live `sale_items` row count, and a grep across app/lib/components
for any reference) rather than trusting the original Phase-1 analysis was
still accurate several phases later:
- **3 orphaned trigger functions dropped** (`create_assets_on_receive`,
  `decrement_inventory_on_asset_sold`, `update_inventory_on_asset_creation`)
  — confirmed none of the 5 real triggers actually wired in this database
  use them; they referenced tables/columns (`assets`, `sku_inventory`,
  `purchase_line_items`, `sku_variant_id`) that don't exist anywhere in the
  current schema, leftovers from an earlier, since-replaced design.
- **`sale_items` table dropped** — confirmed 0 rows and zero code references
  anywhere. Bonus: this was flagged as an ERROR-level "RLS disabled" finding
  by Supabase's advisors; dropping it is a genuine security-posture
  improvement; confirmed via `get_advisors` after the migration that this
  specific ERROR is gone.
- **Redundant duplicate unique constraint dropped** —
  `invoices_invoice_number_unique` removed (was byte-for-byte the same
  constraint as `invoices_invoice_number_key`, which stays and remains the
  one enforcing invoice-number uniqueness).

Backed up first (`backups/20260723_phase5_dead_code_cleanup_schema_backup.sql`).
Verified via direct SQL after the migration (all three functions gone,
`sale_items` gone, only the one real constraint remains) and
`get_advisors` (no new issues; the `sale_items` ERROR is gone; all other
findings pre-existing and untouched). `npx tsc --noEmit` clean (expected —
nothing in application code ever referenced any of this). Production build
passed clean (dev server stopped for the build, cleanly restarted after).

**This closes the full Sales/Invoice/Quotation redesign** described in
`~/.claude/plans/stateless-shimmying-pearl.md`. Remaining open items across
the whole effort, all previously flagged, none blocking:
1. Resend setup for real email delivery (see Phase 4 below).
2. Entity picker on the manual `InvoiceForm.tsx` (still hardcoded to
   Digitalbluez — low priority, the main sell→finalize flow is unaffected).
3. Logo/signature/stamp images are stored but not yet embedded into the
   rendered PDFs (visual polish, not a correctness gap).
4. WhatsApp sharing (explicitly deferred — needs Meta Business verification).
5. The plan's Phase 5 "extras" (credit notes, service/repair GST invoices) —
   never started, would be new feature work if wanted later.

## Phase 4 (Sharing: email + WhatsApp) — CODE COMPLETE, awaiting Resend setup

**Scope decision (owner, this session):** build email against Resend now;
**skip WhatsApp entirely** (Meta Business verification is a 2-4 week
external process needing the owner's business documents — out of scope for
this pass, revisit later as a separate request if wanted).

**⚠️ ACTION NEEDED FROM OWNER before real emails can send:**
1. Sign up at resend.com (free tier is fine to start).
2. Verify a sending domain there (Resend gives you a few DNS records to add).
3. Add two lines to `.env.local` (and to whatever env the app runs in
   eventually): `RESEND_API_KEY=<your key>` and
   `RESEND_FROM_EMAIL=<an address on the verified domain>`.
Until then, the "Email" buttons will show a clear
"Email is not configured yet" error — by design, not a bug (verified below).

**What was built:**
- **Refactor**: extracted the invoice PDF renderer out of
  `app/api/invoices/[id]/pdf/route.ts` into `lib/documents/renderInvoicePdf.ts`,
  and the quotation/proforma renderer out of
  `app/api/sales-documents/[id]/pdf/route.ts` into
  `lib/documents/renderSalesDocumentPdf.ts` — both the direct-download routes
  and the new email routes call the same function now, so there is exactly
  one place that draws each PDF (no duplicated jsPDF code, no drift risk).
- **`lib/email.ts`**: `sendEmailWithAttachment()` — a thin wrapper around
  Resend's plain REST API (`POST https://api.resend.com/emails`), no SDK
  dependency added. Returns a clear `{ success: false, error: 'not
  configured yet...' }` rather than throwing/crashing when
  `RESEND_API_KEY`/`RESEND_FROM_EMAIL` are missing.
- **Schema** (backed up first,
  `backups/20260723_document_sends_schema_backup.sql`): new `document_sends`
  table (document_type, document_id, channel `'email'|'whatsapp'`, sent_to,
  status `'sent'|'failed'`, provider_message_id, error_message, sent_by) --
  an append-only audit log of every send attempt, same idiom as
  `stock_movements`/`asset_qc_checks`. `channel` already supports
  `'whatsapp'` for when that phase happens later, but nothing writes it yet.
- **API**: `POST /api/invoices/[id]/email` and
  `POST /api/sales-documents/[id]/email` (both owner-only) -- render the PDF
  via the shared renderer, send via Resend, log the attempt (success or
  failure) to `document_sends` either way, return a clear error if sending
  failed.
- **UI**: "Email" button added next to "Download PDF" on the invoice detail
  page, the invoices list, and the quotations detail dialog -- each prompts
  for a recipient address (defaulting to the customer's email on file) and
  shows a clear success/failure message.

**Verified live** (disposable script, cleaned up, zero leftover rows):
employee correctly blocked (owner-only, same as invoice generation);
attempting to send with no Resend key configured returns a clear `502` with
message `"Email is not configured yet..."` (not a crash); the failed attempt
is correctly logged to `document_sends` with `status='failed'` and the
real error message; **the PDF download routes still work correctly after
the renderer-extraction refactor** (this was the main regression risk of
this phase, since both routes now share code that previously existed only
inline). `npx tsc --noEmit` clean. Production build passed clean (dev server
stopped for the build, `/api/invoices/[id]/email` and
`/api/sales-documents/[id]/email` confirmed present in the route list, dev
server cleanly restarted after). **Real email delivery has NOT been tested**
end-to-end -- that requires the owner's Resend account + verified domain,
which don't exist yet; the moment those two env vars are set, no code
changes are needed for it to start working.

**Not done in this phase (explicit scope cuts, confirmed with owner):**
WhatsApp sending entirely (schema is ready for it -- `document_sends.channel`
already accepts `'whatsapp'` -- but no Meta integration, no templates, no UI
button); a "resend"/retry button reading from the `document_sends` log; rate
limiting or a max-sends-per-day guard on the email routes.

## Phase 3 (Quotation / Proforma Invoice) — COMPLETE

Genuinely greenfield -- no existing table/workflow to extend, unlike Phases
1-2. Built the full pre-sale document workflow the plan called for.

**Key design decision**: conversion never creates a sale or invoice directly.
A quotation/PI line references a **SKU** (not a specific physical unit --
refurb units are qty-1/unique, so locking a serial number at quote time could
strand that unit if the quote is never accepted). Converting a line just
hands off to the **existing** `/dashboard/entry/sell` page (customer + price
pre-filled via query params, SKU pre-filled into the unit search) where the
owner picks the actual physical unit, going through the exact same
`POST /api/sales-entry` path every other sale goes through. This means:
zero duplicated sale-creation logic, quotations/PIs feed the same
already-tested Phase 1/2 invoicing pipeline, and "partial conversion" falls
out for free (convert lines one at a time, in any order, leave the rest open).

**What was built:**
- **Schema** (backed up first, `backups/20260723_sales_documents_schema_backup.sql`):
  `sales_documents` (doc_type, document_number, valid_until, entity_key,
  customer snapshot fields, subtotal/total_gst/grand_total, status
  draft→sent→accepted/rejected/expired/void, is_deleted) +
  `sales_document_items` (sku_id/accessory_id, description, HSN, qty, rate,
  GST fields, `converted`/`sale_id` -- set per-line at conversion time).
  `status` is a real stored field here (unlike sales/invoices) because a
  quotation's own accepted/rejected/expired state has no other source of
  truth to derive it from; conversion progress, by contrast, IS fully
  derivable from `sales_document_items.converted` and is never stored on the
  parent document.
  Added `quotation_prefix`/`proforma_prefix` to `business_profiles` (seeded
  `QUO`/`PI` for all three entities) and taught the existing
  `next_document_number` RPC to pick the right prefix column per `doc_type`,
  with the `sales_invoice` branch's behavior left byte-for-byte identical.
- **`lib/sales-documents.ts`**: `mintSalesDocumentNumber()` (same atomic RPC,
  new doc_types) + `computeLineGst()` (fresh per-line GST estimate from
  quantity×rate×gst_rate and state-code classification, since a quotation
  line has no already-completed sale to derive its GST amount from the way
  an invoice line does).
- **API**: `GET/POST /api/sales-documents` (list/create, owner-only),
  `GET/PATCH /api/sales-documents/[id]` (fetch-with-items /
  status-and-metadata-only updates -- line items are immutable after
  creation; if the offer changes, void and recreate, preserving the original
  for audit), `GET /api/sales-documents/[id]/pdf` (new PDF, "QUOTATION" or
  "PROFORMA INVOICE" header, explicit "Not a Tax Invoice" disclaimer, no tax
  columns for a non-GST entity, includes `valid_until` for quotations).
- **`POST /api/sales-entry` extended**: accepts an optional
  `source_document_item_id`; on success, best-effort marks that
  `sales_document_items` row `converted=true` + `sale_id` (never blocks the
  sale itself on this secondary bookkeeping step failing, consistent with how
  bundled-accessory movements already work in this same route).
  `app/dashboard/entry/sell/page.tsx` extended to read `customer_id`,
  `source_document_item_id`, `prefill_rate`, `prefill_gst_rate`, `sku_search`
  query params (pre-fills customer/price/unit-search, shows a banner, passes
  `source_document_item_id` through on submit).
- **UI**: new `/dashboard/quotations` page (owner-only) -- type tabs
  (Quotations / Proforma Invoices), create dialog (entity picker, customer
  picker via the existing `SearchableCustomerSelect`, SKU search reusing
  `/api/sku-master?search=`, custom line support, live subtotal/GST/total),
  list table with conversion progress ("2/3 converted"), detail dialog
  (status transitions, PDF download, per-line "Convert →" opening the Sell
  page in a new tab). Sidebar nav entry added (owner-only).

**Verified live** (disposable script, cleaned up, zero leftover rows;
deliberately used the **real** Digitalbluez entity for this phase's test,
since quotation/proforma numbering uses its own separate counter and cannot
touch the `sales_invoice` counter at all -- confirmed still exactly 680
afterward): employee correctly blocked from creating a quotation; quotation
number format `QUO2026/27-00001` correct; GST math correct (₹25,000 line,
18% → ₹4,500, correctly split CGST+SGST for the intra-state case); PDF
generates correctly; status transition to `accepted` works; converting the
line through the real `sales-entry` route correctly created a real sale AND
marked the `sales_document_items` row `converted=true` with the right
`sale_id`. `npx tsc --noEmit` clean throughout. Production build passed
clean (dev server stopped for the build, all new routes/`/dashboard/quotations`
confirmed present in the route list, dev server cleanly restarted after).

**Not done in this phase (acceptable scope cuts):** editing line items after
a document is created (void-and-recreate is the intended path instead); an
"expired" auto-transition when `valid_until` passes (would need a cron/edge
function -- status stays whatever it was until an owner manually changes it,
or a customer accepts/rejects); allocating multiple physical units
automatically for a quantity>1 SKU line (the owner converts one unit at a
time via the Sell page, which is how quantity>1 refurb-unit lines would
realistically be handled anyway).

## Phase 2 (Sales↔Invoice lifecycle / multi-item invoicing) — COMPLETE

## Phase 2 (Sales↔Invoice lifecycle / multi-item invoicing) — COMPLETE

**Key discovery going in**: the "legacy `/dashboard/sales` manual Add Sale"
the plan expected to need retiring turned out to already be dead —
`app/dashboard/sales/sales-client.tsx` (the flat-column, direct-to-Supabase,
racy-invoice-number writer) was **not imported by `app/dashboard/sales/page.tsx`
at all**; the real live Sales Ledger page is already a proper Gen-2
implementation (API-based, per-row single-sale "Generate Invoice" via the
existing finalize route). Deleted the dead file — no retirement work needed.

**What was built:**
- `lib/invoice-finalize.ts` (new): extracted `resolveEntityKey()`,
  `classifyGst()`, `resolveSaleItemDescriptor()` (validates the linked
  unit/accessory exists, throws before any invoice/number is created if not),
  and `buildInvoiceItemRow()` out of the single-sale finalize route so both it
  and the new batch route share identical, single-sourced GST/line-item logic
  (no drift risk between the two).
- `app/api/sales/[id]/finalize/route.ts`: refactored to use the shared lib
  (behavior unchanged, now ~60 lines shorter); also fixed a **latent bug**
  (see below) where the final `sales` update's error was never checked.
- **New `POST /api/sales/finalize-batch`**: owner-only, takes `sale_ids: string[]`
  (≥2 required), validates all exist/none already finalized/all same
  customer/all same entity (`payment_account`), resolves every sale's line
  item and validates its linked unit/accessory exists **before** minting any
  number, mints **one** invoice number, aggregates `subtotal`/`total_gst`
  across all lines and `grand_total` across all sales, inserts one
  `invoice_items` row per sale, and marks every sale `finalized=true` pointing
  at the same `invoice_id`/`invoice_number`.
- **Sales Ledger UI** (`app/dashboard/sales/page.tsx`): added a checkbox
  column on un-finalized sales, a selection-count "Generate Combined Invoice"
  button (appears once ≥2 are selected), wired to the new batch route.

**Bug found and fixed during live testing** (a real, previously-undetected
issue, not introduced by this phase): `sales.invoice_number` carried a
**UNIQUE constraint** (`sales_invoice_number_key`) left over from the old
one-sale-always-gets-its-own-invoice assumption. The moment two sales tried
to share one invoice number (exactly Phase 2's purpose), the final `sales`
update failed with a duplicate-key violation -- and because **neither**
finalize route checked that update's error (a bug that also silently existed
in the single-sale route from Phase 1, just never triggered/caught until this
phase's stricter testing), the invoice + invoice_items would have been
created while the sales rows silently stayed `finalized=false`, invisible
until an owner noticed a sale not marked done. Fixed in two parts, each
backed up first:
  1. Both finalize routes now check and surface this update's error instead
     of swallowing it.
  2. `backups/20260723_drop_sales_invoice_number_unique_schema_backup.sql` +
     migration `drop_obsolete_sales_invoice_number_unique_constraint`: dropped
     `sales_invoice_number_key`. **The real uniqueness guarantee for invoice
     numbers is untouched** -- it correctly lives on `invoices.invoice_number`
     (`invoices_invoice_number_key` / `invoices_invoice_number_unique`, the
     pre-existing redundant pair noted in `docs/project-context.md`'s known
     limitations -- still both present, still not addressed, out of scope
     here).

**Verified live** (disposable script, Techtenth entity specifically to avoid
touching the real Digitalbluez counter, cleaned up, zero leftover rows):
2 real sales for one customer correctly combined into one invoice with
correct aggregated `subtotal`/`total_gst`/`grand_total` and 2 `invoice_items`
rows; both sales correctly marked `finalized` pointing at the shared invoice;
rejects <2 `sale_ids`; rejects re-finalizing already-finalized sales; rejects
mixed-customer batches. Confirmed real Digitalbluez `sales_invoice` counter
still exactly 680 throughout. `npx tsc --noEmit` clean. Production build
passed clean (dev server stopped for the build, `/api/sales/finalize-batch`
confirmed present in the route list, dev server cleanly restarted after).

**Not done in this phase (acceptable scope cuts):** true multi-row DB
transaction safety between invoice-creation and the sales-update step (a
failure between them still leaves an orphaned invoice+items, same
accepted risk profile as the pre-existing single-sale route -- would need a
Postgres RPC to fully close); derived-state UI surfacing beyond what already
exists (finalized checkmark + invoice number shown per row).

## Phase 1 (Foundation) — COMPLETE

**Additional work completed in the third pass (same day), on top of the two
passes documented further below:**
- Fixed the "Download PDF" buttons on both `/dashboard/invoices` (list) and
  `/dashboard/invoices/[id]` (detail) — they now call the new authenticated
  `GET /api/invoices/[id]/pdf` route via `apiFetch` (blob → object URL),
  instead of the old client-side `generateInvoicePDF` (wrong hardcoded
  identity) or a plain `window.open()` (which never carried the auth Bearer
  token and would have 401'd).
- **Found and removed a second, previously-undiscovered dead PDF route**:
  `app/dashboard/invoices/[id]/pdf/route.ts` — a stray Next.js route handler
  living under the `dashboard` tree (Next.js treats any `route.ts` as an
  endpoint regardless of parent folder). It was unreferenced by any UI, used
  the old wrong-identity generator, AND had **no auth/role check at all**
  (used the cookie-based server client directly) — a real, if unexploited,
  data-exposure gap. Deleted along with the now-fully-unused
  `lib/generateInvoicePDF.ts`.
- Extracted `lib/gstStateCodes.ts` (`STATE_CODE_TO_NAME` map,
  `stateCodeFromGstin()`, `stateNameFromCode()`) shared by the PDF route and
  the GST lookup route.
- **Hardened `app/api/gst/route.ts`**: it previously had **no auth check at
  all** (any caller, even unauthenticated, could hit it) and no caching. Now
  requires a valid session (open to both roles — customer creation is a
  lightweight action for both, per the existing permission model) and derives
  `state`/`state_code` directly from the GSTIN's own first two digits
  (authoritative by GST design, independent of whether the external lookup
  provider succeeds) plus a small in-process 24h cache per GSTIN.
- **Wired GSTIN auto-fill into all three customer forms**
  (`AddCustomerDialog.tsx`, `QuickAddCustomerDialog.tsx`,
  `EditCustomerDialog.tsx`): each now has a "Fetch" button next to GST Number
  that calls the hardened route and fills legal name/address/state/state_code
  (`customers.state`/`state_code` — added in the first migration — were not
  previously surfaced in any form's local state; now they are).
- **Built the Business Profiles Settings UI**: new owner-only
  `GET /api/business-profiles` + `PATCH /api/business-profiles/[key]` routes,
  new `components/BusinessProfileManager.tsx` (edit legal name/address/
  state/state_code/GSTIN/GST-registered toggle/bank details/invoice prefix,
  plus logo/signature/stamp upload reusing the existing
  `/api/storage/upload-url` + `/api/storage/download-url` signed-URL pattern
  already used by `FileUpload.tsx`), wired into Settings as a new
  "Business Profiles" category alongside Asset Numbering/Dropdown
  Options/Users & Access.
  **Scope cut**: uploaded logo/signature/stamp images are stored (as storage
  keys) and viewable in Settings, but are **not yet embedded into the
  rendered PDF** — the PDF renders correctly today without them (text-only
  seal), embedding images is a visual-polish follow-up, not a correctness gap.
- **Verified live** (disposable script, cleaned up, zero leftover rows):
  `/api/gst` correctly 401s unauthenticated, correctly derives state_code=`09`/
  state=`Uttar Pradesh` for Digitalbluez's own GSTIN regardless of the
  external provider's status, and is reachable by an employee session;
  `/api/business-profiles` correctly 403s an employee and returns all 3
  profiles for an owner; a real PATCH + revert round-trip confirmed writes
  work and left no residual change to real Settings data.

**Production build**: dev server was stopped cleanly (`npm run dev`'s process
tree killed by PID, port 3000 confirmed free), `npm run build` run standalone
— **compiled successfully, TypeScript passed, all pages/routes generated
correctly**, including the new `/api/business-profiles`,
`/api/business-profiles/[key]`, `/api/gst`, `/api/invoices/[id]/pdf` routes,
and confirming the deleted dead `/dashboard/invoices/[id]/pdf` route no
longer appears in the build's route list. Dev server restarted immediately
after (`nohup npm run dev`, backgrounded) and confirmed back up on
`localhost:3000`.

**Only remaining item (optional, low priority, not blocking):**
`components/InvoiceForm.tsx` (the manual multi-item invoice form) is still
hardcoded to Digitalbluez's state code (`09`) for GST classification — a
`TODO` comment marks this. Now that the Business Profiles UI exists, a real
entity `<Select>` could replace the hardcode. Low priority because the manual
form is a secondary path; the main sell→finalize flow already resolves the
entity correctly from `payment_account`.

**Phase 1 is done. Next: report to the owner, then move to Phase 2
(Sales↔Invoice lifecycle / multi-item invoicing from Live Sold) once
approved.**

---

## Phase 1 — first two passes (schema + core backend fixes), same day

**Done (2026-07-23, across two sessions same day):**

*Schema (2 migrations, both backed up first):*
- `backups/20260722_business_profiles_schema_backup.sql` — `business_profiles`
  table (key/legal_name/address/state/state_code/gstin/is_gst_registered/
  logo_url/signature_url/stamp_url/bank_details jsonb/contact jsonb/
  invoice_prefix/invoice_number_format/default_terms/default_notes/active),
  seeded: `digitalbluez` (GST, GSTIN 09AAICD2790D1ZM, UP/09, ICICI bank
  details, prefix `DBI`), `techtenth` (non-GST, prefix `TTI`, address/gstin/
  bank NULL for owner to fill in later), `cash` (non-GST, prefix `CSH`).
  Also added `customers.state`/`state_code` (nullable) and
  `invoices.entity_key REFERENCES business_profiles(key)` (nullable, existing
  13 invoice rows untouched).
- `create_business_profiles_foundation` + `generalize_invoice_numbering` +
  `fix_invoice_sequences_prefix_collision` migrations: `invoice_sequences`
  generalized with `entity_key`/`doc_type` columns + a
  `(entity_key, doc_type, financial_year)` unique constraint (old
  `(prefix, financial_year)` constraint/row/RPC left untouched — the legacy
  DBIN test series is dead code going forward, not deleted). New
  `next_document_number(p_entity_key, p_doc_type, p_financial_year)` RPC:
  atomic upsert + template substitution (`{prefix}{fy}-{seq:5}`, `fy` rendered
  with `/` e.g. `2026/27`). **Seeded the real Digitalbluez sales-invoice
  counter at `last_number=680`** — confirmed via live test that the counter is
  still exactly 680 (untouched); the next real call will mint
  `DBI2026/27-00681`, continuing the owner's Zoho legal series unbroken.

*Code fixes:*
- `lib/sales-entry.ts`: fixed `financialYear()` (was `getFullYear()` ignoring
  month → wrong FY for Jan-Mar; now checks `getMonth() >= 3` for the
  April-March Indian FY). `mintSalesInvoiceNumber(entityKey)` now calls the
  new `next_document_number` RPC instead of the old `increment_invoice_number`.
- `lib/gstCalculation.ts`: `calculateGST()` no longer hardcodes
  `businessState='Delhi'` — now takes `placeOfSupplyStateCode` +
  `entityStateCode` and compares GST state codes directly (intra-state ⇒
  CGST+SGST, inter-state ⇒ IGST). `components/InvoiceForm.tsx` updated to
  call it with Digitalbluez's real state code (`09`) and a state code derived
  from the customer's GSTIN when present (falls back to intra-state
  assumption for B2C/no-GSTIN customers). Left a `TODO` for a proper entity
  picker on this form (currently hardcoded to Digitalbluez).
- Deleted the racy manual numbering entirely: `app/actions/invoice.ts`'s old
  `suggestNextInvoiceNumber()` (MAX-scan) and `isInvoiceNumberUnique()` are
  gone, replaced by one `mintInvoiceNumber(entityKey)` server action calling
  the atomic RPC. `app/dashboard/invoices/new/page.tsx` now mints the number
  atomically at actual submit time (not pre-fetched/editable).
  `components/InvoiceForm.tsx`'s invoice-number field is now a read-only
  display (`disabled`, shows "Assigned on save" until minted) — **no longer
  client-editable**, closing the "never editable" numbering rule violation.
- `app/api/sales/[id]/finalize/route.ts` fully reworked: derives the issuing
  entity from `sales.payment_account` (Digitalbluez/Techtenth/Cash — reusing
  the existing field rather than adding a new one), fetches that entity's
  `business_profiles` row, computes GST classification from real state codes
  (customer GSTIN state code vs entity state code, falling back to the
  entity's own state for GSTIN-less customers), and **for a non-GST entity
  (Techtenth/Cash) applies zero tax and presents the full amount as a plain
  taxable value** (Bill of Supply), per the confirmed business rule. Uses the
  new atomic RPC via `mintSalesInvoiceNumber(entityKey)`. Stores
  `entity_key` + `place_of_supply` on the invoice.
  **Scope cut**: still one-sale-one-invoice (multi-sale/multi-item finalize
  is Phase 2 — "Sales↔Invoice lifecycle & multi-item invoicing from Live
  Sold" — not done tonight, given time budget).
- New `GET /api/invoices/[id]/pdf` route (`app/api/invoices/[id]/pdf/route.ts`)
  — this is the **one unified, entity-aware PDF generator** for Phase 1: pulls
  the invoice + items + the correct `business_profiles` row, renders
  "TAX INVOICE" with GSTIN/tax columns/amount-in-words for a GST entity, or
  "BILL OF SUPPLY" with no tax columns/no GSTIN for a non-GST entity. Fixes
  the previously-broken "Download PDF" button on `/dashboard/invoices` (the
  route didn't exist before — 404). The invoice detail page
  (`/dashboard/invoices/[id]`) and the old `lib/generateInvoicePDF.ts` (wrong
  hardcoded "Digital Bluez"/placeholder-GSTIN identity) were **not yet**
  repointed at this new route — small follow-up.
- Deleted the confirmed-dead, orphaned `app/dashboard/invoices/invoices-client.tsx`
  (its own ad-hoc PDF generator had a *third*, different wrong identity —
  Bengaluru/Karnataka GSTIN — never actually imported anywhere).

*Verification:*
- `npx tsc --noEmit -p .` — clean, no errors.
- Live end-to-end test against the running dev server (owner auth, real HTTP
  calls to `/api/stock-intake` → `/api/sales-entry` → `/api/sales/[id]/finalize`
  → `/api/invoices/[id]/pdf`), using the **Techtenth** entity specifically so
  the test would NOT consume the real Digitalbluez counter (681) on fake data.
  Confirmed: invoice number format `TTI2026/27-00001` correct; `entity_key`
  correctly `techtenth`; `total_gst=0` and `subtotal===grand_total` (correct
  Bill of Supply behavior); line item `gst_type=null`; PDF route returns a
  real `application/pdf` response (7.3KB). **Confirmed the real Digitalbluez
  `sales_invoice` counter is still exactly 680 after the test** (untouched).
  Cleanup: hit one FK-ordering bug in the *test script itself* (deleted
  `invoices` before `sales`, and `sales.invoice_id` still referenced it,
  silently failing) — fixed, re-verified zero leftover rows, all disposable
  scripts removed. GST intra/inter-state branch (CGST/SGST vs IGST) was
  verified by code review rather than live execution, specifically to avoid
  spending real invoice number 681 on test data — the first real invocation
  of that branch will be an actual owner-created invoice.

**NOT yet done — next session, in this order (see plan file for full detail):**
1. **`npm run build`** (production build) — skipped tonight since the dev
   server was actively running and building alongside it risked `.next`
   conflicts; do this standalone with the dev server stopped first.
2. Repoint the invoice detail page's "Download PDF" button
   (`/dashboard/invoices/[id]/page.tsx`) and the invoices list's button at the
   new `GET /api/invoices/[id]/pdf` route instead of the old client-side
   `lib/generateInvoicePDF.ts` (which still has the wrong hardcoded identity).
   Once nothing calls it, delete `lib/generateInvoicePDF.ts`.
3. Settings → Business Profiles UI (`components/BusinessProfileManager.tsx` +
   `app/api/business-profiles/**`, owner-only CRUD) so the owner can fill in
   Techtenth/Cash logo/signature/stamp/bank/address/GSTIN and upload
   Digitalbluez's logo/signature/stamp (currently NULL — the PDF renders fine
   without them, just no images yet).
4. GSTIN auto-fill: wire the existing (currently unused-by-any-form)
   `app/api/gst/route.ts` into `AddCustomerDialog`/`EditCustomerDialog`/
   `QuickAddCustomerDialog` to fill customer name/address/state/state_code.
   Harden that route first (currently has NO auth check — any caller can hit
   it — and no caching). Provider is swappable; owner's friend uses an
   unnamed GSTIN lookup service (possibly AppyFlow/Sandbox/Masters India) —
   ask for exact provider+key when available, otherwise keep the existing
   Apify-based implementation.
5. Add an entity picker to `components/InvoiceForm.tsx` (currently hardcoded
   to Digitalbluez's state code) once Business Profiles UI exists.
6. Once all of the above is done and re-verified, report Phase 1 fully
   complete to the owner.

Full plan (sections A-H, phases 1-5, permission model, migration safety):
`~/.claude/plans/stateless-shimmying-pearl.md`. Memory:
`db_erp_invoicing_redesign` in the auto-memory system has the confirmed
business decisions (ERP replaces Zoho, entity model, no e-invoicing needed,
etc.) if context is lost.

---

Prior update, 2026-07-22 (later same session: added backdating support to Stock
Intake and Sell, on top of the pre-GST/post-GST toggle and per-employee
page-access permission system added earlier in the day).

Prior update same day: committed the previously-uncommitted
employee-facing operational system; ran a dead-table audit; cleaned up leaked test
data; fixed a batch of real bugs the owner found while entering live purchase data
(PO wizard totals, asset numbering, SKU dropdowns/variants, Fix SKU); and added
support for selling a physically-upgraded unit with cost tracking).

## Completed

**Security foundation**
- `profiles` table + 2-tier role system (owner/employee), `lib/auth/session.ts`, `lib/auth/redact.ts`.
- Every previously-unauthenticated route (`purchase-orders`, `sku-master`, `stock`, etc.) now requires a session and redacts cost/vendor/margin for `employee` role.
- `SearchableItemSelect.tsx` (invoice item picker) rewired off a direct client-side cost-leaking query onto the redacted `/api/stock` route.

**Stock Intake, Sell, Service (the core employee-facing system)**
- `/dashboard/entry` launcher → Stock Intake, Sell, Service.
- Stock Intake: creates a live `asset_ledger` row immediately (`status='qc_pending'`, real `stock_movements` receipt), `asset_number` stays `NULL` until a PO is attached.
- Sell: unit or standalone-accessory sale, final immediately (stock/accessory quantity moves at entry time), supports bundled free accessories, payment tracking (paid/partial/pending + amount + which account received it), staff attribution (`sold_by`), inline new-customer creation.
- Service: repair / replacement / return in one screen with a sub-type selector. Replacement swaps a unit in immediately (marked `sold` at job creation, matching the "live" principle — not gated behind owner approval). Return reuses the pre-existing `asset_rma_events`/`POST /api/rma` (`direction='from_customer'`).
- Both Sell and Service support browsing from a list (Live Stock page, Accessories page) via `?asset_id=`/`?accessory_id=`/`?subtype=` query-param prefill, in addition to their own inline search.

**QC (itemized, not a single field — corrects earlier planning docs)**
- `asset_qc_checks` table exists and is live: one row per checklist item per QC run (`check_item`, `result` pass/fail/na, `notes`, `checked_by`, `checked_at`), written via `PUT /api/asset-ledger/[id]/qc`. `asset_ledger.qc_grade`/`qc_status` remain the summary fields driven off the checklist. `/dashboard/stock/[id]/page.tsx` is the QC-run UI (both roles).

**Purchasing paperwork (owner side)**
- `POST /api/purchase-orders/from-intake`: owner selects any number of `employee_intake` units (in any status, including already-sold), groups them by SKU, and adopts them into a real PO — this is the only place these units are ever assigned an asset number. Existing `POST /api/purchase-invoices` flow is unchanged and used as-is afterward.
- `POST /api/sales/[id]/finalize` is invoice-only bookkeeping (mints the GST invoice, does not touch inventory — that already happened at sale time). Note: it re-reads the asset's *current* SKU live at finalize time, not whatever was true at sale time — this is what makes reassigning a unit's SKU between sale and finalize correctly show up on the invoice (see "Fix SKU" below).

**Stock views**
- `/dashboard/live-stock` (both roles): Current/Sold tabs, `source='employee_intake'` only.
- `/dashboard/stock` (owner-only): same component, `source != 'employee_intake'` — the owner's historical/legacy reconciliation workspace, deliberately isolated from the live system.
- Owner-only affordances on both: PO/Invoice status flags, bulk "Create PO from Selected," "Generate Invoice," "Fix SKU" deep-link, a missing-PO/missing-invoice count banner, and a "Delete" action for orphan (no-PO, unsold) rows.

**Accessories, Repair Jobs, Sales Ledger (list pages)**
- `/dashboard/accessories`: catalog + pending-review activation (owner) + Sell shortcut per row.
- `/dashboard/repair-jobs`: list + inline payment-field edit and Mark Done (owner).
- `/dashboard/sales` (Sales Ledger, owner-only): every sale, inline edit of customer/price/payment fields, Generate Invoice — replaced the old free-text `AddSaleDialog`/`EditSaleDialog` (deleted, fully superseded).

**Supporting infrastructure**
- `custom_options` generic dropdown-list table + `DropdownOptionsManager.tsx` (Settings) — powers CPU/RAM/Generation/Storage/Screen-Size dropdowns across Stock Intake, `AddPurchaseDialog`, and `SkuFormModal` (New SKU / Edit SKU), plus the `staff_names` list for Sold By.
- `QuickAddCustomerDialog.tsx` — lightweight customer-add (name/type/phone/email/address) for Sell/Service; now also shows Has GST / GST Number when type=Business, matching the full CRM form's fields.
- Removed the standalone "Owner Review" queue page entirely — its job is now split across the Stock pages' inline flags and the Accessories/Repair Jobs list pages.

**Bug-fix + feature pass on live purchasing/SKU workflow (this session, from owner-reported issues)**
- **PO wizard Step 2 totals bug**: increasing quantity after editing "Line Total" used to silently shrink unit price (stale reverse-calc). Fixed by making quantity/unit-price/GST% edits always forward-recompute the total; only a direct edit of Line Total itself reverse-solves unit price. `app/dashboard/purchase-orders/new/page.tsx`.
- **Asset numbering**:
  - Counter-reconciliation tools (`app/api/settings/asset-counters/route.ts`, and previously a step in PO hard-delete) used a lexicographic string sort to find "the max asset number," which could pick an old-format number (`DBAS682`) over a higher new-format one (`DBAS26-699`). Now numeric/format-aware, filtered to the target prefix+year only.
  - PO hard-delete no longer tries to "recover" reserved numbers on delete — it was the source of the lexicographic bug and fighting the project's own atomic-never-reused numbering design; removed entirely rather than patched.
  - **Legacy renumbering**: all 697 old-format asset numbers (`DBAS0001`–`DBAS682`, `C0001`–`C0024`, `SHIS1`, plus 2 malformed ones) renamed to the current `PREFIX<YY>-<seq>` format, using each unit's real historical purchase year (from its linked PO's `po_date`, not the bulk-migration timestamp). Original numbers preserved in a new `asset_ledger.legacy_asset_number` column for audit/physical-tag cross-reference. `asset_counters` corrected per (prefix, year). Verified zero collisions, zero old-format rows remaining.
  - Deferred (not done): making PO submission fully atomic (single Postgres RPC) so a mid-submit failure can never again let the counter drift ahead of the ledger — see Known issues.
- **SKU spec entry**: CPU/RAM/Generation/SSD/Screen-Size now use `custom_options` dropdowns in `AddPurchaseDialog.tsx` and `SkuFormModal` (previously free-typed number inputs with a regex-normalization rule that silently collapsed combined values like "8GB+8GB" down to "8"). `SkuFormModal` was extracted from `sku-master/page.tsx` into standalone `components/SkuFormModal.tsx` so it could be reused elsewhere (PO wizard, Fix SKU dialog).
- **Combined RAM/SSD support**: RAM/SSD fields switched from number+regex to plain dropdown strings; existing catalog data migrated from bare numbers to canonical strings (`8` → `"8GB"`); combined configs (e.g. "8GB + 8GB (16GB)") added as their own atomic `custom_options` entries rather than something the code tries to parse.
- **Fix SKU**: previously just a deep-link to a search page with no way to actually reassign anything, and editing a SKU's specs in place had no duplicate-safety check (could silently create a second SKU with identical specs). Now a real picker (`components/FixSkuDialog.tsx` + `PATCH /api/asset-ledger/[id]/reassign-sku`) that reassigns an asset (or its whole PO line item, if shared) to an existing or newly-created SKU; `PUT /api/sku-master/[id]` now rejects an edit that would duplicate another existing SKU's specs, pointing at the "Fix SKU" action instead.
  - `reassign-sku` is intentionally open to **both roles**, not owner-only — it never touches cost/vendor data, unlike editing SKU master specs (which remains owner-only).
  - Bug fixed in the same pass: reassignment previously never adjusted `sku_master.quantity_in_stock` on either the old or new SKU (no compensating `stock_movements` row was ever written) — now it inserts the -1/+1 pair, same trigger-driven pattern as every other stock-affecting action.
- **PO wizard inline SKU creation**: Step 2's SKU search now offers "+ Create new SKU" when nothing matches, using the shared `SkuFormModal`, with no page reload.
- **Stock/Sell search**: `GET /api/stock`'s `search` param only matched `asset_number`/`serial_number` — typing a brand/model (e.g. "Lenovo", "T450") returned nothing. Now also resolves matching SKUs by code/brand/model/description and includes their units.
- **Selling a physically-upgraded unit**: the Sell form (`app/dashboard/entry/sell/page.tsx`) now has a "Wrong or upgraded spec? Change SKU" link once a unit is selected, open to both roles, using the same Fix-SKU picker (with its own "+ Create new SKU" escape hatch for a spec that's never existed before). If the owner is the one doing it, an optional "Additional cost for this upgrade" field is also shown (never shown to employees) — recorded via a new `asset_cost_adjustments` table (append-only ledger, same idiom as `stock_movements`/`asset_qc_checks`) and a new owner-only `GET`/`POST /api/asset-ledger/[id]/cost-adjustments` route. The asset detail page (`/dashboard/stock/[id]`) has a matching owner-only "Cost Adjustments" panel (original cost, running total, add-anytime form) — not only reachable from the sale moment, matching the project's "owner's paperwork is deferred" pattern.

**Pre-GST/post-GST toggle on Sell** (`app/dashboard/entry/sell/page.tsx`)
- Employee can specify whether the entered Selling Price is pre-GST or GST-inclusive; switching modes auto-converts the number in the box to keep the customer's total unchanged. Frontend-only — `sale_base_price` sent to `POST /api/sales-entry` is always resolved to the pre-GST amount, so no API/schema changes were needed.

**Per-employee page access + self-service user creation** (replaces manual/Supabase-admin-only account creation)
- New `profiles.allowed_pages text[]` column (CHECK-constrained to 8 keys: `new_entry`, `accessories`, `repair_jobs`, `sku_master`, `live_stock`, `invoices`, `customers`, `activities`) — only meaningful for `role='employee'`; owners always have full access regardless.
- `lib/auth/session.ts`/`lib/auth/useRole.ts`: new `hasPageAccess(sessionUser, key | key[])` helper alongside `isOwner()`.
- `components/sidebar.tsx`: nav items gained an optional `pageKey`, filtered the same way `ownerOnly` already was.
- New `components/RequirePageAccess.tsx` (mirrors `RequireOwner.tsx`) wraps the default export of every page under the 8 areas.
- Added matching `hasPageAccess` checks to each area's primary API route (`stock-intake`, `sales-entry`, `accessories`, `sku-master`, `stock`, `repair-jobs`, `activities`/`activities/[id]`). **Known limitation**: Customers and Invoices pages call Supabase directly client-side (RLS-based, no API route at all) — a pre-existing architectural difference from the rest of the app, not introduced by this feature; enforcement for those two is page-level only (`RequirePageAccess` + nav-hiding), not API-level. A handful of already-role-blind shared utility routes (`reassign-sku`, `qc`, `mark-ready`, `accessory-movements`, `storage/*`, `tags`) were also left ungated for the same "shared across features, no financial-data exposure" reasoning already used elsewhere in this codebase.
- New owner-only `GET`/`POST /api/users` and `PATCH /api/users/[id]` (create user + profile row via `supabaseAdmin.auth.admin`, list all users, update role/allowed_pages/is_active/password). No `DELETE` — deactivation (`is_active=false`) is the only revoke action, since it already fully blocks login and a hard delete would orphan `sales.entered_by`/`sold_by`-style references.
- New `components/UserManager.tsx` (Create User form + existing-users list with Edit Access / Deactivate / Set New Password), following `DropdownOptionsManager.tsx`'s self-contained-section pattern.
- **Settings page redesigned** into a simple category layout (left category list, right content pane) — Asset Numbering / Dropdown Options / Users & Access — replacing the old single long-scroll page.
- Verified end-to-end via a disposable script (real HTTP calls against the running dev server, real Supabase auth users signed in as both a test owner and a test employee, cleaned up and re-verified after): user creation, bogus page-key filtering, page-access enforcement (both an allowed and a blocked route), and deactivation all behave correctly.

**Backdating support for Stock Intake and Sell**
- Both `received_at` (`asset_ledger`, via Stock Intake's new "Date Received" field) and `sale_date`/`sold_at` (via Sell's new "Sale Date" field) were previously hardcoded to "now" in `lib/stock-intake.ts` and `app/api/sales-entry/route.ts` respectively — no way to log a transaction that actually happened earlier. Both now accept an optional date (max = today, defaults to today if left alone); backdated values use noon UTC to avoid a midnight-UTC day shift across timezones.
- **Bug fixed in the same pass**: `POST /api/sales-entry` never populated `sales.sale_month`/`sale_year` at all (always `NULL`) — `app/dashboard/reports/reports-client.tsx` filters strictly by these raw columns, so every sale made through the new Sell flow was already invisible in Reports' year/month filters, backdating or not. Now derived from `sale_date` (same `MONTHS` array/derivation the legacy `app/dashboard/sales/sales-client.tsx` already used) and stored alongside it.
- Verified end-to-end via a disposable script: backdated Stock Intake → backdated Sell of that same unit, confirming `received_at`, `sale_date`, `sale_month`, `sale_year`, and `sold_at` all land correctly; cleaned up and re-verified after.
- **"Date Purchased" added then revoked same session**: a separate `asset_ledger.purchase_date` column/field was briefly added, then removed at the owner's request after confirming "Date Received" alone already covers the need (the owner's initial confusion was from checking production, which didn't yet have this session's changes). Column dropped via migration (backed up first); "Date Received" moved to the top of the Stock Intake form as the single, prominent date field.
- **Date field added to Service (Repair/Replacement/Return)** (`app/dashboard/entry/service/page.tsx`): a single "Date" (Repair/Replacement) / "Return Date" field, backdatable, max=today. New `repair_jobs.job_date` column (date, nullable) for Repair/Replacement — also used to backdate the replacement unit's `asset_ledger.sold_at` when the job type is `replacement`. Return reuses the existing `asset_rma_events.opened_at` column (previously always DB-default "now"), now overridable via a new `event_date` field on `POST /api/rma`. Verified end-to-end via a disposable script covering all three subtypes (Repair, Replacement, Return), confirming `job_date`, `sold_at`, and `opened_at` all land correctly; cleaned up and re-verified after.

**Four small owner-reported UX/admin fixes (this session)**
- **Activity Hub tag correction**: owner-only `PATCH /api/tags` renames a tag (with automatic merge-dedup if the new name already exists on a row) or deletes it, across every activity that uses it in one action — previously an owner could only fix a mistyped tag one task at a time. New `components/TagsManager.tsx`, mounted as a new "Activity Tags" category in Settings alongside `DropdownOptionsManager`.
- **"New Entry" shortcut buttons**: `components/StockView.tsx` (both `/dashboard/stock` and `/dashboard/live-stock`) and `app/dashboard/repair-jobs/page.tsx` gained a header button that jumps directly to the matching entry form — "+ New Stock Intake" / "+ New Sale" (context-sensitive to the active Current/Sold tab) and "+ New Service Entry" respectively — instead of requiring a detour through the sidebar's New Entry hub.
- **Username-based logins**: new `profiles.username text` (unique, case-insensitive), `profiles.contact_email text`, `profiles.employee_id text` columns (migration `profiles_username_contact_email_employee_id`). User creation (`POST /api/users`) now takes a plain User ID (e.g. "ShishirCH", no `@`/whitespace) instead of a forced email address; internally it's turned into a synthetic, never-shown auth email on a fixed domain (`lib/auth/username.ts`'s `usernameToSyntheticEmail`/`SYNTHETIC_LOGIN_DOMAIN = 'login.internal'`). `app/login/page.tsx`'s single "User ID" field auto-detects: an input containing `@` is treated as a real email (so every pre-existing account keeps logging in exactly as before), anything else is transformed the same way. `contact_email` is a separate, optional field purely for notification delivery — `lib/notifications.ts`'s `emailBestEffort()` now prefers it over the (synthetic, unreachable) auth email, falling back to the auth email only when `contact_email` is blank.
- **Editable display name / employee ID**: `PATCH /api/users/[id]` now also accepts `full_name`, `contact_email`, `employee_id`. `components/UserManager.tsx` gained a per-user "Edit name / ID" control (including for the owner's own row) — this is also the fix for the Activity Hub assignee picker showing the raw fallback `owner (46252d52)` (`components/ActivityList.tsx`'s `userLabel()`), which only ever triggered because the owner's own `profiles.full_name` was null.
- Verified via a disposable script (real Supabase auth users signed in as owner + employee, real HTTP against the running dev server): tag rename/merge/delete + non-owner rejection, duplicate/invalid username rejection, login via both a synthetic username-derived email and a pre-existing real email, post-creation name/employee-ID edits persisting, and a task-assignment notification still firing correctly for a username-based user — 21/21 checks passed, all test data cleaned up and re-verified. `npx tsc --noEmit` and `npm run build` both clean; `get_advisors` after the migration showed no new findings (all pre-existing).

**E-commerce website — Phase 0 (monorepo + anon-safe catalogue read path)**
- Repo restructured to npm-workspaces monorepo: `apps/erp` (this app, moved unchanged), new `apps/web` (storefront skeleton — one home page), `packages/{shared,ui,db}` (extracted pure helpers, shadcn UI primitives + design tokens, Supabase client factories). ERP's ~150 existing import sites untouched — old paths are now thin re-export shims onto the packages.
- New `sku_master` web-publishing columns (`is_published`, `web_price`, `market_price`, `web_slug`, `web_title`, `web_description`, `web_highlights`, `web_condition_grade`, `published_at`) — all nullable/default-false, so no existing SKU or row changed.
- New `product_images` table + public `product-images` Storage bucket (RLS enabled, no policies — ERP writes via service role, no upload UI yet).
- New anon-safe Postgres views `public_products`/`public_product_images`/`public_categories`, granted to `anon`/`authenticated`, verified via the real anon key to expose zero cost/vendor fields and zero unpublished rows.
- Verified end-to-end: two real SKUs temporarily published, rendered correctly on `apps/web`'s home page (title, price, MRP, availability bucket) via the anon-key read path, then fully reverted. `npx tsc --noEmit` + `next build` clean for both apps; `get_advisors` shows only expected/accepted new findings (see `docs/decisions.md`, 2026-07-28).
- **A pre-existing security gap was found and, in Phase 2 below, fixed**: `asset_ledger`/`sku_master` RLS policies granted broad access to *any* `authenticated` Supabase user, not just staff.

**E-commerce website — Phase 1 (public storefront + ERP publish/image UI)**
- **ERP side**: SKU Master's list page gained an owner-only "Website" action (`components/SkuWebPublishDialog.tsx`) — publish toggle, web price/MRP, URL slug (auto-suggested, editable), title/description/highlights/condition grade, and a photo manager (multi-upload, set-primary, delete). `PUT /api/sku-master/[id]` now accepts the web-publishing fields (`published_at` is server-set on the publish/unpublish transition, never client-supplied). New `GET/POST /api/sku-master/[id]/images` and `PATCH/DELETE /api/sku-master/[id]/images/[imageId]` (all owner-only). `/api/storage/upload-url` extended with a `bucket` param (allowlist `purchase-files`/`product-images`) — the `purchase-files` path is untouched; `product-images` uploads are gated by a profile-role lookup (owner-only) and minted via the service-role client, since that bucket intentionally has no `storage.objects` write policy (the owner-only route check is the real gate, not RLS).
- **Website side** (`apps/web`): real pages replacing the Phase 0 skeleton — home (hero + recently-added grid), category pages at pretty URLs (`/laptops`, `/desktops`, `/mice`, etc. — `lib/categories.ts`'s hand-maintained `CATEGORY_SLUGS` map), product detail pages (`/product/[slug]`, image gallery, spec table derived from the category's `field_schema`, highlights, MRP strike-through pricing, availability badge), search (`/search?q=`, un-indexed since query-string results aren't durable pages), a shared header/footer, and the `public_products` view was extended with a `primary_image_path` subquery column so listing pages don't do N+1 image lookups per product.
- **SEO**: per-page `generateMetadata` (title/description/canonical/OG), `Product`+`Offer` JSON-LD (price, INR currency, availability mapped from `availability_bucket`, `itemCondition: RefurbishedCondition`) and `BreadcrumbList` on product/category pages, sitewide `Organization`+`WebSite` (with a `SearchAction` sitelinks box) JSON-LD in the root layout, `app/sitemap.ts` (dynamic from published products + categories) and `app/robots.ts`.
- **Not built yet**: blog, use-case/brand landing pages, related-products/recently-viewed, a real enquiry CTA (the product page currently shows a placeholder "contact us to purchase" note — needs real contact/WhatsApp details from the owner before it can link anywhere), and everything transactional (Phase 2 — accounts/cart/checkout/reservation/payment).
- Verified end-to-end via a disposable script (32 checks, all passing): real owner login → publish a test SKU with a real uploaded photo → appears correctly on the home page, its category page, and its product page (title, price, MRP, condition, highlights, JSON-LD, image URL) → appears in the sitemap → unpublish → product page 404s. Image set-primary/delete and storage-object cleanup also verified. Test SKU, test user, and all test data cleaned up and re-queried (zero residue). `npx tsc --noEmit` + `next build` clean for both apps.
- Full plan: `~/.claude/plans/i-want-to-design-wondrous-kurzweil.md`.

**E-commerce website — Phase 2 (accounts, cart, reservation system, checkout, Razorpay, order→sale conversion)**
- **Security fix first**: the pre-existing `asset_ledger`/`sku_master` RLS policies that granted access to *any* authenticated Supabase user (not just staff) were scoped down via a new `is_staff()` predicate, before customer accounts were built. Verified in both directions (a non-staff authenticated user is blocked; a real employee profile is completely unaffected).
- **Customer accounts**: `customer_profiles` (linked 1:1 to a new row in the existing `customers` CRM table) + email/password auth (`POST /api/auth/signup`, `/login`, `/signup`, `/account`). Phone OTP deferred — needs an SMS-provider account (MSG91/Twilio) the owner hasn't set up yet.
- **Cart**: `cart_items` table, RLS-protected customer-owned CRUD, written client-direct (`AddToCartButton`, `/cart` page with quantity controls).
- **Reservation system** (the hardest part — preventing two buyers claiming the same one-of-a-kind unit): `orders`/`order_items`/`web_reservations` tables, a new `reserved_web` value on `asset_ledger.status`, and the `reserve_order_items` RPC — row-locks one sellable unit with `FOR UPDATE SKIP LOCKED` for serialized items, checks quantity minus active reservations for fungible ones, 15-minute TTL. `release-expired-web-reservations` `pg_cron` job (`7,37 * * * *` (twice an hour)) reverts abandoned reservations and marks the order `expired`.
- **Checkout**: `/checkout` page + `POST /api/checkout/start` (re-prices server-side, never trusts the client cart; creates the order, reserves inventory, creates a Razorpay order). `lib/razorpay.ts` (REST API + HMAC signature verification, no SDK dependency needed).
- **Payment confirmation**: `POST /api/webhooks/razorpay` (signature-verified, idempotent) is the source of truth, not the client-side callback — converts each order_item into a real `sales` row (`lib/order-to-sale.ts`) via the same rules as an in-store sale. `/order/[id]` (confirmation, polls while `pending_payment`) and `/account/orders` (history).
- **`SELLABLE_STATUSES`/`financialYear`** extracted from `apps/erp/lib/sales-entry.ts` into `@db/shared` (re-exported from the same path, zero call-site changes) so both apps use identical definitions.
- **Razorpay test-mode keys are live** (`RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET` set in `apps/web/.env.local`, 2026-07-28) — `/api/checkout/start` now creates real Razorpay orders. `RAZORPAY_WEBHOOK_SECRET` is still blank: it's a value the owner chooses when creating the webhook in the Razorpay dashboard (pointed at `/api/webhooks/razorpay`), which needs a publicly reachable URL (a tunnel for local testing, or the production deploy) — not yet done, so `/api/webhooks/razorpay` currently 503s until that's configured.
- **Not built**: any ERP-side admin UI for viewing/managing web orders (an owner currently has no dashboard page for this — orders only show up in the ERP as `sales` rows once paid, indistinguishable from an in-store sale except `sold_by='Website'`), shipping/fulfillment tracking beyond the `shipping_address` snapshot, refunds/cancellations, and the "expired-but-then-paid" edge case (handled defensively — flagged for manual reconciliation rather than crashing or double-selling — but no UI surfaces that flag yet).
- Verified end-to-end via a disposable script (32/33 checks passing — the 1 failure was a bug in the *script's own cleanup order*, not the product, fixed by deleting leftover test data manually and confirmed clean via re-query): signup → linked CRM customer created correctly; cart RLS blocks cross-customer access; **two simultaneous reservation attempts on one single-unit SKU — exactly one wins, the other gets `sold_out`**; fungible quantity-limit correctly enforced; forced-expiry correctly reverts the asset and expires the order; real HTTP webhook call (valid signature accepted, invalid rejected) correctly converts to a `sales` row with correct customer/price/GST-split/stock-decrement; replayed webhook does not double-sell. `npx tsc --noEmit` + `next build` clean for both apps.
- **Live Razorpay re-verification (2026-07-28, once real test keys were provided)**: a second disposable script exercised the full path against the actual Razorpay API — confirmed `createRazorpayOrder` produces a real order on Razorpay's servers (checked back via Razorpay's own Order-fetch API, correct amount in paise), `/api/checkout/start` returns 200 with a real `razorpayOrderId` instead of the 503 stub, the reserved unit flips to `reserved_web`, a signed webhook call converts it to a `paid` order + real `sales` row + `asset_ledger` flip to `sold` + stock decrement, and a replayed webhook does not double-sell. 27/27 checks passed; all test rows (SKU, asset, customer, order, sale, auth user) deleted and re-queried across every touched table to confirm zero residue. The webhook secret used for this test was a locally-chosen placeholder, reverted to blank afterward — the dashboard-configured value still needs to be set once a public URL exists.
- Full plan: `~/.claude/plans/i-want-to-design-wondrous-kurzweil.md`; build record: `docs/decisions.md` (2026-07-28 entries).

## Currently being worked on
Razorpay test-mode keys are live and the full checkout → payment → ERP-sale path is verified end-to-end against the real Razorpay API. What's left before a real customer can pay: (1) set up the Razorpay dashboard webhook pointed at `/api/webhooks/razorpay` — this needs a publicly reachable URL, so either a tunnel (ngrok) for further local testing or the production deploy; (2) set `RAZORPAY_WEBHOOK_SECRET` in `apps/web/.env.local` to whatever value is chosen when creating that webhook. Everything else: nothing mid-flight. All changes from the bug-fix/upgrade-tracking pass have been committed (commit `957e3a3`), type-checked, and production-build-verified. Dead-table cleanup migration has been applied successfully. The GST-toggle, user-permissions, backdating, the four UX/admin fixes above, and the e-commerce Phase 0 + Phase 1 + Phase 2 work are type-checked and verified but **not yet committed**.

## Remaining / not yet started
- **Issue E's deeper structural fix** (deferred, flagged during the asset-numbering pass): make PO submission fully atomic via one Postgres RPC (reserve + insert + update, all in one transaction) so the counter can never again drift ahead of the ledger from a mid-submit failure. The `manualOverride` free-text asset-number path in the legacy `purchases` routes also still bypasses the numbering system entirely — a known risk, not yet addressed.
- **Part 4 (bulk historical purchase import + invoice-number constraint fix)**: not started. Requires the user to supply bank statements + WhatsApp invoice images before any import script can be built.
- Warranty tracking: schema exists (`asset_ledger.warranty_type`, `warranty_start_date`, `warranty_duration_months`, `warranty_expiry_date`) but no UI/workflow reads or writes them yet.
- No margin/profit reporting exists anywhere yet (`app/dashboard/reports` doesn't reference cost data) — the new `asset_cost_adjustments` table is a foundation for this but nothing currently consumes it for reporting.

## Known issues
- `sales.pmt` legacy column is dead but not dropped (harmless).
- `invoices.invoice_number` has two redundant unique constraints — not yet fixed (blocks any future bulk-backfill of purchase invoices where one real invoice covers multiple migrated POs).
- Atomic PO-submit RPC and the legacy `manualOverride` numbering bypass are known, accepted risks (see "Remaining" above).

## Exact next recommended steps
1. Verify asset numbering is correct (user raised a concern about DBAS26-699–705 being generated; prior DB had DBAS682; legacy renumbering should have converted it to DBAS26-111).
2. Decide whether the atomic PO-submit RPC (Issue E's deferred structural fix) is worth scheduling, especially if numbering drift recurs.
3. The highest-value remaining gap is the bulk historical purchase import (Part 4), pending the user's bank/invoice records.

## Pending decisions
- Whether/when to "connect the strings" between Live Stock (employee_intake) and the main ERP Stock (legacy/PO) — explicitly deferred by the user until their manual reconciliation of old data is done.
- Whether the invoice-number unique-constraint fix (Part 4) is still needed depends on whether the bulk historical-purchase-import work happens at all.
- Whether/when to schedule the atomic PO-submit RPC (deferred structural fix for asset-number drift).

---

# GST returns module (2026-10-04)

## Built and verified
- **Phase 0 corrections.** Complete 38-code GST state list + `isValidGstinChecksum()`/
  `validateGstin()` (mod-36) in `packages/shared/src/gstStateCodes.ts`, property-tested
  4000/4000 on random GSTINs and against the business's own. Rental SAC `997313` → `997315`
  (zero live exposure — no rental invoice exists). `InvoiceForm.tsx` entity picker replacing
  the hardcoded `09`, which also fixed `place_of_supply` being collected and then **ignored**
  by the tax calculation, and a Tax Type dropdown that discarded whatever was selected (now
  read-only, since it is always derived). `report_gst_summary` was summing tax unfiltered
  while filtering taxable value to `sale_type='GST'`. `renderInvoicePdf.ts`'s dead
  `cgst_total` branch now sums real per-head tax from `invoice_items`.
- **Validation (Phase 1).** `v_gst_exceptions`, 18 live checks, BUSY-style grouping,
  blocker/warning; `gstin_is_valid()` in SQL mirroring the TS implementation;
  `gst_return_readiness()` returning counts, completeness and `can_generate`.
- **GSTR-1 working papers (Phase 2).** `v_gst_outward_lines` (section routing with the
  date-aware B2CL threshold, HSN resolved line → SKU → SAC), `gst_r1_sections`,
  `gst_r1_hsn_summary` (`hsn_b2b`/`hsn_b2c`), `gst_r1_docs_issued` (Table 13 generated, not
  typed). CSV per section via `lib/gst-returns.ts` with the portal's own column headers.
- **Surface.** `/dashboard/gst` (owner-only) with readiness tiles, a blocked-period banner,
  validation tabs and a working-papers tab carrying a live Table-12-vs-Tables-4/5/7
  reconciliation. `GET /api/gst/returns`, six metrics, hard 403 for non-owners.
- **Verification.** Two disposable scripts, 60 assertions total, all passing: 401
  unauthenticated / 403 employee / 200 owner on every metric, input validation, section
  totals reconciling to the books to the paisa (₹10,50,297.21), b2cl carrying no CGST/SGST,
  intra-state CGST == SGST, HSN descriptions within the portal's 30 chars, CSV quoting a
  comma in a customer name, empty sections still emitting headers. Both scripts created and
  then deleted their own auth users, re-querying afterwards to prove cleanup.
  `npm run build` green for both apps; `npx tsc --noEmit` clean.

## The blocking issue — not a code problem
**The ERP's invoice mirror effectively begins August 2026.** Invoiced/uninvoiced Digitalbluez
sales by month: Apr 0/36, May 1/48, Jun 1/40, Jul 9/50, Aug 63/11, Sep 44/27, Oct 0/4. All 60
recorded invoices are `imported_zoho`, numbered 684–751, dated 2026-07-24 → 2026-09-29;
nothing below 684 exists anywhere. April–July was invoiced and filed from Zoho but never
mirrored in, and September is still slipping. **223 sales carrying ₹4,99,386 of GST have no
linked invoice.** No period before August 2026 can produce a return until that is entered.

## What validation found on live data (226 blockers)
`gst_sale_not_invoiced` 209 · `invoice_line_hsn_unresolvable` 14 · `doc_series_gap` 9
(685, 689–691, 717, 724–725, 727, 732, plus 681–683 below the series min) ·
`zero_gst_on_gst_entity` 5 (₹1,33,600 taxable, no tax) · `tax_computation_mismatch` 1
(`DBI2026/27-00688` implies 8.26%) · `invoice_number_too_long` 1 (`DBI2026/27--00705`, a
double hyphen making it 17 chars against the portal's hard 16) · `gstin_has_whitespace` 1 ·
`missing_hsn` 1. Warnings: `customer_missing_state` 200, `eway_bill_missing` 10.

## Not started
- **GSTR-1 portal JSON** (Phase 4). The aggregation is already format-agnostic, so this is
  the nesting plus envelope/filename rules. Note summary sections (`hsn`/`nil`/`at`/`txpd`)
  are **replace-on-upload**, so a partial re-export silently wipes the rest.
- **`gst_filings` + period lock** (Phase 4). Lock by *transaction* date, not entry date —
  that is what blocks back-dated inserts; per-module, drafts still editable, partial unlock
  requiring a logged reason, and deliberately decoupled from filing status as Zoho does.
- **Purchase-side capture / ITC** (Phase 3) — see the 2026-10-04 decision entry for the full
  list of missing columns.
- **Credit notes** — `invoices.invoice_type` already permits `'credit_note'` with no code
  behind it. `voided_sale_with_live_invoice` currently reports 0, so there is no live
  backlog forcing it yet.
- Deep-linking exception rows to the offending record (currently label-only), and
  classifying the 57 ACC/OTHER SKUs with no category-default HSN.

## Open questions for the owner
1. The April–July mirror backlog: enter it, or treat August 2026 as the ERP's GST start date?
2. The 5 zero-GST invoices — genuinely exempt, or underpaid output tax?
3. The 3 historical repair lines need a SAC chosen deliberately (computer repair is normally
   998713, but that wants CA confirmation — 997313 was wrong for rentals for the same reason).
4. Paying for Google/Meta/AWS advertising? That is an uncaptured import-of-services RCM.

---

## September 2026 filing push (2026-10-04)

Priority shifted to getting **September** filed from the ERP; April–July stays a later
backlog.

**Cleared (34 blockers → 30):**
- `gstin_has_whitespace` — SCHRODINGERS' GSTIN was stored as `' 09AECFS4362M1ZK'`, 16 chars
  with a leading space against the portal's strict 15. Trimmed; it passes the check digit.
- `missing_hsn` — `SKU-OTH-AIO-4CR-0471IN-001` (HP all-in-one, filed under OTHER which has
  no template default) set to `84714190`, which is precisely "ADP machines comprising in the
  same housing at least a CPU and an I/O unit".
- `invoice_line_hsn_unresolvable` ×2 — WiFi dongle SKU set to `85176290`, and
  `v_gst_outward_lines` gained a final service-SAC fallback so the 3 historical repair lines
  (which carry neither `sku_id` nor `accessory_id`) resolve to **998713**. That code was
  already a row in `sac_codes`, so this reads the business's own classification rather than
  inventing one. Owner confirmed both.

**Table 12 now ties exactly to Tables 4/5/7: ₹10,50,297.21 on both sides**, which is the
cross-check the portal runs. It was ₹2,66,940 vs ₹10,50,297 before the HSN work.

**Remaining 30 blockers, both needing a Zoho lookup rather than code:**
- `gst_sale_not_invoiced` 26 — ₹2,25,181.36 taxable, ₹40,532.64 GST. Verified these are not
  mis-links: **every September invoice is already linked to a sale**, and most of these
  customers have no September invoice at all.
- `doc_series_gap` 4 — 724, 725 (between DBI-00723 of 09-05 and DBI-00726 of 09-07), 727
  (between 00726 of 09-07 and 00728 of 09-08), 732 (between 00731 of 09-10 and 00733 of 09-14).

Built `gst_completeness_worksheet()` + a **Reconcile** tab with two CSV worksheets — the
uninvoiced sales with a blank "Zoho Invoice Number" column to fill in, and the gaps bracketed
by the invoice either side so they are findable. Generated for September into `~/Downloads`.

**Three obstacles to the ERP *issuing* invoices, found while checking whether it could:**
1. `digitalbluez.invoicing_mode = 'external'` — generation returns 409 by design.
2. **`invoice_prefix` is `DB`, not `DBI`.** With format `{prefix}{fy}-{seq:5}` the ERP would
   mint `DB2026/27-00681` — a *different series* from the existing `DBI2026/27-…`. Confirmed
   against `next_document_number`'s body. This defeats the continue-Zoho's-series design and
   would only surface at cutover. **Not yet fixed** — it is a cutover decision, not a bug to
   silently patch.
3. Counter is at **680** while Zoho has used **684–751**, so minting would yield 681/682/683
   then collide at 684, enforced by `invoices_invoice_number_key`. Needs the forward-only
   `set-invoice-counter` route before any ERP-issued invoice.

---

## GST module completed (2026-10-05)

All phases built. `npm run build` green; `apps/erp` + `packages/shared` typecheck clean.

**Phase 2 completed** — `gst_r3b_summary` (tables 3.1, 3.2, 4), `gst_books_vs_return`,
`gst_returns_dashboard` with due dates and the three-year filing bar, plus a GSTR-3B tab,
an All-periods tab and a books-vs-return panel.

**Phase 3 (purchase/ITC)** — `vendors.state_code`; `purchase_orders.vendor_invoice_number`
/`vendor_invoice_date`/`place_of_supply`; per-line CGST/SGST/IGST on `purchase_order_items`
(798 backfilled); `itc_status` + `itc_claimed_period` (BUSY's model); `entity_key` on 16
purchase invoices; GST columns + `supply_type` on `expenses`, which is where the
import-of-services RCM exposure lives. Only 7 tax-bearing lines lack a vendor state, so the
intra/inter split is well grounded.

**Phase 4** — `gst_filings` with a frozen snapshot (filing a blocked period is refused);
`period_locks` keyed on transaction date, per-module, reason-required partial unlock,
enforced on new sale / void / finalize; GSTR-1 portal JSON from the same aggregation as the
CSVs.

**Upload reconciliation (owner request)** — `gst_recon_imports` + `gst_recon_lines`, a Zoho
CSV matcher and a GSTR-2B JSON matcher, with four buckets and stored resolutions that write
through to `itc_status`.

### Bugs found and fixed during verification
- New tables' user FKs resolved bare `users(id)` to **`public.users`**, which exists but is
  **empty and unreferenced** — every other table targets `auth.users`. Any insert carrying a
  real user id failed. Repointed.
- The bucket-count trigger was `FOR EACH STATEMENT`, where PL/pgSQL leaves `NEW`/`OLD` null,
  so it silently updated nothing and every import reported `row_count = 0`. Now `FOR EACH ROW`.
- The three new routes returned 403 for an absent session instead of 401.
- `audit_log.actor_id` FK-pins a user, so a verification script that hits auditing endpoints
  must delete its audit rows before its users. One leaked user from an earlier run was found
  and removed; `auth.users` is back to its original 120.

### Still open
- September: 26 uninvoiced sales + 4 series gaps, pending the owner's Zoho check.
- `digitalbluez.invoice_prefix` is `DB`, not `DBI` — the ERP would mint a different series.
  Left as a cutover decision.
- Credit notes, GSTR-1A, amendments (B2BA/CDNRA), IMS action queue: still deferred.
- Period lock is enforced on 3 write paths, not every module.

---

## GST module — credit notes and series handling (2026-10-05)

**Series handling is now prefix-aware.** Digitalbluez is configured with
`invoice_prefix = 'DB'` while every existing invoice is Zoho's `DBI` series, so once the
ERP issues its own, two series coexist in one financial year. That is legal (Rule 46 wants
each series consecutive and unique within the year, not a single series) but it broke gap
detection, which treated all numeric suffixes as one sequence — `DBI…00751` followed by
`DB…00681` read as a 70-number gap plus a duplicate. `v_gst_invoice_series` now carries a
`series_key` (uppercased, punctuation stripped) so gaps are found within each series and
Table 13 reports one row per series. The normalisation also keeps the mistyped
`DBI2026/27--00705` inside its real series instead of inventing a second one.

Note there is **no collision** with prefix `DB`: `DB2026/27-00681` and `DBI2026/27-00681`
are different strings and the unique constraint is on the whole number, so the counter at
680 is fine as-is. Confirmed with the owner that `DB` stays.

**Credit notes built.** Own `CN` series, Table 9B CDNR/CDNUR in both the CSV and the portal
JSON, Table 13 doc_num 5, owner-only, period-lock aware, one per invoice, partial supported
with tax re-derived from the credited quantity. An "Issue credit note" action sits on the
invoice detail page.

**Expenses can now carry GST treatment** — `supply_type` (none / forward / rcm_domestic /
rcm_import_services) with the tax derived from the rate rather than typed, owner-only in
the Add Expense dialog. This is what will capture the import-of-services reverse charge on
foreign advertising when that spend starts; the owner confirmed there is none today. A new
`rcm_credit_unclaimed` warning flags reverse-charge credit recorded but never claimed,
since the liability reaches 3B 3.1(d) automatically while the credit only reaches 4A once
marked.

**Filing & locks now has a UI** — the APIs existed but were unreachable. Record a filing
with an ARN, snapshot on export, set per-module locks, and reopen a window with a reason.

**Exception rows deep-link** to the offending record (invoices to their detail page;
sales/customers/SKUs to their list page, since only invoices have a detail route).

### Bug found and fixed during verification
`gst_r3b_summary` and `gst_books_vs_return` were summing the UNSIGNED columns after credit
notes joined the view, so a credit note **increased** reported outward supply instead of
reducing it — 3.1(a) went up by the credit amount. Both now use the signed columns, and
3B additionally reports `credit_notes_netted` so the reduction is visible rather than
merely baked in. Verified: a ₹23,677.97 credit note moves 3.1(a) from ₹10,50,297.21 to
₹10,26,619.24 and IGST from ₹31,289.49 to ₹27,027.46, with CGST/SGST untouched because that
invoice was inter-state.

---

## GST module -- Zoho-as-authority and GST exclusions (2026-10-05)

Reworked around how invoicing actually happens here, per the owner: Sanjana enters a sale
immediately on its sold date, but the invoice is deliberately issued later in Zoho once
payment is secured (an order can be cancelled, or paid weeks later) -- so "no invoice_id in
the ERP" was never a tax gap, only this system's recording backlog.

**`gst_sale_not_invoiced` downgraded blocker -> warning.** Filing now gates on
`gst_zoho_register_status()`: has the period's Zoho register been uploaded (covering it
*fully* -- a partial upload is rejected) and is every row matched or resolved. September
went from 30 blockers to 2 real ones (a series gap, and "no register uploaded yet").
Verified both directions with disposable scripts: the gate blocks until reconciled, and
clears once a full-period register is uploaded and every row resolved, while genuine
remaining issues (series gaps) still block correctly.

**GST exclusion flag.** `sales.gst_exclusion_reason` (sample/gift/warranty_replacement/
internal_use/other) marks a sale that will never be invoiced -- set by staff at entry
(`/api/sales-entry` and the standalone `/api/gst/exclusions` POST), reviewed by the owner
before filing (`gst_exclusion_reviewed_at`, owner-only PATCH). Deliberately not a free pass:
s.17(5)(h) blocks the input credit on goods given as a gift or sample, so
`gift_itc_reversal_due` raises that reversal rather than letting the exclusion look
costless. An already-invoiced sale cannot be excluded -- 409 `already_invoiced`, pointing
at a credit note instead. New GST page tab (owner review queue), tile, and a checkbox at
sale entry.

Verified: 24 assertions on the exclusion flow (role gating, 'other' requiring a note,
ITC-reversal warning firing and persisting through review, already-invoiced refusal), 7 on
the Zoho-gate reconciliation round-trip. All test data and users re-queried clean.

### Still open
- The 26 September sales awaiting a Zoho invoice are now correctly a warning, not a
  blocker -- but the owner should still upload September's Zoho register to clear the real
  gating check and resolve the 4 series gaps.
- No UI yet for bulk-setting exclusions on existing sales (only at new-entry time and via
  the API) -- today's 6 real zero/₹1 September sales were confirmed NOT samples and are
  untouched.


---

## GST module correction — removed exclusion flag, added bank reconciliation (2026-10-05)

Reworked completeness around the owner's actual process: a sale is entered immediately on
its sold date, invoicing is deliberately deferred in Zoho until payment is secured, and a
sold entry is simply **out of scope of GST filing** until it has an invoice (Zoho-recorded
or ERP-issued) — no per-sale categorisation of *why* inside the GST module.

**Removed entirely**, zero production data affected (confirmed 0 live rows before dropping):
`sales.gst_exclusion_reason`/`gst_exclusion_note`/`gst_excluded_by`/`gst_excluded_at`/
`gst_exclusion_reviewed_by`/`gst_exclusion_reviewed_at`; `/api/gst/exclusions`; the entry-form
exclusion control; the GST page's "Excluded sales" tab/tile; the `gst_exclusion_needs_review`
and `gift_itc_reversal_due` checks. The per-row `gst_sale_not_invoiced` warning is gone too —
replaced by a single neutral, zero-severity count in `gst_return_readiness()`, not part of
`blockers`/`warnings`/`can_generate`.

**Added**: `gst_bank_credit_status()` — the owner's "dead sure" safety net for money with no
paper trail anywhere (no ERP sale, no Zoho invoice). Reuses the **existing** Bank
Reconciliation module (`bank_accounts`/`bank_statements`/`bank_transactions.recon_status`,
already trigger-maintained) rather than a second upload flow. Two new warning-level checks
(`bank_statement_not_uploaded`, `unexplained_bank_credit`) — does not gate `can_generate`,
per the owner's decision. GST page gains a warning banner linking to `/dashboard/recon/bank`
and a "Bank credits" tile; the Reconcile tab is trimmed to series-gaps only.

Verified live on September: blockers dropped from 30 to 2 real ones (`doc_series_gap`,
`zoho_register_not_uploaded`); `bank_statement_not_uploaded` correctly fires as a warning
(no September bank statement uploaded yet, confirmed against real data — Aug statement
covers through 2026-08-31 only).

### Migration ordering note for future reference
`v_gst_exceptions`'s `sale_entity` CTE selects `s.*` from `sales`, which Postgres
dependency-tracks against **every column of the table at CREATE time** — not just the ones
a later SELECT actually reads. Rewriting the view to stop referencing a column is not enough
on its own; the column drop still fails until the OLD view (with its stale `s.*` expansion)
is gone. Correct order: drop the view → drop the column(s) → recreate the view fresh (so
`s.*` expands against the now-narrower table). A `DROP VIEW` + `CREATE VIEW` in the *same*
migration does not help, because the columns still exist on `sales` at the moment of
recreate and the same dependency is immediately re-established.

### Bugs found and fixed during verification
- `gst_completeness_worksheet()`: concatenating `series_key || missing_seq` into
  `missing_number` (to support multiple invoice series) made that field non-numeric, while
  the function's `ORDER BY` still cast it to `bigint` — a 500 on every call. Fixed by adding
  a separate numeric `missing_seq` field for sorting, keeping `missing_number` as the display
  string.
- A disposable verification script's cleanup left two production accessory SKUs'
  `quantity_in_stock` decremented by 1 (it deleted a test `sales` row directly rather than
  voiding it through the app, so the `stock_movements` row — and the real inventory
  decrement it caused — was never reversed). Found via `stock_movements.created_by`
  blocking deletion of the leftover test user; fixed with a compensating `+1` adjustment
  movement (never a direct `UPDATE` to the trigger-maintained `quantity_in_stock`, per
  CLAUDE.md), then removed the synthetic ledger rows. Confirmed restored: both SKUs back to
  their correct pre-test quantity, with only their real, pre-existing "Stock received" rows
  remaining.

## Leads / Calling Lists module shipped (2026-10-06)

New `leads`/`lead_sets`/`lead_set_assignment_history` tables (`backups/20261006_lead_sets.sql`)
for sales-pitch cold-calling lists, kept deliberately separate from `customers` (a lead is
pre-sale/unconfirmed and the assignment/recycling model has no analog there) and deliberately
NOT routed through `lib/auth/redact.ts` (that system hides columns by role; what's needed here
is partitioning rows by who a Set is currently assigned to — a different axis).

A **Lead Set** is a named batch (e.g. "Golden Data", "Noida Data") assigned as a whole to one
staff member via `current_assignee_id`. Two reassignment modes: **transfer** (same Set, new
`current_assignee_id`, same leads/history visible to the new holder — including swapping
`activity_assignees` so the previous holder loses Activity Hub visibility into worked leads)
and **clone** (owner-only; a brand-new Set with copied contact fields only, no linked
activities, so it's a genuinely fresh list for cold-calling while the original stays intact).
A Set can also be seeded from existing `customers` rows (`from-customers`) for win-back-style
campaigns.

**Remarks and follow-up reuse the Activity Hub, not new tables.** Each lead lazily gets one
linked `activities` row (`related_type: 'lead'`) on its first remark or follow-up date — not
at import time, which would otherwise flood the Activity Hub and fire a notification storm on
a 500-row CSV import. A follow-up date is literally `activities.due_date` on that row, so the
existing `scan_activity_due_dates()` cron's due-soon/overdue notifications apply with zero
additional migration. A cloned (fresh-copy) lead starts with `activity_id = null`, which is
what makes "no history" true by construction rather than a special hide-rule.

Access: `isCurrentHolderOrManager()` (`apps/erp/lib/leads.ts`) gates every API route — an
employee only sees/works Sets currently assigned to them; manager/owner see and manage
everything. Mirrors the row-partition RLS pattern shipped three days earlier for Attendance
(`backups/20261005_attendance_core.sql`'s `is_manager_or_above()`), reused rather than
redefined, as defense-in-depth alongside the API-layer check (every route here runs on
`supabaseAdmin`, which bypasses RLS, so the API check is the real boundary).

New page key `leads` added everywhere the pattern requires it: `profiles.allowed_pages` /
`profile_page_actions` CHECK constraints, `ALLOWED_PAGE_KEYS`/`EDITABLE_PAGE_KEYS` in both
`/api/users` routes and `UserManager.tsx`, the sidebar nav entry, and a new "Leads" group in
the Page Access grid (Settings → Users & Access) — granted/edited exactly like any other page,
see **manage-users-and-access**.

CSV import (`BulkImportDialog.tsx`) auto-detects column headers against an alias list (handles
real-world quirks like "Hone" for Phone, "Email Id" for Email) and always shows an editable
mapping + preview before importing, rather than silently dropping unmatched columns — this was
a real bug hit on the first live import (a 578-row file imported with phone/email fields
empty because the exact-match version only recognized literal "Phone"/"Email" headers; fixed,
and the bad Set deleted).

Also added: a single-lead "Add Lead" entry point inside a Set (the common real case is a
referral — an existing lead mentions someone else mid-call), status + follow-up filters
(overdue/due today/upcoming/has-a-date/none) on the Set-detail leads list, and Rename/Delete
on Lead Sets (delete soft-deletes the Set and all its leads).

Documented in `docs/bible/modules/leads.md`, with cross-references added to
`docs/bible/rules/roles-permissions.md` and `docs/bible/processes/manage-users-and-access.md`.

### Deliberately not built yet
CSV export/download (an explicit security choice — reduces the risk of a departing employee
taking a list with them; the existing Customers page has no export either, so this isn't even
a feature regression), per-lead reassignment (Set-level only, matching every real example
given), and a dedicated stale-lead reminder cron beyond the generic due-date one.

## GST guided filing — COMPLETE (2026-10-12)
Full plan: `/Users/shishirchadha/.claude/plans/hey-i-want-to-hidden-pixel.md`. Decision record: `docs/decisions.md` (2026-10-12). Bible: `docs/bible/modules/finance-gst-reports.md`.
`/dashboard/gst` is ten ordered steps (GSTR-1: Zoho register, sales, invoice/customer checks, HSN & numbering, Zoho tax heads, approve, file & lock sales; GSTR-3B: purchases/ITC via 2B, approve, file & lock purchases), each tile green/yellow/red from one SQL function.

### Schema
Migrations `20261012_gst_guided_steps.sql`, `..._fixes.sql`, `20261012_gst_news_enriched.sql`: `gst_period_steps()`, `gst_gstr1_fingerprint()`/`gst_gstr3b_fingerprint()`, `gst_step_signoffs`, `gst_filings.snapshot_hash`, `gst_recon_lines.place_of_supply`, `gst_recon_imports.matcher_version`, `line_gst_rate_mismatch` check, news tables + `dispatch_gst_news()` + cron `gst-news-fetch`; bank checks and `gst_bank_credit_status()` dropped; RLS on all GST tables.

### Key invariants
- Approval = `snapshot_hash`; filing needs a matching approval and the ARN; no `force`. Approving GSTR-1 needs steps 1-5 green; approving 3B needs GSTR-1 filed and step 8 green.
- Sign-offs apply to steps 2, 3, 4, 8 only and never to blockers; fingerprint-scoped so new items un-sign.
- New GST tables must enable RLS in their own migration (service-role-only).

### Reminders
- `gst_news_config.dispatch_url` / `dispatch_secret` must be set once for the daily news cron to fire (it no-ops otherwise).
- An upload matched before 2026-10-12 shows step 5 yellow until it is Re-checked.
- The two RAM/SSD lines of DBI2026/27-00726 need `gst_rate = 18` (production data fix, handed to the owner).
- Outside GST scope but found unprotected (RLS off): `customer_credit_ledger`, `repair_job_counter`, `sale_refunds`.
- Disposable test owner `zz-gst-ui-test@example.com` is banned, not deleted (audit_log rows reference it).

### Verification
See the decision record. `npx tsc --noEmit` clean for apps/erp; a full `next build` was not run because the dev server was running.

### Not built
Live Zoho API pull and GSP/portal auto-submission (the approval hash and the `gst_recon_imports` source are the intended hooks); bank-credit reconciliation as an optional step; auto-acknowledging Zoho 'Void' rows as cancelled series numbers.



## 2026-10-13 — GSTR-1 portal JSON upload rejected: fixed against the Offline Tool's own code (needs a portal retry)

All four uploads of the ERP's GSTR-1 JSON on 11 Oct 2026 failed with "File could not be uploaded! Download the latest version of Offline tool…", including single-table files — so the fault was in what every file shares. The owner supplied the GST Offline Tool installer (`gst_offline_tool/`, a Windows Inno Setup package that is really a Node app); it was unpacked with `innoextract` and its JSON writer read (`utility/common.js`, `utility/returnStructure.js`, `service/offline.js`). `buildGstr1Json` now matches it: header `gstin, fp, version "GST3.2.4", hash "hash"` (no `filing_typ`, no `gt`/`cur_gt`); Table 12 rows `{num, hsn_sc, user_desc, desc (portal HSN-master description), uqc as the code only ("NOS"/"OTH", "NA" for services), qty, rt, txval, iamt, camt, samt, csamt}`; Table 13 `doc_det` carries `doc_typ`. The master is `apps/erp/lib/gst/hsn-master.json` (from the tool's `public/data/HSN.json`), served by `POST /api/gst/hsn-descriptions`. Not yet confirmed on the live portal.

**Update 2026-10-13:** the portal accepted the header/HSN/Documents/B2C-small files; B2B processed 22 of 25 invoices. The three dropped (726, 736, 741) were exactly those with CGST != SGST on a line (paise rounding). Fixed in `v_gst_outward_lines` (`supabase/migrations/20261013_gst_cgst_sgst_equal.sql`, applied) and zero-value B2B items are omitted. Owner to re-upload the B2B-only JSON and confirm 25 on the portal tile. Also noted: portal trade names differ from ERP names for 09ABBFV3056H1Z2 (portal "NEEV MOBILITY", ERP "VeroTrade LLP") and 09FPBPK2743M1ZJ (portal "Java Value", ERP "AKANKSHA KUMARI") — worth confirming the buyers.

## Leads module fixes and a permission carve-out (2026-10-13)

Three follow-ups from real usage after the module shipped (2026-10-06):

1. **Import crash on a real-world CSV**: a file with a genuinely blank row before
   its real header row (and ~700 blank trailing rows) made `BulkImportDialog`
   trust Papa's literal first line as the header, producing a batch of empty-
   string column names — rendering those into the mapping dropdown crashed the
   page, because Radix's `Select` explicitly forbids an empty-string item
   value. Fixed by parsing headerless (`header: false`, `skipEmptyLines:
   'greedy'`) and scanning for the first row with ≥2 non-blank cells as the
   real header (`extractHeaderAndRows()`), dropping blank-named columns and
   de-duplicating repeated ones. Also added a `customerno` phone alias (another
   real file used "CUSTOMER NO." as its phone column).
2. **Dialog width**: shadcn's `DialogContent` ships a built-in `sm:max-w-sm`;
   an unprefixed `max-w-2xl` override doesn't reliably beat it at the same
   breakpoint, which was clipping the mapping grid's right side on desktop.
   Fixed with `sm:max-w-2xl` (same variant, which tailwind-merge actually
   dedupes) plus a `max-w-[95vw]` mobile floor.
3. **Permission carve-out for "Add Lead"**: the owner wanted Sanjana able to
   add a referral lead without granting her the full Leads edit right.
   `POST /api/leads` (single-lead add only) now checks `hasPageAccess`
   instead of `canEditPage` — view access plus being the Set's current holder
   is enough to add, matching the accessory-vendor-creation exception in
   **business-rules**. Every other mutation (edit, delete, remarks, follow-up
   date, convert, Set rename/delete) still requires the edit grant. No DB
   change was needed since Sanjana already had view access; this was a pure
   authorization-logic change. Documented in `docs/bible/modules/leads.md`
   and the "Leads" section of `docs/bible/rules/roles-permissions.md`.
