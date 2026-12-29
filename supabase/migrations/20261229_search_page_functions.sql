-- One database trip per Sales Ledger / Stock page (owner, 2026-12-29).
--
-- Why: the ERP runs on Vercel (bom1) and the database on the office ProDesk, so
-- every query is a ~60 ms trip through the tunnel, while the queries themselves take
-- under 5 ms. A Sales Ledger search made ~8 trips in a row (search lookups, the
-- list, then 3 rounds of enrichment) and Stock ~6. These functions return the page's
-- rows AND every related row the page shows in one call; the API routes keep all the
-- business logic (effective SKU, customer summary, invoice mode, redaction) in JS.
--
-- They also fix broad searches: the old routes put every matching SKU/unit id into
-- the request URL (`asset_ledger_id.in.(...)`), and "lenovo" or "a" made it too long
-- (Sales 400 "fetch failed" / Stock 500 "Bad Request"). The matching now happens here.
--
-- sales_matches_search is the ONE definition of "this sale matches the search box",
-- used by the list, the stat counts and the totals, so they can't disagree (the old
-- sales_ledger_sum matched fewer fields than the list, e.g. not SKU text).
--
-- Service-role only, like every other report/search function (no caller check inside).
-- Idempotent.

create or replace function public.sales_matches_search(s public.sales, p_term text, p_with_customer boolean)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(
    p_term is null or p_term = ''
    or s.customer_name ilike '%' || p_term || '%'
    or s.asset_number ilike '%' || p_term || '%'
    or s.serial_number ilike '%' || p_term || '%'
    or s.invoice_number ilike '%' || p_term || '%'
    -- the customer's CURRENT name/contact (the row's customer_name is a snapshot);
    -- skipped when the ledger is already pinned to one customer
    or (p_with_customer and exists (
      select 1 from customers c
       where c.id = s.customer_id
         and (c.customer_name ilike '%' || p_term || '%' or c.contact_person ilike '%' || p_term || '%')))
    -- "the 45000 sale": a plain amount matches sale_total exactly
    or s.sale_total = (case when btrim(p_term) ~ '^\d+(\.\d{1,2})?$' then btrim(p_term)::numeric end)
    -- item text: an accessory's own SKU, or a unit's as-purchased or current SKU
    or (s.accessory_id is not null and exists (
      select 1 from sku_master k
       where k.id = s.accessory_id
         and (k.full_sku_code ilike '%' || p_term || '%' or k.sku_description ilike '%' || p_term || '%')))
    or (s.asset_ledger_id is not null and exists (
      select 1 from asset_ledger a
        join sku_master k on k.id = a.sku_id or k.id = a.current_sku_id
       where a.id = s.asset_ledger_id
         and (k.full_sku_code ilike '%' || p_term || '%' or k.sku_description ilike '%' || p_term || '%')))
    -- a repair job number (RPR-26-100) finds its parts/labour sales
    or (s.repair_job_id is not null and exists (
      select 1 from repair_jobs j where j.id = s.repair_job_id and j.job_number ilike '%' || p_term || '%'))
    -- a pasted Sale ID
    or s.id = (case when btrim(p_term) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then btrim(p_term)::uuid end),
    false)
$$;

