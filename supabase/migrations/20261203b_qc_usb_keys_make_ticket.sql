-- "New Entry -> Make Pen Drive": the button makes a key row plus a one-time
-- MAKE TICKET. The line the person pastes on their Mac / Windows PC carries
-- only the ticket; the first fetch of /q/pendrive/<ticket>/<os> consumes it,
-- sets the key's real hash and writes the raw key straight onto the pen drive.
-- Only the ticket's sha256 is stored. Service-role only, like the rest of the table.

alter table public.qc_usb_keys
  add column if not exists make_ticket_hash text unique check (make_ticket_hash is null or make_ticket_hash ~ '^[0-9a-f]{64}$'),
  add column if not exists make_ticket_expires_at timestamptz,
  add column if not exists make_ticket_used_at timestamptz,
  add column if not exists office_kind text check (office_kind is null or office_kind in ('home', 'business'));
