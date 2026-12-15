-- Move the batteries and adapters that were filed under ACC (Accessory (General))
-- into their own categories, BAT and ADP (owner request 2026-12-14).
--
-- Only category, item_type, specifications (re-keyed to the target category's
-- fields), brand/model_name and the SKU code change. sku_description, HSN, prices,
-- stock and every FK (sales, stock_movements, ...) are untouched -- those all point
-- at sku_master.id. No purchase_order_items row copies these codes, none is
-- published on the website. The archived "Adapter/Charger" placeholder is left as is.
--
-- Battery codes go back to the owner's original format, brand + laptop model;
-- the three batteries with only a part number use it in the code instead.

begin;

update public.sku_category_templates
set sku_code_format = 'SKU-BAT-{brand}-{model}', updated_at = now()
where category = 'BAT';

create temp table bat_map (old_code text primary key, model text, battery_model text, new_base text) on commit drop;
insert into bat_map values
  ('SKU-ACC-BATTERY--002',                  null,                   'A1964', 'SKU-BAT-APPLE-A1964'),
  ('SKU-ACC-MACBOOK-1446-BATTERY-001',      'MacBook 1446',         null,    'SKU-BAT-APPLE-MACBOOK-1446'),
  ('SKU-ACC-BATTERY--003',                  null,                   null,    'SKU-BAT-CMOS'),
  ('SKU-ACC-7480-BATTERY--001',             '7480',                 null,    'SKU-BAT-DELL-7480'),
  ('SKU-ACC-BATTERY--001',                  null,                   'MR90Y', 'SKU-BAT-DELL-MR90Y'),
  ('SKU-ACC-INSPIRON-3567-BATTERY-001',     'Inspiron 3567',        null,    'SKU-BAT-DELL-INSPIRON-3567'),
  ('SKU-ACC-LATITUDE-5410-BATTERY-001',     'Latitude 5410',        null,    'SKU-BAT-DELL-LATITUDE-5410'),
  ('SKU-ACC-LATITUDE-5520-BATTERY-001',     'Latitude 5520',        null,    'SKU-BAT-DELL-LATITUDE-5520'),
  ('SKU-ACC-BATTERY-001',                   'Latitude 7270',        null,    'SKU-BAT-DELL-LATITUDE-7270'),
  ('SKU-ACC-LATITUDE-7280-BATTERY-001',     'Latitude 7280',        null,    'SKU-BAT-DELL-LATITUDE-7280'),
  ('SKU-ACC-LATITUDE-7440-BATTERY-001',     'Latitude 7440',        null,    'SKU-BAT-DELL-LATITUDE-7440'),
  ('SKU-ACC-LATITUDE-7490-BATTERY-001',     'Latitude 7490',        null,    'SKU-BAT-DELL-LATITUDE-7490'),
  ('SKU-ACC-LATITUDE-E5450-BATTERY-001',    'Latitude E5450',       null,    'SKU-BAT-DELL-LATITUDE-E5450'),
  ('SKU-ACC-LATITUDE-E5470-BATTERY-001',    'Latitude E5470',       null,    'SKU-BAT-DELL-LATITUDE-E5470'),
  ('SKU-ACC-LATITUTE-6330-BATTERY--001',    'Latitude 6330',        null,    'SKU-BAT-DELL-LATITUDE-6330'),
  ('SKU-ACC--15--P201TU-BATTERY-001',       '15-p201tu',            null,    'SKU-BAT-HP-15-P201TU'),
  ('SKU-ACC-14S-DQ2XXX-BATTERY--001',       '14s-DQ2xxx',           null,    'SKU-BAT-HP-14S-DQ2XXX'),
  ('SKU-ACC-ELITEBOOK-840-G5-BATTERY--001', 'EliteBook 840 G5',     null,    'SKU-BAT-HP-ELITEBOOK-840-G5'),
  ('SKU-ACC-ELITEBOOK-840-G6-BATTERY--001', 'EliteBook 840 G6',     null,    'SKU-BAT-HP-ELITEBOOK-840-G6'),
  ('SKU-ACC--T470-BATTERY-001',             'T470',                 null,    'SKU-BAT-LENOVO-T470'),
  ('SKU-ACC-BATTERY-T480-001',              'T480',                 null,    'SKU-BAT-LENOVO-T480'),
  ('SKU-ACC-IDEAPAD-330E-BATTERY-001',      'IdeaPad 330E',         null,    'SKU-BAT-LENOVO-IDEAPAD-330E'),
  ('SKU-ACC-BATTERY-T440P-001',             'T440P',                null,    'SKU-BAT-LENOVO-T440P'),
  ('SKU-ACC-THINKPAD-G4080-BATTERY-001',    'ThinkPad G4080',       null,    'SKU-BAT-LENOVO-THINKPAD-G4080'),
  ('SKU-ACC-THINKPAD-L440-BATTERY-001',     'ThinkPad L440',        null,    'SKU-BAT-LENOVO-THINKPAD-L440'),
  ('SKU-ACC-THINKPAD-L460-BATTERY-001',     'ThinkPad L460',        null,    'SKU-BAT-LENOVO-THINKPAD-L460'),
  ('SKU-ACC-THINKPAD-L480-BATTERY-001',     'ThinkPad L480',        null,    'SKU-BAT-LENOVO-THINKPAD-L480'),
  ('SKU-ACC-THINKPAD-T450-BATTERY-001',     'ThinkPad T450',        null,    'SKU-BAT-LENOVO-THINKPAD-T450'),
  ('SKU-ACC-THINKPAD-X13-BATTERY-001',      'ThinkPad X13',         null,    'SKU-BAT-LENOVO-THINKPAD-X13');

-- Every mapped code must exist exactly once as an ACC row, or nothing moves.
do $$
declare n int;
begin
  select count(*) into n from bat_map b join public.sku_master s on s.full_sku_code = b.old_code and s.category = 'ACC';
  if n <> 29 then raise exception 'expected 29 ACC battery rows, found %', n; end if;
end $$;

update public.sku_master s
set category       = 'BAT',
    item_type      = 'Battery',
    specifications = jsonb_strip_nulls(jsonb_build_object('brand', s.brand, 'model', b.model, 'battery_model', b.battery_model)),
    model_name     = b.model,
    base_sku_code  = b.new_base,
    variant_number = 1,
    full_sku_code  = b.new_base || '-001',
    updated_at     = now()
from bat_map b
where s.full_sku_code = b.old_code and s.category = 'ACC';

-- Apple 96W USB-C adapter -> ADP, keyed like the other ADP rows.
update public.sku_master
set category       = 'ADP',
    item_type      = 'Adapter / Charger',
    specifications = '{"brand": "Apple", "wattage": 96, "connector_type": "Type-C", "compatible_brand": "Apple"}'::jsonb,
    base_sku_code  = 'SKU-ADP-APPLE-96W-TYPE-C',
    variant_number = 1,
    full_sku_code  = 'SKU-ADP-APPLE-96W-TYPE-C-001',
    updated_at     = now()
where full_sku_code = 'SKU-ACC-96-W-ADAPTER-001' and category = 'ACC';

commit;