-- The Sales Ledger page: matching rows (sorted, paged) + every lookup the page
-- shows, in one jsonb. p_sort is a native column name (see NATIVE_SORT_COLUMNS in
-- app/api/sales/route.ts) or null for "newest entered first"; p_limit null = all
-- rows (a derived-column sort, which the route sorts and pages in JS).
create or replace function public.sales_ledger_page(
  p_voided boolean,
  p_payment_status text default null,
  p_payment_status_ne text default null,
  p_payment_account text default null,
  p_finalized boolean default null,
  p_customer_id uuid default null,
  p_date_from date default null,
  p_date_to date default null,
  p_search text default null,
  p_sort text default null,
  p_sort_asc boolean default true,
  p_offset integer default 0,
  p_limit integer default null
)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  with matched as (
    select s, row_number() over (order by
        case when p_sort = 'effective_sale_date' and p_sort_asc then s.effective_sale_date end asc,
        case when p_sort = 'effective_sale_date' and not p_sort_asc then s.effective_sale_date end desc,
        case when p_sort = 'sale_total' and p_sort_asc then s.sale_total end asc,
        case when p_sort = 'sale_total' and not p_sort_asc then s.sale_total end desc,
        case when p_sort = 'payment_status' and p_sort_asc then s.payment_status end asc,
        case when p_sort = 'payment_status' and not p_sort_asc then s.payment_status end desc,
        case when p_sort = 'amount_paid' and p_sort_asc then s.amount_paid end asc,
        case when p_sort = 'amount_paid' and not p_sort_asc then s.amount_paid end desc,
        case when p_sort = 'payment_account' and p_sort_asc then s.payment_account end asc,
        case when p_sort = 'payment_account' and not p_sort_asc then s.payment_account end desc,
        case when p_sort = 'sold_by' and p_sort_asc then s.sold_by end asc,
        case when p_sort = 'sold_by' and not p_sort_asc then s.sold_by end desc,
        case when p_sort = 'invoice_number' and p_sort_asc then s.invoice_number end asc,
        case when p_sort = 'invoice_number' and not p_sort_asc then s.invoice_number end desc,
        s.created_at desc
      ) as rn
      from sales s
     where s.is_deleted = p_voided
       and (p_payment_status is null or s.payment_status = p_payment_status)
       and (p_payment_status_ne is null or s.payment_status <> p_payment_status_ne)
       and (p_payment_account is null or s.payment_account = p_payment_account)
       and (p_finalized is null or s.finalized = p_finalized)
       and (p_customer_id is null or s.customer_id = p_customer_id)
       and (p_date_from is null or s.effective_sale_date >= p_date_from)
       and (p_date_to is null or s.effective_sale_date <= p_date_to)
       and public.sales_matches_search(s, p_search, p_customer_id is null)
  ),
  page as (
    select (m.s).*, m.rn from matched m
     where m.rn > coalesce(p_offset, 0)
       and (p_limit is null or m.rn <= coalesce(p_offset, 0) + p_limit)
  ),
  page_assets as (
    select a.id, a.sku_id, a.current_sku_id, poi.sku_id as poi_sku_id, poi.id as poi_id
      from asset_ledger a
      left join purchase_order_items poi on poi.id = a.po_item_id
     where a.id in (select asset_ledger_id from page)
  ),
  children as (
    select c.id, c.bundled_with_sale_id, c.accessory_id, c.accessory_quantity, c.sale_total, c.is_deleted
      from sales c
     where c.bundled_with_sale_id in (select id from page)
  ),
  bundled_ids as (
    select (b->>'accessory_id')::uuid as id
      from page p,
           jsonb_array_elements(case when jsonb_typeof(p.bundled_accessories) = 'array' then p.bundled_accessories else '[]'::jsonb end) b
     where b->>'accessory_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  sku_ids as (
    select accessory_id as id from page
    union select current_sku_id from page_assets
    union select sku_id from page_assets
    union select poi_sku_id from page_assets
    union select id from bundled_ids
    union select accessory_id from children
  )
  select jsonb_build_object(
    'total', (select count(*) from matched),
    'rows', coalesce((select jsonb_agg(to_jsonb(m.s) order by m.rn) from matched m
                       where m.rn > coalesce(p_offset, 0)
                         and (p_limit is null or m.rn <= coalesce(p_offset, 0) + p_limit)), '[]'::jsonb),
    'customers', coalesce((select jsonb_agg(jsonb_build_object(
        'id', c.id, 'customer_name', c.customer_name, 'type', c.type, 'contact_person', c.contact_person,
        'address_line1', c.address_line1, 'address_line2', c.address_line2, 'city', c.city, 'source', c.source))
      from customers c where c.id in (select customer_id from page)), '[]'::jsonb),
    'profiles', coalesce((select jsonb_agg(jsonb_build_object('key', bp.key, 'invoicing_mode', bp.invoicing_mode))
      from business_profiles bp), '[]'::jsonb),
    'assets', coalesce((select jsonb_agg(jsonb_build_object(
        'id', pa.id, 'sku_id', pa.sku_id, 'current_sku_id', pa.current_sku_id,
        'purchase_order_items', case when pa.poi_id is null then null else jsonb_build_object('sku_id', pa.poi_sku_id) end))
      from page_assets pa), '[]'::jsonb),
    'skus', coalesce((select jsonb_agg(jsonb_build_object(
        'id', k.id, 'full_sku_code', k.full_sku_code, 'sku_description', k.sku_description,
        'specifications', k.specifications, 'hsn_code', k.hsn_code))
      from sku_master k where k.id in (select id from sku_ids)), '[]'::jsonb),
    'repair_jobs', coalesce((select jsonb_agg(jsonb_build_object('id', j.id, 'job_number', j.job_number, 'problem_description', j.problem_description))
      from repair_jobs j where j.id in (select repair_job_id from page)), '[]'::jsonb),
    'rental_agreements', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'agreement_number', r.agreement_number))
      from rental_agreements r where r.id in (select rental_agreement_id from page)), '[]'::jsonb),
    'invoices', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'invoice_date', i.invoice_date, 'grand_total', i.grand_total))
      from invoices i where i.id in (select invoice_id from page)), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('sale_id', rf.sale_id, 'amount', rf.amount, 'payment_account', rf.payment_account))
      from sale_refunds rf where p_voided and rf.sale_id in (select id from page)), '[]'::jsonb),
    'credits', coalesce((select jsonb_agg(jsonb_build_object('sale_id', cl.sale_id, 'amount', cl.amount))
      from customer_credit_ledger cl where p_voided and cl.amount > 0 and cl.sale_id in (select id from page)), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object(
        'sale_id', sp.sale_id, 'recorded_at', sp.recorded_at, 'payment_account', sp.payment_account, 'amount', sp.amount))
      from sale_payments sp where sp.sale_id in (select id from page)), '[]'::jsonb),
    'children', coalesce((select jsonb_agg(to_jsonb(ch)) from children ch), '[]'::jsonb),
    'parents', coalesce((select jsonb_agg(jsonb_build_object('id', ps.id, 'asset_number', ps.asset_number, 'serial_number', ps.serial_number))
      from sales ps where ps.id in (select bundled_with_sale_id from page)), '[]'::jsonb)
  )
