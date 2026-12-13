---
slug: create-a-quotation-or-proforma
title: Creating a Quotation or Proforma Invoice
kind: process
module: sales-invoicing
audience: [owner, manager, employee]
routes: [/dashboard/quotations, '/dashboard/quotations/[id]', /dashboard/entry/sell]
keywords: [quotation, proforma, proforma invoice, estimate, price quote, rate quote, daam batana, quote dena, valid until, convert to sale, non-committal offer]
sources:
  - apps/erp/app/dashboard/quotations/page.tsx
  - apps/erp/app/dashboard/quotations/[id]/page.tsx
  - apps/erp/components/SalesDocumentForm.tsx
  - apps/erp/components/LineReorder.tsx
  - apps/erp/app/api/sales-documents/route.ts
  - apps/erp/app/api/sales-documents/[id]/route.ts
  - apps/erp/app/api/sales-documents/defaults/route.ts
  - apps/erp/lib/sales-documents.ts
  - apps/erp/app/api/sales-entry/route.ts
  - apps/erp/lib/documents/renderSalesDocumentPdf.ts
  - supabase/migrations/20261213_sales_document_item_order.sql
updated: 2026-12-13
---

## What this is

A non-committal price offer (**Quotation**, with an optional Valid Until date)
or a provisional-not-tax document (**Proforma Invoice**) sent to a customer
before any real sale happens. Neither ever touches inventory or mints a real
invoice number — only converting a line to a sale does that.

## Who can do this

**Viewing** the Quotations & Proforma Invoices list/detail pages needs the
`quotations` page grant (owner always has it; manager/employee need it
granted via allowed_pages in Settings → Users & Access). **Creating, editing,
and status changes** need the `quotations` **edit** grant — the same
per-page edit model every other module uses, so this isn't owner-exclusive.

## Steps

1. Open **Quotations & Proforma Invoices** (`/dashboard/quotations`) and
   pick the Quotations or Proforma Invoices tab.
2. Click **New Quotation** / **New Proforma Invoice**.
3. Choose the entity (Digitalbluez / Techtenth / Cash — determines GST
   treatment). Directly below it the form shows the **number this document
   will get** (e.g. `PI2026/27-00059`). That is only a read-only peek
   (`peekDocumentNumber()`, shared with New Invoice) at the
   entity's counter (`GET /api/sales-documents/defaults`) — nothing is
   reserved, so **Cancel leaves no trace in the database and burns no
   number**. The real number is minted atomically on Save; if someone else
   saved first in the meantime you get the next one and a message saying so.
   Then pick or quick-add the customer, and for a quotation optionally set
   Valid Until. Once a customer is picked, **Bill To** shows
   their billing address (read-only) and **Ship To** is prefilled from their
   saved shipping address — edit it for this document only, or leave it
   blank to ship to the billing address. Both are snapshotted onto the
   document (`customer_address` / `shipping_address`), and the PDF prints
   them side by side.
