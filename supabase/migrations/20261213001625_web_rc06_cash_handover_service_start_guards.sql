-- RC-06 forward repair, based on exact live definitions and reviewed Gate 3 SQL.
-- Before hashes: 6568336eb4c643a3b1b4bdbfcc7a739d / 4d71c5a0e3867745216e0f983a5f9bde. No operational row writes.
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '25s';
SET LOCAL check_function_bodies = on;
DO $preflight$
BEGIN
 IF md5(pg_get_functiondef('public.handover_cash_session_atomic(uuid,uuid,numeric,text,text)'::regprocedure)) IS DISTINCT FROM '6568336eb4c643a3b1b4bdbfcc7a739d'
 OR md5(pg_get_functiondef('public.start_booking_service_session(uuid,text,uuid,uuid)'::regprocedure)) IS DISTINCT FROM '4d71c5a0e3867745216e0f983a5f9bde'
 OR to_regprocedure('public.cash_handover_effective_shift(uuid,date,timestamptz)') IS NOT NULL
 OR to_regprocedure('public.cash_handover_staff_eligible(uuid,uuid,timestamptz)') IS NOT NULL
 OR to_regprocedure('public.list_cash_handover_candidates(uuid)') IS NOT NULL
 THEN RAISE EXCEPTION 'RC06_BASELINE_CHANGED'; END IF;
 IF EXISTS (SELECT 1 FROM public.bookings WHERE status='in_progress')
 OR EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND backend_type='client backend' AND state='active' AND query ~* 'handover_cash_session_atomic|start_booking_service_session|commit_attendance_portal_clock_out')
 THEN RAISE EXCEPTION 'RC06_ACTIVE_OPERATIONS_RETRY_DURING_QUIET_WINDOW'; END IF;
