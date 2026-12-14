-- Front Desk Workstation Ownership, Opening Reconciliation & Shift Handover Stabilization
-- Strictly preserves financial records, cash sessions, handovers, bookings, staff, schedules, and devices.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- 1. Extend crm_station_assignments with authoritative business date, duty session, version, custody link, and reconciliation tracking
ALTER TABLE public.crm_station_assignments
  ADD COLUMN IF NOT EXISTS business_date DATE,
  ADD COLUMN IF NOT EXISTS duty_session_key TEXT,
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS previous_staff_id UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS previous_staff_name TEXT,
  ADD COLUMN IF NOT EXISTS cash_session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS opening_reconciled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS opening_reconciled_by UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS last_handover_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_handover_by UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS last_handover_id TEXT,
  ADD COLUMN IF NOT EXISTS handover_notes TEXT;

-- 2. Immutable audit log for every station opening, shift handover, unattended recovery, dual-duty confirmation, and day-close release
CREATE TABLE IF NOT EXISTS public.crm_station_handover_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  station_role TEXT NOT NULL CHECK (station_role IN ('intake', 'cashier')),
  event_type TEXT NOT NULL CHECK (event_type IN ('opening', 'handover', 'dual_duty', 'unattended_takeover', 'day_close_release')),
  business_date DATE NOT NULL,
  duty_session_key TEXT,
  outgoing_staff_id UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  outgoing_staff_name TEXT,
  incoming_staff_id UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  incoming_staff_name TEXT,
  recorded_by UUID REFERENCES public.staff(id) ON DELETE SET NULL,
  cash_session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
  cash_handover_id UUID REFERENCES public.cash_session_handovers(id) ON DELETE SET NULL,
  expected_cash NUMERIC(12, 2),
  counted_cash NUMERIC(12, 2),
  variance NUMERIC(12, 2),
  station_version INTEGER NOT NULL,
  reviewed_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_crm_station_handover_events_branch_date
  ON public.crm_station_handover_events (branch_id, business_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_crm_station_handover_events_incoming
  ON public.crm_station_handover_events (branch_id, incoming_staff_id, business_date DESC);

-- 3. Initialize genuine Unassigned rows for all active branches (including SM Branch) and normalize cleared assignments
INSERT INTO public.crm_station_assignments (branch_id, station_role, terminal_label, active_staff_id, active_staff_name, shift_label)
SELECT
  b.id,
  r.station_role,
  r.terminal_label,
  NULL,
  NULL,
  NULL
FROM public.branches b
CROSS JOIN (
  VALUES
    ('intake'::text, 'PC-1 (Cradle Intake)'::text),
    ('cashier'::text, 'PC-2 (Cashier POS)'::text)
) AS r(station_role, terminal_label)
WHERE b.is_active IS TRUE
ON CONFLICT (branch_id, station_role) DO NOTHING;

UPDATE public.crm_station_assignments
SET
  active_staff_name = NULL,
  shift_label = NULL,
  business_date = NULL,
  duty_session_key = NULL
WHERE active_staff_id IS NULL
  AND (
    active_staff_name IS NOT NULL
    OR shift_label IS NOT NULL
    OR business_date IS NOT NULL
    OR duty_session_key IS NOT NULL
  );

-- 4. Lock down crm_station_assignments and crm_station_handover_events RLS
ALTER TABLE public.crm_station_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_station_handover_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow authenticated write crm_station_assignments" ON public.crm_station_assignments;
DROP POLICY IF EXISTS "Allow authenticated read crm_station_assignments" ON public.crm_station_assignments;
DROP POLICY IF EXISTS "crm_station_assignments_branch_read" ON public.crm_station_assignments;
DROP POLICY IF EXISTS "crm_station_assignments_service_role_all" ON public.crm_station_assignments;

CREATE POLICY "crm_station_assignments_branch_read" ON public.crm_station_assignments
  FOR SELECT TO authenticated
  USING (
    (SELECT public.get_auth_role()) = 'owner'
    OR (
      (SELECT public.get_auth_role()) IN ('manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff')
      AND branch_id = (SELECT public.get_auth_branch_id())
    )
  );

CREATE POLICY "crm_station_assignments_service_role_all" ON public.crm_station_assignments
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "crm_station_handover_events_branch_read" ON public.crm_station_handover_events;
DROP POLICY IF EXISTS "crm_station_handover_events_service_role_all" ON public.crm_station_handover_events;

CREATE POLICY "crm_station_handover_events_branch_read" ON public.crm_station_handover_events
  FOR SELECT TO authenticated
  USING (
    (SELECT public.get_auth_role()) = 'owner'
    OR (
      (SELECT public.get_auth_role()) IN ('manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff')
      AND branch_id = (SELECT public.get_auth_branch_id())
    )
  );

CREATE POLICY "crm_station_handover_events_service_role_all" ON public.crm_station_handover_events
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- 5. Enable Supabase Realtime replication for instant cross-terminal station & reconciliation updates
DO $realtime$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'crm_station_assignments'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.crm_station_assignments;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'daily_cash_reconciliations'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.daily_cash_reconciliations;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'crm_station_handover_events'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.crm_station_handover_events;
  END IF;
END;
$realtime$;

-- 6. Server-authoritative atomic workstation acceptance / handover RPC
CREATE OR REPLACE FUNCTION public.accept_crm_station_assignment_atomic(
  p_branch_id UUID,
  p_station_roles TEXT[],
  p_business_date DATE,
  p_duty_session_key TEXT,
  p_expected_versions INTEGER[] DEFAULT NULL,
  p_mode TEXT DEFAULT 'handover',
  p_incoming_staff_id UUID DEFAULT NULL,
  p_shift_label TEXT DEFAULT NULL,
  p_cash_session_id UUID DEFAULT NULL,
  p_counted_cash NUMERIC DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_reviewed_summary JSONB DEFAULT '{}'::jsonb,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_auth_uid UUID;
  v_actor RECORD;
  v_incoming RECORD;
  v_incoming_id UUID;
  v_incoming_name TEXT;
  v_clean_key TEXT;
  v_clean_session_key TEXT;
  v_mode TEXT;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_role TEXT;
  v_idx INTEGER;
  v_expected_version INTEGER;
  v_station RECORD;
  v_open_cash RECORD;
  v_cash_result JSONB := NULL;
  v_cash_handover_id UUID := NULL;
  v_expected_cash NUMERIC(12, 2) := NULL;
  v_counted_cash NUMERIC(12, 2) := NULL;
  v_variance NUMERIC(12, 2) := NULL;
  v_cash_transferred BOOLEAN := FALSE;
  v_existing_event RECORD;
  v_event_id UUID;
  v_incoming_checkin_id UUID;
  v_is_managerial_actor BOOLEAN := FALSE;
  v_is_managerial_incoming BOOLEAN := FALSE;
  v_roles_normalized TEXT[] := ARRAY[]::TEXT[];
  v_stations_out JSONB := '[]'::jsonb;
  v_role_key TEXT;
BEGIN
  IF p_branch_id IS NULL THEN
    RAISE EXCEPTION 'BRANCH_REQUIRED: Branch ID is required';
  END IF;

  IF p_business_date IS NULL THEN
    RAISE EXCEPTION 'BUSINESS_DATE_REQUIRED: Business date is required';
  END IF;

  v_clean_session_key := NULLIF(trim(COALESCE(p_duty_session_key, '')), '');
  IF v_clean_session_key IS NULL THEN
    RAISE EXCEPTION 'DUTY_SESSION_REQUIRED: Duty session key is required';
  END IF;

  v_clean_key := trim(COALESCE(p_idempotency_key, ''));
  IF v_clean_key = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: Idempotency key is required';
  END IF;

  v_mode := COALESCE(NULLIF(trim(p_mode), ''), 'handover');
  IF v_mode NOT IN ('opening', 'handover', 'dual_duty', 'unattended_takeover') THEN
    RAISE EXCEPTION 'INVALID_HANDOVER_MODE: Unsupported station handover mode %', v_mode;
  END IF;

  IF p_station_roles IS NULL OR array_length(p_station_roles, 1) IS NULL THEN
    RAISE EXCEPTION 'STATION_ROLES_REQUIRED: At least one workstation role must be selected';
  END IF;

  FOR v_idx IN 1..array_length(p_station_roles, 1) LOOP
    v_role := trim(COALESCE(p_station_roles[v_idx], ''));
    IF v_role NOT IN ('intake', 'cashier') THEN
      RAISE EXCEPTION 'INVALID_STATION_ROLE: Unsupported workstation role %', v_role;
    END IF;
    IF NOT (v_role = ANY(v_roles_normalized)) THEN
      v_roles_normalized := array_append(v_roles_normalized, v_role);
    END IF;
  END LOOP;

  -- Authenticate caller
  v_auth_uid := auth.uid();
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Authentication required for workstation handover';
  END IF;

  SELECT s.id, s.branch_id, s.system_role, s.is_active, s.full_name, s.nickname
    INTO v_actor
  FROM public.staff s
  WHERE s.auth_user_id = v_auth_uid
    AND s.archived_at IS NULL
    AND s.merged_into_staff_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'STAFF_NOT_FOUND: No active staff record for authenticated user';
  END IF;

  IF v_actor.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'STAFF_INACTIVE: Caller staff account is inactive';
  END IF;

  IF v_actor.system_role IS NULL OR v_actor.system_role NOT IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff') THEN
    RAISE EXCEPTION 'STATION_ROLE_UNAUTHORIZED: Caller role cannot accept CRM workstations';
  END IF;

  IF v_actor.system_role <> 'owner' AND v_actor.branch_id IS DISTINCT FROM p_branch_id THEN
    RAISE EXCEPTION 'BRANCH_UNAUTHORIZED: Cross-branch workstation assignment is not permitted';
  END IF;

  v_is_managerial_actor := v_actor.system_role IN ('owner', 'manager', 'assistant_manager', 'store_manager');
  v_incoming_id := COALESCE(p_incoming_staff_id, v_actor.id);

  SELECT s.id, s.branch_id, s.system_role, s.is_active, s.full_name, s.nickname
    INTO v_incoming
  FROM public.staff s
  WHERE s.id = v_incoming_id
    AND s.archived_at IS NULL
    AND s.merged_into_staff_id IS NULL;

  IF NOT FOUND OR v_incoming.is_active IS NOT TRUE THEN
    RAISE EXCEPTION 'INCOMING_STAFF_NOT_FOUND: Incoming workstation operator is unavailable or inactive';
  END IF;

  IF v_incoming.system_role IS NULL OR v_incoming.system_role NOT IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff') THEN
    RAISE EXCEPTION 'INCOMING_STAFF_ROLE_UNAUTHORIZED: Selected operator cannot hold CRM workstation duty';
  END IF;

  IF v_incoming.system_role <> 'owner' AND v_incoming.branch_id IS DISTINCT FROM p_branch_id THEN
    RAISE EXCEPTION 'INCOMING_STAFF_BRANCH_MISMATCH: Selected operator does not belong to this branch';
  END IF;

  v_is_managerial_incoming := v_incoming.system_role IN ('owner', 'manager', 'assistant_manager', 'store_manager');
  v_incoming_name := COALESCE(NULLIF(trim(v_incoming.full_name), ''), NULLIF(trim(v_incoming.nickname), ''), 'Staff');

  -- Non-managerial CSR operators must have a live clock-in at this branch before accepting station custody
  IF NOT v_is_managerial_incoming THEN
    SELECT c.id INTO v_incoming_checkin_id
    FROM public.staff_shift_checkins c
    WHERE c.staff_id = v_incoming.id
      AND c.branch_id = p_branch_id
      AND c.status = 'checked_in'
      AND c.checked_out_at IS NULL
      AND c.is_test IS FALSE
      AND c.checked_in_at BETWEEN v_now - INTERVAL '18 hours' AND v_now
    ORDER BY c.checked_in_at DESC
    LIMIT 1
    FOR SHARE NOWAIT;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'INCOMING_STAFF_NOT_CLOCKED_IN: Operator must be clocked in at this branch before accepting workstation duty';
    END IF;
  END IF;

  -- Serialize concurrent acceptances on the same branch or idempotency key
  PERFORM pg_advisory_xact_lock(hashtext('crm_station_branch_' || p_branch_id::text));
  PERFORM pg_advisory_xact_lock(hashtext('crm_station_idem_' || v_clean_key));

  -- Check idempotency replay first (after auth + branch verification)
  SELECT e.*
    INTO v_existing_event
  FROM public.crm_station_handover_events e
  WHERE e.idempotency_key IN (v_clean_key || ':intake', v_clean_key || ':cashier')
  ORDER BY e.created_at DESC
  LIMIT 1;

  IF FOUND THEN
    IF v_existing_event.branch_id IS DISTINCT FROM p_branch_id
       OR v_existing_event.incoming_staff_id IS DISTINCT FROM v_incoming.id
       OR v_existing_event.business_date IS DISTINCT FROM p_business_date THEN
      RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH: Idempotency key already used for a different handover request';
    END IF;

    SELECT jsonb_agg(
      jsonb_build_object(
        'id', a.id,
        'branchId', a.branch_id,
        'stationRole', a.station_role,
        'terminalLabel', a.terminal_label,
        'activeStaffId', a.active_staff_id,
        'activeStaffName', a.active_staff_name,
        'shiftLabel', a.shift_label,
        'businessDate', a.business_date,
        'dutySessionKey', a.duty_session_key,
        'version', a.version,
        'cashSessionId', a.cash_session_id,
        'assignedAt', a.assigned_at,
        'updatedAt', a.updated_at
      )
      ORDER BY a.station_role
    )
    INTO v_stations_out
    FROM public.crm_station_assignments a
    WHERE a.branch_id = p_branch_id;

    RETURN jsonb_build_object(
      'ok', true,
      'idempotentReplay', true,
      'cashTransferred', false,
      'cashHandoverId', v_existing_event.cash_handover_id,
      'stations', COALESCE(v_stations_out, '[]'::jsonb)
    );
  END IF;

  -- Ensure branch station rows exist and lock them in deterministic order
  INSERT INTO public.crm_station_assignments (branch_id, station_role, terminal_label)
  VALUES
    (p_branch_id, 'intake', 'PC-1 (Cradle Intake)'),
    (p_branch_id, 'cashier', 'PC-2 (Cashier POS)')
  ON CONFLICT (branch_id, station_role) DO NOTHING;

  -- Inspect open cash drawer if cashier station is being accepted
  IF 'cashier' = ANY(v_roles_normalized) THEN
    SELECT cs.*
      INTO v_open_cash
    FROM public.cash_sessions cs
    WHERE cs.branch_id = p_branch_id
      AND cs.status = 'open'
      AND (p_cash_session_id IS NULL OR cs.id = p_cash_session_id)
    ORDER BY cs.opened_at DESC
    LIMIT 1
    FOR UPDATE;

    IF FOUND AND COALESCE(v_open_cash.current_custodian_id, v_open_cash.opened_by) IS DISTINCT FROM v_incoming.id THEN
      IF p_counted_cash IS NULL OR p_counted_cash < 0 THEN
        RAISE EXCEPTION 'COUNTED_CASH_REQUIRED: Physical drawer count is required before assuming Cashier custody';
      END IF;

      -- Transfers financial custody atomically via the existing attendance-verified cash RPC
      v_cash_result := public.handover_cash_session_atomic(
        v_open_cash.id,
        v_incoming.id,
        p_counted_cash,
        p_notes,
        v_clean_key || ':cash'
      );

      v_cash_handover_id := NULLIF(v_cash_result->>'handoverId', '')::uuid;
      v_expected_cash := NULLIF(v_cash_result->>'expectedCash', '')::numeric(12, 2);
      v_counted_cash := NULLIF(v_cash_result->>'countedCash', '')::numeric(12, 2);
      v_variance := NULLIF(v_cash_result->>'variance', '')::numeric(12, 2);
      v_cash_transferred := TRUE;
    END IF;
  END IF;

  -- Validate optimistic concurrency & update each requested workstation atomically
  FOR v_idx IN 1..array_length(v_roles_normalized, 1) LOOP
    v_role := v_roles_normalized[v_idx];
    v_expected_version := NULL;
    IF p_expected_versions IS NOT NULL AND v_idx <= array_length(p_expected_versions, 1) THEN
      v_expected_version := p_expected_versions[v_idx];
    END IF;

    SELECT a.*
      INTO v_station
    FROM public.crm_station_assignments a
    WHERE a.branch_id = p_branch_id
      AND a.station_role = v_role
    FOR UPDATE;

    IF v_expected_version IS NOT NULL AND v_station.version IS DISTINCT FROM v_expected_version THEN
      IF NOT (
        v_station.active_staff_id = v_incoming.id
        AND v_station.business_date = p_business_date
        AND v_station.duty_session_key = v_clean_session_key
      ) THEN
        RAISE EXCEPTION 'STATION_VERSION_CONFLICT: % workstation ownership changed while reconciling. Refreshing current assignment.',
          CASE WHEN v_role = 'intake' THEN 'Intake' ELSE 'Cashier' END;
      END IF;
    END IF;

    -- Skip redundant rewrite if caller already holds this workstation for this exact business date and duty session
    IF v_station.active_staff_id = v_incoming.id
       AND v_station.business_date = p_business_date
       AND v_station.duty_session_key = v_clean_session_key
       AND (v_role <> 'cashier' OR NOT v_cash_transferred) THEN
      CONTINUE;
    END IF;

    UPDATE public.crm_station_assignments
    SET
      previous_staff_id = v_station.active_staff_id,
      previous_staff_name = v_station.active_staff_name,
      active_staff_id = v_incoming.id,
      active_staff_name = v_incoming_name,
      shift_label = COALESCE(NULLIF(trim(p_shift_label), ''), v_station.shift_label),
      business_date = p_business_date,
      duty_session_key = v_clean_session_key,
      version = COALESCE(v_station.version, 1) + 1,
      cash_session_id = CASE
        WHEN v_role = 'cashier' THEN COALESCE(v_open_cash.id, p_cash_session_id)
        ELSE v_station.cash_session_id
      END,
      opening_reconciled_at = CASE
        WHEN v_mode = 'opening' THEN v_now
        ELSE COALESCE(v_station.opening_reconciled_at, v_now)
      END,
      opening_reconciled_by = CASE
        WHEN v_mode = 'opening' THEN v_actor.id
        ELSE COALESCE(v_station.opening_reconciled_by, v_actor.id)
      END,
      last_handover_at = v_now,
      last_handover_by = v_actor.id,
      last_handover_id = COALESCE(v_cash_handover_id::text, v_clean_key),
      handover_notes = NULLIF(trim(COALESCE(p_notes, '')), ''),
      assigned_at = v_now,
      updated_at = v_now
    WHERE id = v_station.id;

    v_role_key := v_clean_key || ':' || v_role;
    INSERT INTO public.crm_station_handover_events (
      branch_id,
      station_role,
      event_type,
      business_date,
      duty_session_key,
      outgoing_staff_id,
      outgoing_staff_name,
      incoming_staff_id,
      incoming_staff_name,
      recorded_by,
      cash_session_id,
      cash_handover_id,
      expected_cash,
      counted_cash,
      variance,
      station_version,
      reviewed_summary,
      notes,
      idempotency_key,
      created_at
    ) VALUES (
      p_branch_id,
      v_role,
      v_mode,
      p_business_date,
      v_clean_session_key,
      v_station.active_staff_id,
      v_station.active_staff_name,
      v_incoming.id,
      v_incoming_name,
      v_actor.id,
      CASE WHEN v_role = 'cashier' THEN COALESCE(v_open_cash.id, p_cash_session_id) ELSE NULL END,
      CASE WHEN v_role = 'cashier' THEN v_cash_handover_id ELSE NULL END,
      CASE WHEN v_role = 'cashier' THEN v_expected_cash ELSE NULL END,
      CASE WHEN v_role = 'cashier' THEN v_counted_cash ELSE NULL END,
      CASE WHEN v_role = 'cashier' THEN v_variance ELSE NULL END,
      COALESCE(v_station.version, 1) + 1,
      COALESCE(p_reviewed_summary, '{}'::jsonb),
      NULLIF(trim(COALESCE(p_notes, '')), ''),
      v_role_key,
      v_now
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END LOOP;

  SELECT jsonb_agg(
    jsonb_build_object(
      'id', a.id,
      'branchId', a.branch_id,
      'stationRole', a.station_role,
      'terminalLabel', a.terminal_label,
      'activeStaffId', a.active_staff_id,
      'activeStaffName', a.active_staff_name,
      'shiftLabel', a.shift_label,
      'businessDate', a.business_date,
      'dutySessionKey', a.duty_session_key,
      'version', a.version,
      'cashSessionId', a.cash_session_id,
      'assignedAt', a.assigned_at,
      'updatedAt', a.updated_at
    )
    ORDER BY a.station_role
  )
  INTO v_stations_out
  FROM public.crm_station_assignments a
  WHERE a.branch_id = p_branch_id;

  RETURN jsonb_build_object(
    'ok', true,
    'idempotentReplay', false,
    'cashTransferred', v_cash_transferred,
    'cashHandoverId', v_cash_handover_id,
    'expectedCash', v_expected_cash,
    'countedCash', v_counted_cash,
    'variance', v_variance,
    'stations', COALESCE(v_stations_out, '[]'::jsonb)
  );
END;
$fn$;

-- 7. Clean station release during explicit Day Close (never mutates financial ledger or cash variance history)
CREATE OR REPLACE FUNCTION public.release_crm_stations_on_day_close_atomic(
  p_branch_id UUID,
  p_business_date DATE,
  p_notes TEXT DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_auth_uid UUID;
  v_actor RECORD;
  v_clean_key TEXT;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_station RECORD;
  v_released_count INTEGER := 0;
BEGIN
  IF p_branch_id IS NULL OR p_business_date IS NULL THEN
    RAISE EXCEPTION 'BRANCH_AND_DATE_REQUIRED: Branch and business date are required';
  END IF;

  v_clean_key := trim(COALESCE(p_idempotency_key, ''));
  IF v_clean_key = '' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED: Idempotency key is required';
  END IF;

  v_auth_uid := auth.uid();
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Authentication required';
  END IF;

  SELECT s.id, s.branch_id, s.system_role, s.is_active
    INTO v_actor
  FROM public.staff s
  WHERE s.auth_user_id = v_auth_uid
    AND s.archived_at IS NULL
    AND s.merged_into_staff_id IS NULL;

  IF NOT FOUND OR v_actor.is_active IS NOT TRUE
     OR v_actor.system_role NOT IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm')
     OR (v_actor.system_role <> 'owner' AND v_actor.branch_id IS DISTINCT FROM p_branch_id) THEN
    RAISE EXCEPTION 'BRANCH_UNAUTHORIZED: Not authorized to release stations for this branch';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('crm_station_branch_' || p_branch_id::text));

  FOR v_station IN
    SELECT a.*
    FROM public.crm_station_assignments a
    WHERE a.branch_id = p_branch_id
      AND (a.business_date IS NULL OR a.business_date <= p_business_date)
    FOR UPDATE
  LOOP
    IF v_station.active_staff_id IS NULL THEN
      CONTINUE;
    END IF;

    UPDATE public.crm_station_assignments
    SET
      previous_staff_id = v_station.active_staff_id,
      previous_staff_name = v_station.active_staff_name,
      active_staff_id = NULL,
      active_staff_name = NULL,
      shift_label = NULL,
      duty_session_key = NULL,
      cash_session_id = NULL,
      version = COALESCE(v_station.version, 1) + 1,
      updated_at = v_now
    WHERE id = v_station.id;

    INSERT INTO public.crm_station_handover_events (
      branch_id,
      station_role,
      event_type,
      business_date,
      duty_session_key,
      outgoing_staff_id,
      outgoing_staff_name,
      incoming_staff_id,
      incoming_staff_name,
      recorded_by,
      station_version,
      notes,
      idempotency_key,
      created_at
    ) VALUES (
      p_branch_id,
      v_station.station_role,
      'day_close_release',
      p_business_date,
      v_station.duty_session_key,
      v_station.active_staff_id,
      v_station.active_staff_name,
      NULL,
      NULL,
      v_actor.id,
      COALESCE(v_station.version, 1) + 1,
      NULLIF(trim(COALESCE(p_notes, '')), ''),
      v_clean_key || ':day_close:' || v_station.station_role,
      v_now
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    v_released_count := v_released_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'releasedCount', v_released_count,
    'businessDate', p_business_date
  );
END;
$fn$;

GRANT EXECUTE ON FUNCTION public.accept_crm_station_assignment_atomic(
  UUID, TEXT[], DATE, TEXT, INTEGER[], TEXT, UUID, TEXT, UUID, NUMERIC, TEXT, JSONB, TEXT
) TO authenticated;

GRANT EXECUTE ON FUNCTION public.release_crm_stations_on_day_close_atomic(
  UUID, DATE, TEXT, TEXT
) TO authenticated;

COMMIT;
