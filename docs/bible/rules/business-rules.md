---
slug: business-rules
title: Business rules that must not be violated
kind: rule
audience: [owner, manager, employee]
routes: []
keywords: [rules, policy, invariant, must not, redaction, cost price, vendor, margin, approval, employee entry, immediately real, numbering, appointment number generation]
sources:
  - CLAUDE.md
updated: 2026-12-24
---

## Entries are immediately real — there is no owner-approval gate

When an employee records a stock-in or a sale, it is true in the system the
moment they submit it. Inventory moves at entry time. The owner's job is
**deferred bookkeeping** (attach a PO, generate an invoice), tracked by
**derived flags** — `asset_ledger.po_id IS NULL`, `sales.finalized` — never a
separate status column that a human has to remember to set and can drift out
of sync.

**Why:** an earlier version of this system had a two-stage capture →
owner-approves flow. It was reversed after real use — an approval gate meant
the stock/sold lists weren't trustworthy for real-time warranty lookups, and
it put the owner in the middle of every transaction.

## Cost, vendor, and margin are owner-only — with one narrow, deliberate exception

Employees never see purchase cost, vendor identity, or margin, anywhere in the
UI or an API response, for laptops/desktops/monitors/tablets.

**The one exception (2026-08-24, accessories only):** the vendor + unit price
captured at the moment someone *receives* accessory stock is visible to every
role, by deliberate owner decision — it helps staff who are physically
receiving a delivery know what they're looking at. This does **not** relax
anything about the formal PO-attach vendor/cost, which stays owner-only exactly
as before, and it does not extend to any laptop/desktop/monitor/tablet cost data
under any circumstance.

The employee-visible vendor **list** is also scoped: `vendors.supplies_accessories`
(owner-set) gates which vendors even show up for a non-owner — a laptop-only
vendor is never exposed to an employee, not even by name.

## Only the owner can

Attach units to a PO, generate invoices, edit SKU master data, manage vendors
(edit/delete/tag any existing vendor — see the accessory-vendor exception
above for the one thing an employee *can* do), manage dropdown-option lists.

**Repair job status/payment fields are the exception to "owner only":** they're
gated by the page's own edit grant, not owner-only — matching the general
principle that operational data entry is not an owner-exclusive act, only
cost/vendor/margin visibility is.

## Sale payments are an append-only ledger, not an editable field

`sales.amount_paid` / `payment_status` are **trigger-derived** from the sum of
`sale_payments` rows. Any role can record a new installment — an employee
taking a customer's 2nd or 3rd payment logs it themselves, the same
"immediately real" principle as the sale itself. Only the owner can delete/
correct an erroneous payment entry, or edit which payment account it was
recorded against.

**Never write `amount_paid`/`payment_status` directly from application code.**
If you're tempted to, you're looking for the wrong table — add a `sale_payments`
row instead and let the trigger do its job.

## Numbering always goes through the atomic RPC — never a manual counter

Asset numbers, PO numbers, invoice numbers, repair job numbers, rental agreement
numbers: each has its own RPC (`reserve_assets`, `generate_po_number`,
`increment_invoice_number`, `generate_repair_job_number`,
`generate_rental_agreement_number`). A client-side MAX-scan or manual increment can
race under concurrent use and hand out a duplicate number — the RPC can't.

Note the distinction a rental makes clear: `generate_rental_agreement_number` mints an
internal job number (`RNT-26-001`), while the *tax invoice* for that rental still comes
from `next_document_number()` like every other legal document. An internal reference
and a statutory number are never the same series.

## Asset numbers are a Purchase Order artifact, not proof a unit exists

A unit can be QC'd, sold, and returned entirely by `serial_number` before it
ever has a PO or an asset number — `asset_ledger.asset_number` stays `NULL`
from intake through QC through sale. It's only assigned when a real PO exists,
via `reserve_assets()`, called only from the PO-attach flow. **Never add an
asset-number requirement anywhere in the day-to-day QC/sell/service flow** —
QC and purchase-paperwork happen on independent schedules, and a unit is
routinely sold before its PO paperwork is ever touched.

## Tasks (Activities) never carry cost/vendor/margin

If a task's UI previews a linked business record (a sale, a PO, an asset), that
preview must come from the **existing redacted endpoint** for that record
(e.g. `/api/stock`), never a fresh, unredacted query written just for the task
preview.

## The two buying/payment entities are one business, not separate vendors

Digitalbluez and Techtenth are two payment/entity identities under one
business — not competitors, not separate companies with separate stock. See
**finance-gst-reports** for how this shows up in GST/invoicing.

