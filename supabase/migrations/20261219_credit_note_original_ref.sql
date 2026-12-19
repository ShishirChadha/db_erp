-- A credit note must name the invoice it reduces (Rule 53(1A)). When that invoice
-- is in the ERP, credit_note_of_invoice_id links it; these two carry the number
-- and date either way, so a note can also credit an invoice issued before the
-- ERP mirrored Zoho (no invoices row to link to).
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS original_invoice_number text;
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS original_invoice_date date;

UPDATE public.invoices cn SET original_invoice_number = o.invoice_number, original_invoice_date = o.invoice_date
FROM public.invoices o
WHERE cn.credit_note_of_invoice_id = o.id AND cn.original_invoice_number IS NULL;
