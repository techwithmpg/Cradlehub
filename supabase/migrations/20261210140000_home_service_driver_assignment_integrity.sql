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
  j driver_unified_private.journeys%rowtype;
  v_existing_stage text;
  v_control_enabled boolean := false;
  v_conflict_id uuid;
  v_conflict_start time;
  v_conflict_end time;
  v_vj_id uuid;
  v_stop_idx integer := 0;
  v_col_decision text;
  v_col_meta jsonb;
  v_meta jsonb;
  v_updated_ids uuid[] := '{}'::uuid[];
  v_previous_drivers uuid[] := '{}'::uuid[];
  v_snapshot_id text := concat('crm-direct:', gen_random_uuid()::text);
  v_day_of_week integer;
  v_has_schedule_table_rows boolean := false;
  v_day_off boolean := false;
  v_has_override_working boolean := false;
  v_has_weekly_working boolean := false;
  v_req_start integer;
  v_req_end integer;
  v_driver_meta jsonb;
  v_vehicle_capacity integer := 4;
  v_requested_pax integer := 1;
  v_pooled_pax integer := 0;
  v_all_match_target boolean := true;
  v_all_match_request boolean := true;
  v_needs_journey_sync boolean := false;
  v_expected_rev integer;
  v_prev_stage text;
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

  select exists(select 1 from driver_unified_private.control where id and enabled)
  into v_control_enabled;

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
      select * into j from driver_unified_private.journeys where booking_id = b.id for update;
      if p_driver_id is not null and (j.booking_id is null or j.driver_id is distinct from p_driver_id or j.delivery_driver_id is distinct from p_driver_id) then
        v_needs_journey_sync := true;
      elsif p_driver_id is null and j.booking_id is not null and (j.driver_id is not null or j.delivery_driver_id is not null) then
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

    if v_control_enabled then
      select * into j from driver_unified_private.journeys where booking_id = b.id;
      v_existing_stage := coalesce(j.stage, 'pickup_pending');

      if p_expected_revisions is not null and (p_expected_revisions ? b.id::text) then
        v_expected_rev := (p_expected_revisions->>b.id::text)::integer;
        if coalesce(j.revision, 0) is distinct from v_expected_rev then
          raise exception 'concurrent_assignment_modification';
        end if;
      end if;
    else
      v_existing_stage := 'pickup_pending';
    end if;

    if b.driver_id is not null and b.driver_id is distinct from p_driver_id then
      v_previous_drivers := array_append(v_previous_drivers, b.driver_id);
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
        ) and coalesce(j.delivery_driver_id, j.driver_id, b.driver_id) is not null then
          raise exception 'locked_delivery_leg_cannot_reassign';
        end if;
      end if;
    end if;
  end loop;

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
    v_req_start := (
      select min((extract(hour from tb.start_time)::integer * 60 + extract(minute from tb.start_time)::integer)
                 - greatest(15, coalesce(tb.travel_buffer_mins, 30)))
      from public.bookings tb
      where tb.id = any(v_booking_ids)
    );
    v_req_end := (
      select max(
        (case
          when (extract(hour from tb.end_time)::integer * 60 + extract(minute from tb.end_time)::integer)
               <= (extract(hour from tb.start_time)::integer * 60 + extract(minute from tb.start_time)::integer)
          then (extract(hour from tb.end_time)::integer * 60 + extract(minute from tb.end_time)::integer) + 1440
          else (extract(hour from tb.end_time)::integer * 60 + extract(minute from tb.end_time)::integer)
        end)
        + greatest(15, coalesce(tb.travel_buffer_mins, 30))
      )
      from public.bookings tb
      where tb.id = any(v_booking_ids)
    );

    -- Validate schedule/override & blocked times
    select exists(
      select 1 from public.staff_schedules ss where ss.staff_id = p_driver_id
    ) into v_has_schedule_table_rows;

    select coalesce(ov.is_day_off, false),
           (not coalesce(ov.is_day_off, false) and ov.start_time is not null and ov.end_time is not null)
    into v_day_off, v_has_override_working
    from public.schedule_overrides ov
    where ov.staff_id = p_driver_id and ov.override_date = v_first.booking_date
    limit 1;

    if coalesce(v_day_off, false) then
      raise exception 'driver_schedule_day_off';
    end if;

    if not coalesce(v_has_override_working, false) and v_has_schedule_table_rows then
      select exists(
        select 1 from public.staff_schedules ss
        where ss.staff_id = p_driver_id
          and ss.day_of_week = v_day_of_week
          and ss.is_active = true
      ) into v_has_weekly_working;

      if not v_has_weekly_working then
        raise exception 'driver_not_scheduled_on_date';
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
      select coalesce(
        (select j2.vehicle_journey_id from driver_unified_private.journeys j2 where j2.booking_id = any(v_booking_ids) and j2.vehicle_journey_id is not null limit 1),
        case when array_length(v_booking_ids, 1) > 1 then gen_random_uuid() else null end
      ) into v_vj_id;
    end if;

    -- Lock and check conflicting bookings on the same date (excluding same pooled order/vehicle journey)
    select ob.id, ob.start_time, ob.end_time
    into v_conflict_id, v_conflict_start, v_conflict_end
    from public.bookings ob
    left join driver_unified_private.journeys oj on oj.booking_id = ob.id
    where ob.branch_id = p_branch_id
      and ob.booking_date = v_first.booking_date
      and ob.driver_id = p_driver_id
      and ob.id <> all(v_booking_ids)
      and (v_first.order_id is null or ob.order_id is distinct from v_first.order_id)
      and (v_vj_id is null or oj.vehicle_journey_id is distinct from v_vj_id)
      and ob.status not in ('cancelled', 'no_show', 'expired')
      and coalesce(ob.booking_progress_status, 'not_started') <> 'no_show'
      and ((extract(hour from ob.start_time)::integer * 60 + extract(minute from ob.start_time)::integer)
           - greatest(15, coalesce(ob.travel_buffer_mins, 30))) < v_req_end
      and (
        (case
          when (extract(hour from ob.end_time)::integer * 60 + extract(minute from ob.end_time)::integer)
               <= (extract(hour from ob.start_time)::integer * 60 + extract(minute from ob.start_time)::integer)
          then (extract(hour from ob.end_time)::integer * 60 + extract(minute from ob.end_time)::integer) + 1440
          else (extract(hour from ob.end_time)::integer * 60 + extract(minute from ob.end_time)::integer)
        end)
        + greatest(15, coalesce(ob.travel_buffer_mins, 30))
      ) > v_req_start
    for update of ob
    limit 1;

    if v_conflict_id is not null then
      raise exception 'driver_transport_window_conflict';
    end if;

    -- Distinct passenger count check (multiple treatments for the same customer count as 1 passenger)
    select greatest(1, count(distinct coalesce(tb.attendee_id, tb.customer_id, tb.id))::integer)
    into v_requested_pax
    from public.bookings tb
    where tb.id = any(v_booking_ids);

    select count(distinct coalesce(ob.attendee_id, ob.customer_id, ob.id))::integer
    into v_pooled_pax
    from public.bookings ob
    left join driver_unified_private.journeys oj on oj.booking_id = ob.id
    where ob.branch_id = p_branch_id
      and ob.booking_date = v_first.booking_date
      and ob.driver_id = p_driver_id
      and ob.id <> all(v_booking_ids)
      and (
        (v_first.order_id is not null and ob.order_id = v_first.order_id)
        or (v_vj_id is not null and oj.vehicle_journey_id = v_vj_id)
      )
      and ob.status not in ('cancelled', 'no_show', 'expired')
      and coalesce(ob.booking_progress_status, 'not_started') <> 'no_show';

    if (v_requested_pax + v_pooled_pax) > v_vehicle_capacity then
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
      select * into j from driver_unified_private.journeys where booking_id = b.id;

      v_col_meta := coalesce(
        nullif(j.collection_approval_metadata, '{}'::jsonb),
        nullif(b.metadata->'driver_collection', 'null'::jsonb),
        '{}'::jsonb
      );
      v_col_decision := coalesce(
        nullif(j.collection_decision, ''),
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
            'collectionDriverId', j.collection_driver_id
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
      v_prev_stage := coalesce(j.stage, 'pickup_pending');

      insert into driver_unified_private.journeys(
        booking_id, branch_id, driver_id, delivery_driver_id, collection_driver_id,
        therapist_id, vehicle_journey_id, stop_order, stage,
        collection_decision, collection_approval_metadata, return_destination,
        optimizer_snapshot_id, optimizer_plan_committed_at, revision, updated_at
      )
      values (
        b.id, b.branch_id, p_driver_id, p_driver_id,
        j.collection_driver_id,
        b.staff_id,
        coalesce(j.vehicle_journey_id, v_vj_id),
        coalesce(j.stop_order, v_stop_idx),
        case when j.stage = 'review' and j.reason = 'driver_unassigned' then 'pickup_pending' else coalesce(j.stage, 'pickup_pending') end,
        v_col_decision,
        v_col_meta,
        j.return_destination,
        coalesce(j.optimizer_snapshot_id, v_snapshot_id),
        coalesce(j.optimizer_plan_committed_at, now()),
        coalesce(j.revision, 0) + 1,
        now()
      )
      on conflict (booking_id) do update
      set driver_id = excluded.driver_id,
          delivery_driver_id = excluded.driver_id,
          vehicle_journey_id = coalesce(driver_unified_private.journeys.vehicle_journey_id, excluded.vehicle_journey_id),
          stop_order = coalesce(driver_unified_private.journeys.stop_order, excluded.stop_order),
          stage = case
            when driver_unified_private.journeys.stage = 'review' and driver_unified_private.journeys.reason = 'driver_unassigned'
            then 'pickup_pending'
            else driver_unified_private.journeys.stage
          end,
          reason = case
            when driver_unified_private.journeys.stage = 'review' and driver_unified_private.journeys.reason = 'driver_unassigned'
            then null
            when driver_unified_private.journeys.stage = 'review'
            then driver_unified_private.journeys.reason
            else null
          end,
          revision = driver_unified_private.journeys.revision + 1,
          updated_at = now()
      returning * into j;

      insert into driver_unified_private.events(
        actor_id, request_id, booking_id, payload_hash, action, previous_stage, next_stage, revision, observation, result
      )
      values (
        v_actor.id, gen_random_uuid(), b.id,
        pg_catalog.sha256(convert_to(concat_ws(':', b.id, v_snapshot_id, j.revision), 'utf8')),
        'plan_commit', v_prev_stage, j.stage, j.revision,
        jsonb_build_object('snapshotId', v_snapshot_id, 'source', 'crm_direct_driver_assign', 'requestId', v_request_id),
        driver_unified_private.project(b, j)
      );

      insert into driver_unified_private.push(booking_id, staff_id, kind, event_key)
      values (b.id, p_driver_id, 'assignment', concat_ws(':', 'assign', b.id, p_driver_id, j.revision))
      on conflict (event_key) do nothing;
    elsif v_control_enabled and p_driver_id is null then
      select * into j from driver_unified_private.journeys where booking_id = b.id;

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

      if j.booking_id is not null then
        select * into b from public.bookings where id = b.id;
        v_prev_stage := j.stage;

        update driver_unified_private.journeys
        set driver_id = null,
            delivery_driver_id = null,
            collection_driver_id = case
              when j.collection_driver_id = any(v_previous_drivers) then null
              else j.collection_driver_id
            end,
            stage = 'review',
            reason = 'driver_unassigned',
            revision = j.revision + 1,
            updated_at = now()
        where booking_id = b.id
        returning * into j;

        insert into driver_unified_private.events(
          actor_id, request_id, booking_id, payload_hash, action, previous_stage, next_stage, revision, observation, result
        )
        values (
          v_actor.id, gen_random_uuid(), b.id,
          pg_catalog.sha256(convert_to(concat_ws(':', b.id, 'unassign', j.revision), 'utf8')),
          'driver_unassign', v_prev_stage, j.stage, j.revision,
          jsonb_build_object('source', 'crm_direct_driver_unassign', 'requestId', v_request_id),
          driver_unified_private.project(b, j)
        );
      end if;
    else
      perform set_config('cradlehub.o4_internal', 'true', true);
      update public.bookings
      set driver_id = p_driver_id,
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
    'previousDriverIds', to_jsonb(array(select distinct unnest(v_previous_drivers))),
    'unifiedJourneySynced', (v_control_enabled and p_driver_id is not null)
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.assign_home_service_driver_atomic(uuid, uuid[], uuid, text[], boolean, uuid, boolean, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_home_service_driver_atomic(uuid, uuid[], uuid, text[], boolean, uuid, boolean, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assign_home_service_driver_atomic(uuid, uuid[], uuid, text[], boolean, uuid, boolean, jsonb, text) TO service_role;