## An upgrade is a trade-in, not a replacement (2026-11-23)

When a customer gives back a laptop they have used and buys a better one,
that is two deals: we **buy** the old one at a value we set and **sell** the
new one at full price. The old laptop's own sale is never cancelled (it
happened, and was usually GST-filed); its trade-in value becomes its cost for
its next sale (`asset_ledger.trade_in_value`, leaving `cost_price` as the
vendor purchase cost), and the value settles part of the new sale as a
`sale_payments` row on the non-cash account "Trade-in". The entity buying it
back is the new sale's entity. A replacement job is only for a faulty unit
swapped under warranty, where what was paid carries over. See
**take-a-trade-in**.

## Auto Check: the laptop never logs in, and nothing is pre-passed (2026-11-23)

The laptop being checked is identified only by a 6-letter code, and that code
can write only into its own `qc_agent_sessions` row (service-role only) —
`/q/[code]`, `/qc-test/[code]` and `/api/qc-agent/[code]/*` are the ERP's only
no-login write routes, and they never touch stock, SKUs or QC. Those are
written by the engineer's logged-in save through the unchanged
`/api/stock-intake` and `/api/asset-ledger/[id]/qc`. A warning, an unknown
(a check that couldn't run) or an unanswered guided check blocks the save until
it is answered or explicitly skipped, and a hard fail passes only with a written
reason. **Skipped checks (2026-12-03)** are never saved as passed: the save is a
partial QC (`qc_status = 'in_progress'`) that never promotes a unit — a new unit
stays QC pending (not sellable) until its QC is finished. The one exception: skipping only "Windows up to date" still counts as a pass. An existing SKU is matched on
price-relevant fields, never on every detected spec (exact matching would mint
duplicates). A serial already in our stock is never stocked in again: the run
only replaces that unit's QC report (re-QC is allowed for any unit physically
with us; a pass keeps it on sale, a fail makes it faulty). When several
machines carry the same BIOS serial, the network cards' MACs tell them apart. A
different machine is saved under its own serial (BIOS serial + "-" + the end of
a MAC, or its sticker serial), never as a repeat of the BIOS serial. See **auto-check**.

**Macs (2026-11-25)** follow the same rules with their own script
(`curl -L …/mac | bash`), which uses built-in macOS tools only — nothing is
installed on a Mac we're selling. The Mac's password, if given, is used by
sudo on the Mac and never sent. An Activation Lock (Find My) is a hard fail.
Mac SKUs match by their A-number.

**Resembling SKUs (2026-11-25):** before creating a SKU, Auto Check looks for one
with the same machine and configuration under a weaker name and, by default,
merges it into an Auto Check-named SKU (photos, listing and URL, price, stock,
units and history all move). Whoever runs Auto Check may do this. It is the only
non-owner merge, and it is limited to the SKU that run matched.

**Shop pen drives (2026-12-03):** a pen drive's key (`db\key.txt`) can only
*start* an Auto Check run: QC for entry, check only, or troubleshoot. It never
saves stock or QC. Keys are per stick, revocable, and stored hashed. A pen-drive
troubleshoot run applies only the safe fixes by itself; network reset and
Windows updates still need the Fix button. See **pen-drive**.

**A pen drive is checked before it is used (2026-12-22):** after copying, the
writer reads every big file back from the stick and compares it with the office
server's checksums. A stick that loses data is refused: a fake "128 GB" stick
looks fine but can't start a laptop. See **pen-drive**.

**A pen drive keeps itself current (2026-12-24):** whenever the pen drive's menu
runs online, it replaces the stick's small files (the installer and the scripts)
with the ERP's current ones. It never touches the key, the Wi-Fi, the Office
edition or the Windows files. See **pen-drive**.
Each run started from the stick records what was refreshed (file names only),
and its run page shows it.

**Driver library (2026-12-04):** maker drivers a laptop installed OK are kept
per model on the office server and carried by pen drives. Only the makers' own
download hosts are accepted, the server re-downloads and verifies each file
itself, and every laptop re-checks it against the maker's catalog before
installing. When a run is saved, the laptop removes the hidden Auto Check items
(not the DB account or the shop Wi-Fi). See **auto-check**.

**No leftovers on a sold laptop (2026-12-04):** no script, key or command of ours
may stay on a laptop (company contracts, data security). The pen drive's first
sign-in, or the cleanup on Save, removes the key, the setup, driver and Office
folders, Windows' saved setup answers and automatic sign-in. Only the DB account
and the shop Wi-Fi stay. See **pen-drive**.

