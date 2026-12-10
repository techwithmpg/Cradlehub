-- WEB-ATT-02: Unified Attendance Operational Integrity & Role-Aware Lifecycle.
-- Forward-only migration; do not replay historical migrations.
-- Reconciles:
--   1. Unified V1/V2 credited-time & early-arrival window (480 minutes / 8 hours) in DB guards.
--   2. Server/DB guard against accidental mid-shift QR clock-out without intentional early departure.
--   3. Role-aware closing reminders, active-duty deferrals (including utility turnover),
--      manager escalation, and bounded provisional auto-close across ALL staff categories.
--   4. Stale prior-business-day protection inside remote portal clock-out.
--   5. Historical September/November cash sessions remain untouched and isolated from current-day custody.

begin;

-- 1. Standardize early arrival window to 480 minutes (8 hours) when Attendance V2 / unified policy is enabled,
--    preserving 60-minute guard if explicitly disabled.
create or replace function public.enforce_qr_clock_in_shift_window()
returns trigger
language plpgsql
set search_path to ''
as $function$
declare
  v_minutes integer := 60;
begin
  if new.clock_in_method is distinct from 'qr' or new.status is distinct from 'checked_in' then
    return new;
  end if;
  if new.checked_in_at is null or new.schedule_source not in ('weekly', 'override')
     or new.schedule_source is null or nullif(new.schedule_source_id, '') is null
     or new.scheduled_start_at is null or new.scheduled_end_at is null
     or new.scheduled_end_at <= new.scheduled_start_at then
    raise exception using errcode = '23514', message = 'attendance_qr_clock_in_requires_resolved_shift';
  end if;
  if public.attendance_v2_enabled() or new.attendance_policy_snapshot->'v2'->>'version' = '2' then
    v_minutes := 480;
  end if;
  if new.checked_in_at < new.scheduled_start_at - make_interval(mins => v_minutes)
     or new.checked_in_at >= new.scheduled_end_at then
    raise exception using errcode = '23514', message = 'attendance_qr_clock_in_outside_shift_window';
  end if;
  return new;
end;
$function$;

-- 2. Reconcile attendance_v2_private.guard_credit so unified V2 credited working time
--    is stamped whenever public.attendance_v2_enabled() is true.
create or replace function attendance_v2_private.guard_credit()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_credit jsonb;
  v_start timestamptz;
  v_end timestamptz;
  v_schedule_bound timestamptz;
  v_actual timestamptz;
  v_state text;
  v_enabled timestamptz;
  v_v2_active boolean;
  v_service_end timestamptz;
  v_source uuid;
  v_buffer_mins integer;
  v_completion_bound timestamptz;
  v_cash_end timestamptz;
  v_source_kind text;
  v_has_active_work boolean;
begin
  select enabled_at into v_enabled from attendance_v2_private.control where id;
  v_v2_active := public.attendance_v2_enabled() or (v_enabled is not null);
  if tg_op = 'INSERT' then
    if not v_v2_active
       or (v_enabled is not null and not public.attendance_v2_enabled() and new.checked_in_at < v_enabled)
       or new.clock_in_method <> 'qr' then
      return new;
    end if;
    -- Serialize cross-branch open session checks using the staff row lock.
    perform 1 from public.staff where id = new.staff_id for update;
    if exists (
      select 1 from public.staff_shift_checkins c
      where c.staff_id = new.staff_id
        and c.status = 'checked_in'
        and c.checked_out_at is null
        and c.is_test = new.is_test
        and c.id <> new.id
    ) then
      raise exception using errcode = '23514', message = 'attendance_conflicting_open_session';
    end if;
    v_credit := jsonb_build_object('version', 2);
  else
    v_credit := old.attendance_policy_snapshot->'v2';
    if v_credit->>'version' is distinct from '2' then
      return new;
    end if;
    v_credit := v_credit || coalesce(new.attendance_policy_snapshot->'v2', '{}'::jsonb);
  end if;

  v_start := greatest(new.checked_in_at, coalesce(new.scheduled_start_at, new.checked_in_at));
  v_schedule_bound := greatest(
    new.scheduled_end_at,
    nullif(new.attendance_policy_snapshot->>'resolvedScheduleEndAt', '')::timestamptz
  );
  v_end := coalesce(
    nullif(v_credit->>'authorizedEndAt', '')::timestamptz,
    v_schedule_bound,
    new.scheduled_end_at
  );
  v_end := greatest(v_end, v_schedule_bound);

  v_source := nullif(new.attendance_policy_snapshot->>'sourceBookingId', '')::uuid;
  v_source_kind := coalesce(
    nullif(new.attendance_policy_snapshot->>'kind', ''),
    new.attendance_policy_source,
    'schedule'
  );
  v_buffer_mins := least(360, greatest(0, coalesce((new.attendance_policy_snapshot->>'appliedBufferMinutes')::integer, 0)));
  v_has_active_work :=
    coalesce((new.attendance_policy_snapshot->>'hasActiveAssignment')::boolean, false) or
    coalesce((new.attendance_policy_snapshot->>'hasUpcomingAssignment')::boolean, false);

  if v_source is not null then
    select greatest(b.session_completed_at, b.completed_at)
    into v_service_end
    from public.bookings b
    where b.id = v_source
      and b.branch_id = new.branch_id
      and b.status not in ('cancelled', 'no_show')
      and coalesce(b.booking_progress_status, '') <> 'no_show'
      and (
        b.staff_id = new.staff_id
        or b.driver_id = new.staff_id
        or new.attendance_policy_snapshot->>'staffCategory' = 'crm_front_desk'
      );
    if v_service_end is not null then
      v_completion_bound := v_service_end + make_interval(mins => v_buffer_mins);
      if v_source_kind in ('home_service', 'driver_trip')
         and not v_has_active_work
         and new.attendance_expected_end_at is not null
         and new.attendance_expected_end_at <= v_completion_bound + interval '1 second'
         and new.attendance_expected_end_at >= new.checked_in_at then
        v_end := v_completion_bound;
      else
        v_end := greatest(v_end, v_completion_bound);
      end if;
    end if;
  end if;

  if new.attendance_policy_snapshot->>'staffCategory' = 'crm_front_desk'
     and to_regclass('public.cash_sessions') is not null
     and to_regclass('public.cash_session_handovers') is not null then
    select greatest(
      (select max(cs.closed_at)
         from public.cash_sessions cs
        where cs.branch_id = new.branch_id
          and cs.closed_by = new.staff_id
          and cs.closed_at >= new.checked_in_at
          and cs.business_date = coalesce(new.attendance_business_date, new.shift_date)
          and cs.closed_at <= coalesce(new.checked_out_at, now())),
      (select max(h.created_at)
         from public.cash_session_handovers h
         join public.cash_sessions cs on cs.id = h.cash_session_id
        where h.branch_id = new.branch_id
          and cs.branch_id = new.branch_id
          and cs.business_date = coalesce(new.attendance_business_date, new.shift_date)
          and h.outgoing_custodian_id = new.staff_id
          and h.created_at >= new.checked_in_at
          and h.created_at <= coalesce(new.checked_out_at, now()))
    ) into v_cash_end;
    v_end := greatest(v_end, v_cash_end);
  end if;

  if new.scheduled_start_at is null or new.scheduled_end_at is null then
    v_end := null;
  end if;

  v_actual := case
    when new.clock_out_method in (
      'qr', 'staff_portal_home_service', 'staff_portal_closing_shift', 'driver_portal_final_trip'
    ) then new.checked_out_at
    else null
  end;

  v_state := case
    when v_end is null then 'review'
    when new.checked_out_at is null and (new.clock_in_method = 'manual_review' or new.clock_out_method = 'manual_review') then 'review'
    when new.clock_out_method = 'system_auto_close' or new.checked_out_at is null then 'preliminary'
    when new.checked_out_at > v_end or new.exception_state = 'open' then 'review'
    else 'final'
  end;

  if tg_op = 'UPDATE' and new.clock_out_method = 'manual_review'
     and (new.checked_out_at is distinct from old.checked_out_at or old.clock_out_method = 'system_auto_close') then
    new.provisional_auto_closed_at := null;
    new.clock_out_confirmation_required := false;
  end if;

  new.worked_minutes := case
    when v_end is null or new.checked_out_at is null then 0
    else greatest(0, round(extract(epoch from (least(new.checked_out_at, v_end) - v_start)) / 60.0)::integer)
  end;

  new.attendance_policy_snapshot := coalesce(new.attendance_policy_snapshot, '{}'::jsonb) ||
    jsonb_build_object(
      'v2',
      v_credit || jsonb_build_object(
        'version', 2,
        'actualArrivalAt', new.checked_in_at,
        'creditedStartAt', v_start,
        'revision', case when tg_op = 'INSERT' then 1 else coalesce((old.attendance_policy_snapshot->'v2'->>'revision')::integer, 0) + 1 end,
        'authorizedEndAt', v_end,
        'creditedEndAt', case when new.checked_out_at is null then null else least(new.checked_out_at, v_end) end,
        'actualClockOutAt', v_actual,
        'state', v_state,
        'reason', case
          when v_end is null then 'missing_schedule_end'
          when new.checked_out_at > v_end then 'unverified_overtime'
          when new.clock_out_method = 'system_auto_close' then 'system_provisional_closure'
          else 'scheduled_credit'
        end
      )
    );

  return new;
end;
$function$;