4. Fill the **Item Table** (Zoho-style: Item Details / Quantity / Rate / Tax /
   Amount). Type in the "add an item" box to pull a SKU (auto-fills
   description, HSN, the SKU's default selling price, and 18% GST) or click
   **Add New Row** for a free-text line.
   - **Reorder lines** by dragging the grip (⋮⋮) at the left of a line up or
     down (mouse or touch; the dialog scrolls when you drag near its edge, Esc
     cancels), or focus the grip and use the arrow keys (`components/LineReorder.tsx`,
     shared with the invoice form). The order is saved as
     `sales_document_items.sort_order` (the line's position on save) and is the
     order the view and the PDF print. Lines saved before 2026-12-13 were
     numbered in their existing order.
   - For a **GST-registered entity** (Digitalbluez) each line shows an
     **HSN/SAC** field under the item — **mandatory** (the form and both
     POST/PATCH routes reject a line without it) — plus a **Tax** dropdown, and
     the rate as **two linked boxes: before GST and incl. GST**. Type either one
     per line and the other fills in, so tax-paid and pre-tax prices can be mixed
     on one document. The server always stores the pre-GST `rate`; a price typed
     incl. GST stays fixed if that line's GST % is changed afterwards (the
     pre-GST rate is re-derived). (This replaced a document-wide "Amounts are Tax
     Exclusive / Inclusive" switch; an old autosaved draft in Inclusive mode is
     converted on restore.)
   - In every case each line shows its own **Base**, **CGST + SGST**
     (customer in the entity's state) or **IGST** (other state), and
     **Total**; the Amount column is the GST-inclusive total and the totals
     box splits CGST/SGST or IGST. The place of supply comes from
     `GET /api/sales-documents/defaults?customer_id=…` using the same rule
     as save (GSTIN prefix → customer state_code → entity state), and the
     math mirrors `computeLineGst()`, so the form shows what gets stored.
   - For a **non-GST entity** (Techtenth/Cash) HSN, Tax and the incl.-GST box are
     hidden — the rate is simply what the customer pays (Bill of Supply).
5. **Notes** and **Terms & Conditions** start prefilled with the entity's
   defaults from Settings → Business Profiles (see
   **manage-business-profiles**); edit freely. Save — this mints the number
   and computes subtotal/GST/grand total server-side.
6. From the document's detail page, move it through **Mark Sent / Mark
   Accepted / Mark Rejected / Void**, and preview/download/email/print the
   PDF. **WhatsApp** (toolbar, or the icon next to the customer's phone)
   calls `POST /api/sales-documents/[id]/share` — the same
   `shareSalesDocument()` the assistant uses: PDF to the private `documents`
   bucket, a 30-day digitalbluez.com/d/<code> link, and pre-filled wa.me links
   (**Send to <customer>** on the document's own mobile number, **Choose chat**,
   **Copy link**). Nothing is sent automatically; the message signs off with the
   issuing entity (Techtenth or Digitalbluez). Needs `quotations` page access.
7. **Clone** opens the same New form prefilled from the document (entity,
   customer, Ship To, line items, notes/terms; Valid Until left blank).
   Change anything, then Save (new number, new draft) or Cancel (nothing
   created). New, Edit and Clone all use one dialog
   (`SalesDocumentEditorDialog`).

## Unsaved work is protected

The New / Edit / Clone dialog (`SalesDocumentEditorDialog`) never loses typing
to a stray click: clicking outside does nothing, and Esc or Cancel asks "Discard
this unsaved …?" once anything has been entered (customer, lines, Ship To,
validity, or Notes/T&C changed from the defaults). While there's input, the form
autosaves to that browser (`localStorage` key `salesdoc-draft-<type>-new` /
`-edit-<id>` / `-clone-<id>`), and the next open offers **Restore** / **Discard**.
Closing or refreshing the tab with unsaved input shows the browser's leave-page
warning. The draft is cleared on save or confirmed discard. It is per-browser
only: a draft started on the laptop isn't visible on the phone.

## Converting a line to a real sale

Each line item has its own **Convert →** action. Clicking it opens **New
Entry → Sell** in a new tab, pre-filled with the document's customer, the
line's rate and GST%, and (for a SKU line) a search prefill — converting is
really just handing off to the normal Sell flow with the numbers already
typed in. Submitting that sale marks the source line `converted = true` and
links it to the new `sales` row; this update happens best-effort *after* the
sale succeeds, so a failure here never blocks or undoes the sale itself.

Lines can be converted independently, at different times — nothing forces
converting a whole document at once. The list page shows a running
"N / M converted" count so partially-converted documents are visible at a
glance.

Since the handoff lands in the normal Sell flow, a converted line can also be
marked as a GST exclusion (sample/gift/etc.) there like any other sale — see
**finance-gst-reports** — though that would be unusual for a line that came
from a priced quotation.

If the customer is upgrading and gives their old laptop, convert the line as
usual, then use **Add trade-in** on the Sell form's success banner (2026-11-23,
see **take-a-trade-in**). The PI itself has no trade-in line.

## Editing constraints

Customer/entity/line items can only be edited while the document is still
`draft` or `sent` **and** no line has been converted yet. Once either
condition no longer holds (status moved past draft/sent, or even one line
converted), the PATCH route rejects the edit with a 409 — the detail page
hides the Edit button in that case too. The fix is to **void the document
and create a fresh one**, preserving the original exactly as it was
sent/quoted. Status changes, notes, and terms/valid-until stay editable
regardless of conversion state.

## Common mix-ups

- **"I can't edit this quotation anymore."** — Check whether any line was
  already converted, or the status moved past draft/sent; either one locks
  content edits. Void it and start a new one instead of fighting the error.
- **"Converting a line didn't create an invoice."** — It only creates a
  `sales` row, same as any other sale — the GST invoice is separate,
  deferred paperwork (see **raise-a-gst-invoice**).
- **"Can I convert different lines to different customers?"** — No; the
  Convert action always uses the document's own single customer, prefilled
  into the Sell page.
