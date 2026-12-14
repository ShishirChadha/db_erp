-- Battery (BAT) is a quantity-only accessory category, like ADP. The fungible
-- category list is hardcoded in these three objects (mirrors NON_SERIALIZED_CATEGORIES
-- in packages/shared/src/sku-categories.ts) -- keep them in sync when adding one.
-- Definitions below are the live ones, changed only by adding 'BAT'.

create or replace view public.public_products as
 SELECT id,
    web_slug,
    full_sku_code,
    category,
    item_type,
    brand,
    model_name,
    specifications,
    web_title,
    web_description,
    web_highlights,
    web_condition_grade,
    COALESCE(web_price, selling_price_default) AS web_price,
    market_price,
    hsn_code,
    published_at,
        CASE
            WHEN category = ANY (ARRAY['RAM'::text, 'SSD'::text, 'CPU'::text, 'GPU'::text, 'KBD'::text, 'MOUSE'::text, 'ACC'::text, 'ADP'::text, 'BAT'::text]) THEN
            CASE
                WHEN quantity_in_stock <= 0 THEN 'sold_out'::text
                WHEN quantity_in_stock <= 2 THEN 'low_stock'::text
                ELSE 'in_stock'::text
            END
            ELSE
            CASE
                WHEN (( SELECT count(*) AS count
                   FROM asset_ledger al
                  WHERE COALESCE(al.current_sku_id, al.sku_id) = sm.id AND al.is_deleted = false AND (al.status = ANY (ARRAY['qc_passed'::text, 'ready_for_sale'::text])))) <= 0 THEN 'sold_out'::text
                WHEN (( SELECT count(*) AS count
                   FROM asset_ledger al
                  WHERE COALESCE(al.current_sku_id, al.sku_id) = sm.id AND al.is_deleted = false AND (al.status = ANY (ARRAY['qc_passed'::text, 'ready_for_sale'::text])))) <= 1 THEN 'low_stock'::text
                ELSE 'in_stock'::text
            END
        END AS availability_bucket,
    ( SELECT pi.storage_path
           FROM product_images pi
          WHERE pi.sku_id = sm.id
          ORDER BY pi.is_primary DESC, pi.sort_order
         LIMIT 1) AS primary_image_path,
    warranty_label
   FROM sku_master sm
  WHERE is_published = true AND status = 'active'::text;

create or replace view public.v_report_accessory_stock as
 SELECT sm.id AS sku_id,
    sm.full_sku_code,
    sm.brand,
    sm.category,
    sm.model_name,
    sm.quantity_in_stock,
    sm.reorder_level,
    sm.quantity_in_stock <= sm.reorder_level AS low_stock,
    COALESCE(recv.qty, 0::bigint) AS received_qty,
    COALESCE(sold.qty, 0::bigint) AS sold_qty,
    COALESCE(adj.qty, 0::bigint) AS adjusted_qty,
    COALESCE(needs_po.qty, 0::bigint) AS needs_po_qty,
    NULLIF(sm.base_cost, 0::numeric) AS base_cost
   FROM sku_master sm
     LEFT JOIN LATERAL ( SELECT sum(stock_movements.quantity_change) AS qty
           FROM stock_movements
          WHERE stock_movements.sku_id = sm.id AND stock_movements.movement_type = 'receipt'::movement_type_enum) recv ON true
     LEFT JOIN LATERAL ( SELECT sum(- stock_movements.quantity_change) AS qty
           FROM stock_movements
          WHERE stock_movements.sku_id = sm.id AND stock_movements.movement_type = 'sale'::movement_type_enum) sold ON true
     LEFT JOIN LATERAL ( SELECT sum(stock_movements.quantity_change) AS qty
           FROM stock_movements
          WHERE stock_movements.sku_id = sm.id AND stock_movements.movement_type = 'adjustment'::movement_type_enum) adj ON true
     LEFT JOIN LATERAL ( SELECT sum(stock_movements.quantity_change) AS qty
           FROM stock_movements
          WHERE stock_movements.sku_id = sm.id AND stock_movements.movement_type = 'receipt'::movement_type_enum AND stock_movements.po_item_id IS NULL) needs_po ON true
  WHERE sm.category = ANY (ARRAY['RAM'::text, 'SSD'::text, 'CPU'::text, 'GPU'::text, 'KBD'::text, 'MOUSE'::text, 'ACC'::text, 'ADP'::text, 'BAT'::text]);

CREATE OR REPLACE FUNCTION public.reserve_order_items(p_order_id uuid, p_ttl_minutes integer DEFAULT 15)
 RETURNS TABLE(order_item_id uuid, reserved boolean, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  item record;
  candidate_asset_id uuid;
  candidate_prev_status text;
  active_reserved_qty integer;
  current_stock integer;
  expires timestamptz := now() + (p_ttl_minutes || ' minutes')::interval;
begin
  for item in
    select oi.id, oi.sku_id, oi.quantity, sm.category
    from order_items oi
    join sku_master sm on sm.id = oi.sku_id
    where oi.order_id = p_order_id
  loop
    if item.category = any (array['RAM','SSD','CPU','GPU','KBD','MOUSE','ACC','ADP','BAT']) then
      select coalesce(sum(wr.quantity), 0) into active_reserved_qty
      from web_reservations wr
      where wr.sku_id = item.sku_id and wr.released_at is null and wr.expires_at > now();

      select quantity_in_stock into current_stock from sku_master where id = item.sku_id;

      if current_stock - active_reserved_qty >= item.quantity then
        insert into web_reservations (order_item_id, sku_id, quantity, expires_at)
        values (item.id, item.sku_id, item.quantity, expires);
        order_item_id := item.id; reserved := true; reason := null;
      else
        order_item_id := item.id; reserved := false; reason := 'sold_out';
      end if;
    else
      candidate_asset_id := null;
      select al.id, al.status into candidate_asset_id, candidate_prev_status
      from asset_ledger al
      where coalesce(al.current_sku_id, al.sku_id) = item.sku_id
        and al.is_deleted = false
        and al.status in ('qc_passed', 'ready_for_sale')
        and not exists (
          select 1 from web_reservations wr
          where wr.asset_id = al.id and wr.released_at is null and wr.expires_at > now()
        )
      order by al.created_at
      limit 1
      for update of al skip locked;

      if candidate_asset_id is not null then
        update asset_ledger set status = 'reserved_web' where id = candidate_asset_id;
        insert into web_reservations (order_item_id, sku_id, asset_id, quantity, previous_asset_status, expires_at)
        values (item.id, item.sku_id, candidate_asset_id, 1, candidate_prev_status, expires);
        order_item_id := item.id; reserved := true; reason := null;
      else
        order_item_id := item.id; reserved := false; reason := 'sold_out';
      end if;
    end if;
    return next;
  end loop;
end;
$function$

;
