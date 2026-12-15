-- Owner decision 2026-12-15: every battery SKU uses HSN 85076000, and it is the
-- Battery category's default so new battery SKUs get it automatically.
-- Past invoices keep their own HSN snapshot; this only affects future lines.

begin;

update public.sku_category_templates
set default_hsn_code = '85076000', updated_at = now()
where category = 'BAT';

update public.sku_master
set hsn_code = '85076000', updated_at = now()
where category = 'BAT' and hsn_code is distinct from '85076000';

commit;
