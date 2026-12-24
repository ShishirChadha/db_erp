-- Desktops get a Generation field, right after CPU, the same as laptops
-- (owner, 2026-12-24). Without it, Auto Check's save dropped the generation it
-- read (it keeps only template fields), New Entry had no box for it, and the SKU
-- name (buildConfigSummary, template order) never showed it: e.g.
-- SKU-DES-LENOVO-THINKCENTRE-M73-001 read "i5 / 8 / 256GB / Windows 10 Pro".
-- SKU matching is unaffected: a field blank on either side is skipped, so
-- existing desktop SKUs without a generation still match.
-- Applied to production 2026-12-24 (backup erp-20261224-164449.dump first).
-- Idempotent.

update sku_category_templates
   set field_schema = jsonb_insert(field_schema, '{fields,2}', '{"name":"generation","type":"text","label":"Generation"}'::jsonb, true),
       updated_at = now()
 where category = 'DES'
   and field_schema->'fields'->2->>'name' = 'cpu'
   and not jsonb_path_exists(field_schema, '$.fields[*] ? (@.name == "generation")');

-- The SKU that showed the gap: i5-4570 = 4th gen (Auto Check run 5SG57H).
update sku_master
   set specifications = specifications || '{"generation":"4th"}'::jsonb, updated_at = now()
 where full_sku_code = 'SKU-DES-LENOVO-THINKCENTRE-M73-001'
   and not (specifications ? 'generation');
