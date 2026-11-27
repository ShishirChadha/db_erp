-- document_share_links also carries customer ledger PDFs (Customers -> Ledger ->
-- Share on WhatsApp), which belong to a customer, not a sales_documents row.
-- Additive: document_id becomes optional, a customer_id is added, and every
-- link must still point at one of the two.
alter table public.document_share_links alter column document_id drop not null;
alter table public.document_share_links
  add column if not exists customer_id uuid references public.customers(id) on delete cascade;
create index if not exists document_share_links_customer_idx
  on public.document_share_links (customer_id) where customer_id is not null;
alter table public.document_share_links drop constraint if exists document_share_links_target_check;
alter table public.document_share_links
  add constraint document_share_links_target_check check (document_id is not null or customer_id is not null);
-- Still service-role only.
revoke all on public.document_share_links from anon, authenticated;
