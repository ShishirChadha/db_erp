-- document_share_links also carries purchase order PDFs (PO page -> WhatsApp to
-- the vendor). Additive: an optional po_id, and every link must still point at
-- one of its targets.
alter table public.document_share_links
  add column if not exists po_id uuid references public.purchase_orders(id) on delete cascade;
create index if not exists document_share_links_po_idx
  on public.document_share_links (po_id) where po_id is not null;
alter table public.document_share_links drop constraint if exists document_share_links_target_check;
alter table public.document_share_links
  add constraint document_share_links_target_check
  check (document_id is not null or customer_id is not null or invoice_id is not null or po_id is not null);
-- Still service-role only.
revoke all on public.document_share_links from anon, authenticated;
