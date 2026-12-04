-- Auto Check: "Microsoft 365 installed" (Windows; N/A when sold without it).
-- Appended to the LAP / DES QC lists so the label stays identical to CHECKS in
-- apps/erp/lib/qc-agent/checklist.ts. Data-only, re-runnable.

begin;

update sku_category_templates t
set qc_checklist = t.qc_checklist || '["Microsoft 365 installed"]'::jsonb
where category in ('LAP', 'DES') and not (t.qc_checklist ? 'Microsoft 365 installed');

commit;