-- 3. Extend recalculate_attendance_clock_out_policy to support role-aware closing automation
--    for ALL staff categories, utility room turnover checks, and stale prior-day remote clock-out protection.
create or replace function public.recalculate_attendance_clock_out_policy(
  p_checkin_id uuid,
  p_calculated_at timestamp with time zone default now()
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_now timestamptz := coalesce(p_calculated_at, now());
  v_checkin public.staff_shift_checkins%rowtype;
  v_staff public.staff%rowtype;
  v_settings public.attendance_settings%rowtype;
  v_rule public.attendance_staff_category_rules%rowtype;
  v_rule_version public.attendance_rule_versions%rowtype;
  v_values jsonb := '{}'::jsonb;
  v_category text := 'other';
  v_timezone text;
  v_boundary time;
  v_business_date date;
  v_current_business_date date;
  v_scope_start timestamptz;
  v_scope_end timestamptz;
  v_schedule_end timestamptz;
  v_override_end timestamptz;
  v_override_id uuid;
  v_source text := 'schedule';
  v_source_booking_id uuid;
  v_source_dispatch_id uuid;
  v_source_trip_id uuid;
  v_source_completion timestamptz;
  v_source_scheduled_start timestamptz;
  v_source_delivery_type text;
  v_source_progress text;
  v_source_status text;
  v_buffer integer := 0;
  v_service_buffer integer;
  v_home_buffer integer;
  v_driver_buffer integer;
  v_crm_buffer integer;
  v_late_grace integer;
  v_early_tolerance integer;
  v_escalation_delay integer;
  v_hard_delay integer;
  v_final_release boolean;
  v_portal_closing_enabled boolean;
  v_is_service_provider boolean := false;
  v_has_active boolean := false;
  v_has_upcoming boolean := false;
  v_has_open_cash boolean := false;
  v_has_active_turnover boolean := false;
  v_cash_end timestamptz;
  v_next_assignment_at timestamptz;
  v_expected timestamptz;
  v_earliest timestamptz;
  v_latest timestamptz;
  v_reminder timestamptz;
  v_escalation timestamptz;
  v_hard timestamptz;
  v_provisional timestamptz;
  v_safety_enabled boolean := false;
  v_is_stale_prior_day boolean := false;
  v_portal_eligible boolean := false;
  v_portal_reason text := 'use_branch_qr';
  v_portal_method text;
  v_candidate_snapshot jsonb;
  v_snapshot jsonb;
  v_changed boolean := false;
begin
  if p_checkin_id is null then
    raise exception using errcode = '22023', message = 'Attendance record is required.';
  end if;

  select checkin.* into v_checkin
  from public.staff_shift_checkins as checkin
  where checkin.id = p_checkin_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Attendance record was not found.';
  end if;

  select staff.* into v_staff from public.staff as staff where staff.id = v_checkin.staff_id;
  select settings.* into v_settings
  from public.attendance_settings as settings
  where settings.branch_id = v_checkin.branch_id;

  if v_staff.id is null or v_settings.branch_id is null then
    raise exception using errcode = 'P0002', message = 'Attendance policy context was not found.';
  end if;

  v_category := public.resolve_attendance_staff_category(v_staff);
  v_business_date := coalesce(v_checkin.attendance_business_date, v_checkin.shift_date);
  v_timezone := coalesce(v_settings.timezone, nullif(v_checkin.branch_timezone, ''), 'Asia/Manila');
  v_boundary := coalesce(v_settings.attendance_day_boundary, '06:00:00'::time);
  v_current_business_date := ((v_now at time zone v_timezone) - v_boundary)::date;
  v_scope_start := (v_business_date::text || ' ' || v_boundary::text)::timestamp at time zone v_timezone;
  v_scope_end := v_scope_start + interval '24 hours';
  v_schedule_end := v_checkin.scheduled_end_at;

  select version.* into v_rule_version
  from public.attendance_rule_versions as version
  where version.branch_id = v_checkin.branch_id
    and version.effective_from <= v_now
  order by version.effective_from desc
  limit 1;
  v_values := case when v_rule_version.id is null then '{}'::jsonb else v_rule_version.rule_values end;

  select rule.* into v_rule
  from public.attendance_staff_category_rules as rule
  where rule.branch_id = v_checkin.branch_id
    and rule.staff_category = v_category
    and rule.effective_from <= v_now
    and (rule.effective_until is null or rule.effective_until > v_now)
  order by rule.effective_from desc
  limit 1;

  v_service_buffer := coalesce(
    v_rule.service_cleanup_buffer_minutes,
    nullif(v_values->>'service_cleanup_buffer_minutes', '')::integer,
    15
  );
  v_home_buffer := coalesce(
    v_rule.home_service_wrap_up_buffer_minutes,
    nullif(v_values->>'home_service_wrap_up_buffer_minutes', '')::integer,
    v_service_buffer
  );
  v_driver_buffer := coalesce(
    v_rule.driver_return_buffer_minutes,
    nullif(v_values->>'driver_return_buffer_minutes', '')::integer,
    0
  );
  v_crm_buffer := coalesce(
    nullif(v_values->>'crm_closing_buffer_minutes', '')::integer,
    v_settings.crm_closing_buffer_minutes,
    30
  );
  v_late_grace := coalesce(
    v_rule.late_grace_minutes,
    nullif(v_values->>'late_grace_minutes', '')::integer,
    v_settings.late_grace_minutes,
    10
  );
  v_early_tolerance := coalesce(
    v_rule.early_leave_threshold_minutes,
    nullif(v_values->>'early_leave_threshold_minutes', '')::integer,
    v_settings.early_leave_threshold_minutes,
    5
  );
  v_escalation_delay := coalesce(
    nullif(v_values->>'crm_manager_escalation_delay_minutes', '')::integer,
    v_settings.crm_manager_escalation_delay_minutes,
    30
  );
  v_hard_delay := coalesce(
    nullif(v_values->>'crm_hard_cutoff_delay_minutes', '')::integer,
    v_settings.crm_hard_cutoff_delay_minutes,
    60
  );
  v_final_release := coalesce(
    v_rule.final_client_release_enabled,
    nullif(v_values->>'final_client_release_enabled', '')::boolean,
    false
  );
  v_portal_closing_enabled := coalesce(
    v_rule.portal_closing_shift_enabled,
    nullif(v_values->>'portal_closing_shift_enabled', '')::boolean,
    v_category in ('crm_front_desk', 'therapists')
  );

  select
    (override.override_date::text || ' ' || override.end_time::text)::timestamp
      at time zone v_timezone
      + case when override.ends_next_day then interval '1 day' else interval '0' end,
    override.id
  into v_override_end, v_override_id
  from public.schedule_overrides as override
  where override.staff_id = v_checkin.staff_id
    and override.override_date = v_business_date
    and override.is_day_off = false
    and override.end_time is not null
    and override.created_by is not null
  order by override.created_at desc
  limit 1;

  if v_override_end is not null then
    v_schedule_end := v_override_end;
  elsif v_checkin.schedule_source = 'weekly' and v_checkin.schedule_source_id is not null then
    select
      (v_business_date::text || ' ' || schedule.end_time::text)::timestamp
        at time zone v_timezone
        + case when schedule.ends_next_day then interval '1 day' else interval '0' end
    into v_override_end
    from public.staff_schedules as schedule
    where schedule.id::text = v_checkin.schedule_source_id
      and schedule.staff_id = v_checkin.staff_id
      and schedule.is_active = true;
    v_schedule_end := coalesce(v_override_end, v_schedule_end);
  end if;

  if v_schedule_end is null then
    v_schedule_end := v_scope_end;
  end if;

  v_is_service_provider := v_category in ('therapists', 'salon')
    or exists (
      select 1 from public.staff_services as capability
      where capability.staff_id = v_checkin.staff_id
    );

  if v_category = 'crm_front_desk'
     and lower(coalesce(v_checkin.shift_type, '')) = 'closing'
     and coalesce(
       v_rule.crm_closing_policy_enabled,
       nullif(v_values->>'crm_closing_policy_enabled', '')::boolean,
       v_settings.crm_closing_policy_enabled,
       true
     ) then
    select candidate.id,
           candidate.completion_at,
           candidate.scheduled_start_at,
           candidate.delivery_type,
           candidate.booking_progress_status,
           candidate.status
    into v_source_booking_id, v_source_completion, v_source_scheduled_start,
         v_source_delivery_type, v_source_progress, v_source_status
    from (
      select booking.id,
             booking.delivery_type,
             booking.booking_progress_status,
             booking.status,
             (booking.booking_date::text || ' ' || booking.start_time::text)::timestamp
               at time zone v_timezone as scheduled_start_at,
             coalesce(
               booking.session_completed_at,
               booking.completed_at,
               booking.session_due_at,
               case when booking.session_started_at is not null then
                 booking.session_started_at + make_interval(
                   mins => coalesce(booking.session_duration_minutes_snapshot, service.duration_minutes, 60)
                 )
               end,
               (booking.booking_date::text || ' ' || booking.end_time::text)::timestamp
                 at time zone v_timezone
                 + case when booking.end_time <= booking.start_time then interval '1 day' else interval '0' end
             ) as completion_at
      from public.bookings as booking
      left join public.services as service on service.id = booking.service_id
      where booking.branch_id = v_checkin.branch_id
        and booking.delivery_type = 'in_spa'
        and booking.status not in ('cancelled', 'no_show')
        and coalesce(booking.booking_progress_status, '') <> 'no_show'
        and booking.booking_date between v_business_date and v_business_date + 1
        and (
          (v_checkin.is_test and lower(coalesce(
            booking.metadata->>'isTest', booking.metadata->>'is_test',
            booking.metadata->>'test_mode', 'false'
          )) in ('true', '1', 'yes'))
          or (not v_checkin.is_test and lower(coalesce(
            booking.metadata->>'isTest', booking.metadata->>'is_test',
            booking.metadata->>'test_mode', 'false'
          )) not in ('true', '1', 'yes'))
        )
    ) as candidate
    where candidate.scheduled_start_at >= v_scope_start
      and candidate.scheduled_start_at < v_scope_end
    order by candidate.completion_at desc, candidate.id
    limit 1;

    v_source := case when v_source_booking_id is null then 'schedule' else 'crm_closing' end;
    v_buffer := case when v_source_booking_id is null then 0 else v_crm_buffer end;
  elsif v_category = 'drivers' then
    select candidate.id,
           candidate.id,
           candidate.completion_at,
           candidate.scheduled_start_at,
           candidate.delivery_type,
           candidate.booking_progress_status,
           candidate.status
    into v_source_booking_id, v_source_trip_id, v_source_completion,
         v_source_scheduled_start, v_source_delivery_type, v_source_progress, v_source_status
    from (
      select booking.id,
             booking.delivery_type,
             booking.booking_progress_status,
             booking.status,
             (booking.booking_date::text || ' ' || booking.start_time::text)::timestamp
               at time zone v_timezone as scheduled_start_at,
             coalesce(
               booking.completed_at,
               booking.session_completed_at,
               booking.session_due_at,
               (booking.booking_date::text || ' ' || booking.end_time::text)::timestamp
                 at time zone v_timezone
                 + case when booking.end_time <= booking.start_time then interval '1 day' else interval '0' end
             ) as completion_at
      from public.bookings as booking
      where booking.branch_id = v_checkin.branch_id
        and booking.driver_id = v_checkin.staff_id
        and booking.delivery_type = 'home_service'
        and booking.status not in ('cancelled', 'no_show')
        and coalesce(booking.booking_progress_status, '') <> 'no_show'
        and booking.booking_date between v_business_date and v_business_date + 1
        and (
          (v_checkin.is_test and lower(coalesce(
            booking.metadata->>'isTest', booking.metadata->>'is_test',
            booking.metadata->>'test_mode', 'false'
          )) in ('true', '1', 'yes'))
          or (not v_checkin.is_test and lower(coalesce(
            booking.metadata->>'isTest', booking.metadata->>'is_test',
            booking.metadata->>'test_mode', 'false'
          )) not in ('true', '1', 'yes'))
        )
    ) as candidate
    where candidate.scheduled_start_at >= v_scope_start
      and candidate.scheduled_start_at < v_scope_end
    order by candidate.completion_at desc, candidate.id
    limit 1;

    v_source := case when v_source_booking_id is null then 'schedule' else 'driver_trip' end;
    v_buffer := case when v_source_booking_id is null then 0 else v_driver_buffer end;
  elsif v_is_service_provider then
    select candidate.id,
           case when candidate.delivery_type = 'home_service' then candidate.id else null end,
           candidate.completion_at,
           candidate.scheduled_start_at,
           candidate.delivery_type,
           candidate.booking_progress_status,
           candidate.status
    into v_source_booking_id, v_source_dispatch_id, v_source_completion,
         v_source_scheduled_start, v_source_delivery_type, v_source_progress, v_source_status
    from (
      select booking.id,
             booking.delivery_type,
             booking.booking_progress_status,
             booking.status,
             (booking.booking_date::text || ' ' || booking.start_time::text)::timestamp
               at time zone v_timezone as scheduled_start_at,
             coalesce(
               booking.session_completed_at,
               booking.completed_at,
               booking.session_due_at,
               case when booking.session_started_at is not null then
                 booking.session_started_at + make_interval(
                   mins => coalesce(booking.session_duration_minutes_snapshot, service.duration_minutes, 60)
                 )
               end,
               (booking.booking_date::text || ' ' || booking.end_time::text)::timestamp
                 at time zone v_timezone
                 + case when booking.end_time <= booking.start_time then interval '1 day' else interval '0' end
             ) as completion_at
      from public.bookings as booking
      left join public.services as service on service.id = booking.service_id
      where booking.branch_id = v_checkin.branch_id
        and booking.staff_id = v_checkin.staff_id
        and booking.status not in ('cancelled', 'no_show')
        and coalesce(booking.booking_progress_status, '') <> 'no_show'
        and booking.booking_date between v_business_date and v_business_date + 1
        and (
          (v_checkin.is_test and lower(coalesce(
            booking.metadata->>'isTest', booking.metadata->>'is_test',
            booking.metadata->>'test_mode', 'false'
          )) in ('true', '1', 'yes'))
          or (not v_checkin.is_test and lower(coalesce(
            booking.metadata->>'isTest', booking.metadata->>'is_test',
            booking.metadata->>'test_mode', 'false'
          )) not in ('true', '1', 'yes'))
        )
    ) as candidate
    where candidate.scheduled_start_at >= v_scope_start
      and candidate.scheduled_start_at < v_scope_end
    order by candidate.completion_at desc, candidate.id
    limit 1;

    v_source := case
      when v_source_booking_id is null then 'schedule'
      when v_source_delivery_type = 'home_service' then 'home_service'
      else 'service_completion'
    end;
    v_buffer := case
      when v_source_booking_id is null then 0
      when v_source_delivery_type = 'home_service' then v_home_buffer
      else v_service_buffer
    end;
  end if;

  select coalesce(bool_or(candidate.is_active), false),
         coalesce(bool_or(candidate.is_upcoming), false),
         min(candidate.scheduled_start_at) filter (where candidate.is_upcoming)
  into v_has_active, v_has_upcoming, v_next_assignment_at
  from (
    select
      (booking.booking_date::text || ' ' || booking.start_time::text)::timestamp
        at time zone v_timezone as scheduled_start_at,
      (
        booking.status = 'in_progress'
        or booking.booking_progress_status in (
          'checked_in', 'travel_started', 'arrived', 'session_started'
        )
      ) and coalesce(booking.booking_progress_status, '') <> 'completed'
        and booking.session_completed_at is null
        and booking.completed_at is null as is_active,
      (
        (booking.booking_date::text || ' ' || booking.start_time::text)::timestamp
          at time zone v_timezone > v_now
        and booking.status in ('pending', 'pending_payment', 'pending_crm_confirmation', 'confirmed', 'in_progress')
        and coalesce(booking.booking_progress_status, 'not_started') not in ('completed', 'no_show')
      ) as is_upcoming
    from public.bookings as booking
    where booking.branch_id = v_checkin.branch_id
      and booking.status not in ('cancelled', 'no_show')
      and coalesce(booking.booking_progress_status, '') <> 'no_show'
      and booking.booking_date between v_business_date and v_business_date + 1
      and (
        (v_category = 'crm_front_desk'
          and lower(coalesce(v_checkin.shift_type, '')) = 'closing'
          and booking.delivery_type = 'in_spa')
        or (v_category = 'drivers'
          and booking.driver_id = v_checkin.staff_id
          and booking.delivery_type = 'home_service')
        or (v_category <> 'crm_front_desk'
          and v_category <> 'drivers'
          and v_is_service_provider
          and booking.staff_id = v_checkin.staff_id)
      )
      and (
        (v_checkin.is_test and lower(coalesce(
          booking.metadata->>'isTest', booking.metadata->>'is_test',
          booking.metadata->>'test_mode', 'false'
        )) in ('true', '1', 'yes'))
        or (not v_checkin.is_test and lower(coalesce(
          booking.metadata->>'isTest', booking.metadata->>'is_test',
          booking.metadata->>'test_mode', 'false'
        )) not in ('true', '1', 'yes'))
      )
  ) as candidate
  where candidate.scheduled_start_at >= v_scope_start
    and candidate.scheduled_start_at < v_scope_end;

  -- Utility room turnover tasks owned by this staff member also keep active duty open.
  if not v_checkin.is_test and v_category = 'utility' and to_regclass('public.workflow_tasks') is not null then
    select exists (
      select 1
      from public.workflow_tasks as wt
      where wt.branch_id = v_checkin.branch_id
        and wt.workspace_scope = 'utility'
        and wt.task_type = 'room_turnover'
        and wt.assigned_to_staff_id = v_checkin.staff_id
        and wt.status in ('open', 'in_progress')
    ) into v_has_active_turnover;
    v_has_active := v_has_active or coalesce(v_has_active_turnover, false);
  end if;

  v_expected := v_schedule_end;
  if v_source_completion is not null and v_source <> 'schedule' then
    v_expected := v_source_completion + make_interval(mins => v_buffer);
    if v_source in ('service_completion', 'home_service')
       and v_expected < v_schedule_end
       and not v_final_release
       and lower(coalesce(v_checkin.shift_type, '')) <> 'closing' then
      v_expected := v_schedule_end;
    end if;
  end if;

  if not v_checkin.is_test and to_regclass('public.cash_sessions') is not null then
    select exists (
      select 1
      from public.cash_sessions as cs
      where cs.branch_id = v_checkin.branch_id
        and cs.business_date = v_business_date
        and cs.status = 'open'
        and coalesce(cs.current_custodian_id, cs.opened_by) = v_checkin.staff_id
    ) into v_has_open_cash;
  end if;

  if not v_checkin.is_test
     and v_category = 'crm_front_desk'
     and lower(coalesce(v_checkin.shift_type, '')) = 'closing'
     and to_regclass('public.cash_sessions') is not null
     and to_regclass('public.cash_session_handovers') is not null then
    select greatest(
      (select max(cs.closed_at)
         from public.cash_sessions as cs
        where cs.branch_id = v_checkin.branch_id
          and cs.closed_by = v_checkin.staff_id
          and cs.business_date = v_business_date
          and cs.closed_at >= v_checkin.checked_in_at
          and cs.closed_at <= v_now),
      (select max(h.created_at)
         from public.cash_session_handovers as h
         join public.cash_sessions as cs on cs.id = h.cash_session_id
        where h.branch_id = v_checkin.branch_id
          and cs.branch_id = v_checkin.branch_id
          and cs.business_date = v_business_date
          and h.outgoing_custodian_id = v_checkin.staff_id
          and h.created_at >= v_checkin.checked_in_at
          and h.created_at <= v_now)
    ) into v_cash_end;
    v_expected := greatest(v_expected, coalesce(v_cash_end, v_expected));
  end if;

  v_earliest := v_expected - make_interval(mins => v_early_tolerance);
  v_latest := v_expected + make_interval(mins => v_late_grace);

  -- Role-aware closing safety lifecycle applies across ALL staff categories with bounded shift expectations.
  v_safety_enabled := v_expected is not null;
  if v_safety_enabled then
    v_reminder := v_latest;
    v_escalation := v_latest + make_interval(mins => v_escalation_delay);
    v_hard := v_latest + make_interval(mins => v_hard_delay);
    v_provisional := v_latest;
  end if;

  v_is_stale_prior_day := v_business_date < v_current_business_date
    and not v_has_active
    and v_now > coalesce(v_hard, v_latest, v_expected) + interval '2 hours';

  if v_checkin.status <> 'checked_in' or v_checkin.checked_out_at is not null then
    v_portal_reason := 'already_clocked_out';
  elsif v_is_stale_prior_day then
    v_portal_reason := 'stale_attendance_recovery_required';
  elsif v_has_active then
    v_portal_reason := 'active_assignment';
  elsif v_has_upcoming then
    v_portal_reason := 'upcoming_assignment';
  elsif v_has_open_cash then
    v_portal_reason := 'open_cash_session';
  elsif v_category = 'drivers'
     and v_source = 'driver_trip'
     and v_source_status = 'completed'
     and v_source_progress = 'completed'
     and v_source_completion is not null then
    v_portal_eligible := true;
    v_portal_reason := 'final_trip_complete';
    v_portal_method := 'driver_portal_final_trip';
  elsif v_category = 'therapists'
     and v_source = 'home_service'
     and v_source_status = 'completed'
     and v_source_progress = 'completed'
     and v_source_completion is not null then
    v_portal_eligible := true;
    v_portal_reason := 'final_home_service_complete';
    v_portal_method := 'staff_portal_home_service';
  elsif lower(coalesce(v_checkin.shift_type, '')) = 'closing'
     and v_category in ('crm_front_desk', 'therapists')
     and v_portal_closing_enabled
     and v_now >= v_earliest then
    v_portal_eligible := true;
    v_portal_reason := 'eligible_closing_shift';
    v_portal_method := 'staff_portal_closing_shift';
  elsif lower(coalesce(v_checkin.shift_type, '')) = 'closing'
     and v_category in ('crm_front_desk', 'therapists')
     and v_portal_closing_enabled then
    v_portal_reason := 'closing_duties_remain';
  else
    v_portal_reason := 'use_branch_qr';
  end if;

  v_candidate_snapshot := jsonb_build_object(
    'kind', v_source,
    'staffCategory', v_category,
    'branchRuleVersionId', v_rule_version.id,
    'categoryRuleId', v_rule.id,
    'timezone', v_timezone,
    'attendanceDayBoundary', v_boundary,
    'attendanceBusinessDate', v_business_date,
    'rawScheduledStartAt', v_checkin.scheduled_start_at,
    'rawScheduledEndAt', v_checkin.scheduled_end_at,
    'resolvedScheduleEndAt', v_schedule_end,
    'managerOverrideId', v_override_id,
    'expectedEndAt', v_expected,
    'earliestNormalClockOutAt', v_earliest,
    'latestNormalClockOutAt', v_latest,
    'reminderAt', v_reminder,
    'managerEscalationAt', v_escalation,
    'hardCutoffAt', v_hard,
    'provisionalClockOutAt', v_provisional,
    'sourceBookingId', v_source_booking_id,
    'sourceDispatchId', v_source_dispatch_id,
    'sourceTripId', v_source_trip_id,
    'sourceCompletionAt', v_source_completion,
    'sourceScheduledStartAt', v_source_scheduled_start,
    'appliedBufferMinutes', v_buffer,
    'lateGraceMinutes', v_late_grace,
    'earlyLeaveThresholdMinutes', v_early_tolerance,
    'activeServiceBlocksClockOut', true,
    'hasActiveAssignment', v_has_active,
    'hasUpcomingAssignment', v_has_upcoming,
    'hasActiveTurnover', v_has_active_turnover,
    'hasOpenCashSession', v_has_open_cash,
    'nextAssignmentAt', v_next_assignment_at,
    'portalClockOutEligible', v_portal_eligible,
    'portalEligibilityReason', v_portal_reason,
    'portalClockOutMethod', v_portal_method,
    'safetyProcessingEnabled', v_safety_enabled
  );

  v_changed :=
    v_checkin.attendance_expected_end_at is distinct from v_expected
    or v_checkin.earliest_normal_clock_out_at is distinct from v_earliest
    or v_checkin.latest_normal_clock_out_at is distinct from v_latest
    or v_checkin.clock_out_reminder_at is distinct from v_reminder
    or v_checkin.manager_escalation_at is distinct from v_escalation
    or v_checkin.hard_cutoff_at is distinct from v_hard
    or v_checkin.provisional_clock_out_at is distinct from v_provisional
    or v_checkin.attendance_policy_source is distinct from v_source
    or (coalesce(v_checkin.attendance_policy_snapshot, '{}'::jsonb) - 'calculatedAt' - 'v2')
       is distinct from v_candidate_snapshot;

  if v_changed and v_checkin.status = 'checked_in' and v_checkin.checked_out_at is null then
    v_snapshot :=
      (case
        when coalesce(v_checkin.attendance_policy_snapshot, '{}'::jsonb) ? 'v2'
          then jsonb_build_object('v2', v_checkin.attendance_policy_snapshot->'v2')
        else '{}'::jsonb
      end)
      || v_candidate_snapshot
      || jsonb_build_object('calculatedAt', v_now);
    update public.staff_shift_checkins
    set attendance_expected_end_at = v_expected,
        earliest_normal_clock_out_at = v_earliest,
        latest_normal_clock_out_at = v_latest,
        clock_out_reminder_at = v_reminder,
        manager_escalation_at = v_escalation,
        hard_cutoff_at = v_hard,
        provisional_clock_out_at = v_provisional,
        attendance_policy_source = v_source,
        attendance_policy_snapshot = v_snapshot,
        updated_at = v_now
    where id = v_checkin.id
      and status = 'checked_in'
      and checked_out_at is null;
  else
    v_snapshot := coalesce(v_checkin.attendance_policy_snapshot, '{}'::jsonb);
  end if;

  return jsonb_build_object(
    'checkin_id', v_checkin.id,
    'scheduled_end_at', v_schedule_end,
    'attendance_expected_end_at', v_expected,
    'earliest_normal_clock_out_at', v_earliest,
    'latest_normal_clock_out_at', v_latest,
    'clock_out_reminder_at', v_reminder,
    'manager_escalation_at', v_escalation,
    'hard_cutoff_at', v_hard,
    'provisional_clock_out_at', v_provisional,
    'attendance_policy_source', v_source,
    'attendance_policy_snapshot', v_snapshot,
    'has_active_assignment', v_has_active,
    'has_upcoming_assignment', v_has_upcoming,
    'has_open_cash_session', v_has_open_cash,
    'next_assignment_at', v_next_assignment_at,
    'portal_clock_out_eligible', v_portal_eligible,
    'portal_eligibility_reason', v_portal_reason,
    'portal_clock_out_method', v_portal_method,
    'changed', v_changed
  );
end;
$function$;

-- 4. Guard commit_attendance_portal_clock_out against stale prior-day attendance and compute bounded credit minutes.
create or replace function public.commit_attendance_portal_clock_out(
  p_auth_user_id uuid,
  p_device_fingerprint_hash text,
  p_request_id text
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'extensions'
as $function$
DECLARE
  v_now timestamptz := now();
  v_staff public.staff%rowtype;
  v_device public.staff_devices%rowtype;
  v_checkin public.staff_shift_checkins%rowtype;
  v_settings public.attendance_settings%rowtype;
  v_policy jsonb;
  v_existing jsonb;
  v_result jsonb;
  v_event_id uuid;
  v_open_count integer := 0;
  v_method text;
  v_reason text;
  v_eligible boolean := false;
  v_earliest timestamptz;
  v_latest timestamptz;
  v_expected timestamptz;
  v_credited_start timestamptz;
  v_early_minutes integer := 0;
  v_overtime_minutes integer := 0;
  v_worked_minutes integer := 0;
  v_classification text := 'normal';
  v_attendance_status text;
  v_exception_type text;
  v_exception_message text;
  v_dedupe_key text;
  v_nickname text;
  v_local_time text;
BEGIN
  IF p_auth_user_id IS NULL
     OR nullif(trim(coalesce(p_device_fingerprint_hash, '')), '') IS NULL
     OR nullif(trim(coalesce(p_request_id, '')), '') IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false, 'code', 'invalid_request',
      'title', 'Clock-out unavailable',
      'message', 'Sign in again and retry from your registered device.'
    );
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('attendance_scan_request'), hashtext(p_request_id));
  SELECT event.operation_result INTO v_existing
  FROM public.qr_scan_events AS event
  WHERE event.request_id = p_request_id AND event.operation_result IS NOT NULL
  ORDER BY event.created_at LIMIT 1;
  IF v_existing IS NOT NULL THEN RETURN v_existing || jsonb_build_object('replayed', true); END IF;

  SELECT staff.* INTO v_staff
  FROM public.staff AS staff
  WHERE staff.auth_user_id = p_auth_user_id
    AND staff.is_active = true AND staff.archived_at IS NULL AND staff.merged_into_staff_id IS NULL
  LIMIT 1 FOR UPDATE;

  IF v_staff.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'unauthorized', 'title', 'Clock-out unavailable', 'message', 'Your active staff profile could not be verified.');
  END IF;

  SELECT settings.* INTO v_settings FROM public.attendance_settings AS settings WHERE settings.branch_id = v_staff.branch_id;

  SELECT count(*)::integer INTO v_open_count
  FROM public.staff_shift_checkins AS checkin
  LEFT JOIN public.attendance_settings AS s2 ON s2.branch_id = checkin.branch_id
  WHERE checkin.staff_id = v_staff.id
    AND checkin.status = 'checked_in'
    AND checkin.checked_out_at IS NULL
    AND checkin.is_test = coalesce(s2.test_mode_enabled, v_settings.test_mode_enabled, false);

  SELECT checkin.* INTO v_checkin
  FROM public.staff_shift_checkins AS checkin
  LEFT JOIN public.attendance_settings AS s2 ON s2.branch_id = checkin.branch_id
  WHERE checkin.staff_id = v_staff.id
    AND checkin.status = 'checked_in'
    AND checkin.checked_out_at IS NULL
    AND checkin.is_test = coalesce(s2.test_mode_enabled, v_settings.test_mode_enabled, false)
  ORDER BY checkin.checked_in_at DESC LIMIT 1 FOR UPDATE OF checkin;

  IF v_open_count <> 1 OR v_checkin.id IS NULL THEN
    v_reason := CASE WHEN v_open_count > 1 THEN 'conflicting_open_attendance' ELSE 'no_open_attendance' END;
    v_result := jsonb_build_object(
      'ok', false, 'code', v_reason,
      'title', CASE WHEN v_open_count > 1 THEN 'Attendance needs CRM review' ELSE 'No open shift' END,
      'message', CASE WHEN v_open_count > 1 THEN 'Ask CRM to resolve the open Attendance records before clocking out.' ELSE 'There is no open Attendance shift to clock out.' END
    );
    RETURN public.write_attendance_portal_audit(
      v_staff.branch_id, v_staff.id, NULL, NULL, p_request_id,
      'blocked', v_reason, 'Portal clock-out was rejected.', v_result,
      coalesce(v_settings.test_mode_enabled, false)
    );
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('attendance_scan_staff'),
    hashtext(concat_ws(':', v_checkin.branch_id::text, v_staff.id::text, v_checkin.is_test::text)));

  SELECT checkin.* INTO v_checkin
  FROM public.staff_shift_checkins AS checkin
  WHERE checkin.id = v_checkin.id AND checkin.staff_id = v_staff.id
    AND checkin.status = 'checked_in' AND checkin.checked_out_at IS NULL
  FOR UPDATE;
  IF v_checkin.id IS NULL THEN
    v_result := jsonb_build_object('ok', false, 'code', 'already_clocked_out', 'title', 'Already clocked out', 'message', 'This Attendance shift is already complete.');
    RETURN public.write_attendance_portal_audit(v_staff.branch_id, v_staff.id, NULL, NULL, p_request_id, 'noop', 'already_clocked_out', 'Portal clock-out was already complete.', v_result, coalesce(v_settings.test_mode_enabled, false));
  END IF;

  SELECT device.* INTO v_device
  FROM public.staff_devices AS device
  WHERE device.device_fingerprint_hash = p_device_fingerprint_hash
    AND device.staff_id = v_staff.id
    AND device.status = 'active'
    AND device.trusted_after <= v_now
    AND device.revoked_at IS NULL
    AND (
      device.branch_id = v_checkin.branch_id
      OR (
        device.branch_id = v_staff.branch_id
        AND EXISTS (
          SELECT 1 FROM public.resolve_effective_attendance_branch(
            v_staff.id, v_checkin.branch_id, coalesce(v_checkin.attendance_business_date, v_checkin.shift_date), v_checkin.is_test
          ) auth WHERE auth.allowed AND auth.effective_branch_id = v_checkin.branch_id
        )
      )
    )
  ORDER BY (device.branch_id = v_checkin.branch_id) DESC
  LIMIT 1 FOR UPDATE;

  IF v_device.id IS NULL THEN
    v_result := jsonb_build_object('ok', false, 'code', 'unregistered_device', 'title', 'Registered device required', 'message', 'Use your registered Attendance device or ask CRM for help.');
    RETURN public.write_attendance_portal_audit(v_checkin.branch_id, v_staff.id, NULL, v_checkin.id, p_request_id, 'blocked', 'unregistered_device', 'Portal clock-out requires a registered device.', v_result, v_checkin.is_test);
  END IF;

  v_policy := public.recalculate_attendance_clock_out_policy(v_checkin.id, v_now);
  v_eligible := coalesce((v_policy->>'portal_clock_out_eligible')::boolean, false);
  v_reason := coalesce(v_policy->>'portal_eligibility_reason', 'use_branch_qr');
  v_method := nullif(v_policy->>'portal_clock_out_method', '');

  IF NOT v_eligible OR v_method IS NULL THEN
    v_result := jsonb_build_object(
      'ok', false, 'code', v_reason,
      'title', CASE
        WHEN v_reason = 'stale_attendance_recovery_required' THEN 'Previous shift requires recovery'
        WHEN v_reason = 'active_assignment' THEN 'Complete your current assignment'
        WHEN v_reason = 'upcoming_assignment' THEN 'Another assignment is still scheduled'
        WHEN v_reason = 'open_cash_session' THEN 'Open cash session remains'
        WHEN v_reason = 'closing_duties_remain' THEN 'Closing duties remain'
        ELSE 'Use the branch QR' END,
      'message', CASE
        WHEN v_reason = 'stale_attendance_recovery_required' THEN 'This open attendance record is from a previous business day. Ask CRM to recover it before clocking out.'
        WHEN v_reason = 'active_assignment' THEN 'Complete the active service or dispatch before clocking out.'
        WHEN v_reason = 'upcoming_assignment' THEN 'You can clock out after completing your final service.'
        WHEN v_reason = 'open_cash_session' THEN 'Close or hand over your open cash session before clocking out.'
        WHEN v_reason = 'closing_duties_remain' THEN 'Clock-out becomes available after the closing completion window.'
        ELSE 'Branch QR remains the normal clock-out method for this shift.' END,
      'next_assignment_at', v_policy->'next_assignment_at',
      'expected_clock_out_at', v_policy->'attendance_expected_end_at'
    );
    RETURN public.write_attendance_portal_audit(v_checkin.branch_id, v_staff.id, v_device.id, v_checkin.id, p_request_id, 'blocked', v_reason, 'Portal clock-out was not eligible.', v_result, v_checkin.is_test);
  END IF;

  v_expected := nullif(v_policy->>'attendance_expected_end_at', '')::timestamptz;
  v_earliest := nullif(v_policy->>'earliest_normal_clock_out_at', '')::timestamptz;
  v_latest := nullif(v_policy->>'latest_normal_clock_out_at', '')::timestamptz;
  v_credited_start := greatest(v_checkin.checked_in_at, coalesce(v_checkin.scheduled_start_at, v_checkin.checked_in_at));
  v_worked_minutes := greatest(0, round(extract(epoch FROM (least(v_now, coalesce(v_latest, v_expected, v_now)) - v_credited_start)) / 60.0)::integer);
  IF v_earliest IS NOT NULL AND v_now < v_earliest THEN
    v_classification := 'early'; v_early_minutes := round(extract(epoch FROM (v_earliest - v_now)) / 60.0)::integer;
  ELSIF v_latest IS NOT NULL AND v_now > v_latest THEN
    v_classification := 'overtime'; v_overtime_minutes := round(extract(epoch FROM (v_now - v_latest)) / 60.0)::integer;
  END IF;

  v_attendance_status := CASE
    WHEN v_checkin.late_minutes > 0 THEN 'late'
    WHEN v_classification = 'early' THEN 'early_leave'
    WHEN v_classification = 'overtime' THEN 'overtime'
    ELSE 'present' END;
  v_nickname := coalesce(nullif(v_staff.nickname, ''), split_part(v_staff.full_name, ' ', 1), 'there');
  v_local_time := to_char(v_now AT TIME ZONE coalesce(v_checkin.branch_timezone, v_settings.timezone, 'Asia/Manila'), 'FMHH12:MI AM');

  UPDATE public.staff_shift_checkins
  SET checked_out_at = v_now, status = 'checked_out', clock_out_method = v_method,
      worked_minutes = v_worked_minutes, early_leave_minutes = v_early_minutes, overtime_minutes = v_overtime_minutes,
      attendance_status = v_attendance_status,
      exception_state = CASE WHEN v_classification = 'normal' THEN exception_state ELSE 'open' END,
      attendance_policy_snapshot = attendance_policy_snapshot || jsonb_build_object(
        'clockOutMethod', v_method, 'portalEligibilityReason', v_reason,
        'actualClockOutAt', v_now, 'classification', v_classification
      ),
      updated_at = v_now
  WHERE id = v_checkin.id AND status = 'checked_in' AND checked_out_at IS NULL;

  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Attendance was completed concurrently.'; END IF;

  UPDATE public.staff_assistance_assignments
  SET status = 'completed', completed_at = v_now, updated_at = v_now
  WHERE staff_id = v_staff.id AND status = 'arrived_clocked_in';

  v_result := jsonb_build_object(
    'ok', true, 'code', 'clocked_out',
    'title', CASE
      WHEN v_classification = 'early' THEN 'Clocked out · For review'
      WHEN v_classification = 'overtime' THEN 'Clocked out · Overtime recorded'
      ELSE format('All done, %s', v_nickname) END,
    'message', CASE
      WHEN v_classification = 'early' THEN 'Your clock-out was earlier than the expected completion window.'
      WHEN v_classification = 'overtime' THEN 'Your final work completed later than expected.'
      WHEN v_method = 'staff_portal_home_service' THEN format('Your home-service shift ended at %s.', v_local_time)
      ELSE format('Your shift ended at %s.', v_local_time) END,
    'classification', v_classification, 'checkin_id', v_checkin.id, 'clock_out_method', v_method,
    'checked_out_at', v_now, 'expected_clock_out_at', v_expected,
    'early_leave_minutes', v_early_minutes, 'overtime_minutes', v_overtime_minutes, 'is_test', v_checkin.is_test
  );
  v_result := public.write_attendance_portal_audit(
    v_checkin.branch_id, v_staff.id, v_device.id, v_checkin.id, p_request_id,
    'success', v_classification, 'Portal clock-out recorded.', v_result, v_checkin.is_test
  );
  v_event_id := (v_result->>'scan_event_id')::uuid;

  UPDATE public.staff_shift_checkins SET clock_out_scan_event_id = v_event_id WHERE id = v_checkin.id;
  UPDATE public.staff_devices SET last_seen_at = v_now, updated_at = v_now WHERE id = v_device.id;

  IF v_classification <> 'normal' THEN
    v_exception_type := CASE WHEN v_classification = 'early' THEN 'early_leave' ELSE 'overtime' END;
    v_exception_message := CASE
      WHEN v_classification = 'early' THEN format('%s clocked out %s minutes before the dynamic completion window.', v_staff.full_name, v_early_minutes)
      ELSE format('%s clocked out %s minutes after the dynamic completion window.', v_staff.full_name, v_overtime_minutes)
    END;
    v_dedupe_key := concat_ws('|', v_staff.id, v_checkin.id, v_exception_type, CASE WHEN v_checkin.is_test THEN 'test' ELSE 'live' END);
    INSERT INTO public.attendance_exceptions (
      branch_id, staff_id, checkin_id, scan_event_id, latest_scan_event_id,
      exception_type, severity, message, metadata, dedupe_key, recommended_action, priority, related_checkin_ids, is_test
    ) VALUES (
      v_checkin.branch_id, v_staff.id, v_checkin.id, v_event_id, v_event_id,
      v_exception_type, 'warning', v_exception_message,
      jsonb_build_object('internalExceptionType', v_exception_type || '_portal_clock_out', 'clockOutMethod', v_method, 'classification', v_classification, 'expectedClockOutAt', v_expected, 'actualClockOutAt', v_now, 'policySnapshot', v_policy->'attendance_policy_snapshot'),
      v_dedupe_key, 'review_clock_out', 'normal', ARRAY[v_checkin.id], v_checkin.is_test
    ) ON CONFLICT DO NOTHING;
  END IF;

  RETURN v_result;
