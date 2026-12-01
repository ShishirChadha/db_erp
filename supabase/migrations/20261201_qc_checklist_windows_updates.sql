-- Auto Check: "Windows up to date" (pending Windows updates / restart, from
-- the Windows Update search). Appended to the LAP / DES QC lists so the label
-- stays identical to CHECKS in apps/erp/lib/qc-agent/checklist.ts; Windows-only,
-- so Apple units' manual QC form hides it. Data-only, re-runnable.

begin;

update sku_category_templates t
set qc_checklist = t.qc_checklist || '["Windows up to date"]'::jsonb
where category in ('LAP', 'DES') and not (t.qc_checklist ? 'Windows up to date');

commit;
