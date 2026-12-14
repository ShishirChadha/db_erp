-- Trade-in accessories (owner, 2026-12-14): the charger/bag/etc. that come back
-- with a traded-in laptop go back into stock with it. One entry per accessory
-- SKU: [{ "sku_id": uuid, "quantity": int, "description": text }]. Undoing
-- the trade-in takes the same quantities back out. accessories_included stays
-- the free-text line printed on the buyback slip.
alter table public.trade_ins
  add column if not exists accessories_returned jsonb not null default '[]'::jsonb;