END;
$function$;

-- 5. Add DB-level mid-shift QR clock-out protection inside commit_attendance_scan_transaction:
--    an unconfirmed QR clock-out before earliest_normal_clock_out_at cannot close an active shift.
create or replace function public.commit_attendance_scan_transaction(
  p_request_id text,
  p_branch_id uuid,
  p_qr_point_id uuid,
  p_staff_id uuid,
  p_device_id uuid,
  p_scan_type text,
  p_action text,
  p_outcome text,
  p_reason_code text default null,
  p_message text default null,
  p_user_agent text default null,
  p_ip_address text default null,
  p_metadata jsonb default '{}'::jsonb,
  p_is_test boolean default false,
  p_public_result jsonb default null,
  p_checkin_id uuid default null,
  p_checkin_insert jsonb default null,
  p_checkin_update jsonb default null,
  p_exception jsonb default null,
  p_device_scan_type text default 'attendance'
)
returns table(
  success boolean,
  code text,
  scan_event_id uuid,
  checkin_id uuid,
  recovery_issue_id uuid,
  operation_result jsonb,
  message text
)
language plpgsql
set search_path to 'public', 'extensions'
as $function$
declare
  v_now timestamptz := now();
  v_existing_event public.qr_scan_events%rowtype;
  v_existing_checkin public.staff_shift_checkins%rowtype;
  v_scan_event_id uuid;
  v_checkin_id uuid := p_checkin_id;
  v_recovery_issue_id uuid;
  v_operation_result jsonb := coalesce(p_public_result, '{}'::jsonb);
  v_metadata jsonb := coalesce(p_metadata, '{}'::jsonb);
  v_ip_address inet;
  v_ip_text text;
  v_shift_instance_key text;
  v_shift_date date;
  v_shift_type text;
  v_exception_dedupe_key text;
  v_exception_metadata jsonb;
  v_exception_related_checkins uuid[];