**Firmware is never flashed without a person (2026-12-01):** Auto Check installs
missing drivers (Windows Update, and the maker's own catalog on Lenovo, HP and
Dell) on its own,
but a BIOS or firmware update only when someone ticks it on the review screen;
the laptop first checks the charger is in, the battery is at least 30%, and
pauses BitLocker. Windows updates are only listed, never installed. Every
maker download (Lenovo, HP, Dell) is checked against the maker's published
checksum.

**A customer's computer is diagnosed before anything changes (2026-12-02):**
Troubleshoot reads a repair-job or walk-in computer and changes nothing until
the technician presses Fix. Only a fixed list of fixes exists, and only ones
the diagnosis proposed can be sent. A troubleshoot run is never stocked in,
QC'd or merged, and saving it to a repair job only adds to the job's notes.

## A shared document link opens one document, nothing more (2026-11-24)

A PI, quotation, invoice, credit note or purchase order sent on WhatsApp is a short link, `digitalbluez.com/d/<code>`.
The code (`document_share_links`, service-role only, 30 days) is the only
credential and opens exactly that one PDF through a fresh 10-minute signed URL;
the page shows only the document's title. See **assistant** → WhatsApp links.

## Lead Bank: one number lives once, do-not-contact is permanent (2026-12-23)

Every prospect number is stored once (`lead_contacts.phone_norm`), and contacts
enter only through `ingest_lead_contacts()`. Each outcome is a `lead_touches`
row, and a trigger moves the lead's status and its rest period; app code never
writes those. A do-not-contact or wrong number is kept as a sha256 hash that
outlives an erase, and every import and draw checks it. Every fetch is started
by a person (no scheduled jobs). Logged-in platforms are never scraped, and
Justdial/IndiaMART are never a source. Callers never see where a lead came from
(source, found-on page, website link); only managers and the owner do. See
**lead-bank**.

## API-layer role enforcement, not RLS, not middleware

Almost every route uses the Supabase service-role client, which bypasses RLS
entirely — so a tightened RLS policy alone would not close an exposure. There
is also no `middleware.ts`. The real boundary is `lib/auth/session.ts` +
`lib/auth/redact.ts`, checked inside each route handler. Page-level guards
(`RequireOwner`) are UX only, never the actual security boundary — see
**roles-permissions**.

## A SKU has one selling price (2026-10-16)

`sku_master.web_price` and `selling_price_default` are always the same number.
`PUT /api/sku-master/[id]` and the Price Board write both together and reject a
price that is not a number, is zero or negative, or is above ₹10,00,000. A
blank web price clears only the web price. Bulk repricing is staged and
reviewed before it goes live, a price below cost or the owner's minimum margin
needs an explicit confirmation, and any published batch can be undone. See
**use-the-price-board**.

## Attendance invariants (2026-10-03)

- **`staff` is the roster and it is NOT the login list.** Most staff have no account;
  `staff.profile_id` is NULL for them. `staff` is additive —
  `custom_options.staff_names` (behind `sales.sold_by` and `expenses.paid_by_staff`) is
  deliberately unchanged and was never migrated. `staff.legacy_staff_name` records a
  mapping for a possible future consolidation and nothing reads it today.
- **A "day" is the IST calendar day**, stamped onto `attendance_punches.work_date` by
  trigger, never computed in application code and never from `current_date`. A
  punch-out inherits its open punch-in's day, so a post-midnight punch-out closes the
  previous evening. It cannot be a generated column — `AT TIME ZONE` is `STABLE`, not
  `IMMUTABLE`.
- **Punches are append-only.** A correction is a new row plus a void on the one it
  replaces; rows are never edited or deleted. `attendance_days` is derived from the
  punch log by `recompute_attendance_day()` — never write its derived columns from
  application code, insert a punch instead. Same posture as `sale_payments` →
  `sales.amount_paid`.
- **`status_source` gates recomputation.** Status is only recalculated while it reads
  `'derived'`, so a manual correction, approved leave, holiday or week-off is never
  silently undone by a later punch or the nightly scan. The derived minute columns
  refresh regardless.
- **Late / early-exit / overtime are minute columns, not statuses** — "present but 40
  minutes late" has to be representable.
- **Overdue and missing-punch-out are derived, never stored.**
  `missing_out_notified_at` is a cron dedup marker only. `scan_attendance_days()` never
  writes a punch, the same way `scan_rental_cycles()` never writes a `sales` row.
- **Office-IP enforcement fails OPEN** when switched on with no active range, so a
  configuration slip cannot lock the shop out; and it is a deterrent, not a guarantee —
  see **configure-office-punch-networks**.
- **No payroll output.** This module records attendance; it does not compute money.

See **attendance**.