END;
$preflight$;
CREATE OR REPLACE FUNCTION public.cash_handover_effective_shift(
  p_staff_id UUID, p_shift_date DATE, p_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $shift$
DECLARE
  v_local_now TIMESTAMP := p_at AT TIME ZONE 'Asia/Manila';
  v_override RECORD;
  v_row RECORD;
  v_start TIMESTAMP;
  v_end TIMESTAMP;
  v_overnight BOOLEAN;
  v_range TSRANGE;
  v_ranges TSRANGE[] := ARRAY[]::TSRANGE[];
  v_existing TSRANGE;
  v_matches BOOLEAN := FALSE;
  v_staff_type TEXT;
  v_system_role TEXT;
BEGIN
  IF p_staff_id IS NULL OR p_shift_date IS NULL OR p_at IS NULL THEN RETURN FALSE; END IF;
  SELECT s.staff_type, s.system_role INTO v_staff_type, v_system_role
  FROM public.staff s WHERE s.id = p_staff_id;
  IF NOT FOUND THEN RETURN FALSE; END IF;

  SELECT so.is_day_off, so.start_time, so.end_time, so.ends_next_day, so.shift_type
    INTO v_override
  FROM public.schedule_overrides so
  WHERE so.staff_id = p_staff_id AND so.override_date = p_shift_date;

  IF FOUND THEN
    IF v_override.shift_type IN ('opening', 'closing')
       AND COALESCE(v_staff_type, '') NOT IN ('therapist', 'csr')
       AND v_system_role <> 'crm' THEN RETURN FALSE; END IF;
    IF v_override.is_day_off OR v_override.start_time IS NULL OR v_override.end_time IS NULL
       OR v_override.start_time = v_override.end_time THEN RETURN FALSE; END IF;
    v_overnight := COALESCE(v_override.ends_next_day, v_override.end_time < v_override.start_time);
    IF v_overnight IS DISTINCT FROM (v_override.end_time < v_override.start_time) THEN RETURN FALSE; END IF;
    v_start := p_shift_date + v_override.start_time;
    v_end := p_shift_date + v_override.end_time + CASE WHEN v_overnight THEN INTERVAL '1 day' ELSE INTERVAL '0 day' END;
    IF v_end <= v_start OR v_end - v_start > INTERVAL '16 hours' THEN RETURN FALSE; END IF;
    RETURN v_local_now >= v_start AND v_local_now < v_end;
  END IF;

  FOR v_row IN
    SELECT ss.start_time, ss.end_time, ss.ends_next_day, ss.shift_type
    FROM public.staff_schedules ss
    WHERE ss.staff_id = p_staff_id
      AND ss.day_of_week = EXTRACT(DOW FROM p_shift_date)::INTEGER
      AND ss.is_active IS TRUE
    ORDER BY ss.window_order NULLS LAST, ss.start_time
  LOOP
    IF v_row.shift_type IN ('opening', 'closing')
       AND COALESCE(v_staff_type, '') NOT IN ('therapist', 'csr')
       AND v_system_role <> 'crm' THEN RETURN FALSE; END IF;
    IF v_row.start_time IS NULL OR v_row.end_time IS NULL OR v_row.start_time = v_row.end_time THEN RETURN FALSE; END IF;
    v_overnight := COALESCE(v_row.ends_next_day, v_row.end_time < v_row.start_time);
    IF v_overnight IS DISTINCT FROM (v_row.end_time < v_row.start_time) THEN RETURN FALSE; END IF;
    v_start := p_shift_date + v_row.start_time;
    v_end := p_shift_date + v_row.end_time + CASE WHEN v_overnight THEN INTERVAL '1 day' ELSE INTERVAL '0 day' END;
    IF v_end <= v_start OR v_end - v_start > INTERVAL '16 hours' THEN RETURN FALSE; END IF;
    v_range := tsrange(v_start, v_end, '[)');
    FOREACH v_existing IN ARRAY v_ranges LOOP
      IF v_existing && v_range THEN RETURN FALSE; END IF;
    END LOOP;
    v_ranges := array_append(v_ranges, v_range);
    IF v_local_now >= v_start AND v_local_now < v_end THEN v_matches := TRUE; END IF;
  END LOOP;
  RETURN v_matches;
END;
$shift$;

REVOKE ALL ON FUNCTION public.cash_handover_effective_shift(UUID, DATE, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cash_handover_staff_eligible(
  p_staff_id UUID, p_branch_id UUID, p_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $eligible$
DECLARE
  v_staff RECORD;
  v_checkin RECORD;
  v_branch_allowed BOOLEAN;
BEGIN
  IF p_staff_id IS NULL OR p_branch_id IS NULL OR p_at IS NULL THEN RETURN FALSE; END IF;
  SELECT s.id, s.branch_id, s.system_role, s.is_active, s.archived_at, s.merged_into_staff_id
    INTO v_staff FROM public.staff s WHERE s.id = p_staff_id;
  IF NOT FOUND OR v_staff.is_active IS NOT TRUE OR v_staff.archived_at IS NOT NULL
     OR v_staff.merged_into_staff_id IS NOT NULL
     OR v_staff.system_role IS NULL
     OR v_staff.system_role NOT IN ('owner','manager','assistant_manager','store_manager','crm')
     OR (v_staff.system_role <> 'owner' AND v_staff.branch_id IS DISTINCT FROM p_branch_id)
  THEN RETURN FALSE; END IF;

  SELECT c.id, c.shift_date, c.checked_in_at, c.clock_in_method, c.clock_in_scan_event_id
    INTO v_checkin
  FROM public.staff_shift_checkins c
  WHERE c.staff_id = p_staff_id AND c.branch_id = p_branch_id
    AND c.status = 'checked_in' AND c.checked_out_at IS NULL AND c.is_test IS FALSE
    AND c.checked_in_at BETWEEN p_at - INTERVAL '18 hours' AND p_at
  ORDER BY c.checked_in_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN FALSE; END IF;

  -- A direct table write cannot stand in for a successful, matching attendance
  -- scan. Manager-reviewed corrections retain their linked original scan.
  IF v_checkin.clock_in_method IS NULL OR v_checkin.clock_in_method NOT IN ('qr', 'manual_review') OR NOT EXISTS (
    SELECT 1 FROM public.qr_scan_events q
    WHERE q.id = v_checkin.clock_in_scan_event_id
      AND q.checkin_id = v_checkin.id
      AND q.staff_id = p_staff_id
      AND q.branch_id = p_branch_id
      AND q.scan_type = 'attendance'
      AND q.action = 'clock_in'
      AND q.outcome = 'success'
      AND q.is_test IS FALSE
      AND abs(EXTRACT(EPOCH FROM (q.created_at - v_checkin.checked_in_at))) <= 300
  ) THEN RETURN FALSE; END IF;

  -- A second live session, including another branch, makes custody ambiguous.
  IF (SELECT COUNT(*) FROM public.staff_shift_checkins c
      WHERE c.staff_id = p_staff_id AND c.status = 'checked_in'
        AND c.checked_out_at IS NULL AND c.is_test IS FALSE) <> 1
  THEN RETURN FALSE; END IF;

  IF EXISTS (SELECT 1 FROM public.attendance_exceptions e
             WHERE e.checkin_id = v_checkin.id AND e.status = 'open' AND e.is_test IS FALSE
               AND e.exception_type IN ('wrong_branch','unscheduled','duplicate_scan','resource_conflict'))
  THEN RETURN FALSE; END IF;

  SELECT r.allowed INTO v_branch_allowed
  FROM public.resolve_effective_attendance_branch(p_staff_id, p_branch_id, v_checkin.shift_date, FALSE) r;
  IF v_branch_allowed IS DISTINCT FROM TRUE THEN RETURN FALSE; END IF;
  RETURN public.cash_handover_effective_shift(p_staff_id, v_checkin.shift_date, p_at);
END;
$eligible$;

REVOKE ALL ON FUNCTION public.cash_handover_staff_eligible(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_cash_handover_candidates(p_branch_id UUID)
RETURNS TABLE(id UUID, name TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $candidates$
DECLARE
  v_actor RECORD;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  SELECT s.id, s.branch_id, s.system_role, s.is_active INTO v_actor
  FROM public.staff s WHERE s.auth_user_id = auth.uid()
    AND s.archived_at IS NULL AND s.merged_into_staff_id IS NULL;
  IF NOT FOUND OR v_actor.is_active IS NOT TRUE
     OR p_branch_id IS NULL OR v_actor.system_role IS NULL
     OR v_actor.system_role NOT IN ('owner','manager','assistant_manager','store_manager','crm')
     OR (v_actor.system_role <> 'owner' AND v_actor.branch_id IS DISTINCT FROM p_branch_id)
  THEN RAISE EXCEPTION 'CASH_ROLE_UNAUTHORIZED: Cannot list cash handover candidates'; END IF;

  RETURN QUERY
  SELECT s.id, COALESCE(NULLIF(s.nickname, ''), s.full_name)::TEXT
  FROM public.staff s
  WHERE s.is_active IS TRUE
    AND public.cash_handover_staff_eligible(s.id, p_branch_id, v_now)
  ORDER BY s.full_name;
END;
$candidates$;

REVOKE ALL ON FUNCTION public.list_cash_handover_candidates(UUID) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.list_cash_handover_candidates(UUID) TO authenticated;


CREATE OR REPLACE FUNCTION public.handover_cash_session_atomic(p_session_id uuid, p_incoming_custodian_id uuid, p_counted_cash numeric, p_notes text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_auth_uid          UUID;
  v_staff             RECORD;
  v_session           RECORD;
  v_incoming          RECORD;
  v_clean_key         TEXT;
  v_expected_cash     NUMERIC(12,2);
  v_variance          NUMERIC(12,2);
  v_movements_total   NUMERIC(12,2);
  v_now               TIMESTAMPTZ := clock_timestamp();
  v_existing_by_key   RECORD;
  v_handover_id       UUID;
  v_outgoing_id       UUID;
  v_outgoing_name     TEXT;
  v_incoming_checkin  UUID;
BEGIN
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'SESSION_ID_REQUIRED: Cash session ID is required';
  END IF;

  IF p_incoming_custodian_id IS NULL THEN
    RAISE EXCEPTION 'INCOMING_CUSTODIAN_REQUIRED: Incoming custodian ID is required';
  END IF;

  IF p_counted_cash IS NULL OR p_counted_cash < 0 THEN
    RAISE EXCEPTION 'INVALID_COUNTED_CASH: Counted cash must be non-negative, got %', p_counted_cash;
  END IF;

  v_clean_key := trim(COALESCE(p_idempotency_key, ''));
  IF v_clean_key = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: Idempotency key is required';
  END IF;

  v_auth_uid := auth.uid();
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Unauthenticated caller cannot execute handover';
  END IF;

  SELECT s.id, s.branch_id, s.system_role, s.is_active, s.full_name
    INTO v_staff
  FROM public.staff s WHERE s.auth_user_id = v_auth_uid
    AND s.archived_at IS NULL AND s.merged_into_staff_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'STAFF_NOT_FOUND: No staff record for authenticated caller';
  END IF;
  IF v_staff.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'STAFF_INACTIVE: Caller is inactive';
  END IF;
  IF v_staff.system_role IS NULL OR v_staff.system_role NOT IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm') THEN
    RAISE EXCEPTION 'CASH_ROLE_UNAUTHORIZED: Caller cannot perform drawer handover';
  END IF;

  -- Concurrency serialization
  PERFORM pg_advisory_xact_lock(hashtext('cash_session_handover_' || p_session_id::text));
  PERFORM pg_advisory_xact_lock(hashtext('cash_session_handover_idem_' || v_clean_key));

  -- Lock session row for update
  SELECT cs.*
  INTO v_session
  FROM public.cash_sessions cs
  WHERE cs.id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SESSION_NOT_FOUND: Cash session % does not exist', p_session_id;
  END IF;

  IF v_staff.system_role <> 'owner' AND v_staff.branch_id IS DISTINCT FROM v_session.branch_id THEN
    RAISE EXCEPTION 'BRANCH_UNAUTHORIZED: Caller cannot perform handover in this branch';
  END IF;

  -- Authorize session scope before returning replay evidence
  SELECT h.id, h.cash_session_id, h.outgoing_custodian_id, h.incoming_custodian_id,
         h.expected_cash, h.counted_cash, h.variance, h.notes, h.created_at,
         s_out.full_name AS outgoing_name, s_in.full_name AS incoming_name
  INTO v_existing_by_key
  FROM public.cash_session_handovers h
  LEFT JOIN public.staff s_out ON s_out.id = h.outgoing_custodian_id
  LEFT JOIN public.staff s_in ON s_in.id = h.incoming_custodian_id
  WHERE h.idempotency_key = v_clean_key;

  IF FOUND THEN
    IF v_existing_by_key.cash_session_id <> p_session_id
       OR v_existing_by_key.incoming_custodian_id <> p_incoming_custodian_id
       OR v_existing_by_key.counted_cash <> p_counted_cash::numeric(12,2)
       OR v_existing_by_key.notes IS DISTINCT FROM p_notes THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH: Idempotency key % already used for differing handover parameters', v_clean_key;
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'handoverId', v_existing_by_key.id,
      'sessionId', v_existing_by_key.cash_session_id,
      'outgoingCustodianId', v_existing_by_key.outgoing_custodian_id,
      'outgoingCustodianName', v_existing_by_key.outgoing_name,
      'incomingCustodianId', v_existing_by_key.incoming_custodian_id,
      'incomingCustodianName', v_existing_by_key.incoming_name,
      'expectedCash', v_existing_by_key.expected_cash,
      'countedCash', v_existing_by_key.counted_cash,
      'variance', v_existing_by_key.variance,
      'recordedAt', v_existing_by_key.created_at,
      'idempotentReplay', true
    );
  END IF;

  IF v_session.status <> 'open' THEN
    RAISE EXCEPTION 'SESSION_NOT_OPEN: Cannot execute handover on % session', v_session.status;
  END IF;

  v_outgoing_id := COALESCE(v_session.current_custodian_id, v_session.opened_by);

  -- Fetch outgoing custodian name
  SELECT s.full_name INTO v_outgoing_name
  FROM public.staff s WHERE s.id = v_outgoing_id;

  -- Validate incoming custodian
  SELECT s.id, s.branch_id, s.system_role, s.is_active, s.full_name
  INTO v_incoming
  FROM public.staff s
  WHERE s.id = p_incoming_custodian_id
    AND s.archived_at IS NULL AND s.merged_into_staff_id IS NULL
  FOR SHARE NOWAIT;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INCOMING_STAFF_NOT_FOUND: Incoming custodian % does not exist', p_incoming_custodian_id;
  END IF;

  IF v_incoming.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'INCOMING_STAFF_INACTIVE: Incoming custodian is inactive';
  END IF;

  IF v_incoming.system_role IS NULL OR v_incoming.system_role NOT IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm') THEN
    RAISE EXCEPTION 'INCOMING_STAFF_ROLE_UNAUTHORIZED: Incoming custodian cannot hold drawer custody';
  END IF;

  IF v_incoming.system_role <> 'owner' AND v_incoming.branch_id IS DISTINCT FROM v_session.branch_id THEN
    RAISE EXCEPTION 'INCOMING_STAFF_BRANCH_MISMATCH: Incoming custodian does not belong to branch %', v_session.branch_id;
  END IF;

  IF v_incoming.id = v_outgoing_id THEN
    RAISE EXCEPTION 'IDENTICAL_CUSTODIAN: Incoming custodian must be different from current custodian';
  END IF;

  -- Require current, branch-local, real attendance before changing financial custody.
  -- Lock the check-in so a concurrent clock-out cannot pass this validation.
  v_now := clock_timestamp();
  SELECT c.id INTO v_incoming_checkin
  FROM public.staff_shift_checkins c
  WHERE c.staff_id = v_incoming.id
    AND c.branch_id = v_session.branch_id
    AND c.status = 'checked_in'
    AND c.checked_out_at IS NULL
    AND c.is_test = false
    AND c.checked_in_at >= v_now - interval '18 hours'
    AND c.checked_in_at <= v_now
  ORDER BY c.checked_in_at DESC
  LIMIT 1
  FOR SHARE NOWAIT;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INCOMING_STAFF_NOT_CLOCKED_IN: Incoming custodian must be clocked in at the drawer branch';
  END IF;

  IF public.cash_handover_staff_eligible(v_incoming.id, v_session.branch_id, v_now) IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'INCOMING_STAFF_NOT_ELIGIBLE: Incoming custodian needs a valid active shift and attendance';
  END IF;

  -- Calculate expected cash atomically from opening float + posted movements since opened_at
  SELECT COALESCE(SUM(fam.amount), 0.00)
  INTO v_movements_total
  FROM public.financial_account_movements fam
  JOIN public.financial_transactions ft ON ft.id = fam.transaction_id
  WHERE fam.financial_account_id = v_session.cash_drawer_account_id
    AND ft.status = 'posted'
    AND fam.created_at >= v_session.opened_at;

  v_expected_cash := v_session.opening_float + v_movements_total;
  v_variance := (p_counted_cash::numeric(12,2)) - v_expected_cash;

  -- Record the handover event
  INSERT INTO public.cash_session_handovers (
    cash_session_id,
    cash_drawer_account_id,
    branch_id,
    outgoing_custodian_id,
    incoming_custodian_id,
    expected_cash,
    counted_cash,
    variance,
    notes,
    recorded_by,
    idempotency_key,
    created_at
  ) VALUES (
    p_session_id,
    v_session.cash_drawer_account_id,
    v_session.branch_id,
    v_outgoing_id,
    v_incoming.id,
    v_expected_cash,
    p_counted_cash::numeric(12,2),
    v_variance,
    p_notes,
    v_staff.id,
    v_clean_key,
    v_now
  )
  RETURNING id INTO v_handover_id;

  -- Update session current custodian
  UPDATE public.cash_sessions
  SET current_custodian_id = v_incoming.id,
      updated_at = v_now
  WHERE id = p_session_id;

  RETURN jsonb_build_object(
    'ok', true,
    'handoverId', v_handover_id,
    'sessionId', p_session_id,
    'outgoingCustodianId', v_outgoing_id,
    'outgoingCustodianName', v_outgoing_name,
    'incomingCustodianId', v_incoming.id,
    'incomingCustodianName', v_incoming.full_name,
    'expectedCash', v_expected_cash,
    'countedCash', p_counted_cash::numeric(12,2),
    'variance', v_variance,
    'recordedAt', v_now,
    'idempotentReplay', false
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.handover_cash_session_atomic(uuid,uuid,numeric,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.handover_cash_session_atomic(uuid,uuid,numeric,text,text) TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.start_booking_service_session(p_booking_id uuid, p_source text DEFAULT 'staff_portal'::text, p_actor_staff_id uuid DEFAULT NULL::uuid, p_resource_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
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
  IF p_source IS NULL OR p_source NOT IN (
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

  IF p_source = 'system_recovery' AND auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'SERVICE_SESSION_RECOVERY_NOT_AUTHORIZED';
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

  -- Lock a current, branch-local check-in so clock-out cannot commit between
  -- validation and service start. System recovery is restricted to service_role.
  IF v_booking.session_started_at IS NULL
     AND p_source <> 'system_recovery'
  THEN
    -- Staff-before-checkin lock order; fail fast instead of waiting with booking locked.
    PERFORM 1 FROM public.staff AS provider
    WHERE provider.id = v_booking.staff_id AND provider.is_active IS TRUE
      AND provider.archived_at IS NULL AND provider.merged_into_staff_id IS NULL
    FOR SHARE NOWAIT;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SERVICE_PROVIDER_NOT_CLOCKED_IN';
    END IF;
    v_now := clock_timestamp();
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
    FOR SHARE NOWAIT;

    IF NOT FOUND
       OR v_provider_checkin.clock_in_method IS NULL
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
       OR public.cash_handover_effective_shift(
         v_booking.staff_id, v_provider_checkin.shift_date, v_now
       ) IS DISTINCT FROM TRUE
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
REVOKE ALL ON FUNCTION public.start_booking_service_session(uuid,text,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_booking_service_session(uuid,text,uuid,uuid) TO authenticated, service_role;
DO $verify$
BEGIN
 IF has_function_privilege('anon','public.list_cash_handover_candidates(uuid)','EXECUTE')
 OR has_function_privilege('anon','public.handover_cash_session_atomic(uuid,uuid,numeric,text,text)','EXECUTE')
 OR has_function_privilege('anon','public.start_booking_service_session(uuid,text,uuid,uuid)','EXECUTE')
 OR has_function_privilege('authenticated','public.cash_handover_staff_eligible(uuid,uuid,timestamptz)','EXECUTE')
 OR has_function_privilege('authenticated','public.cash_handover_effective_shift(uuid,date,timestamptz)','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.list_cash_handover_candidates(uuid)','EXECUTE')
 THEN RAISE EXCEPTION 'RC06_UNEXPECTED_EXECUTE_PRIVILEGE'; END IF;
 IF public.cash_handover_effective_shift(NULL,NULL,NULL) IS DISTINCT FROM FALSE
 OR public.cash_handover_staff_eligible(NULL,NULL,clock_timestamp()) IS DISTINCT FROM FALSE
 THEN RAISE EXCEPTION 'RC06_NULL_ELIGIBILITY_FAILURE'; END IF;
 PERFORM public.cash_handover_effective_shift(s.id,(clock_timestamp() AT TIME ZONE 'Asia/Manila')::date,clock_timestamp())
 FROM public.staff s WHERE s.is_active IS TRUE AND s.archived_at IS NULL AND s.merged_into_staff_id IS NULL;
 PERFORM public.cash_handover_staff_eligible(s.id,b.id,clock_timestamp())
 FROM public.staff s CROSS JOIN public.branches b WHERE s.is_active IS TRUE AND s.archived_at IS NULL AND s.merged_into_staff_id IS NULL
 AND s.system_role IN ('owner','manager','assistant_manager','store_manager','crm') AND b.is_active IS TRUE;
END;
$verify$;
NOTIFY pgrst, 'reload schema';
COMMIT;