begin
  if p_branch_id is null or p_scan_type is null or p_action is null or p_outcome is null then
    return query select false, 'invalid_request', null::uuid, null::uuid, null::uuid, null::jsonb, 'Missing scan commit fields.';
    return;
  end if;

  if p_scan_type not in ('attendance', 'room', 'activation', 'unknown') then
    return query select false, 'invalid_scan_type', null::uuid, null::uuid, null::uuid, null::jsonb, 'Unsupported scan type.';
    return;
  end if;

  if p_outcome not in ('success', 'blocked', 'exception', 'error', 'noop') then
    return query select false, 'invalid_outcome', null::uuid, null::uuid, null::uuid, null::jsonb, 'Unsupported scan outcome.';
    return;
  end if;

  if p_checkin_insert is not null and p_checkin_update is not null then
    return query select false, 'invalid_checkin_operation', null::uuid, null::uuid, null::uuid, null::jsonb, 'A scan cannot insert and update attendance in one commit.';
    return;
  end if;

  if p_request_id is not null then
    perform pg_advisory_xact_lock(hashtext('attendance_scan_request'), hashtext(p_request_id));

    select event_row.*
      into v_existing_event
    from public.qr_scan_events as event_row
    where event_row.request_id = p_request_id
    order by event_row.created_at
    limit 1
    for update;

    if found and public.attendance_v2_enabled() and
       (v_existing_event.staff_id is distinct from p_staff_id or v_existing_event.branch_id is distinct from p_branch_id
        or v_existing_event.device_id is distinct from p_device_id
        or v_existing_event.is_test is distinct from p_is_test
        or (p_checkin_id is not null and v_existing_event.checkin_id is distinct from p_checkin_id)) then
      return query select false, 'scan_request_mismatch', null::uuid, null::uuid, null::uuid, null::jsonb,
        'This scan request belongs to a different operation. Please scan again.';
      return;
    end if;
    if found and v_existing_event.operation_result is not null then
      return query select true, 'replayed', v_existing_event.id, v_existing_event.checkin_id, null::uuid, v_existing_event.operation_result, 'Committed scan result replayed.';
      return;
    end if;
  end if;

  if p_staff_id is not null then
    perform pg_advisory_xact_lock(
      hashtext('attendance_scan_staff'),
      hashtext(concat_ws(':', p_branch_id::text, p_staff_id::text, p_is_test::text))
    );

    perform 1 from public.staff where id = p_staff_id for update;
  end if;

  v_ip_text := nullif(trim(split_part(coalesce(p_ip_address, ''), ',', 1)), '');
  if v_ip_text is not null and v_ip_text ~ '^[0-9a-fA-F:.]+$' then
    begin
      v_ip_address := v_ip_text::inet;
    exception
      when invalid_text_representation then
        v_ip_address := null;
    end;
  end if;

  if p_is_test then
    v_metadata := v_metadata || jsonb_build_object('isTest', true);
  end if;

  if p_checkin_update is not null and public.attendance_v2_enabled() then
    select c.* into v_existing_checkin
    from public.staff_shift_checkins c
    where c.id = p_checkin_id and c.branch_id = p_branch_id and c.staff_id = p_staff_id
    for update;

    if found and v_existing_checkin.checked_out_at is null
       and nullif(p_checkin_update->>'checked_out_at', '')::timestamptz <=
         v_existing_checkin.checked_in_at + make_interval(secs => coalesce(
           (select duplicate_scan_window_seconds from public.attendance_settings where branch_id = p_branch_id), 90)) then
      p_checkin_update := null;
      p_exception := null;
      p_action := 'duplicate_scan';
      p_outcome := 'noop';
      p_reason_code := 'duplicate_scan';
      p_message := 'Arrival already recorded. No clock-out was inferred.';
      v_operation_result := jsonb_build_object(
        'ok', true, 'outcome', 'noop', 'title', 'Already recorded',
        'message', p_message, 'reasonCode', p_reason_code
      );
    elsif found and v_existing_checkin.checked_out_at is null
       and coalesce(p_checkin_update->>'status', '') = 'checked_out'
       and coalesce(p_checkin_update->>'clock_out_method', '') = 'qr'
       and v_existing_checkin.earliest_normal_clock_out_at is not null
       and coalesce(nullif(p_checkin_update->>'checked_out_at', '')::timestamptz, v_now) < v_existing_checkin.earliest_normal_clock_out_at
       and coalesce(v_metadata->>'intentionalEarlyDeparture', 'false') <> 'true' then
      p_checkin_update := null;
      p_exception := null;
      p_action := 'duplicate_scan';
      p_outcome := 'noop';
      p_reason_code := 'already_checked_in';
      p_message := 'You are already clocked in. No changes were made to your attendance.';
      v_operation_result := jsonb_build_object(
        'ok', true, 'outcome', 'noop', 'title', 'You are already clocked in',
        'message', p_message, 'reasonCode', p_reason_code
      );
    end if;
  end if;

  if p_checkin_update is not null then
    if p_checkin_id is null then
      return query select false, 'checkin_required', null::uuid, null::uuid, null::uuid, null::jsonb, 'Attendance update requires a selected check-in.';
      return;
    end if;

    select checkin_row.*
      into v_existing_checkin
    from public.staff_shift_checkins as checkin_row
    where checkin_row.id = p_checkin_id
      and checkin_row.branch_id = p_branch_id
      and (p_staff_id is null or checkin_row.staff_id = p_staff_id)
    for update;

    if not found or v_existing_checkin.status <> 'checked_in' or v_existing_checkin.checked_out_at is not null then
      return query select false, 'checkin_not_open', null::uuid, p_checkin_id, null::uuid, null::jsonb, 'Attendance record is no longer open.';
      return;
    end if;

    update public.staff_shift_checkins
       set shift_instance_key = coalesce(nullif(p_checkin_update->>'shift_instance_key', ''), shift_instance_key),
           schedule_source = coalesce(nullif(p_checkin_update->>'schedule_source', ''), schedule_source),
           schedule_source_id = coalesce(nullif(p_checkin_update->>'schedule_source_id', ''), schedule_source_id),
           branch_timezone = coalesce(nullif(p_checkin_update->>'branch_timezone', ''), branch_timezone),
           attendance_business_date = coalesce(nullif(p_checkin_update->>'attendance_business_date', '')::date, attendance_business_date),
           checked_out_at = coalesce(nullif(p_checkin_update->>'checked_out_at', '')::timestamptz, checked_out_at),
           status = coalesce(nullif(p_checkin_update->>'status', ''), status),
           clock_out_method = coalesce(nullif(p_checkin_update->>'clock_out_method', ''), clock_out_method),
           worked_minutes = coalesce((p_checkin_update->>'worked_minutes')::integer, worked_minutes),
           late_minutes = coalesce((p_checkin_update->>'late_minutes')::integer, late_minutes),
           early_leave_minutes = coalesce((p_checkin_update->>'early_leave_minutes')::integer, early_leave_minutes),
           overtime_minutes = coalesce((p_checkin_update->>'overtime_minutes')::integer, overtime_minutes),
           attendance_status = coalesce(nullif(p_checkin_update->>'attendance_status', ''), attendance_status),
           exception_state = coalesce(nullif(p_checkin_update->>'exception_state', ''), exception_state),
           notes = coalesce(nullif(p_checkin_update->>'notes', ''), notes),
           updated_at = v_now
     where id = p_checkin_id
     returning id into v_checkin_id;
  end if;

  if p_checkin_insert is not null and public.attendance_v2_enabled() then
    select c.* into v_existing_checkin from public.staff_shift_checkins c
    where c.staff_id = p_staff_id and c.is_test = p_is_test and c.status = 'checked_in'
      and c.checked_out_at is null
      and (c.branch_id <> p_branch_id or c.shift_instance_key is distinct from p_checkin_insert->>'shift_instance_key')
    order by c.id limit 1 for update;
    if found then
      p_checkin_insert := null;
      p_action := 'scan_captured';
      p_outcome := 'exception';
      p_reason_code := 'conflicting_open_checkin';
      p_message := 'Another open shift needs review. This scan was retained.';
      v_operation_result := jsonb_build_object(
        'ok', false, 'outcome', 'exception', 'severity', 'warning',
        'title', 'Attendance needs review', 'message', p_message, 'reasonCode', p_reason_code
      );
      p_exception := jsonb_build_object(
        'exception_type', 'manual', 'severity', 'warning', 'message', p_message,
        'dedupe_key', p_staff_id::text || ':v2-open-conflict',
        'metadata', jsonb_build_object('internalExceptionType', 'conflicting_open_checkin', 'existingCheckinId', v_existing_checkin.id)
      );
    end if;
  end if;

  if p_checkin_insert is not null then
    v_shift_instance_key := nullif(p_checkin_insert->>'shift_instance_key', '');
    v_shift_date := nullif(p_checkin_insert->>'shift_date', '')::date;
    v_shift_type := coalesce(nullif(p_checkin_insert->>'shift_type', ''), 'single');

    if p_staff_id is null or v_shift_date is null then
      return query select false, 'invalid_checkin_insert', null::uuid, null::uuid, null::uuid, null::jsonb, 'Attendance insert is missing staff or shift date.';
      return;
    end if;

    if v_shift_instance_key is not null then
      select checkin_row.*
        into v_existing_checkin
      from public.staff_shift_checkins as checkin_row
      where checkin_row.staff_id = p_staff_id
        and checkin_row.branch_id = p_branch_id
        and checkin_row.is_test = p_is_test
        and checkin_row.status <> 'voided'
        and checkin_row.shift_instance_key = v_shift_instance_key
      limit 1
      for update;
    else
      select checkin_row.*
        into v_existing_checkin
      from public.staff_shift_checkins as checkin_row
      where checkin_row.staff_id = p_staff_id
        and checkin_row.branch_id = p_branch_id
        and checkin_row.is_test = p_is_test
        and checkin_row.status <> 'voided'
        and checkin_row.shift_date = v_shift_date
        and checkin_row.shift_type = v_shift_type
      limit 1
      for update;
    end if;

    if found then
      v_checkin_id := v_existing_checkin.id;
      p_action := 'duplicate_scan';
      p_outcome := 'noop';
      p_reason_code := coalesce(p_reason_code, 'already_checked_in');
      p_message := coalesce(p_message, 'Attendance already exists for this shift.');
      v_operation_result := jsonb_build_object(
        'ok', true,
        'outcome', 'noop',
        'severity', 'info',
        'title', case when v_existing_checkin.status = 'checked_out' then 'Already checked out' else 'Already clocked in' end,
        'message', case when v_existing_checkin.status = 'checked_out' then 'Attendance is already completed for this scheduled shift.' else 'Attendance is already open for this scheduled shift.' end,
        'reasonCode', case when v_existing_checkin.status = 'checked_out' then 'already_checked_out' else 'already_checked_in' end
      );
    else
      insert into public.staff_shift_checkins (
        staff_id, branch_id, shift_date, shift_type, shift_instance_key,
        checked_in_at, status, source_qr_point_id, clock_in_method,
        scheduled_start_at, scheduled_end_at, schedule_source, schedule_source_id,
        branch_timezone, attendance_business_date, late_minutes,
        attendance_status, exception_state, is_test, notes
      )
      values (
        p_staff_id, p_branch_id, v_shift_date, v_shift_type, v_shift_instance_key,
        coalesce(nullif(p_checkin_insert->>'checked_in_at', '')::timestamptz, v_now),
        coalesce(nullif(p_checkin_insert->>'status', ''), 'checked_in'),
        p_qr_point_id,
        coalesce(nullif(p_checkin_insert->>'clock_in_method', ''), 'qr'),
        nullif(p_checkin_insert->>'scheduled_start_at', '')::timestamptz,
        nullif(p_checkin_insert->>'scheduled_end_at', '')::timestamptz,
        nullif(p_checkin_insert->>'schedule_source', ''),
        nullif(p_checkin_insert->>'schedule_source_id', ''),
        coalesce(nullif(p_checkin_insert->>'branch_timezone', ''), 'Asia/Manila'),
        nullif(p_checkin_insert->>'attendance_business_date', '')::date,
        coalesce((p_checkin_insert->>'late_minutes')::integer, 0),
        coalesce(nullif(p_checkin_insert->>'attendance_status', ''), 'present'),
        coalesce(nullif(p_checkin_insert->>'exception_state', ''), 'none'),
        p_is_test,
        nullif(p_checkin_insert->>'notes', '')
      )
      returning id into v_checkin_id;
    end if;
  end if;

  if v_existing_event.id is not null then
    update public.qr_scan_events
       set branch_id = p_branch_id,
           qr_point_id = p_qr_point_id,
           staff_id = p_staff_id,
           device_id = p_device_id,
           checkin_id = coalesce(v_checkin_id, p_checkin_id, qr_scan_events.checkin_id),
           scan_type = p_scan_type,
           action = p_action,
           outcome = p_outcome,
           reason_code = p_reason_code,
           message = p_message,
           user_agent = p_user_agent,
           ip_address = v_ip_address,
           metadata = v_metadata,
           is_test = p_is_test,
           operation_id = p_request_id
     where id = v_existing_event.id
     returning id into v_scan_event_id;
  else
    insert into public.qr_scan_events (
      branch_id, qr_point_id, staff_id, device_id, checkin_id,
      scan_type, action, outcome, reason_code, message,
      request_id, user_agent, ip_address, metadata, is_test, operation_id
    )
    values (
      p_branch_id, p_qr_point_id, p_staff_id, p_device_id, coalesce(v_checkin_id, p_checkin_id),
      p_scan_type, p_action, p_outcome, p_reason_code, p_message,
      p_request_id, p_user_agent, v_ip_address, v_metadata, p_is_test, p_request_id
    )
    returning id into v_scan_event_id;
  end if;

  if v_checkin_id is not null then
    if p_action = 'clock_in' then
      update public.staff_shift_checkins
         set clock_in_scan_event_id = coalesce(clock_in_scan_event_id, v_scan_event_id),
             updated_at = v_now
       where id = v_checkin_id;
    elsif p_action = 'clock_out' then
      update public.staff_shift_checkins
         set clock_out_scan_event_id = coalesce(clock_out_scan_event_id, v_scan_event_id),
             updated_at = v_now
       where id = v_checkin_id;
    end if;
  end if;

  if p_exception is not null then
    v_exception_dedupe_key := coalesce(
      nullif(p_exception->>'dedupe_key', ''),
      concat_ws('|', coalesce(p_staff_id::text, 'unknown_staff'), coalesce(v_checkin_id::text, 'no_checkin'), coalesce(nullif(p_exception->>'exception_type', ''), p_reason_code, 'manual'), case when p_is_test then 'test' else 'live' end)
    );
    v_exception_metadata := coalesce(p_exception->'metadata', '{}'::jsonb) || jsonb_build_object('dedupeKey', v_exception_dedupe_key);

    select exception_row.id, exception_row.related_checkin_ids
      into v_recovery_issue_id, v_exception_related_checkins
    from public.attendance_exceptions as exception_row
    where exception_row.branch_id = p_branch_id
      and exception_row.is_test = p_is_test
      and exception_row.status = 'open'
      and exception_row.dedupe_key = v_exception_dedupe_key
    limit 1
    for update;

    if v_recovery_issue_id is not null then
      if v_checkin_id is not null and not (v_checkin_id = any(coalesce(v_exception_related_checkins, '{}'::uuid[]))) then
        v_exception_related_checkins := array_append(coalesce(v_exception_related_checkins, '{}'::uuid[]), v_checkin_id);
      end if;

      update public.attendance_exceptions as attendance_exception
         set checkin_id = coalesce(v_checkin_id, attendance_exception.checkin_id),
             scan_event_id = v_scan_event_id,
             latest_scan_event_id = v_scan_event_id,
             severity = coalesce(nullif(p_exception->>'severity', ''), attendance_exception.severity),
             message = coalesce(nullif(p_exception->>'message', ''), attendance_exception.message),
             metadata = coalesce(attendance_exception.metadata, '{}'::jsonb) || v_exception_metadata,
             occurrence_count = greatest(1, attendance_exception.occurrence_count) + 1,
             detected_at = v_now,
             last_detected_at = v_now,
             related_checkin_ids = coalesce(v_exception_related_checkins, attendance_exception.related_checkin_ids),
             recommended_action = coalesce(nullif(p_exception->>'recommended_action', ''), attendance_exception.recommended_action),
             priority = coalesce(nullif(p_exception->>'priority', ''), attendance_exception.priority),
             updated_at = v_now
       where attendance_exception.id = v_recovery_issue_id;
    else
      insert into public.attendance_exceptions (
        branch_id, staff_id, checkin_id, scan_event_id, latest_scan_event_id,
        exception_type, severity, message, metadata, dedupe_key,
        occurrence_count, first_detected_at, last_detected_at,
        related_checkin_ids, recommended_action, priority, is_test
      )
      values (
        p_branch_id, p_staff_id, v_checkin_id, v_scan_event_id, v_scan_event_id,
        coalesce(nullif(p_exception->>'exception_type', ''), p_reason_code, 'manual'),
        coalesce(nullif(p_exception->>'severity', ''), 'warning'),
        coalesce(nullif(p_exception->>'message', ''), coalesce(p_message, 'Attendance scan needs review.')),
        v_exception_metadata, v_exception_dedupe_key, 1, v_now, v_now,
        case when v_checkin_id is null then '{}'::uuid[] else array[v_checkin_id] end,
        nullif(p_exception->>'recommended_action', ''),
        coalesce(nullif(p_exception->>'priority', ''), 'normal'),
        p_is_test
      )
      returning id into v_recovery_issue_id;
    end if;
  end if;

  if p_device_id is not null then
    if p_device_scan_type = 'service' then
      update public.staff_devices
         set last_seen_at = v_now, last_service_scan_at = v_now, updated_at = v_now
       where id = p_device_id;
    elsif p_device_scan_type = 'attendance' then
      update public.staff_devices
         set last_seen_at = v_now, last_attendance_scan_at = v_now, updated_at = v_now
       where id = p_device_id;
    end if;
  end if;

  v_operation_result := v_operation_result || jsonb_build_object('scanEventId', v_scan_event_id::text);
  if v_checkin_id is not null and v_operation_result ? 'attendance' then
    v_operation_result := jsonb_set(v_operation_result, '{attendance,attendanceId}', to_jsonb(v_checkin_id::text), true);
  end if;

  if v_checkin_id is not null and v_operation_result ? 'attendance' then
    select c.* into v_existing_checkin from public.staff_shift_checkins c where c.id = v_checkin_id;
    if v_existing_checkin.attendance_policy_snapshot->'v2'->>'version' = '2' then
      v_operation_result := jsonb_set(
        v_operation_result,
        '{attendance}',
        (v_operation_result->'attendance') || jsonb_build_object(
          'workedMinutes', v_existing_checkin.worked_minutes,
          'creditedStartAt', v_existing_checkin.attendance_policy_snapshot->'v2'->>'creditedStartAt'
        )
      );
    end if;
  end if;
  if v_checkin_id is not null and v_existing_checkin.attendance_policy_snapshot->'v2'->>'version' = '2' then
    v_metadata := v_metadata || jsonb_build_object(
      'creditedMetrics', jsonb_build_object('workedMinutes', v_existing_checkin.worked_minutes),
      'credit', v_existing_checkin.attendance_policy_snapshot->'v2'
    );
  end if;

  update public.qr_scan_events
     set metadata = v_metadata,
         operation_id = coalesce(p_request_id, operation_id),
         operation_result = v_operation_result,
         operation_result_recorded_at = v_now
   where id = v_scan_event_id;

  return query select true, 'committed', v_scan_event_id, v_checkin_id, v_recovery_issue_id, v_operation_result, 'Attendance scan committed.';
