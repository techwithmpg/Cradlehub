-- Gate 3.2: guard the canonical service-start RPC against off-duty providers.
CREATE OR REPLACE FUNCTION public.start_booking_service_session(
  p_booking_id uuid,
  p_source text DEFAULT 'staff_portal'::text,
  p_actor_staff_id uuid DEFAULT NULL::uuid,
  p_resource_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $function$
DECLARE
  v_booking public.bookings%rowtype;
  v_actor record;
  v_now timestamptz := clock_timestamp();
  v_started_at timestamptz;
  v_due_at timestamptz;
  v_duration integer;
  v_extension integer;
  v_buffer_before integer;
  v_buffer_after integer;
  v_resource_id uuid;
  v_requires_write boolean;
  v_provider_checkin record;
BEGIN
  IF p_source NOT IN (
    'crm',
    'staff_portal',
    'room_qr',
    'manager',
    'system_recovery'
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = 'SERVICE_SESSION_START_SOURCE_INVALID';
  END IF;

  SELECT *
  INTO v_booking
  FROM public.bookings
  WHERE id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0002',
      MESSAGE = 'SERVICE_SESSION_BOOKING_NOT_FOUND';
  END IF;

  SELECT *
  INTO v_actor
  FROM public.service_session_actor_allowed(
    v_booking.staff_id,
    v_booking.branch_id,
    p_actor_staff_id
  );

  IF NOT COALESCE(v_actor.allowed, false) THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'SERVICE_SESSION_START_NOT_AUTHORIZED';
  END IF;

  IF p_source = 'system_recovery' AND auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'SERVICE_SESSION_RECOVERY_NOT_AUTHORIZED';
  END IF;

  -- Lock a current, branch-local check-in so clock-out cannot commit between
  -- validation and service start. System recovery is restricted to service_role.
  IF v_booking.session_started_at IS NULL
     AND p_source <> 'system_recovery'
  THEN
    SELECT checkin.id, checkin.shift_date, checkin.checked_in_at,
           checkin.clock_in_method, checkin.clock_in_scan_event_id
    INTO v_provider_checkin
    FROM public.staff_shift_checkins AS checkin
    WHERE checkin.staff_id = v_booking.staff_id
      AND checkin.branch_id = v_booking.branch_id
      AND checkin.status = 'checked_in'
      AND checkin.checked_out_at IS NULL
      AND checkin.checked_in_at BETWEEN v_now - interval '18 hours' AND v_now
      AND checkin.is_test = false
    ORDER BY checkin.checked_in_at DESC
    LIMIT 1
    FOR SHARE;

    IF NOT FOUND
       OR v_provider_checkin.clock_in_method NOT IN ('qr', 'manual_review')
       OR NOT EXISTS (
         SELECT 1 FROM public.qr_scan_events AS scan
         WHERE scan.id = v_provider_checkin.clock_in_scan_event_id
           AND scan.checkin_id = v_provider_checkin.id
           AND scan.staff_id = v_booking.staff_id
           AND scan.branch_id = v_booking.branch_id
           AND scan.scan_type = 'attendance'
           AND scan.action = 'clock_in'
           AND scan.outcome = 'success'
           AND scan.is_test = false
           AND abs(EXTRACT(EPOCH FROM (scan.created_at - v_provider_checkin.checked_in_at))) <= 300
       )
       OR EXISTS (
         SELECT 1 FROM public.attendance_exceptions AS e
         WHERE e.checkin_id = v_provider_checkin.id
           AND e.status = 'open'
           AND e.is_test = false
           AND e.exception_type IN (
             'wrong_branch', 'unscheduled', 'duplicate_scan', 'resource_conflict'
           )
       )
       OR NOT EXISTS (
         SELECT 1 FROM public.resolve_effective_attendance_branch(
           v_booking.staff_id, v_booking.branch_id, v_provider_checkin.shift_date, false
         ) AS branch_check
         WHERE branch_check.allowed IS TRUE
       )
       OR NOT public.cash_handover_effective_shift(
         v_booking.staff_id, v_provider_checkin.shift_date, v_now
       )
    THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'SERVICE_PROVIDER_NOT_CLOCKED_IN';
    END IF;
  END IF;
  IF v_booking.status IN ('completed', 'cancelled', 'no_show')
     OR v_booking.booking_progress_status IN ('completed', 'no_show')
  THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'SERVICE_SESSION_BOOKING_CLOSED';
  END IF;

  IF p_resource_id IS NOT NULL
     AND v_booking.resource_id IS NOT NULL
     AND v_booking.resource_id IS DISTINCT FROM p_resource_id
  THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'SERVICE_SESSION_RESOURCE_CONFLICT';
  END IF;

  IF p_resource_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM public.branch_resources AS resource
       WHERE resource.id = p_resource_id
         AND resource.branch_id = v_booking.branch_id
         AND resource.is_active = true
     )
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '23503',
      MESSAGE = 'SERVICE_SESSION_RESOURCE_INVALID';
  END IF;

  SELECT
    COALESCE(
      NULLIF(v_booking.session_duration_minutes_snapshot, 0),
      NULLIF(branch_service.custom_duration_minutes, 0),
      NULLIF(service.duration_minutes, 0),
      60
    ),
    COALESCE(
      v_booking.booking_buffer_before_minutes_snapshot,
      GREATEST(0, COALESCE(service.buffer_before, 0))
    ),
    COALESCE(
      v_booking.booking_buffer_after_minutes_snapshot,
      GREATEST(0, COALESCE(service.buffer_after, 0))
    )
  INTO
    v_duration,
    v_buffer_before,
    v_buffer_after
  FROM public.services AS service
  LEFT JOIN public.branch_services AS branch_service
    ON branch_service.branch_id = v_booking.branch_id
   AND branch_service.service_id = service.id
   AND branch_service.is_active = true
  WHERE service.id = v_booking.service_id
  LIMIT 1;

  v_duration := GREATEST(1, COALESCE(v_duration, 60));
  v_extension := GREATEST(
    0,
    COALESCE(v_booking.session_extension_minutes_total, 0)
  );
  v_started_at := COALESCE(v_booking.session_started_at, v_now);
  v_due_at := v_started_at
    + make_interval(mins => v_duration + v_extension);
  v_resource_id := COALESCE(v_booking.resource_id, p_resource_id);

  -- Block initial session start when the assigned room has an active Utility turnover task.
  IF v_booking.session_started_at IS NULL
     AND p_source <> 'system_recovery'
     AND v_resource_id IS NOT NULL
     AND COALESCE(v_booking.delivery_type, 'in_spa') <> 'home_service'
     AND COALESCE(v_booking.type, 'appointment') <> 'home_service'
     AND EXISTS (
       SELECT 1
       FROM public.workflow_tasks wt
       WHERE wt.workspace_scope = 'utility'
         AND wt.task_type = 'room_turnover'
         AND wt.entity_type = 'branch_resource'
         AND wt.entity_id = v_resource_id
         AND wt.status IN ('open', 'in_progress')
     )
  THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'ROOM_IN_TURNOVER: Assigned room is awaiting or undergoing cleaning turnover.';
  END IF;

  v_requires_write :=
    v_booking.session_started_at IS NULL
    OR v_booking.session_due_at IS DISTINCT FROM v_due_at
    OR v_booking.session_duration_minutes_snapshot IS DISTINCT FROM v_duration
    OR v_booking.booking_buffer_before_minutes_snapshot IS DISTINCT FROM v_buffer_before
    OR v_booking.booking_buffer_after_minutes_snapshot IS DISTINCT FROM v_buffer_after
    OR v_booking.status IS DISTINCT FROM 'in_progress'
    OR v_booking.booking_progress_status IS DISTINCT FROM 'session_started'
    OR v_booking.resource_id IS DISTINCT FROM v_resource_id
    OR v_booking.session_start_source IS NULL;

  IF v_requires_write THEN
    UPDATE public.bookings
    SET
      resource_id = v_resource_id,
      status = 'in_progress',
      booking_progress_status = 'session_started',
      session_started_at = v_started_at,
      session_duration_minutes_snapshot = v_duration,
      booking_buffer_before_minutes_snapshot = v_buffer_before,
      booking_buffer_after_minutes_snapshot = v_buffer_after,
      session_extension_minutes_total = v_extension,
      session_due_at = v_due_at,
      session_start_source = COALESCE(session_start_source, p_source),
      session_started_by = COALESCE(
        session_started_by,
        v_actor.actor_staff_id
      ),
      session_completed_at = NULL,
      session_auto_completed_at = NULL,
      session_completion_source = NULL,
      updated_at = v_now
    WHERE id = p_booking_id;
  END IF;

  RETURN jsonb_build_object(
    'booking_id', p_booking_id,
    'started_at', v_started_at,
    'due_at', v_due_at,
    'duration_minutes', v_duration,
    'extension_minutes', v_extension,
    'buffer_before_minutes', v_buffer_before,
    'buffer_after_minutes', v_buffer_after,
    'resource_id', v_resource_id,
    'server_now', v_now,
    'already_started', v_booking.session_started_at IS NOT NULL
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.start_booking_service_session(uuid, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_booking_service_session(uuid, text, uuid, uuid) TO authenticated, service_role;
