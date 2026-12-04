-- Auto Check: "Main features have drivers" (sound, graphics/brightness, Wi-Fi,
-- Bluetooth, camera, touchpad, Fn keys -- the Troubleshoot diagnosis, run on
-- every QC). Appended to the LAP / DES QC lists so the label stays identical to
-- CHECKS in apps/erp/lib/qc-agent/checklist.ts; Windows-only, so Apple units'
-- manual QC form hides it. Data-only, re-runnable.

begin;

update sku_category_templates t
set qc_checklist = t.qc_checklist || '["Main features have drivers"]'::jsonb
where category in ('LAP', 'DES') and not (t.qc_checklist ? 'Main features have drivers');

commit;