end;
$function$;

-- 6. Extend process_due_attendance_closing_interventions to handle ALL staff categories
--    (CRM/CSR, therapists, salon, drivers, utility, management) with role-aware active-duty deferrals.
create or replace function public.process_due_attendance_closing_interventions(
  p_stage text,
  p_processed_at timestamp with time zone default now(),
  p_batch_size integer default 50
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_stage text := lower(trim(coalesce(p_stage, '')));
  v_processed_at timestamptz := coalesce(p_processed_at, now());
  v_batch_size integer := greatest(1, least(coalesce(p_batch_size, 50), 200));
  v_due_query text;
  v_record record;
  v_policy jsonb;
  v_fresh_reminder_at timestamptz;
  v_fresh_hard_at timestamptz;
  v_scope_start timestamptz;
  v_scope_end timestamptz;
  v_home_work_pending boolean;
  v_intervention public.attendance_closing_interventions%rowtype;
  v_exception_id uuid;
  v_staff_name text;
  v_staff_category text;
  v_dedupe_key text;
  v_exception_dedupe_key text;
  v_notification_key text;
  v_task_key text;
  v_signal_stage text;
  v_title text;
  v_body text;
  v_target_workspace text;
  v_target_role text;
  v_recipient_staff_id uuid;
  v_notification_type text;
  v_priority text;
  v_requires_action boolean;
  v_task_required boolean;
  v_active_duty_blocks boolean;
  v_notification_ready boolean;
  v_task_ready boolean;
  v_did_apply boolean;
  v_row_count integer;
  v_worked_minutes integer;
  v_credited_start timestamptz;
  v_examined integer := 0;
  v_applied integer := 0;
  v_skipped integer := 0;
  v_failed integer := 0;
  v_auto_closed integer := 0;
  v_active_service_blocks integer := 0;
  v_reminder_summary jsonb;
  v_escalation_summary jsonb;
  v_auto_close_summary jsonb;
begin
  if v_stage not in ('reminder', 'manager_escalation', 'auto_close', 'catch_up') then
    raise exception using errcode = '22023', message = 'Unsupported Attendance closing intervention stage.';
  end if;

  if v_stage = 'catch_up' then
    v_reminder_summary := public.process_due_attendance_closing_interventions('reminder', v_processed_at, v_batch_size);
    v_escalation_summary := public.process_due_attendance_closing_interventions('manager_escalation', v_processed_at, v_batch_size);
    v_auto_close_summary := public.process_due_attendance_closing_interventions('auto_close', v_processed_at, v_batch_size);

    return jsonb_build_object(
      'stage', 'catch_up',
      'processedAt', v_processed_at,
      'batchSize', v_batch_size,
      'examined', coalesce((v_reminder_summary->>'examined')::integer, 0)
        + coalesce((v_escalation_summary->>'examined')::integer, 0)
        + coalesce((v_auto_close_summary->>'examined')::integer, 0),
      'applied', coalesce((v_reminder_summary->>'applied')::integer, 0)
        + coalesce((v_escalation_summary->>'applied')::integer, 0)
        + coalesce((v_auto_close_summary->>'applied')::integer, 0),
      'skipped', coalesce((v_reminder_summary->>'skipped')::integer, 0)
        + coalesce((v_escalation_summary->>'skipped')::integer, 0)
        + coalesce((v_auto_close_summary->>'skipped')::integer, 0),
      'failed', coalesce((v_reminder_summary->>'failed')::integer, 0)
        + coalesce((v_escalation_summary->>'failed')::integer, 0)
        + coalesce((v_auto_close_summary->>'failed')::integer, 0),
      'autoClosed', coalesce((v_auto_close_summary->>'autoClosed')::integer, 0),
      'activeServiceBlocks', coalesce((v_auto_close_summary->>'activeServiceBlocks')::integer, 0),
      'stages', jsonb_build_array(v_reminder_summary, v_escalation_summary, v_auto_close_summary)
    );
  end if;

  if v_stage = 'reminder' then
    v_due_query := $query$
      select checkin.id, checkin.branch_id, checkin.staff_id, checkin.attendance_business_date,
             checkin.shift_date, checkin.attendance_policy_snapshot, checkin.clock_out_reminder_at as due_at
      from public.staff_shift_checkins as checkin
      left join public.attendance_staff_reminder_checks as prior on prior.checkin_id = checkin.id
      where checkin.status = 'checked_in'
        and checkin.checked_out_at is null
        and checkin.clock_out_reminder_at is not null
        and checkin.clock_out_reminder_at <= $1
        and checkin.provisional_auto_closed_at is null
        and checkin.is_test = false
        and not (coalesce(checkin.attendance_policy_snapshot->'v2'->>'version', '') = '2'
          and coalesce((select owns_closing from attendance_v2_private.control where id), false))
        and exists (select 1 from public.branches as branch where branch.id = checkin.branch_id and branch.is_active = true)
      order by prior.checked_at nulls first, checkin.clock_out_reminder_at, checkin.id
      for update of checkin skip locked
      limit $2
    $query$;
  elsif v_stage = 'manager_escalation' then
    v_due_query := $query$
      select checkin.id, checkin.branch_id, checkin.staff_id, checkin.attendance_business_date,
             checkin.shift_date, checkin.attendance_policy_snapshot, checkin.manager_escalation_at as due_at
      from public.staff_shift_checkins as checkin
      where checkin.status = 'checked_in'
        and checkin.checked_out_at is null
        and checkin.manager_escalation_at is not null
        and checkin.manager_escalation_at <= $1
        and checkin.provisional_auto_closed_at is null
        and checkin.is_test = false
        and not (coalesce(checkin.attendance_policy_snapshot->'v2'->>'version', '') = '2'
          and coalesce((select owns_closing from attendance_v2_private.control where id), false))
        and exists (select 1 from public.branches as branch where branch.id = checkin.branch_id and branch.is_active = true)
      order by checkin.manager_escalation_at, checkin.id
      for update of checkin skip locked
      limit $2
    $query$;
  else
    v_due_query := $query$
      select checkin.id, checkin.branch_id, checkin.staff_id, checkin.attendance_business_date,
             checkin.shift_date, checkin.checked_in_at, checkin.scheduled_start_at,
             checkin.provisional_clock_out_at, checkin.hard_cutoff_at as due_at,
             checkin.late_minutes, checkin.attendance_policy_snapshot
      from public.staff_shift_checkins as checkin
      where checkin.status = 'checked_in'
        and checkin.checked_out_at is null
        and checkin.provisional_clock_out_at is not null
        and checkin.provisional_clock_out_at <= $1
        and checkin.hard_cutoff_at is not null
        and checkin.hard_cutoff_at <= $1
        and checkin.provisional_auto_closed_at is null
        and checkin.is_test = false
        and not (coalesce(checkin.attendance_policy_snapshot->'v2'->>'version', '') = '2'
          and coalesce((select owns_closing from attendance_v2_private.control where id), false))
        and exists (select 1 from public.branches as branch where branch.id = checkin.branch_id and branch.is_active = true)
      order by checkin.provisional_clock_out_at, checkin.id
      for update of checkin skip locked
      limit $2
    $query$;
  end if;

  for v_record in execute v_due_query using v_processed_at, v_batch_size
  loop
    v_examined := v_examined + 1;
    v_did_apply := false;
    v_intervention := null;
    v_exception_id := null;

    if v_stage = 'reminder' then
      insert into public.attendance_staff_reminder_checks(checkin_id, checked_at)
      values (v_record.id, v_processed_at)
      on conflict (checkin_id) do update set checked_at = excluded.checked_at;
    end if;

    begin
      v_policy := public.recalculate_attendance_clock_out_policy(v_record.id, v_processed_at);
      v_staff_category := coalesce(v_policy->'attendance_policy_snapshot'->>'staffCategory', 'other');

      if v_stage = 'reminder' then
        v_fresh_reminder_at := nullif(v_policy->>'clock_out_reminder_at', '')::timestamptz;
        if v_fresh_reminder_at is null
           or v_fresh_reminder_at > v_processed_at
           or coalesce((v_policy->>'has_active_assignment')::boolean, true)
           or coalesce((v_policy->>'has_upcoming_assignment')::boolean, true)
           or coalesce((v_policy->>'has_open_cash_session')::boolean, false) then
          v_skipped := v_skipped + 1;
          continue;
        end if;
        v_record.due_at := v_fresh_reminder_at;
        v_record.attendance_policy_snapshot := v_policy->'attendance_policy_snapshot';
      end if;

      if v_stage = 'auto_close' then
        v_fresh_hard_at := nullif(v_policy->>'hard_cutoff_at', '')::timestamptz;
        v_active_duty_blocks :=
          coalesce((v_policy->>'has_active_assignment')::boolean, false)
          or coalesce((v_policy->>'has_open_cash_session')::boolean, false);

        if v_fresh_hard_at is not null and v_fresh_hard_at > v_processed_at and not v_active_duty_blocks then
          v_skipped := v_skipped + 1;
          continue;
        end if;

        if v_active_duty_blocks then
          v_signal_stage := 'active_service_blocked';
          v_dedupe_key := concat_ws(':', 'attendance-lifecycle', v_record.branch_id, v_record.staff_id,
            coalesce(v_record.attendance_business_date, v_record.shift_date), 'active-duty-blocked');
          insert into public.attendance_closing_interventions (
            branch_id, staff_id, checkin_id, attendance_business_date, stage,
            dedupe_key, due_at, policy_snapshot, applied_at
          ) values (
            v_record.branch_id, v_record.staff_id, v_record.id,
            coalesce(v_record.attendance_business_date, v_record.shift_date),
            v_signal_stage, v_dedupe_key, v_record.due_at,
            v_policy->'attendance_policy_snapshot', v_processed_at
          )
          on conflict (checkin_id, stage) do nothing
          returning * into v_intervention;
          if v_intervention.id is null then
            select * into v_intervention from public.attendance_closing_interventions where checkin_id = v_record.id and stage = v_signal_stage;
          else
            v_did_apply := true;
          end if;
          v_active_service_blocks := v_active_service_blocks + 1;
        else
          v_signal_stage := 'auto_close';
          v_dedupe_key := concat_ws(':', 'attendance-lifecycle', v_record.branch_id, v_record.staff_id,
            coalesce(v_record.attendance_business_date, v_record.shift_date), 'auto-close');
          v_credited_start := greatest(v_record.checked_in_at, coalesce(v_record.scheduled_start_at, v_record.checked_in_at));
          v_worked_minutes := greatest(0, round(extract(epoch from (coalesce(nullif(v_policy->>'provisional_clock_out_at','')::timestamptz, v_record.provisional_clock_out_at) - v_credited_start)) / 60.0)::integer);

          update public.staff_shift_checkins
          set checked_out_at = coalesce(nullif(v_policy->>'provisional_clock_out_at','')::timestamptz, provisional_clock_out_at),
              status = 'checked_out',
              clock_out_method = 'system_auto_close',
              clock_out_scan_event_id = null,
              worked_minutes = v_worked_minutes,
              early_leave_minutes = 0,
              overtime_minutes = 0,
              attendance_status = case when late_minutes > 0 then 'late' else 'present' end,
              exception_state = 'open',
              provisional_auto_closed_at = v_processed_at,
              clock_out_confirmation_required = true,
              notes = format('Auto-closed at %s · Confirmation required',
                to_char(coalesce(nullif(v_policy->>'provisional_clock_out_at','')::timestamptz, v_record.provisional_clock_out_at) at time zone coalesce(v_policy->'attendance_policy_snapshot'->>'timezone', 'Asia/Manila'), 'FMHH12:MI AM')),
              updated_at = v_processed_at
          where id = v_record.id
            and status = 'checked_in'
            and checked_out_at is null
            and provisional_auto_closed_at is null;
          get diagnostics v_row_count = row_count;
          if v_row_count = 0 then
            v_skipped := v_skipped + 1;
            continue;
          end if;

          v_exception_dedupe_key := concat_ws('|', v_record.staff_id, v_record.id, 'missing_clock_out', 'live');
          insert into public.attendance_exceptions (
            branch_id, staff_id, checkin_id, exception_type, severity, message,
            metadata, dedupe_key, recommended_action, priority,
            staff_response_required, related_checkin_ids, is_test
          )
          select
            v_record.branch_id, v_record.staff_id, v_record.id, 'missed_checkout', 'warning',
            'Shift ended without a recorded clock-out and was provisionally closed for confirmation.',
            jsonb_build_object('internalExceptionType', 'missing_clock_out', 'provisionalClockOutAt', coalesce(nullif(v_policy->>'provisional_clock_out_at','')::timestamptz, v_record.provisional_clock_out_at), 'autoClosedAt', v_processed_at, 'staffCategory', v_staff_category),
            v_exception_dedupe_key, 'confirm_actual_clock_out', 'high', true, array[v_record.id], false
          where not exists (
            select 1 from public.attendance_exceptions e
            where e.branch_id = v_record.branch_id and e.dedupe_key = v_exception_dedupe_key and e.status = 'open'
          );

          insert into public.attendance_closing_interventions (
            branch_id, staff_id, checkin_id, attendance_business_date, stage,
            dedupe_key, due_at, policy_snapshot, applied_at
          ) values (
            v_record.branch_id, v_record.staff_id, v_record.id,
            coalesce(v_record.attendance_business_date, v_record.shift_date),
            v_signal_stage, v_dedupe_key, v_record.due_at,
            v_policy->'attendance_policy_snapshot', v_processed_at
          )
          on conflict (checkin_id, stage) do nothing
          returning * into v_intervention;
          if v_intervention.id is null then
            select * into v_intervention from public.attendance_closing_interventions where checkin_id = v_record.id and stage = v_signal_stage;
          end if;
          v_did_apply := true;
          v_auto_closed := v_auto_closed + 1;
        end if;
      else
        v_signal_stage := v_stage;
        v_dedupe_key := concat_ws(':', 'attendance-lifecycle', v_record.branch_id, v_record.staff_id,
          coalesce(v_record.attendance_business_date, v_record.shift_date), v_stage);
        insert into public.attendance_closing_interventions (
          branch_id, staff_id, checkin_id, attendance_business_date, stage,
          dedupe_key, due_at, policy_snapshot, applied_at
        ) values (
          v_record.branch_id, v_record.staff_id, v_record.id,
          coalesce(v_record.attendance_business_date, v_record.shift_date),
          v_signal_stage, v_dedupe_key, v_record.due_at,
          v_policy->'attendance_policy_snapshot', v_processed_at
        )
        on conflict (checkin_id, stage) do nothing
        returning * into v_intervention;
        if v_intervention.id is null then
          select * into v_intervention from public.attendance_closing_interventions where checkin_id = v_record.id and stage = v_signal_stage;
        else
          v_did_apply := true;
        end if;
      end if;

      if v_intervention.id is null then
        raise exception 'Attendance closing intervention could not be claimed.';
      end if;

      v_notification_key := v_intervention.dedupe_key || ':notification';
      v_task_key := v_intervention.dedupe_key || ':task';
      v_notification_ready := v_intervention.notification_sent_at is not null;
      v_task_ready := v_intervention.workflow_task_sent_at is not null;

      select coalesce(nullif(trim(staff.full_name), ''), 'Staff member'),
             case
               when staff.system_role = 'driver' then 'driver'
               when staff.system_role = 'utility' then 'utility'
               when staff.system_role in ('crm', 'csr', 'csr_head', 'csr_staff') then 'crm'
               else 'staff'
             end
        into v_staff_name, v_target_workspace
        from public.staff as staff
       where staff.id = v_record.staff_id;
      v_staff_name := coalesce(v_staff_name, 'Staff member');

      if v_signal_stage = 'reminder' then
        v_target_role := v_target_workspace;
        v_recipient_staff_id := v_record.staff_id;
        v_notification_type := 'attendance_clock_out_reminder';
        v_title := 'Clock-out reminder';
        v_body := 'Your shift has ended with no active duty remaining. Please clock out or scan the branch QR.';
        v_priority := 'normal';
        v_requires_action := false;
        v_task_required := false;
      elsif v_signal_stage = 'auto_close' then
        v_target_role := v_target_workspace;
        v_recipient_staff_id := v_record.staff_id;
        v_notification_type := 'attendance_provisional_auto_close';
        v_title := 'Shift provisionally closed for confirmation';
        v_body := 'Your attendance was provisionally closed after shift end. Confirm your actual finishing time or contact CRM.';
        v_priority := 'high';
        v_requires_action := true;
        v_task_required := true;
      else
        v_target_workspace := 'manager';
        v_target_role := 'manager';
        v_recipient_staff_id := null;
        v_notification_type := 'attendance_closing_escalation';
        v_title := case when v_signal_stage = 'active_service_blocked'
          then 'Active duty deferred attendance auto-close'
          else 'Shift still open past expected end' end;
        v_body := case when v_signal_stage = 'active_service_blocked'
          then format('%s still has active operational duty past shift cutoff. Attendance was kept open for monitoring.', v_staff_name)
          else format('%s still has an open attendance record past expected clock-out.', v_staff_name) end;
        v_priority := 'high';
        v_requires_action := true;
        v_task_required := true;
      end if;

      if not v_notification_ready then
        insert into public.workspace_notifications (
          branch_id, target_workspace, target_role, recipient_staff_id,
          type, title, body, entity_type, entity_id, action_href,
          priority, status, requires_action, dedupe_key, metadata, created_at
        ) values (
          v_record.branch_id, v_target_workspace, v_target_role,
          v_recipient_staff_id, v_notification_type, v_title, v_body,
          'attendance_record', v_record.id,
          case when v_recipient_staff_id is not null and v_target_workspace <> 'crm' and v_target_workspace <> 'manager'
            then '/staff/attendance'
            else '/crm/attendance?tab=exceptions&checkinId=' || v_record.id::text
          end,
          v_priority, 'unread', v_requires_action, v_notification_key,
          jsonb_build_object(
            'intervention_id', v_intervention.id,
            'intervention_stage', v_signal_stage,
            'staff_category', v_staff_category,
            'policy_snapshot', v_policy->'attendance_policy_snapshot'
          ),
          v_processed_at
        ) on conflict do nothing;

        select exists (
          select 1 from public.workspace_notifications as notification
          where notification.dedupe_key = v_notification_key
            and notification.status in ('unread', 'read')
        ) into v_notification_ready;
      end if;

      if v_task_required and not v_task_ready then
        insert into public.workflow_tasks (
          branch_id, workspace_scope, assigned_to_role, task_type,
          title, body, entity_type, entity_id, action_href, priority,
          status, due_at, dedupe_key, metadata
        ) values (
          v_record.branch_id, 'manager', 'manager',
          'attendance.lifecycle.' || v_signal_stage,
          v_title, v_body, 'attendance_record', v_record.id,
          '/crm/attendance?tab=exceptions&checkinId=' || v_record.id::text,
          'high', 'open', v_intervention.due_at, v_task_key,
          jsonb_build_object(
            'intervention_id', v_intervention.id,
            'intervention_stage', v_signal_stage,
            'staff_id', v_record.staff_id,
            'staff_category', v_staff_category
          )
        ) on conflict do nothing;

        select exists (
          select 1 from public.workflow_tasks as task
          where task.dedupe_key = v_task_key
            and task.status in ('open', 'in_progress')
        ) into v_task_ready;
      end if;

      update public.attendance_closing_interventions
         set notification_sent_at = case when v_notification_ready then coalesce(notification_sent_at, v_processed_at) else notification_sent_at end,
             workflow_task_sent_at = case when v_task_required and v_task_ready then coalesce(workflow_task_sent_at, v_processed_at) else workflow_task_sent_at end,
             delivery_attempts = delivery_attempts + 1,
             last_delivery_error = null,
             updated_at = v_processed_at
       where id = v_intervention.id;

      if v_did_apply then
        v_applied := v_applied + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    exception when others then
      v_failed := v_failed + 1;
    end;
  end loop;

  update public.attendance_settings
  set closing_intervention_last_run_at = v_processed_at,
      closing_intervention_last_error = case when v_failed > 0 then 'One or more due Attendance records could not be processed.' else null end
  where crm_closing_policy_enabled = true;

  return jsonb_build_object(
    'stage', v_stage, 'processedAt', v_processed_at, 'batchSize', v_batch_size,
    'examined', v_examined, 'applied', v_applied, 'skipped', v_skipped,
    'failed', v_failed, 'autoClosed', v_auto_closed, 'activeServiceBlocks', v_active_service_blocks
  );
end;
$function$;

commit;
