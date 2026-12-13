-- Invoice lines keep the order arranged in the manual invoice form (drag to
-- reorder). Nullable on purpose: only that form writes it (0..n on save).
-- Lines written elsewhere -- sale-generated invoices, Add Charge, HSN splits,
-- imports, credit notes -- leave it NULL and sort after the arranged lines in
-- the order they were added (readers order by sort_order NULLS LAST, created_at),
-- which is exactly how every existing invoice already reads. No backfill needed.
alter table public.invoice_items
  add column if not exists sort_order integer;
