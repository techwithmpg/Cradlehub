-- Forward-only, reviewable migration for Home-Service Booking & Cradle Intake
-- Authoritative Driver Assignment Integrity.
-- DO NOT APPLY TO PRODUCTION WITHOUT EXPLICIT OWNER AUTHORIZATION.

-- Allow unified journeys in pre-pickup/review unassigned state to clear driver_id
-- instead of retaining a stale previous driver reference when unassigned.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'driver_unified_private'
      AND table_name = 'journeys'
      AND column_name = 'driver_id'
      AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE driver_unified_private.journeys ALTER COLUMN driver_id DROP NOT NULL;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.assign_home_service_driver_atomic(uuid, uuid[], uuid, text[], boolean);

CREATE OR REPLACE FUNCTION public.assign_home_service_driver_atomic(
  p_branch_id uuid,
  p_booking_ids uuid[],
  p_driver_id uuid DEFAULT NULL,
  p_expected_statuses text[] DEFAULT NULL,
  p_preserve_existing_plan boolean DEFAULT true,
  p_expected_driver_id uuid DEFAULT NULL,
  p_enforce_expected_driver boolean DEFAULT false,
  p_expected_revisions jsonb DEFAULT NULL,
  p_request_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
declare
  v_actor public.staff%rowtype;
  v_actor_role text;
  v_booking_ids uuid[];
  v_request_id text := nullif(trim(coalesce(p_request_id, '')), '');
  b public.bookings%rowtype;
  v_first public.bookings%rowtype;
  v_has_unified_schema boolean := false;
  v_control_enabled boolean := false;
  v_j_exists boolean := false;
  v_j_driver_id uuid;
  v_j_delivery_driver_id uuid;
  v_j_collection_driver_id uuid;
  v_j_stage text;
  v_j_reason text;
  v_j_revision integer;
  v_j_vj_id uuid;
  v_j_stop_order integer;
  v_j_col_decision text;
  v_j_col_meta jsonb;
  v_j_ret_dest jsonb;
  v_j_opt_snap text;
  v_j_opt_at timestamptz;
  v_j_result jsonb;
  v_existing_stage text;
  v_conflict_id uuid;
  v_vj_id uuid;
  v_stop_idx integer := 0;
  v_col_decision text;
  v_col_meta jsonb;
  v_col_driver_out uuid;
  v_dc_obj jsonb;
  v_meta jsonb;
  v_updated_ids uuid[] := '{}'::uuid[];
  v_previous_drivers uuid[] := '{}'::uuid[];
  v_snapshot_id text := concat('crm-direct:', gen_random_uuid()::text);
  v_day_of_week integer;
  v_has_schedule_table_rows boolean := false;
  v_day_off boolean := false;
  v_ov_start time;
  v_ov_end time;
  v_ov_ends_next_day boolean := false;
  v_has_override_row boolean := false;
  v_has_weekly_rows boolean := false;
  v_shift_covers_window boolean := false;
  v_first_start_min integer;
  v_first_end_min integer;
  v_req_start integer;
  v_req_end integer;
  v_driver_meta jsonb;
  v_vehicle_capacity integer := 4;
  v_total_pool_pax integer := 1;
  v_all_match_target boolean := true;
  v_all_match_request boolean := true;
  v_needs_journey_sync boolean := false;
  v_expected_rev integer;
  v_prev_stage text;
  v_proj_result jsonb;
  v_next_stage text;
begin
  if auth.uid() is null then
    raise exception 'authentication_required';
  end if;

  select * into v_actor
  from public.staff
  where auth_user_id = auth.uid()
    and is_active = true
    and archived_at is null
    and merged_into_staff_id is null
  limit 1;

  if not found then
    raise exception 'active_staff_required';
  end if;

  v_actor_role := lower(coalesce(v_actor.system_role, ''));
  if v_actor_role not in (
    'owner', 'admin', 'manager', 'assistant_manager', 'store_manager',
    'supervisor', 'crm', 'csr', 'csr_head', 'csr_staff', 'front_desk'
  ) then
    raise exception 'crm_authorization_required';
  end if;

  if v_actor_role not in ('owner', 'admin') and v_actor.branch_id is distinct from p_branch_id then
    raise exception 'branch_scope_mismatch';
  end if;

  v_booking_ids := array(select distinct unnest(coalesce(p_booking_ids, '{}'::uuid[])));
  if coalesce(array_length(v_booking_ids, 1), 0) = 0 then
    raise exception 'booking_ids_required';
  end if;

  -- Serialize with optimizer plan commits & concurrent manual assignments on the branch.
  perform pg_advisory_xact_lock(hashtext('driver_o4_commit'), hashtext(p_branch_id::text));

  v_has_unified_schema :=
    to_regclass('driver_unified_private.control') is not null
    and to_regclass('driver_unified_private.journeys') is not null
    and to_regclass('driver_unified_private.events') is not null
    and to_regclass('driver_unified_private.push') is not null;

  if v_has_unified_schema then
    execute 'select exists(select 1 from driver_unified_private.control where id and enabled)'
    into v_control_enabled;
  end if;

  if v_request_id is null then
    v_all_match_request := false;
  end if;

  -- Pass 1: Lock target bookings deterministically in id order and evaluate replays/locks.
  for b in
    select * from public.bookings
    where id = any(v_booking_ids)
    order by id
    for update
  loop
    if b.branch_id is distinct from p_branch_id then
      raise exception 'branch_scope_mismatch';
    end if;
    if coalesce(b.delivery_type, '') <> 'home_service' and coalesce(b.type, '') <> 'home_service' then
      raise exception 'not_home_service_booking';
    end if;
    if b.status in ('cancelled', 'no_show', 'expired') or b.booking_progress_status = 'no_show' then
      raise exception 'cannot_assign_terminal_booking';
    end if;
    if p_expected_statuses is not null and not (b.status = any(p_expected_statuses)) then
      raise exception 'booking_status_changed';
    end if;

    if v_first.id is null then
      v_first := b;
    elsif b.booking_date is distinct from v_first.booking_date then
      raise exception 'group_booking_date_mismatch';
    end if;

    if b.driver_id is distinct from p_driver_id then
      v_all_match_target := false;
    end if;
    if v_request_id is not null and coalesce(b.metadata->'driver_assignment'->>'requestId', '') is distinct from v_request_id then
      v_all_match_request := false;
    end if;

    if v_control_enabled then
      execute
        'select true, driver_id, delivery_driver_id, collection_driver_id, stage, reason
         from driver_unified_private.journeys
         where booking_id = $1
         for update'
      into v_j_exists, v_j_driver_id, v_j_delivery_driver_id, v_j_collection_driver_id, v_j_stage, v_j_reason
      using b.id;

      if p_driver_id is not null and (
        coalesce(v_j_exists, false) = false
        or v_j_driver_id is distinct from p_driver_id
        or v_j_delivery_driver_id is distinct from p_driver_id
        or (v_j_stage = 'review' and coalesce(v_j_reason, '') = 'driver_unassigned')
      ) then
        v_needs_journey_sync := true;
      elsif p_driver_id is null and coalesce(v_j_exists, false) = true and (
        v_j_driver_id is not null
        or v_j_delivery_driver_id is not null
        or v_j_collection_driver_id is not null
        or v_j_stage <> 'review'
      ) then
        v_needs_journey_sync := true;
      end if;
    end if;

    v_updated_ids := array_append(v_updated_ids, b.id);
  end loop;

  if v_first.id is null then
    raise exception 'booking_not_found';
  end if;

  if (select count(*) from public.bookings where id = any(v_booking_ids)) <> array_length(v_booking_ids, 1) then
    raise exception 'booking_not_found';
  end if;

  -- Exact lost-response retry idempotency: prior commit already succeeded with this requestId.
  if v_request_id is not null and v_all_match_request and v_all_match_target and not v_needs_journey_sync then
    return jsonb_build_object(
      'ok', true,
      'idempotentReplay', true,
      'bookingIds', to_jsonb(v_updated_ids),
      'driverId', p_driver_id,
      'previousDriverIds', '[]'::jsonb,
      'unifiedJourneySynced', (v_control_enabled and p_driver_id is not null)
    );
  end if;

  -- Pass 2: Enforce optimistic concurrency & locked journey rules before mutating any row.
  for b in
    select * from public.bookings
    where id = any(v_booking_ids)
    order by id
  loop
    if p_enforce_expected_driver and b.driver_id is distinct from p_expected_driver_id then
      raise exception 'concurrent_assignment_modification';
    end if;

    v_j_exists := false;
    v_j_driver_id := null;
    v_j_delivery_driver_id := null;
    v_j_collection_driver_id := null;
    v_j_stage := null;
    v_j_revision := 0;

    if v_control_enabled then
      execute
        'select true, driver_id, delivery_driver_id, collection_driver_id, stage, revision
         from driver_unified_private.journeys
         where booking_id = $1'
      into v_j_exists, v_j_driver_id, v_j_delivery_driver_id, v_j_collection_driver_id, v_j_stage, v_j_revision
      using b.id;

      v_existing_stage := coalesce(v_j_stage, 'pickup_pending');

      if p_expected_revisions is not null and (p_expected_revisions ? b.id::text) then
        v_expected_rev := (p_expected_revisions->>b.id::text)::integer;
        if coalesce(v_j_revision, 0) is distinct from v_expected_rev then
          raise exception 'concurrent_assignment_modification';
        end if;
      end if;
    else
      v_existing_stage := 'pickup_pending';
    end if;

    if b.driver_id is not null and b.driver_id is distinct from p_driver_id then
      v_previous_drivers := array_append(v_previous_drivers, b.driver_id);
    end if;
    if v_j_driver_id is not null and v_j_driver_id is distinct from p_driver_id then
      v_previous_drivers := array_append(v_previous_drivers, v_j_driver_id);
    end if;
    if v_j_delivery_driver_id is not null and v_j_delivery_driver_id is distinct from p_driver_id then
      v_previous_drivers := array_append(v_previous_drivers, v_j_delivery_driver_id);
    end if;

    -- Reject reassignment/unassignment when legacy travel or unified journey leg is locked or complete.
    if b.driver_id is distinct from p_driver_id or (v_control_enabled and v_needs_journey_sync) then
      if b.home_service_tracking_status in ('travel_started', 'arrived', 'session_started', 'completed')
         or b.booking_progress_status in ('travel_started', 'arrived', 'session_started', 'completed') then
        raise exception 'locked_journey_cannot_reassign';
      end if;

      if v_control_enabled then
        if v_existing_stage = 'complete' then
          raise exception 'cannot_commit_completed_journey';
        end if;
        if v_existing_stage in (
          'pickup_enroute', 'pickup_arrived', 'delivery_pending', 'delivery_enroute',
          'customer_arrived', 'service_active', 'collection_enroute', 'collection_arrived',
          'return_pending', 'return_enroute', 'return_arrived'
        ) and coalesce(v_j_delivery_driver_id, v_j_driver_id, b.driver_id) is not null then
          raise exception 'locked_delivery_leg_cannot_reassign';
        end if;
      end if;
    end if;
  end loop;

  v_previous_drivers := array(select distinct unnest(v_previous_drivers));

  -- Already matches target state and journey is synced (no-op idempotent state without requestId).
  if v_all_match_target and not v_needs_journey_sync then
    return jsonb_build_object(
      'ok', true,
      'idempotentReplay', true,
      'bookingIds', to_jsonb(v_updated_ids),
      'driverId', p_driver_id,
      'previousDriverIds', '[]'::jsonb,
      'unifiedJourneySynced', (v_control_enabled and p_driver_id is not null)
    );
  end if;

  if p_driver_id is not null then
    select ds.metadata into v_driver_meta
    from public.staff ds
    where ds.id = p_driver_id
      and ds.branch_id = p_branch_id
      and ds.is_active = true
      and ds.archived_at is null
      and ds.merged_into_staff_id is null
      and (
        lower(coalesce(ds.system_role, '')) = 'driver'
        or (
          lower(coalesce(ds.staff_type, '')) = 'driver'
          and lower(coalesce(ds.system_role, '')) not in (
            'owner', 'admin', 'manager', 'assistant_manager', 'store_manager',
            'crm', 'csr', 'csr_head', 'csr_staff', 'front_desk', 'therapist', 'utility'
          )
        )
      )
    limit 1;

    if not found then
      raise exception 'driver_ineligible_or_wrong_branch';
    end if;

    if v_driver_meta is not null
       and jsonb_typeof(v_driver_meta) = 'object'
       and (v_driver_meta->>'vehicle_capacity') ~ '^[0-9]+$' then
      v_vehicle_capacity := greatest(1, (v_driver_meta->>'vehicle_capacity')::integer);
    end if;

    v_day_of_week := extract(dow from v_first.booking_date)::integer;

    select
      min(extract(hour from tb.start_time)::integer * 60 + extract(minute from tb.start_time)::integer),
      max(
        case
          when (extract(hour from tb.end_time)::integer * 60 + extract(minute from tb.end_time)::integer)
               <= (extract(hour from tb.start_time)::integer * 60 + extract(minute from tb.start_time)::integer)
          then (extract(hour from tb.end_time)::integer * 60 + extract(minute from tb.end_time)::integer) + 1440
          else (extract(hour from tb.end_time)::integer * 60 + extract(minute from tb.end_time)::integer)
        end
      ),
      min((extract(hour from tb.start_time)::integer * 60 + extract(minute from tb.start_time)::integer)
          - greatest(30, coalesce(tb.travel_buffer_mins, 30))),
      max(
        (case
          when (extract(hour from tb.end_time)::integer * 60 + extract(minute from tb.end_time)::integer)
               <= (extract(hour from tb.start_time)::integer * 60 + extract(minute from tb.start_time)::integer)
          then (extract(hour from tb.end_time)::integer * 60 + extract(minute from tb.end_time)::integer) + 1440
          else (extract(hour from tb.end_time)::integer * 60 + extract(minute from tb.end_time)::integer)
        end)
        + (case
            when coalesce(tb.metadata->'driver_collection'->>'decision', 'undecided') = 'not_required' then 10
            else greatest(30, coalesce(tb.travel_buffer_mins, 30))
          end)
      )
    into v_first_start_min, v_first_end_min, v_req_start, v_req_end
    from public.bookings tb
    where tb.id = any(v_booking_ids);

    -- Validate schedule/override shift window coverage & blocked times (aligned with resolve-staff-schedule & driver-eligibility)
    select exists(
      select 1 from public.staff_schedules ss where ss.staff_id = p_driver_id
    ) into v_has_schedule_table_rows;

    select true, coalesce(ov.is_day_off, false), ov.start_time, ov.end_time, coalesce(ov.ends_next_day, false)
    into v_has_override_row, v_day_off, v_ov_start, v_ov_end, v_ov_ends_next_day
    from public.schedule_overrides ov
    where ov.staff_id = p_driver_id and ov.override_date = v_first.booking_date
    limit 1;

    if coalesce(v_day_off, false) then
      raise exception 'driver_schedule_day_off';
    end if;

    if coalesce(v_has_override_row, false) and v_ov_start is not null and v_ov_end is not null then
      if v_first_start_min is not null and v_first_end_min is not null then
        v_shift_covers_window := (
          v_first_start_min >= (extract(hour from v_ov_start)::integer * 60 + extract(minute from v_ov_start)::integer)
          and v_first_end_min <= (
            case
              when v_ov_ends_next_day
                   or (extract(hour from v_ov_end)::integer * 60 + extract(minute from v_ov_end)::integer)
                      <= (extract(hour from v_ov_start)::integer * 60 + extract(minute from v_ov_start)::integer)
              then (extract(hour from v_ov_end)::integer * 60 + extract(minute from v_ov_end)::integer) + 1440
              else (extract(hour from v_ov_end)::integer * 60 + extract(minute from v_ov_end)::integer)
            end
          )
        );
        if not v_shift_covers_window then
          raise exception 'driver_not_scheduled_on_date';
        end if;
      end if;
    elsif v_has_schedule_table_rows then
      select exists(
        select 1 from public.staff_schedules ss
        where ss.staff_id = p_driver_id
          and ss.day_of_week = v_day_of_week
          and ss.is_active = true
      ) into v_has_weekly_rows;

      if not v_has_weekly_rows then
        raise exception 'driver_not_scheduled_on_date';
      end if;

      if v_first_start_min is not null and v_first_end_min is not null then
        select exists(
          select 1 from public.staff_schedules ss
          where ss.staff_id = p_driver_id
            and ss.day_of_week = v_day_of_week
            and ss.is_active = true
            and (
              ss.start_time is null or ss.end_time is null
              or (
                v_first_start_min >= (extract(hour from ss.start_time)::integer * 60 + extract(minute from ss.start_time)::integer)
                and v_first_end_min <= (
                  case
                    when coalesce(ss.ends_next_day, false)
                         or (extract(hour from ss.end_time)::integer * 60 + extract(minute from ss.end_time)::integer)
                            <= (extract(hour from ss.start_time)::integer * 60 + extract(minute from ss.start_time)::integer)
                    then (extract(hour from ss.end_time)::integer * 60 + extract(minute from ss.end_time)::integer) + 1440
                    else (extract(hour from ss.end_time)::integer * 60 + extract(minute from ss.end_time)::integer)
                  end
                )
              )
            )
        ) into v_shift_covers_window;

        if not v_shift_covers_window then
          raise exception 'driver_not_scheduled_on_date';
        end if;
      end if;
    end if;

    if exists (
      select 1 from public.blocked_times bt
      where bt.staff_id = p_driver_id
        and bt.block_date = v_first.booking_date
        and (extract(hour from bt.start_time)::integer * 60 + extract(minute from bt.start_time)::integer) < v_req_end
        and (
          case
            when (extract(hour from bt.end_time)::integer * 60 + extract(minute from bt.end_time)::integer)
                 <= (extract(hour from bt.start_time)::integer * 60 + extract(minute from bt.start_time)::integer)
            then (extract(hour from bt.end_time)::integer * 60 + extract(minute from bt.end_time)::integer) + 1440
            else (extract(hour from bt.end_time)::integer * 60 + extract(minute from bt.end_time)::integer)
          end
        ) > v_req_start
    ) then
      raise exception 'driver_blocked_during_transport_window';
    end if;

    -- Determine pooled vehicle journey ID across assigned sibling lines when unified journeys are active
    if v_control_enabled then
      execute
        'select coalesce(
           (select j2.vehicle_journey_id from driver_unified_private.journeys j2 where j2.booking_id = any($1) and j2.vehicle_journey_id is not null limit 1),
           case when array_length($1, 1) > 1 then gen_random_uuid() else null end
         )'
      into v_vj_id
      using v_booking_ids;
    end if;

    -- Lock and check conflicting bookings + distinct passenger capacity
    if v_control_enabled then
      execute
        'select ob.id
         from public.bookings ob
         left join driver_unified_private.journeys oj on oj.booking_id = ob.id
         where ob.branch_id = $1
           and ob.booking_date = $2
           and ob.driver_id = $3
           and ob.id <> all($4)
           and ($5::uuid is null or ob.order_id is distinct from $5::uuid)
           and ($6::uuid is null or oj.vehicle_journey_id is distinct from $6::uuid)
           and ob.status not in (''cancelled'', ''no_show'', ''expired'')
           and coalesce(ob.booking_progress_status, ''not_started'') <> ''no_show''
           and ((extract(hour from ob.start_time)::integer * 60 + extract(minute from ob.start_time)::integer)
                - greatest(30, coalesce(ob.travel_buffer_mins, 30))) < $8
           and (
             (case
               when (extract(hour from ob.end_time)::integer * 60 + extract(minute from ob.end_time)::integer)
                    <= (extract(hour from ob.start_time)::integer * 60 + extract(minute from ob.start_time)::integer)
               then (extract(hour from ob.end_time)::integer * 60 + extract(minute from ob.end_time)::integer) + 1440
               else (extract(hour from ob.end_time)::integer * 60 + extract(minute from ob.end_time)::integer)
             end)
             + (case
                 when coalesce(oj.collection_decision, ob.metadata->''driver_collection''->>''decision'', ''undecided'') = ''not_required'' then 10
                 else greatest(30, coalesce(ob.travel_buffer_mins, 30))
               end)
           ) > $7
         for update of ob
         limit 1'
      into v_conflict_id
      using p_branch_id, v_first.booking_date, p_driver_id, v_booking_ids, v_first.order_id, v_vj_id, v_req_start, v_req_end;
    else
      select ob.id
      into v_conflict_id
      from public.bookings ob
      where ob.branch_id = p_branch_id
        and ob.booking_date = v_first.booking_date
        and ob.driver_id = p_driver_id
        and ob.id <> all(v_booking_ids)
        and (v_first.order_id is null or ob.order_id is distinct from v_first.order_id)
        and ob.status not in ('cancelled', 'no_show', 'expired')
        and coalesce(ob.booking_progress_status, 'not_started') <> 'no_show'
        and ((extract(hour from ob.start_time)::integer * 60 + extract(minute from ob.start_time)::integer)
             - greatest(30, coalesce(ob.travel_buffer_mins, 30))) < v_req_end
        and (
          (case
            when (extract(hour from ob.end_time)::integer * 60 + extract(minute from ob.end_time)::integer)
                 <= (extract(hour from ob.start_time)::integer * 60 + extract(minute from ob.start_time)::integer)
            then (extract(hour from ob.end_time)::integer * 60 + extract(minute from ob.end_time)::integer) + 1440
            else (extract(hour from ob.end_time)::integer * 60 + extract(minute from ob.end_time)::integer)
          end)
          + (case
              when coalesce(ob.metadata->'driver_collection'->>'decision', 'undecided') = 'not_required' then 10
              else greatest(30, coalesce(ob.travel_buffer_mins, 30))
            end)
        ) > v_req_start
      for update of ob
      limit 1;
    end if;

    if v_conflict_id is not null then
      raise exception 'driver_transport_window_conflict';
    end if;

    -- Single deduplicated count across target bookings + overlapping already-pooled bookings
    -- so multiple service lines for the same attendee/customer count as 1 passenger seat.
    if v_control_enabled then
      execute
        'select greatest(1, count(distinct coalesce(ab.attendee_id, ab.customer_id, ab.id))::integer)
         from public.bookings ab
         left join driver_unified_private.journeys aj on aj.booking_id = ab.id
         where ab.id = any($1)
            or (
              ab.branch_id = $2
              and ab.booking_date = $3
              and ab.driver_id = $4
              and (
                ($5::uuid is not null and ab.order_id = $5::uuid)
                or ($6::uuid is not null and aj.vehicle_journey_id = $6::uuid)
              )
              and ab.status not in (''cancelled'', ''no_show'', ''expired'')
              and coalesce(ab.booking_progress_status, ''not_started'') <> ''no_show''
              and ((extract(hour from ab.start_time)::integer * 60 + extract(minute from ab.start_time)::integer)
                   - greatest(30, coalesce(ab.travel_buffer_mins, 30))) < $8
              and (
                (case
                  when (extract(hour from ab.end_time)::integer * 60 + extract(minute from ab.end_time)::integer)
                       <= (extract(hour from ab.start_time)::integer * 60 + extract(minute from ab.start_time)::integer)
                  then (extract(hour from ab.end_time)::integer * 60 + extract(minute from ab.end_time)::integer) + 1440
                  else (extract(hour from ab.end_time)::integer * 60 + extract(minute from ab.end_time)::integer)
                end)
                + (case
                    when coalesce(aj.collection_decision, ab.metadata->''driver_collection''->>''decision'', ''undecided'') = ''not_required'' then 10
                    else greatest(30, coalesce(ab.travel_buffer_mins, 30))
                  end)
              ) > $7
            )'
      into v_total_pool_pax
      using v_booking_ids, p_branch_id, v_first.booking_date, p_driver_id, v_first.order_id, v_vj_id, v_req_start, v_req_end;
    else
      select greatest(1, count(distinct coalesce(ab.attendee_id, ab.customer_id, ab.id))::integer)
      into v_total_pool_pax
      from public.bookings ab
      where ab.id = any(v_booking_ids)
         or (
           ab.branch_id = p_branch_id
           and ab.booking_date = v_first.booking_date
           and ab.driver_id = p_driver_id
           and v_first.order_id is not null
           and ab.order_id = v_first.order_id
           and ab.status not in ('cancelled', 'no_show', 'expired')
           and coalesce(ab.booking_progress_status, 'not_started') <> 'no_show'
           and ((extract(hour from ab.start_time)::integer * 60 + extract(minute from ab.start_time)::integer)
                - greatest(30, coalesce(ab.travel_buffer_mins, 30))) < v_req_end
           and (
             (case
               when (extract(hour from ab.end_time)::integer * 60 + extract(minute from ab.end_time)::integer)
                    <= (extract(hour from ab.start_time)::integer * 60 + extract(minute from ab.start_time)::integer)
               then (extract(hour from ab.end_time)::integer * 60 + extract(minute from ab.end_time)::integer) + 1440
               else (extract(hour from ab.end_time)::integer * 60 + extract(minute from ab.end_time)::integer)
             end)
             + (case
                 when coalesce(ab.metadata->'driver_collection'->>'decision', 'undecided') = 'not_required' then 10
                 else greatest(30, coalesce(ab.travel_buffer_mins, 30))
               end)
           ) > v_req_start
         );
    end if;

    if v_total_pool_pax > v_vehicle_capacity then
      raise exception 'driver_pool_capacity_exceeded';
    end if;
  end if;

  for b in
    select * from public.bookings
    where id = any(v_booking_ids)
    order by start_time, id
  loop
    v_stop_idx := v_stop_idx + 1;
    v_meta := coalesce(b.metadata, '{}'::jsonb);

    v_meta := jsonb_set(
      v_meta,
      '{driver_assignment}',
      jsonb_strip_nulls(jsonb_build_object(
        'requestId', v_request_id,
        'driverId', p_driver_id,
        'updatedBy', v_actor.id,
        'updatedAt', now()
      )),
      true
    );

    if v_control_enabled and p_driver_id is not null then
      v_j_exists := false;
      v_j_collection_driver_id := null;
      v_j_vj_id := null;
      v_j_stop_order := null;
      v_j_stage := null;
      v_j_col_decision := null;
      v_j_col_meta := null;
      v_j_ret_dest := null;
      v_j_opt_snap := null;
      v_j_opt_at := null;
      v_j_revision := 0;

      execute
        'select true, collection_driver_id, vehicle_journey_id, stop_order, stage,
                collection_decision, collection_approval_metadata, return_destination,
                optimizer_snapshot_id, optimizer_plan_committed_at, revision
         from driver_unified_private.journeys
         where booking_id = $1'
      into v_j_exists, v_j_collection_driver_id, v_j_vj_id, v_j_stop_order, v_j_stage,
           v_j_col_decision, v_j_col_meta, v_j_ret_dest, v_j_opt_snap, v_j_opt_at, v_j_revision
      using b.id;

      v_col_meta := coalesce(
        nullif(v_j_col_meta, '{}'::jsonb),
        nullif(b.metadata->'driver_collection', 'null'::jsonb),
        '{}'::jsonb
      );
      v_col_decision := coalesce(
        nullif(v_j_col_decision, ''),
        nullif(v_col_meta->>'decision', ''),
        'undecided'
      );
      if v_col_decision not in ('required', 'not_required', 'undecided') then
        v_col_decision := 'undecided';
      end if;

      if p_preserve_existing_plan then
        v_meta := jsonb_set(
          v_meta,
          '{driver_collection}',
          jsonb_strip_nulls(jsonb_build_object(
            'decision', v_col_decision,
            'reasonCode', v_col_meta->>'reasonCode',
            'source', v_col_meta->>'source',
            'approvedBy', v_col_meta->>'approvedBy',
            'approvedAt', v_col_meta->>'approvedAt',
            'collectionDriverId', v_j_collection_driver_id
          )),
          true
        );
      end if;

      perform set_config('cradlehub.o4_internal', 'true', true);
      update public.bookings
      set driver_id = p_driver_id,
          home_service_tracking_status = case
            when home_service_tracking_status = 'awaiting_driver' then 'ready'
            else home_service_tracking_status
          end,
          metadata = v_meta,
          updated_at = now()
      where id = b.id;
      perform set_config('cradlehub.o4_internal', '', true);

      select * into b from public.bookings where id = b.id;
      v_prev_stage := coalesce(v_j_stage, 'pickup_pending');

      execute
        'insert into driver_unified_private.journeys as j(
           booking_id, branch_id, driver_id, delivery_driver_id, collection_driver_id,
           therapist_id, vehicle_journey_id, stop_order, stage,
           collection_decision, collection_approval_metadata, return_destination,
           optimizer_snapshot_id, optimizer_plan_committed_at, revision, updated_at
         )
         values (
           $1, $2, $3, $3,
           $4, $5, $6, $7,
           case when $8 = ''review'' then ''pickup_pending'' else coalesce($8, ''pickup_pending'') end,
           $9, $10, $11, $12, $13, $14, now()
         )
         on conflict (booking_id) do update
         set driver_id = excluded.driver_id,
             delivery_driver_id = excluded.driver_id,
             vehicle_journey_id = coalesce(j.vehicle_journey_id, excluded.vehicle_journey_id),
             stop_order = coalesce(j.stop_order, excluded.stop_order),
             stage = case
               when j.stage = ''review'' and j.reason = ''driver_unassigned''
               then ''pickup_pending''
               else j.stage
             end,
             reason = case
               when j.stage = ''review'' and j.reason = ''driver_unassigned''
               then null
               when j.stage = ''review''
               then j.reason
               else null
             end,
             revision = j.revision + 1,
             updated_at = now()
         returning j.stage, j.revision,
           driver_unified_private.project((select bk from public.bookings bk where bk.id = $1), j)'
      into v_next_stage, v_j_revision, v_proj_result
      using b.id, b.branch_id, p_driver_id, v_j_collection_driver_id, b.staff_id,
            coalesce(v_j_vj_id, v_vj_id), coalesce(v_j_stop_order, v_stop_idx), v_j_stage,
            v_col_decision, v_col_meta, v_j_ret_dest, coalesce(v_j_opt_snap, v_snapshot_id),
            coalesce(v_j_opt_at, now()), coalesce(v_j_revision, 0) + 1;

      execute
        'insert into driver_unified_private.events(
           actor_id, request_id, booking_id, payload_hash, action, previous_stage, next_stage, revision, observation, result
         )
         values (
           $1, gen_random_uuid(), $2,
           pg_catalog.sha256(convert_to(concat_ws('':'', $2, $3, $4), ''utf8'')),
           ''plan_commit'', $5, $6, $4,
           jsonb_build_object(''snapshotId'', $3, ''source'', ''crm_direct_driver_assign'', ''requestId'', $7),
           $8
         )'
      using v_actor.id, b.id, v_snapshot_id, v_j_revision, v_prev_stage, v_next_stage, v_request_id, v_proj_result;

      execute
        'insert into driver_unified_private.push(booking_id, staff_id, kind, event_key)
         values ($1, $2, ''assignment'', concat_ws('':'', ''assign'', $1, $2, $3))
         on conflict (event_key) do nothing'
      using b.id, p_driver_id, v_j_revision;

    elsif v_control_enabled and p_driver_id is null then
      v_j_exists := false;
      v_j_collection_driver_id := null;
      v_j_stage := null;
      v_j_revision := 0;

      execute
        'select true, collection_driver_id, stage, revision
         from driver_unified_private.journeys
         where booking_id = $1'
      into v_j_exists, v_j_collection_driver_id, v_j_stage, v_j_revision
      using b.id;

      v_col_driver_out := case
        when v_j_collection_driver_id = any(v_previous_drivers) then null
        else v_j_collection_driver_id
      end;

      if jsonb_typeof(v_meta->'driver_collection') = 'object' then
        v_dc_obj := (v_meta->'driver_collection') - 'collectionDriverId' - 'collectionDriverName';
        if v_col_driver_out is not null then
          v_dc_obj := jsonb_set(v_dc_obj, '{collectionDriverId}', to_jsonb(v_col_driver_out), true);
        end if;
        v_meta := jsonb_set(v_meta, '{driver_collection}', v_dc_obj, true);
      end if;

      perform set_config('cradlehub.o4_internal', 'true', true);
      update public.bookings
      set driver_id = null,
          home_service_tracking_status = case
            when coalesce(home_service_tracking_status, '') = 'ready' then 'awaiting_driver'
            else home_service_tracking_status
          end,
          metadata = v_meta,
          updated_at = now()
      where id = b.id;
      perform set_config('cradlehub.o4_internal', '', true);

      if coalesce(v_j_exists, false) then
        select * into b from public.bookings where id = b.id;
        v_prev_stage := v_j_stage;

        execute
          'update driver_unified_private.journeys as j
           set driver_id = null,
               delivery_driver_id = null,
               collection_driver_id = $2,
               stage = ''review'',
               reason = ''driver_unassigned'',
               revision = j.revision + 1,
               updated_at = now()
           where j.booking_id = $1
           returning j.stage, j.revision,
             driver_unified_private.project((select bk from public.bookings bk where bk.id = $1), j)'
        into v_next_stage, v_j_revision, v_proj_result
        using b.id, v_col_driver_out;

        execute
          'insert into driver_unified_private.events(
             actor_id, request_id, booking_id, payload_hash, action, previous_stage, next_stage, revision, observation, result
           )
           values (
             $1, gen_random_uuid(), $2,
             pg_catalog.sha256(convert_to(concat_ws('':'', $2, ''unassign'', $3), ''utf8'')),
             ''driver_unassign'', $4, $5, $3,
             jsonb_build_object(''source'', ''crm_direct_driver_unassign'', ''requestId'', $6),
             $7
           )'
        using v_actor.id, b.id, v_j_revision, v_prev_stage, v_next_stage, v_request_id, v_proj_result;
      end if;
    else
      if p_driver_id is null and jsonb_typeof(v_meta->'driver_collection') = 'object' then
        v_meta := jsonb_set(
          v_meta,
          '{driver_collection}',
          (v_meta->'driver_collection') - 'collectionDriverId' - 'collectionDriverName',
          true
        );
      end if;

      perform set_config('cradlehub.o4_internal', 'true', true);
      update public.bookings
      set driver_id = p_driver_id,
          home_service_tracking_status = case
            when p_driver_id is not null and home_service_tracking_status = 'awaiting_driver' then 'ready'
            when p_driver_id is null and coalesce(home_service_tracking_status, '') = 'ready' then 'awaiting_driver'
            else home_service_tracking_status
          end,
          metadata = v_meta,
          updated_at = now()
      where id = b.id;
      perform set_config('cradlehub.o4_internal', '', true);
    end if;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'idempotentReplay', false,
    'bookingIds', to_jsonb(v_updated_ids),
    'driverId', p_driver_id,
    'previousDriverIds', to_jsonb(v_previous_drivers),
    'unifiedJourneySynced', (v_control_enabled and p_driver_id is not null)
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.assign_home_service_driver_atomic(uuid, uuid[], uuid, text[], boolean, uuid, boolean, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_home_service_driver_atomic(uuid, uuid[], uuid, text[], boolean, uuid, boolean, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assign_home_service_driver_atomic(uuid, uuid[], uuid, text[], boolean, uuid, boolean, jsonb, text) TO service_role;
