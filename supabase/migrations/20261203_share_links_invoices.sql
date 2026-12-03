-- document_share_links also carries invoice PDFs (Invoice -> WhatsApp), which
-- are `invoices` rows, not `sales_documents`. Additive: an optional invoice_id,
-- and every link must still point at one of the three targets.
alter table public.document_share_links
  add column if not exists invoice_id uuid references public.invoices(id) on delete cascade;
create index if not exists document_share_links_invoice_idx
  on public.document_share_links (invoice_id) where invoice_id is not null;
alter table public.document_share_links drop constraint if exists document_share_links_target_check;
alter table public.document_share_links
  add constraint document_share_links_target_check
  check (document_id is not null or customer_id is not null or invoice_id is not null);
-- Still service-role only.
revoke all on public.document_share_links from anon, authenticated;
