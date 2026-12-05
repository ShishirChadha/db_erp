-- Attendance monthly summary: optionally include former staff.
--
-- WHY: attendance_month_summary() skipped every is_deleted staff row, so once a
-- person was removed from the roster (Aakash, 2026-11) their recorded attendance
-- vanished from the Monthly tab -- exactly when the owner needs it for full and
-- final. Deactivated-only staff were still listed, so behaviour was inconsistent.
--
-- DEFAULT BEHAVIOUR IS UNCHANGED (p_include_former = false). With true, removed
-- staff are listed too, but only if they have attendance in the range, so a
-- long-gone person does not clutter every month with a row of zeros. The new
-- is_former column lets the UI label deactivated and removed staff.
--
-- The return type changes, so the old 3-arg function is dropped first. Service
-- role only, as before (called from /api/attendance/summary).
drop function if exists public.attendance_month_summary(date, date, uuid);

create function public.attendance_month_summary(
  p_from date, p_to date, p_staff_id uuid default null, p_include_former boolean default false
)
returns table(
  staff_id uuid, full_name text, employee_code text, present_days numeric,
  half_days integer, absent_days integer, leave_days integer, holiday_days integer,
  week_off_days integer, on_duty_days integer, late_days integer,
  worked_minutes bigint, overtime_minutes bigint, is_former boolean
)
language sql stable security definer
set search_path to 'public'
as $$
  select
    s.id,
    s.full_name,
    s.employee_code,
    coalesce(sum(case d.status
                   when 'present'  then 1
                   when 'on_duty'  then 1
                   when 'half_day' then 0.5
                   else 0 end), 0)::numeric,
    coalesce(count(*) filter (where d.status = 'half_day'), 0)::int,
    coalesce(count(*) filter (where d.status = 'absent'), 0)::int,
    coalesce(count(*) filter (where d.status = 'leave'), 0)::int,
    coalesce(count(*) filter (where d.status = 'holiday'), 0)::int,
    coalesce(count(*) filter (where d.status = 'week_off'), 0)::int,
    coalesce(count(*) filter (where d.status = 'on_duty'), 0)::int,
    coalesce(count(*) filter (where d.is_late), 0)::int,
    coalesce(sum(d.worked_minutes), 0)::bigint,
    coalesce(sum(d.overtime_minutes), 0)::bigint,
    (s.is_deleted or not s.is_active)
  from staff s
  left join attendance_days d
    on d.staff_id = s.id and d.work_date between p_from and p_to
  where (p_include_former or not s.is_deleted)
    and (p_staff_id is null or s.id = p_staff_id)
  group by s.id, s.full_name, s.employee_code, s.is_deleted, s.is_active
  having (not s.is_deleted or count(d.id) > 0)
  order by s.full_name;
$$;

revoke all on function public.attendance_month_summary(date, date, uuid, boolean) from public, anon, authenticated;
grant all on function public.attendance_month_summary(date, date, uuid, boolean) to service_role;
