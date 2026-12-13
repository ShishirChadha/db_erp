-- Quotation/PI lines keep the order the user arranges them in (drag to reorder
-- in the entry form). Before this, lines were read back by created_at, which is
-- identical for every line inserted in one statement, so the order wasn't
-- guaranteed. Additive: existing documents are numbered in their current
-- read order (created_at, then physical insert order).
alter table public.sales_document_items
  add column if not exists sort_order integer not null default 0;

with numbered as (
  select id, row_number() over (partition by sales_document_id order by created_at, ctid) - 1 as rn
  from public.sales_document_items
)
update public.sales_document_items s
   set sort_order = n.rn
  from numbered n
 where s.id = n.id and s.sort_order is distinct from n.rn;

create index if not exists sales_document_items_doc_order_idx
  on public.sales_document_items (sales_document_id, sort_order);
