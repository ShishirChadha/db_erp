---
slug: sales-invoicing
title: Sales, Invoicing & Quotations
kind: module
audience: [owner, manager, employee]
routes: [/dashboard/sales, /dashboard/invoices, /dashboard/quotations, /dashboard/entry/sell]
keywords: [sale, sell, invoice, gst invoice, quotation, billing, bech, invoice number, DBI, sales ledger]
sources:
  - apps/erp/app/api/sales/**
  - apps/erp/app/api/sales-entry/**
  - apps/erp/app/api/invoices/**
  - apps/erp/lib/sales-entry.ts
  - apps/erp/lib/invoice-finalize.ts
updated: 2026-12-30
---

## What this covers

Recording a sale (**sell-a-unit**), taking/tracking payments
(**record-a-part-payment**), and separately, raising the formal paperwork —
a GST invoice or quotation (**raise-a-gst-invoice**).

## Sale vs. invoice — two different moments

A **sale** is real the instant it's recorded — stock decrements, the customer
owes what they owe, immediately (see **business-rules**). An **invoice** is
the formal GST document, generated whenever the owner gets to it, and can
combine multiple sales/line-items into one document. `sales.finalized` tracks
whether this has happened — it's derived from the relationship, never a
separate status a human has to remember to flip.

## Numbering

Invoice numbers continue the DBI series (e.g. `DBI2026-681` for FY 2026-27),
generated only via `generate_po_number`-style atomic RPCs
(`increment_invoice_number`/`next_document_number`) — never a client-side
guess. See **business-rules**.

Entry forms (New Invoice, New Quotation/Proforma) show the *next* number as a
read-only preview — `peekDocumentNumber()` in `lib/sales-documents.ts`, served
by `GET /api/invoices/next-number` and `GET /api/sales-documents/defaults`. It
reads the counter without incrementing it, so an abandoned form burns no
number; the real number is still minted atomically on save. An entity in Zoho
transition mode (`invoicing_mode = 'external'`) can't mint invoice numbers from
the manual form at all — see **raise-a-gst-invoice**.

## Sharing an invoice on WhatsApp

The invoice page's **WhatsApp** button (and the WhatsApp icon next to the
Bill To phone) works like the Quotation/PI one: `POST /api/invoices/[id]/share`
(anyone with `invoices` page access, same as the PDF download) renders the
PDF, stores it in the private `documents` bucket behind a 30-day
`digitalbluez.com/d/<code>` link (`document_share_links.invoice_id`) and
returns **Send to <customer> (<phone>)** — the invoice's phone, else the
customer record's — plus **Choose chat** and **Copy link**. The message names
the invoice (or credit note), its total and signs off with the issuing entity.
Nothing is sent until someone presses send in WhatsApp.

## Payments are an append-only ledger

`sale_payments` — any role can add an installment; only the owner can delete/
correct one. `sales.amount_paid`/`payment_status` are trigger-derived, never
written directly. See **record-a-part-payment**.

## Rental charges are sales rows too

Rentals add a fourth row-kind discriminator to `sales`: `rental_agreement_id` (plus
`rental_period_start`/`rental_period_end`), alongside `asset_ledger_id`,
`accessory_id` and `repair_job_id`. A rent charge is an ordinary sale — same payment
ledger, same part-payments, same multi-item invoice combining.

Two things distinguish it. A **rent charge** leaves `asset_ledger_id` NULL (it is pure
revenue, and filling it in would make the rented unit read as sold and charge its whole
purchase cost against one month of rent), and it invoices as `item_type = 'rental'`
with **SAC 997315** rather than a goods HSN, because renting goods is a supply of
service. A **rent-to-own buyout** does carry `asset_ledger_id` and is billed as the
ordinary unit sale it is. See **rentals**.

Every invoice generated from sales (`lib/invoice-finalize.ts`, which also backs repair
jobs and rentals) snapshots the customer's billing address into `customer_address` and
their shipping address into `shipping_address`. The PDF's Ship To falls back to billing
when it's blank, and a later edit to the customer never rewrites an issued invoice. See
**manage-customers**.

Moving an invoiced sale to a different customer is the one path that re-snapshots an
invoice's customer: Edit Sale asks whether to move the invoice too, allowed only once
every sale on it has the new customer (owner, month not filed or locked). See
**edit-or-correct-a-sale**.

## Trade-ins are payments, not sales (2026-11-23)

When a customer gives back their old laptop towards a new one (an upgrade), the
new laptop is a normal sale at its full price and the old laptop's value is a
`sale_payments` row on the non-cash account **Trade-in**, so the sale shows paid
while only the difference reached a bank. The old laptop's own sale is never
voided. That payment row is locked (edit/delete refused) and a sale carrying a
trade-in can't be voided until the owner undoes the trade-in. The Sell form's
response now also returns each saved sale's total and amount paid, used to
offer the trade-in straight after the sale. See **take-a-trade-in**.

## Searching the Sales Ledger (2026-12-29)

The search box finds a sale by the customer's name as saved on the sale **or** the
customer's current name/contact person, the asset, serial or invoice number, an
exact amount ("45000"), the item's SKU code or description (a unit's purchased or
current SKU), a repair job number, or a pasted Sale ID. That one rule lives in the
database (`sales_matches_search`), and the list, the stat cards and the total under
the table all use it, so a search's total always covers exactly the rows it shows.

Each page of the ledger is one call to the database (`sales_ledger_page`, and
`sales_ledger_stats` for the cards and total) instead of a chain of lookups. Every
lookup is a trip through the tunnel to the office server, so the chain was most of
a search's wait, and a broad term like "lenovo" used to fail outright. Stock, Live
Stock and Sold Stock work the same way (`stock_page`). These functions only gather
rows; the API route still decides what is shown (current customer name for
unfinalized sales, effective SKU, invoice mode, what employees may see).

## Replacements in the Sales Ledger (2026-12-30)

A Replacement Job voids the old laptop's sale and carries what was paid on it
into one payment row on the new laptop's sale, so the ledger on its own could
not say which laptop went back, what it was sold for, or how much was new
money. `GET /api/sales/[id]/replacement` reads the job from either side, and
the detail pane shows it:

- On the new laptop's sale, **Replaced**: job number and date, the old laptop
  (model, SN, link to its voided sale), its price (base + GST), its invoice,
  the amount carried over (with the date it was first paid), each top-up with
  its date and account (the new sale's payments beyond the carry-over), any
  balance still due, and the difference in price and GST.
- On the old laptop's voided sale, **Replaced By**: the job, the new laptop and
  its price, and the top-up.
- **GST** on both: what the old invoice still needs. It is still live after
  the void, so unless it was credited or re-billed both bills land in GSTR-1.
  Month not filed: re-bill it (Zoho, then **Move** from right here, owner) or
  credit it. Month filed: a credit note for the old invoice, then invoice the
  new laptop at full price. It also flags an invoice that was re-billed but
  still carries the returned laptop's line, and a free like-for-like swap
  (₹0 new sale), where the original invoice normally stands.

## Related

**sell-a-unit**, **raise-a-gst-invoice**, **record-a-part-payment**,
**finance-gst-reports**, **customers-vendors**.