$$;

-- The Sales Ledger's stat cards and the total under the table, for the same filters
-- (never `finalized`, see the counts branch of app/api/sales/route.ts) in one query.
create or replace function public.sales_ledger_stats(
  p_voided boolean,
  p_payment_status text default null,
  p_payment_status_ne text default null,
  p_payment_account text default null,
  p_customer_id uuid default null,
  p_date_from date default null,
  p_date_to date default null,
  p_search text default null
)
returns table(total_count bigint, pending_count bigint, partial_count bigint, awaiting_invoice_count bigint,
              sum_sale_total numeric, sum_amount_paid numeric)
language sql
stable
set search_path = public, pg_temp
as $$
  select count(*),
         count(*) filter (where s.payment_status = 'pending'),
         count(*) filter (where s.payment_status = 'partial'),
         count(*) filter (where s.finalized = false),
         coalesce(sum(s.sale_total), 0),
         coalesce(sum(s.amount_paid), 0)
    from sales s
   where s.is_deleted = p_voided
     and (p_payment_status is null or s.payment_status = p_payment_status)
     and (p_payment_status_ne is null or s.payment_status <> p_payment_status_ne)
     and (p_payment_account is null or s.payment_account = p_payment_account)
     and (p_customer_id is null or s.customer_id = p_customer_id)
     and (p_date_from is null or s.effective_sale_date >= p_date_from)
     and (p_date_to is null or s.effective_sale_date <= p_date_to)
     and public.sales_matches_search(s, p_search, p_customer_id is null)
$$;

