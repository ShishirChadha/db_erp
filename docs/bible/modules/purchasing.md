---
slug: purchasing
title: Purchasing (Purchase Orders & Purchase Invoices)
kind: module
audience: [owner, manager]
routes: [/dashboard/purchase-orders, /dashboard/purchase-invoices, /dashboard/purchases]
keywords: [purchase, po, purchase order, kharidna, vendor bill, purchase invoice, stock intake, reserve assets, move unit, edit po, correct po]
sources:
  - apps/erp/app/api/purchase-orders/**
  - apps/erp/app/api/purchase-invoices/**
  - apps/erp/lib/purchase-utils.ts
updated: 2026-12-13
---

## What this covers

Formal purchasing paperwork — Purchase Orders (line items, vendor, quantities)
and Purchase Invoices (the vendor's bill against one PO). This is
owner/manager territory; it's the deferred bookkeeping side of purchasing, not
the operational "stock just arrived" side (see **live-stock-qc** and
**accessories** for that — units and quantity can enter the system, be QC'd,
and even be sold before a PO is ever attached to them).

There's also `/dashboard/purchases` — labelled "OLD Purchase IN" in the nav —
a legacy pipeline kept read-visible for historical data, not the active flow.

## Key concepts

- **`purchase_orders` / `purchase_order_items`** — the PO itself and its line
  items. A line item for a serialized category (laptop/desktop/monitor/tablet)
  reserves specific `asset_ledger` rows via the `reserve_assets()` RPC; a line
  item for a fungible/quantity-only category (most accessories) is just a
  `quantity = N` row, no per-unit reservation.
- **Attaching units/backlog to a PO** (`from-intake`, `from-accessory-stock`,
  `attach-units`, `attach-accessory-stock`) is how units/quantity that
  entered via employee intake or accessory receipt get their formal
  paperwork retroactively — either onto a brand-new PO or an already-created
  one, so one vendor invoice covering a laptop and an accessory can end up
  as two lines on one PO. Accessory receipts are picked individually by entry
  date (plus a quantity), so only the delivery on a given bill is attached.
  See **attach-units-to-po**.
- **Correcting a PO after creation** (wrong quantity/price/GST/vendor/HSN,
  or a unit that landed on the wrong PO entirely via `move-unit`) — see
  **po-corrections**. Line order is `line_item_number`: drag the grip on the
  New PO wizard or a PO's page to reorder (the PO page saves through
  `PUT /api/purchase-orders/[id]/items/order`, renumbering only).
- **Purchase Invoice** — the vendor's actual bill, stored as an `invoices` row
  with `invoice_type = 'purchase'` and a single `po_id`: **one Purchase Invoice
  per PO** (`POST /api/purchase-invoices` returns 409 for a second one), and
  `invoices.invoice_number` is unique across *all* invoices, so one vendor bill
  number can't be entered on several POs. When one bill covers units raised on
  several POs (e.g. intake units attached to POs in separate selections),
  consolidate first — **Move** each serialized unit onto one PO (`move-unit`),
  delete the emptied POs — then raise one Purchase Invoice. Selecting all of a
  bill's intake units together when raising the PO avoids this. This is where
  GST input credit tracking lives. Once generated, an
  invoice is a frozen snapshot — a later PO correction never retroactively
  updates it (**po-corrections**' already-invoiced guard).

## Trade-ins are purchases from a customer, without a PO (2026-11-23)

A laptop taken from a customer in part-payment is bought without a vendor or
PO: the value is its cost (`asset_ledger.trade_in_value`), recorded on the
`trade_ins` row rather than a `purchase_orders` row. A laptop new to us
(`from_trade_in`) is refused by `from-intake`/`attach-units`, since no vendor
PO will ever exist. A laptop we sold and took back keeps needing its original
purchase PO as usual: that PO's price is `cost_price` for its first sale, and
it never overwrites the trade-in value used for the next one. See
**take-a-trade-in**.

## A bill booked by DB (2026-12-04)

The owner can send DB a vendor's bill (PDF or photo). On his tap she runs the
same chain a person would:
1. register the vendor if new
2. create SKUs for new accessories
3. receive the quantity items
4. make one PO (laptops must already be in stock by serial)
5. record its Purchase Invoice with the bill attached

All of it runs with his own session. See **assistant** → *Purchase bills*.
Purchase Invoices now also accept a GST total of 0, for non-GST bills.

## Related

**receive-stock**, **attach-units-to-po**, **po-corrections**,
**finance-gst-reports** (for GST input-side treatment), **business-rules**
(asset numbering is a PO artifact, never an inventory-existence requirement).
