-- Battery (BAT) was created in Settings with one-letter field names (b / m / c):
-- the field form froze the machine name on the label's first keystroke (fixed in
-- SkuCategoryTemplatesManager.tsx). The SKU code format uses {brand}/{model} and the
-- SKU form fills sku_master.brand/model_name from specs.brand/specs.model, so every
-- battery came out as SKU-BAT-UNK-UNK with no brand. Rename the fields and re-key
-- the one battery SKU created so far (no stock movements, sales or PO lines yet).

begin;

update public.sku_category_templates
set field_schema = jsonb_build_object(
      'fields', jsonb_build_array(
        jsonb_build_object('name', 'brand',         'type', 'text', 'label', 'Brand',                'required', false),
        jsonb_build_object('name', 'model',         'type', 'text', 'label', 'Laptop Model number',  'required', false),
        jsonb_build_object('name', 'battery_model', 'type', 'text', 'label', 'Battery Model Number', 'required', false)
      ),
      'variant_fields', jsonb_build_array('model', 'battery_model')
    ),
    sku_code_format = 'SKU-BAT-{brand}-{battery_model}',
    updated_at = now()
where category = 'BAT';

update public.sku_master
set specifications = jsonb_strip_nulls(jsonb_build_object(
      'brand',         nullif(specifications->>'b', ''),
      'model',         nullif(specifications->>'m', ''),
      'battery_model', nullif(specifications->>'c', '')
    )),
    brand      = nullif(specifications->>'b', ''),
    model_name = nullif(specifications->>'m', ''),
    base_sku_code = 'SKU-BAT-'
      || coalesce(nullif(upper(regexp_replace(regexp_replace(specifications->>'b', '\s+', '-', 'g'), '[^a-zA-Z0-9-]', '', 'g')), ''), 'UNK')
      || '-'
      || coalesce(nullif(upper(regexp_replace(regexp_replace(specifications->>'c', '\s+', '-', 'g'), '[^a-zA-Z0-9-]', '', 'g')), ''), 'UNK'),
    updated_at = now()
where category = 'BAT' and specifications ? 'b';

update public.sku_master
set full_sku_code = base_sku_code || '-' || lpad(variant_number::text, 3, '0')
where category = 'BAT' and full_sku_code like 'SKU-BAT-UNK-UNK-%';

commit;
