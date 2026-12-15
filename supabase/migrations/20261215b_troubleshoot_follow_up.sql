-- Troubleshoot assistant: a follow-up request that sends Claude the output of
-- the script that just ran (a read-only check, or a fix that didn't fully work).
alter table public.troubleshoot_asks add column if not exists follow_up_of uuid references public.troubleshoot_asks(id) on delete set null;