-- The Stock / Live Stock / Sold Stock page (and the Sell/Service/RMA pickers, which
-- call the same route): matching units (sorted, paged) shaped exactly like the old
-- PostgREST select with its purchase_order_items -> purchase_orders/sku_master embed,
-- plus every lookup the route enriches them with. p_limit null = all rows.
create or replace function public.stock_page(
  p_statuses text[] default null,
  p_search text default null,
  p_payment_status text default null,
  p_sku_id uuid default null,
  p_id uuid default null,
  p_source text default null,
  p_exclude_source text default null,
  p_date_field text default 'created_at',
  p_date_from timestamptz default null,
  p_date_to timestamptz default null,
  p_sort text default 'asset_number',
  p_sort_asc boolean default true,
  p_offset integer default 0,
  p_limit integer default null
)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $$
  with spec_fields as (
    select distinct f->>'name' as name
      from sku_category_templates t,
           jsonb_array_elements(case when jsonb_typeof(t.field_schema->'fields') = 'array' then t.field_schema->'fields' else '[]'::jsonb end) f
     where coalesce(f->>'name', '') <> ''
  ),
  matched as (
    select a.id, row_number() over (order by
        case when p_sort = 'asset_number' and p_sort_asc then a.asset_number end asc nulls last,
        case when p_sort = 'asset_number' and not p_sort_asc then a.asset_number end desc nulls last,
        case when p_sort = 'status' and p_sort_asc then a.status end asc nulls last,
        case when p_sort = 'status' and not p_sort_asc then a.status end desc nulls last,
        case when p_sort = 'created_at' and p_sort_asc then a.created_at end asc nulls last,
        case when p_sort = 'created_at' and not p_sort_asc then a.created_at end desc nulls last,
        case when p_sort = 'sold_at' and p_sort_asc then a.sold_at end asc nulls last,
        case when p_sort = 'sold_at' and not p_sort_asc then a.sold_at end desc nulls last,
        case when p_sort = 'updated_at' and p_sort_asc then a.updated_at end asc nulls last,
        case when p_sort = 'updated_at' and not p_sort_asc then a.updated_at end desc nulls last,
        a.sold_recorded_at desc nulls last,
        a.id asc
      ) as rn
      from asset_ledger a
     where (p_statuses is null or a.status = any(p_statuses))
       and (p_sku_id is null or a.sku_id = p_sku_id)
       and (p_id is null or a.id = p_id)
       and (p_source is null or a.source = p_source)
       and (p_exclude_source is null or a.source <> p_exclude_source)
       and (p_date_from is null or (case when p_date_field = 'sold_at' then a.sold_at else a.created_at end) >= p_date_from)
       and (p_date_to is null or (case when p_date_field = 'sold_at' then a.sold_at else a.created_at end) < p_date_to)
       and (p_payment_status is null or exists (
             select 1 from sales s where s.asset_ledger_id = a.id and s.payment_status = p_payment_status))
       and (p_search is null or p_search = ''
            or a.asset_number ilike '%' || p_search || '%'
            or a.serial_number ilike '%' || p_search || '%'
            -- the unit's SKU: code, brand, model, description or any template spec value
            or exists (
              select 1 from sku_master k
               where k.id = a.sku_id
                 and (k.full_sku_code ilike '%' || p_search || '%'
                      or k.sku_description ilike '%' || p_search || '%'
                      or k.brand ilike '%' || p_search || '%'
                      or k.model_name ilike '%' || p_search || '%'
                      or exists (
                        select 1 from jsonb_each_text(case when jsonb_typeof(k.specifications) = 'object' then k.specifications else '{}'::jsonb end) e
                         where e.key in (select name from spec_fields) and e.value ilike '%' || p_search || '%')))
            -- the customer it was sold to, or the invoice it was billed under
            or exists (
              select 1 from sales s
               where s.asset_ledger_id = a.id
                 and (s.customer_name ilike '%' || p_search || '%' or s.invoice_number ilike '%' || p_search || '%')))
  ),
  page as (
    select a.*, m.rn
      from matched m join asset_ledger a on a.id = m.id
     where m.rn > coalesce(p_offset, 0)
       and (p_limit is null or m.rn <= coalesce(p_offset, 0) + p_limit)
  ),
  page_sales as (
    select s.id, s.asset_ledger_id, s.customer_id, s.customer_name, s.sale_total, s.finalized, s.invoice_number,
           s.payment_status, s.amount_paid, s.sold_by, s.bundled_accessories, s.payment_account, s.original_sold_date,
           s.created_at
      from sales s
     where s.asset_ledger_id in (select id from page where status = 'sold')
       and s.is_deleted = false
  ),
  bundled_ids as (
    select (b->>'accessory_id')::uuid as id
      from page_sales ps,
           jsonb_array_elements(case when jsonb_typeof(ps.bundled_accessories) = 'array' then ps.bundled_accessories else '[]'::jsonb end) b
     where b->>'accessory_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  )
  select jsonb_build_object(
    'total', (select count(*) from matched),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'asset_number', p.asset_number, 'serial_number', p.serial_number, 'status', p.status,
        'qc_grade', p.qc_grade, 'qc_status', p.qc_status, 'reserved_at', p.reserved_at, 'received_at', p.received_at,
        'sold_at', p.sold_at, 'created_at', p.created_at, 'updated_at', p.updated_at, 'po_id', p.po_id,
        'po_item_id', p.po_item_id, 'sku_id', p.sku_id, 'current_sku_id', p.current_sku_id, 'source', p.source,
        'vendor_id', p.vendor_id, 'purchased_by_type', p.purchased_by_type, 'cost_price', p.cost_price,
        'gst_percentage', p.gst_percentage, 'trade_in_value', p.trade_in_value, 'traded_in_at', p.traded_in_at,
        'from_trade_in', p.from_trade_in,
        'purchase_order_items', case when poi.id is null then null else jsonb_build_object(
          'quantity', poi.quantity, 'base_price', poi.base_price, 'unit_price', poi.unit_price,
          'gst_percentage', poi.gst_percentage, 'line_total', poi.line_total,
          'purchase_orders', case when po.id is null then null else jsonb_build_object(
            'po_number', po.po_number, 'po_date', po.po_date, 'vendor_name', po.vendor_name,
            'purchased_by_type', po.purchased_by_type) end,
          'sku_master', case when k.id is null then null else jsonb_build_object(
            'full_sku_code', k.full_sku_code, 'sku_description', k.sku_description,
            'category', k.category, 'specifications', k.specifications) end
        ) end
      ) order by p.rn)
      from page p
      left join purchase_order_items poi on poi.id = p.po_item_id
      left join purchase_orders po on po.id = poi.po_id
      left join sku_master k on k.id = poi.sku_id), '[]'::jsonb),
    'skus', coalesce((select jsonb_agg(jsonb_build_object(
        'id', k.id, 'full_sku_code', k.full_sku_code, 'sku_description', k.sku_description,
        'category', k.category, 'specifications', k.specifications))
      from sku_master k
     where k.id in (select sku_id from page union select current_sku_id from page union select id from bundled_ids)), '[]'::jsonb),
    'vendors', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'company_name', v.company_name))
      from vendors v where v.id in (select vendor_id from page)), '[]'::jsonb),
    'repair_jobs', coalesce((select jsonb_agg(jsonb_build_object('asset_id', j.asset_id, 'job_number', j.job_number))
      from repair_jobs j where j.asset_id in (select id from page) and j.status in ('intake', 'in_progress')), '[]'::jsonb),
    -- oldest first: the route keeps the LAST sale per unit (its current one)
    'sales', coalesce((select jsonb_agg(to_jsonb(ps) - 'created_at' order by ps.created_at) from page_sales ps), '[]'::jsonb),
    'customers', coalesce((select jsonb_agg(jsonb_build_object(
        'id', c.id, 'customer_name', c.customer_name, 'type', c.type, 'contact_person', c.contact_person,
        'address_line1', c.address_line1, 'address_line2', c.address_line2, 'city', c.city, 'source', c.source))
      from customers c where c.id in (select customer_id from page_sales)), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('sale_id', sp.sale_id, 'recorded_at', sp.recorded_at))
      from sale_payments sp where sp.sale_id in (select id from page_sales)), '[]'::jsonb),
    'profiles', coalesce((select jsonb_agg(jsonb_build_object('key', bp.key, 'invoicing_mode', bp.invoicing_mode))
      from business_profiles bp), '[]'::jsonb)
  )
$$;

revoke all on function public.sales_matches_search(public.sales, text, boolean) from public, anon, authenticated;
revoke all on function public.sales_ledger_page(boolean, text, text, text, boolean, uuid, date, date, text, text, boolean, integer, integer) from public, anon, authenticated;
revoke all on function public.sales_ledger_stats(boolean, text, text, text, uuid, date, date, text) from public, anon, authenticated;
revoke all on function public.stock_page(text[], text, text, uuid, uuid, text, text, text, timestamptz, timestamptz, text, boolean, integer, integer) from public, anon, authenticated;
grant execute on function public.sales_matches_search(public.sales, text, boolean) to service_role;
grant execute on function public.sales_ledger_page(boolean, text, text, text, boolean, uuid, date, date, text, text, boolean, integer, integer) to service_role;
grant execute on function public.sales_ledger_stats(boolean, text, text, text, uuid, date, date, text) to service_role;
grant execute on function public.stock_page(text[], text, text, uuid, uuid, text, text, text, timestamptz, timestamptz, text, boolean, integer, integer) to service_role;
