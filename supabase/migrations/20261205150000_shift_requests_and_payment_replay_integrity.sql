-- 20261205150000_shift_requests_and_payment_replay_integrity.sql
--
-- 1. Narrowly scoped persistent `shift_requests` table + atomic creation/acceptance/resolution RPCs
--    to eliminate cross-request concurrency races on `(staff_id, target_date)` and ensure
--    multi-table acceptance side effects (`shift_requests`, `schedule_overrides`,
--    `workspace_notifications`, and conflicting open request supersession) commit atomically.
-- 2. Deferred integrity fix #1: strict parameter-mismatch enforcement during idempotency replay in
--    `post_order_payment_with_boutique_atomic` (payments, notes, retail items, attached pickup order,
--    discount selections, and discount quote version).
-- 3. Deferred integrity fix #2: authoritative room-turnover guard inside `start_booking_service_session`
--    for in-spa sessions referencing an assigned room (`workflow_tasks` room_turnover check).
--
-- NOTE: Packaging only — DO NOT apply directly outside controlled release process.

BEGIN;

-- ─── 1. PERSISTENT SHIFT_REQUESTS TABLE & ATOMIC COORDINATION RPCs ──────────
CREATE TABLE IF NOT EXISTS public.shift_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  target_date date NOT NULL,
  request_kind text NOT NULL CHECK (request_kind IN ('swap', 'coverage')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'expired', 'superseded')),
  initiator_mode text NOT NULL DEFAULT 'staff'
    CHECK (initiator_mode IN ('staff', 'crm_assisted')),
  requester_staff_id uuid NOT NULL REFERENCES public.staff(id) ON DELETE RESTRICT,
  colleague_staff_id uuid NOT NULL REFERENCES public.staff(id) ON DELETE RESTRICT,
  actor_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  crm_coordinator_name text,
  requester_shift_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  colleague_shift_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  note text,
  request_notification_id uuid,
  responded_by_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  responded_at timestamptz,
  cancel_reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shift_requests_distinct_participants CHECK (requester_staff_id <> colleague_staff_id)
);

-- Guarantees at most one active pending outgoing request per requester per target_date
CREATE UNIQUE INDEX IF NOT EXISTS shift_requests_pending_requester_date_uidx
  ON public.shift_requests (requester_staff_id, target_date)
  WHERE (status = 'pending');

CREATE INDEX IF NOT EXISTS shift_requests_branch_date_status_idx
  ON public.shift_requests (branch_id, target_date, status, created_at DESC);

CREATE INDEX IF NOT EXISTS shift_requests_colleague_pending_idx
  ON public.shift_requests (colleague_staff_id, target_date)
  WHERE (status = 'pending');

CREATE INDEX IF NOT EXISTS shift_requests_notification_idx
  ON public.shift_requests (request_notification_id)
  WHERE (request_notification_id IS NOT NULL);

DROP TRIGGER IF EXISTS trg_shift_requests_updated_at ON public.shift_requests;
CREATE TRIGGER trg_shift_requests_updated_at
  BEFORE UPDATE ON public.shift_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_update_updated_at();

ALTER TABLE public.shift_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.shift_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.shift_requests TO authenticated;
GRANT ALL ON TABLE public.shift_requests TO service_role;

DROP POLICY IF EXISTS "shift_requests_select_unified" ON public.shift_requests;
CREATE POLICY "shift_requests_select_unified"
  ON public.shift_requests
  FOR SELECT
  TO authenticated
  USING (
    ((SELECT public.get_auth_role()) = 'owner'::text)
    OR (
      (SELECT public.get_auth_role()) = ANY (ARRAY[
        'crm'::text, 'csr'::text, 'csr_head'::text, 'csr_staff'::text,
        'manager'::text, 'assistant_manager'::text, 'store_manager'::text
      ])
      AND branch_id = (SELECT public.get_auth_branch_id())
    )
    OR requester_staff_id = (SELECT public.get_auth_staff_id())
    OR colleague_staff_id = (SELECT public.get_auth_staff_id())
  );

DO $pub_sr$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'shift_requests'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.shift_requests;
  END IF;
END;
$pub_sr$;

CREATE OR REPLACE FUNCTION public.create_shift_coordination_request_atomic(
  p_branch_id uuid,
  p_target_date date,
  p_request_kind text,
  p_initiator_mode text,
  p_requester_staff_id uuid,
  p_colleague_staff_id uuid,
  p_actor_staff_id uuid DEFAULT NULL,
  p_crm_coordinator_name text DEFAULT NULL,
  p_requester_shift_snapshot jsonb DEFAULT '{}'::jsonb,
  p_colleague_shift_snapshot jsonb DEFAULT '{}'::jsonb,
  p_note text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_notification jsonb DEFAULT NULL,
  p_request_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_lock_first uuid;
  v_lock_second uuid;
  v_request_id uuid := COALESCE(p_request_id, gen_random_uuid());
  v_notification_id uuid;
  v_existing_req_id uuid;
  v_req_count integer;
BEGIN
  IF p_branch_id IS NULL OR p_target_date IS NULL OR p_requester_staff_id IS NULL OR p_colleague_staff_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'Missing shift request parameters.');
  END IF;
  IF p_requester_staff_id = p_colleague_staff_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SAME_PERSON', 'message', 'Choose a different colleague for this request.');
  END IF;
  IF p_request_kind NOT IN ('swap', 'coverage') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_KIND', 'message', 'Invalid shift request kind.');
  END IF;
  IF p_initiator_mode NOT IN ('staff', 'crm_assisted') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_MODE', 'message', 'Invalid initiator mode.');
  END IF;

  -- Deterministic deadlock-free advisory locking on both staff+date pairs
  IF p_requester_staff_id < p_colleague_staff_id THEN
    v_lock_first := p_requester_staff_id;
    v_lock_second := p_colleague_staff_id;
  ELSE
    v_lock_first := p_colleague_staff_id;
    v_lock_second := p_requester_staff_id;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('shift_coord:' || v_lock_first::text || ':' || p_target_date::text));
  PERFORM pg_advisory_xact_lock(hashtext('shift_coord:' || v_lock_second::text || ':' || p_target_date::text));

  SELECT count(*)::integer INTO v_req_count
  FROM public.staff s
  WHERE s.id IN (p_requester_staff_id, p_colleague_staff_id)
    AND s.branch_id = p_branch_id
    AND s.is_active = true
    AND s.archived_at IS NULL
    AND s.merged_into_staff_id IS NULL;

  IF v_req_count <> 2 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'STAFF_INACTIVE_OR_BRANCH_MISMATCH',
      'message', 'Both colleagues must be active members of this branch.'
    );
  END IF;

  SELECT sr.id INTO v_existing_req_id
  FROM public.shift_requests sr
  WHERE sr.requester_staff_id = p_requester_staff_id
    AND sr.target_date = p_target_date
    AND sr.status = 'pending'
  LIMIT 1;

  IF v_existing_req_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'DUPLICATE_PENDING',
      'message', 'A pending shift request already exists for this staff member and date.'
    );
  END IF;

  INSERT INTO public.shift_requests (
    id, branch_id, target_date, request_kind, status, initiator_mode,
    requester_staff_id, colleague_staff_id, actor_staff_id, crm_coordinator_name,
    requester_shift_snapshot, colleague_shift_snapshot, note, metadata,
    created_at, updated_at
  ) VALUES (
    v_request_id, p_branch_id, p_target_date, p_request_kind, 'pending', p_initiator_mode,
    p_requester_staff_id, p_colleague_staff_id, COALESCE(p_actor_staff_id, p_requester_staff_id), p_crm_coordinator_name,
    COALESCE(p_requester_shift_snapshot, '{}'::jsonb), COALESCE(p_colleague_shift_snapshot, '{}'::jsonb),
    p_note, COALESCE(p_metadata, '{}'::jsonb), v_now, v_now
  );

  IF p_notification IS NOT NULL AND jsonb_typeof(p_notification) = 'object' THEN
    INSERT INTO public.workspace_notifications (
      branch_id, target_workspace, recipient_staff_id, actor_staff_id,
      type, title, body, entity_type, entity_id, action_href, priority,
      status, requires_action, dedupe_key, metadata, created_at
    ) VALUES (
      p_branch_id,
      COALESCE(NULLIF(p_notification->>'targetWorkspace', ''), 'staff'),
      p_colleague_staff_id,
      COALESCE(p_actor_staff_id, p_requester_staff_id),
      'shift_swap_request',
      COALESCE(NULLIF(p_notification->>'title', ''), 'Shift Request'),
      NULLIF(p_notification->>'body', ''),
      'schedule',
      v_request_id,
      NULLIF(p_notification->>'actionHref', ''),
      COALESCE(NULLIF(p_notification->>'priority', ''), 'high'),
      'unread',
      true,
      COALESCE(NULLIF(p_notification->>'dedupeKey', ''), 'shift-swap-req:' || p_target_date::text || ':' || p_requester_staff_id::text || ':' || p_colleague_staff_id::text),
      COALESCE(p_notification->'metadata', COALESCE(p_metadata, '{}'::jsonb)) || jsonb_build_object('requestId', v_request_id),
      v_now
    )
    ON CONFLICT (dedupe_key) WHERE (dedupe_key IS NOT NULL AND status IN ('unread', 'read'))
    DO UPDATE SET
      title = EXCLUDED.title,
      body = EXCLUDED.body,
      entity_id = EXCLUDED.entity_id,
      action_href = EXCLUDED.action_href,
      priority = EXCLUDED.priority,
      metadata = EXCLUDED.metadata,
      created_at = v_now
    RETURNING id INTO v_notification_id;

    UPDATE public.shift_requests
    SET request_notification_id = v_notification_id,
        updated_at = v_now
    WHERE id = v_request_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', v_request_id,
    'notification_id', v_notification_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_shift_coordination_request_atomic(uuid, date, text, text, uuid, uuid, uuid, text, jsonb, jsonb, text, jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_shift_coordination_request_atomic(uuid, date, text, text, uuid, uuid, uuid, text, jsonb, jsonb, text, jsonb, jsonb, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.accept_shift_coordination_request(
  p_actor_staff_id uuid,
  p_requester_override jsonb,
  p_colleague_override jsonb,
  p_request_id uuid DEFAULT NULL,
  p_notification_id uuid DEFAULT NULL,
  p_requester_notification jsonb DEFAULT NULL,
  p_crm_notification jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_manila_today date := (v_now AT TIME ZONE 'Asia/Manila')::date;
  v_req public.shift_requests%rowtype;
  v_lock_first uuid;
  v_lock_second uuid;
  v_active_staff_count integer;
  v_req_day_off boolean := COALESCE((p_requester_override->>'is_day_off')::boolean, false);
  v_col_day_off boolean := COALESCE((p_colleague_override->>'is_day_off')::boolean, false);
  v_req_start time := NULLIF(btrim(COALESCE(p_requester_override->>'start_time', '')), '')::time;
  v_req_end time := NULLIF(btrim(COALESCE(p_requester_override->>'end_time', '')), '')::time;
  v_col_start time := NULLIF(btrim(COALESCE(p_colleague_override->>'start_time', '')), '')::time;
  v_col_end time := NULLIF(btrim(COALESCE(p_colleague_override->>'end_time', '')), '')::time;
  v_req_overnight boolean := COALESCE((p_requester_override->>'ends_next_day')::boolean, false);
  v_col_overnight boolean := COALESCE((p_colleague_override->>'ends_next_day')::boolean, false);
  v_conflict_booking record;
  v_b_start_min integer;
  v_b_end_min integer;
  v_s_start_min integer;
  v_s_end_min integer;
  v_fits_primary boolean;
  v_fits_midnight boolean;
  v_superseded_ids uuid[];
  v_superseded_notif_ids uuid[];
  v_requester_notification_id uuid;
  v_crm_notification_id uuid;
BEGIN
  IF p_actor_staff_id IS NULL OR (p_request_id IS NULL AND p_notification_id IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'Missing acceptance identifiers.');
  END IF;

  SELECT * INTO v_req
  FROM public.shift_requests sr
  WHERE (p_request_id IS NOT NULL AND sr.id = p_request_id)
     OR (p_notification_id IS NOT NULL AND sr.request_notification_id = p_notification_id)
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Shift request record not found.');
  END IF;

  -- Serialize concurrent acceptance/cancellation/creation across both participants on target_date
  IF v_req.requester_staff_id < v_req.colleague_staff_id THEN
    v_lock_first := v_req.requester_staff_id;
    v_lock_second := v_req.colleague_staff_id;
  ELSE
    v_lock_first := v_req.colleague_staff_id;
    v_lock_second := v_req.requester_staff_id;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('shift_coord:' || v_lock_first::text || ':' || v_req.target_date::text));
  PERFORM pg_advisory_xact_lock(hashtext('shift_coord:' || v_lock_second::text || ':' || v_req.target_date::text));

  SELECT * INTO v_req FROM public.shift_requests WHERE id = v_req.id FOR UPDATE;
  IF v_req.status <> 'pending' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'ALREADY_HANDLED',
      'message', 'This shift request was already handled or superseded.'
    );
  END IF;

  IF v_req.target_date < v_manila_today THEN
    UPDATE public.shift_requests
    SET status = 'expired', responded_at = v_now, updated_at = v_now
    WHERE id = v_req.id;

    UPDATE public.workspace_notifications
    SET status = 'resolved', resolved_at = v_now, requires_action = false,
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('outcome', 'expired')
    WHERE (id = v_req.request_notification_id OR (entity_type = 'schedule' AND entity_id = v_req.id AND type = 'shift_swap_request'))
      AND status IN ('unread', 'read');

    RETURN jsonb_build_object(
      'ok', false,
      'code', 'EXPIRED',
      'message', 'This shift request has expired because the shift date has passed.'
    );
  END IF;

  IF v_req.colleague_staff_id <> p_actor_staff_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORBIDDEN', 'message', 'Only the requested colleague can accept this shift request.');
  END IF;

  SELECT count(*)::integer INTO v_active_staff_count
  FROM public.staff s
  WHERE s.id IN (v_req.requester_staff_id, v_req.colleague_staff_id)
    AND s.branch_id = v_req.branch_id
    AND s.is_active = true
    AND s.archived_at IS NULL
    AND s.merged_into_staff_id IS NULL;

  IF v_active_staff_count <> 2 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'STAFF_INACTIVE', 'message', 'One of the staff profiles is no longer active in this branch.');
  END IF;

  -- Validate override payloads
  IF (NOT v_req_day_off AND (v_req_start IS NULL OR v_req_end IS NULL OR (v_req_start = v_req_end)))
     OR (NOT v_col_day_off AND (v_col_start IS NULL OR v_col_end IS NULL OR (v_col_start = v_col_end))) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_OVERRIDES', 'message', 'Shift hours could not be validated for override creation.');
  END IF;

  -- Lock target schedule_overrides rows & active bookings on target_date
  PERFORM 1 FROM public.schedule_overrides
  WHERE staff_id IN (v_req.requester_staff_id, v_req.colleague_staff_id)
    AND override_date = v_req.target_date
  ORDER BY staff_id
  FOR UPDATE;

  -- Re-check active blocking bookings against resulting shifts inside the locked transaction
  FOR v_conflict_booking IN
    SELECT b.id, b.staff_id, b.start_time, b.end_time
    FROM public.bookings b
    WHERE b.staff_id IN (v_req.requester_staff_id, v_req.colleague_staff_id)
      AND b.booking_date = v_req.target_date
      AND b.status NOT IN ('cancelled', 'no_show', 'expired')
      AND (
        b.status NOT IN ('pending_payment', 'pending_crm_confirmation')
        OR b.hold_expires_at IS NULL
        OR b.hold_expires_at > v_now
      )
    ORDER BY b.id
    FOR SHARE
  LOOP
    IF v_conflict_booking.staff_id = v_req.requester_staff_id THEN
      IF v_req_day_off THEN
        RETURN jsonb_build_object('ok', false, 'code', 'BOOKING_CONFLICT', 'message', 'Requester already has an active booking on this date.');
      END IF;
      v_s_start_min := EXTRACT(HOUR FROM v_req_start)::integer * 60 + EXTRACT(MINUTE FROM v_req_start)::integer;
      v_s_end_min := EXTRACT(HOUR FROM v_req_end)::integer * 60 + EXTRACT(MINUTE FROM v_req_end)::integer;
      IF v_req_overnight OR v_s_end_min <= v_s_start_min THEN v_s_end_min := v_s_end_min + 1440; END IF;
    ELSE
      IF v_col_day_off THEN
        RETURN jsonb_build_object('ok', false, 'code', 'BOOKING_CONFLICT', 'message', 'Colleague already has an active booking on this date.');
      END IF;
      v_s_start_min := EXTRACT(HOUR FROM v_col_start)::integer * 60 + EXTRACT(MINUTE FROM v_col_start)::integer;
      v_s_end_min := EXTRACT(HOUR FROM v_col_end)::integer * 60 + EXTRACT(MINUTE FROM v_col_end)::integer;
      IF v_col_overnight OR v_s_end_min <= v_s_start_min THEN v_s_end_min := v_s_end_min + 1440; END IF;
    END IF;

    IF v_conflict_booking.start_time IS NULL OR v_conflict_booking.end_time IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'BOOKING_CONFLICT', 'message', 'An active booking has unverified hours on this date.');
    END IF;

    v_b_start_min := EXTRACT(HOUR FROM v_conflict_booking.start_time)::integer * 60 + EXTRACT(MINUTE FROM v_conflict_booking.start_time)::integer;
    v_b_end_min := EXTRACT(HOUR FROM v_conflict_booking.end_time)::integer * 60 + EXTRACT(MINUTE FROM v_conflict_booking.end_time)::integer;
    IF v_b_end_min <= v_b_start_min THEN v_b_end_min := v_b_end_min + 1440; END IF;

    v_fits_primary := (v_b_start_min >= v_s_start_min AND v_b_end_min <= v_s_end_min);
    v_fits_midnight := ((v_b_start_min + 1440) >= v_s_start_min AND (v_b_end_min + 1440) <= v_s_end_min);
    IF NOT v_fits_primary AND NOT v_fits_midnight THEN
      RETURN jsonb_build_object('ok', false, 'code', 'BOOKING_CONFLICT', 'message', 'Active booking hours fall outside the replacement shift window.');
    END IF;
  END LOOP;

  -- Atomic multi-table state transition:
  -- (a) shift_requests -> accepted
  UPDATE public.shift_requests
  SET status = 'accepted',
      responded_by_staff_id = p_actor_staff_id,
      responded_at = v_now,
      metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
        'outcome', 'accepted',
        'acceptedByStaffId', p_actor_staff_id,
        'acceptedAt', v_now
      ),
      updated_at = v_now
  WHERE id = v_req.id;

  -- (b) Upsert both participants' schedule_overrides atomically in one statement
  INSERT INTO public.schedule_overrides (
    staff_id, override_date, is_day_off, start_time, end_time,
    shift_type, ends_next_day, reason, created_by
  ) VALUES
    (
      v_req.requester_staff_id,
      v_req.target_date,
      v_req_day_off,
      CASE WHEN v_req_day_off THEN NULL ELSE v_req_start END,
      CASE WHEN v_req_day_off THEN NULL ELSE v_req_end END,
      CASE WHEN v_req_day_off THEN NULL ELSE COALESCE(NULLIF(p_requester_override->>'shift_type', ''), 'single') END,
      CASE WHEN v_req_day_off THEN false ELSE (v_req_overnight OR v_req_end <= v_req_start) END,
      NULLIF(p_requester_override->>'reason', ''),
      p_actor_staff_id
    ),
    (
      v_req.colleague_staff_id,
      v_req.target_date,
      v_col_day_off,
      CASE WHEN v_col_day_off THEN NULL ELSE v_col_start END,
      CASE WHEN v_col_day_off THEN NULL ELSE v_col_end END,
      CASE WHEN v_col_day_off THEN NULL ELSE COALESCE(NULLIF(p_colleague_override->>'shift_type', ''), 'single') END,
      CASE WHEN v_col_day_off THEN false ELSE (v_col_overnight OR v_col_end <= v_col_start) END,
      NULLIF(p_colleague_override->>'reason', ''),
      p_actor_staff_id
    )
  ON CONFLICT (staff_id, override_date) DO UPDATE SET
    is_day_off = EXCLUDED.is_day_off,
    start_time = EXCLUDED.start_time,
    end_time = EXCLUDED.end_time,
    shift_type = EXCLUDED.shift_type,
    ends_next_day = EXCLUDED.ends_next_day,
    reason = EXCLUDED.reason,
    created_by = EXCLUDED.created_by;

  -- (c) Resolve request notification
  UPDATE public.workspace_notifications
  SET status = 'resolved',
      resolved_at = v_now,
      requires_action = false,
      metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
        'requestId', v_req.id,
        'requestKind', v_req.request_kind,
        'outcome', 'accepted',
        'acceptedByStaffId', p_actor_staff_id,
        'acceptedAt', v_now
      )
  WHERE (id = v_req.request_notification_id OR (entity_type = 'schedule' AND entity_id = v_req.id AND type = 'shift_swap_request'))
    AND status IN ('unread', 'read');

  -- (d) Supersede other pending shift_requests + notifications on same branch/date involving either participant
  WITH superseded AS (
    UPDATE public.shift_requests sr
    SET status = 'superseded',
        responded_by_staff_id = p_actor_staff_id,
        responded_at = v_now,
        metadata = COALESCE(sr.metadata, '{}'::jsonb) || jsonb_build_object(
          'outcome', 'superseded',
          'supersededByRequestId', v_req.id,
          'supersededAt', v_now
        ),
        updated_at = v_now
    WHERE sr.branch_id = v_req.branch_id
      AND sr.target_date = v_req.target_date
      AND sr.id <> v_req.id
      AND sr.status = 'pending'
      AND (
        sr.requester_staff_id IN (v_req.requester_staff_id, v_req.colleague_staff_id)
        OR sr.colleague_staff_id IN (v_req.requester_staff_id, v_req.colleague_staff_id)
      )
    RETURNING sr.id, sr.request_notification_id
  )
  SELECT
    COALESCE(array_agg(id), ARRAY[]::uuid[]),
    COALESCE(array_agg(request_notification_id) FILTER (WHERE request_notification_id IS NOT NULL), ARRAY[]::uuid[])
  INTO v_superseded_ids, v_superseded_notif_ids
  FROM superseded;

  UPDATE public.workspace_notifications wn
  SET status = 'resolved',
      resolved_at = v_now,
      requires_action = false,
      metadata = COALESCE(wn.metadata, '{}'::jsonb) || jsonb_build_object('outcome', 'superseded', 'supersededAt', v_now)
  WHERE wn.branch_id = v_req.branch_id
    AND wn.type = 'shift_swap_request'
    AND wn.status IN ('unread', 'read')
    AND (
      wn.id = ANY (v_superseded_notif_ids)
      OR wn.entity_id = ANY (v_superseded_ids)
      OR (
        COALESCE(wn.metadata->>'targetDate', '') = v_req.target_date::text
        AND (
          wn.actor_staff_id IN (v_req.requester_staff_id, v_req.colleague_staff_id)
          OR wn.recipient_staff_id IN (v_req.requester_staff_id, v_req.colleague_staff_id)
          OR COALESCE(wn.metadata->>'requesterStaffId', '') IN (v_req.requester_staff_id::text, v_req.colleague_staff_id::text)
          OR COALESCE(wn.metadata->>'colleagueStaffId', '') IN (v_req.requester_staff_id::text, v_req.colleague_staff_id::text)
        )
      )
    );

  -- (e) Persist requester + CRM confirmation notifications inside the same transaction
  IF p_requester_notification IS NOT NULL AND jsonb_typeof(p_requester_notification) = 'object' THEN
    INSERT INTO public.workspace_notifications (
      branch_id, target_workspace, recipient_staff_id, actor_staff_id,
      type, title, body, entity_type, entity_id, action_href, priority,
      status, requires_action, dedupe_key, metadata, created_at
    ) VALUES (
      v_req.branch_id,
      COALESCE(NULLIF(p_requester_notification->>'targetWorkspace', ''), 'staff'),
      v_req.requester_staff_id,
      p_actor_staff_id,
      'shift_swap_accepted',
      COALESCE(NULLIF(p_requester_notification->>'title', ''), 'Shift Request Confirmed'),
      NULLIF(p_requester_notification->>'body', ''),
      'schedule',
      v_req.id,
      NULLIF(p_requester_notification->>'actionHref', ''),
      'high',
      'unread',
      false,
      COALESCE(NULLIF(p_requester_notification->>'dedupeKey', ''), 'shift-swap-accepted:' || v_req.id::text || ':' || v_req.requester_staff_id::text),
      COALESCE(p_requester_notification->'metadata', '{}'::jsonb) || jsonb_build_object('requestId', v_req.id, 'outcome', 'accepted'),
      v_now
    )
    ON CONFLICT (dedupe_key) WHERE (dedupe_key IS NOT NULL AND status IN ('unread', 'read'))
    DO NOTHING
    RETURNING id INTO v_requester_notification_id;
  END IF;

  IF p_crm_notification IS NOT NULL AND jsonb_typeof(p_crm_notification) = 'object' THEN
    INSERT INTO public.workspace_notifications (
      branch_id, target_workspace, recipient_staff_id, actor_staff_id,
      type, title, body, entity_type, entity_id, action_href, priority,
      status, requires_action, dedupe_key, metadata, created_at
    ) VALUES (
      v_req.branch_id,
      'crm',
      NULL,
      p_actor_staff_id,
      'schedule_suggestion_approved',
      COALESCE(NULLIF(p_crm_notification->>'title', ''), 'Temporary Shift Change'),
      NULLIF(p_crm_notification->>'body', ''),
      'schedule',
      v_req.id,
      COALESCE(NULLIF(p_crm_notification->>'actionHref', ''), '/crm/schedule?tab=assistance'),
      'normal',
      'unread',
      false,
      COALESCE(NULLIF(p_crm_notification->>'dedupeKey', ''), 'crm-shift-swap-log:' || v_req.id::text),
      COALESCE(p_crm_notification->'metadata', '{}'::jsonb) || jsonb_build_object('requestId', v_req.id, 'outcome', 'accepted'),
      v_now
    )
    ON CONFLICT (dedupe_key) WHERE (dedupe_key IS NOT NULL AND status IN ('unread', 'read'))
    DO NOTHING
    RETURNING id INTO v_crm_notification_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', v_req.id,
    'superseded_count', COALESCE(cardinality(v_superseded_ids), 0),
    'requester_notification_id', v_requester_notification_id,
    'crm_notification_id', v_crm_notification_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.accept_shift_coordination_request(uuid, jsonb, jsonb, uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_shift_coordination_request(uuid, jsonb, jsonb, uuid, uuid, jsonb, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.resolve_shift_coordination_request_atomic(
  p_actor_staff_id uuid,
  p_resolution text,
  p_request_id uuid DEFAULT NULL,
  p_notification_id uuid DEFAULT NULL,
  p_branch_id uuid DEFAULT NULL,
  p_cancel_reason text DEFAULT NULL,
  p_metadata_patch jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_req public.shift_requests%rowtype;
  v_lock_first uuid;
  v_lock_second uuid;
BEGIN
  IF p_resolution NOT IN ('declined', 'cancelled', 'expired') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_RESOLUTION', 'message', 'Unsupported resolution status.');
  END IF;
  IF p_request_id IS NULL AND p_notification_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_INPUT', 'message', 'Missing shift request identifier.');
  END IF;

  SELECT * INTO v_req
  FROM public.shift_requests sr
  WHERE (p_request_id IS NOT NULL AND sr.id = p_request_id)
     OR (p_notification_id IS NOT NULL AND sr.request_notification_id = p_notification_id)
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND', 'message', 'Shift request not found.');
  END IF;

  IF p_branch_id IS NOT NULL AND v_req.branch_id <> p_branch_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'BRANCH_MISMATCH', 'message', 'Shift request does not belong to your branch.');
  END IF;

  IF v_req.requester_staff_id < v_req.colleague_staff_id THEN
    v_lock_first := v_req.requester_staff_id;
    v_lock_second := v_req.colleague_staff_id;
  ELSE
    v_lock_first := v_req.colleague_staff_id;
    v_lock_second := v_req.requester_staff_id;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('shift_coord:' || v_lock_first::text || ':' || v_req.target_date::text));
  PERFORM pg_advisory_xact_lock(hashtext('shift_coord:' || v_lock_second::text || ':' || v_req.target_date::text));

  SELECT * INTO v_req FROM public.shift_requests WHERE id = v_req.id FOR UPDATE;
  IF v_req.status <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ALREADY_HANDLED', 'message', 'This shift request was already updated.');
  END IF;

  UPDATE public.shift_requests
  SET status = p_resolution,
      responded_by_staff_id = p_actor_staff_id,
      responded_at = v_now,
      cancel_reason = COALESCE(NULLIF(btrim(COALESCE(p_cancel_reason, '')), ''), cancel_reason),
      metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('outcome', p_resolution) || COALESCE(p_metadata_patch, '{}'::jsonb),
      updated_at = v_now
  WHERE id = v_req.id;

  UPDATE public.workspace_notifications
  SET status = 'resolved',
      resolved_at = v_now,
      requires_action = false,
      metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('outcome', p_resolution) || COALESCE(p_metadata_patch, '{}'::jsonb)
  WHERE (id = v_req.request_notification_id OR (entity_type = 'schedule' AND entity_id = v_req.id AND type = 'shift_swap_request'))
    AND status IN ('unread', 'read');

  RETURN jsonb_build_object('ok', true, 'request_id', v_req.id, 'status', p_resolution);
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_shift_coordination_request_atomic(uuid, text, uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_shift_coordination_request_atomic(uuid, text, uuid, uuid, uuid, text, jsonb) TO service_role;

-- ─── 2. PAYMENT IDEMPOTENCY REPLAY PARAMETER-MISMATCH GUARD ──────────────────
CREATE OR REPLACE FUNCTION public.post_order_payment_with_boutique_atomic(
  p_order_id uuid,
  p_idempotency_key text,
  p_payments jsonb,
  p_retail_items jsonb DEFAULT '[]'::jsonb,
  p_attached_boutique_order_id uuid DEFAULT NULL,
  p_discount_selections jsonb DEFAULT NULL,
  p_discount_quote_version text DEFAULT NULL,
  p_business_date date DEFAULT NULL,
  p_external_reference text DEFAULT NULL,
  p_notes text DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_staff public.staff;
  v_order public.booking_orders;
  v_customer public.customers;
  v_existing_tx public.financial_transactions;
  v_existing_retail_order public.boutique_orders;
  v_existing_attached_id UUID;
  v_req_retail_canonical JSONB := '[]'::jsonb;
  v_existing_retail_canonical JSONB := '[]'::jsonb;
  v_req_discount_canonical JSONB := '[]'::jsonb;
  v_saved_discount_canonical JSONB := '[]'::jsonb;
  v_attached public.boutique_orders;
  v_pos_order_id UUID;
  v_pos_order_num TEXT;
  v_item RECORD;
  v_req JSONB;
  v_sku TEXT;
  v_qty INTEGER;
  v_product public.boutique_products;
  v_inv public.boutique_branch_inventory;
  v_line_total NUMERIC(10,2);
  v_pos_subtotal NUMERIC(10,2) := 0;
  v_seq INTEGER;
  v_quote JSONB;
  v_line JSONB;
  v_result JSONB;
  v_items_snapshot JSONB;
  v_discount_items JSONB;
  v_receipt JSONB;
  v_saved_audit public.order_discount_audits;
  v_tx_id UUID;
BEGIN
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('idem_cf4_' || p_idempotency_key));

  SELECT * INTO v_order FROM public.booking_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_FOUND'; END IF;

  v_staff := boutique_private.require_staff(v_order.branch_id, false);
  IF v_staff.system_role NOT IN ('owner', 'manager', 'assistant_manager', 'store_manager', 'crm') THEN
    RAISE EXCEPTION 'PAYMENT_ROLE_UNAUTHORIZED';
  END IF;

  -- Canonicalize p_retail_items upfront so both live writes and replay checks reject malformed payloads consistently
  IF p_retail_items IS NOT NULL AND jsonb_typeof(p_retail_items) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_RETAIL_ITEMS';
  END IF;
  IF p_retail_items IS NOT NULL AND jsonb_array_length(p_retail_items) > 0 THEN
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_retail_items) x
      WHERE btrim(COALESCE(x->>'sku', '')) = ''
         OR COALESCE((x->>'quantity')::integer, 0) <= 0
    ) THEN
      RAISE EXCEPTION 'INVALID_ITEM_QUANTITY';
    END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('sku', t.sku, 'quantity', t.qty) ORDER BY t.sku), '[]'::jsonb)
    INTO v_req_retail_canonical
    FROM (
      SELECT btrim(x->>'sku') AS sku, SUM((x->>'quantity')::integer)::integer AS qty
      FROM jsonb_array_elements(p_retail_items) x
      GROUP BY btrim(x->>'sku')
    ) t;
  END IF;

  IF p_discount_selections IS NOT NULL AND jsonb_typeof(p_discount_selections) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_DISCOUNT_SELECTIONS';
  END IF;
  IF p_discount_selections IS NOT NULL AND jsonb_array_length(p_discount_selections) > 0 THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'bookingId', x->>'bookingId',
      'category', x->>'category',
      'attested', COALESCE((x->'attested')::boolean, false)
    ) ORDER BY x->>'bookingId', x->>'category'), '[]'::jsonb)
    INTO v_req_discount_canonical
    FROM jsonb_array_elements(p_discount_selections) x;
  END IF;

  SELECT * INTO v_existing_tx FROM public.financial_transactions WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    -- Validate order, payments, business_date, external_reference parity via canonical RPC
    v_result := public.post_order_payment_atomic(
      p_order_id, p_idempotency_key, p_payments, NULL, p_business_date, p_external_reference, p_notes
    );

    -- Enforce notes parity
    IF NULLIF(btrim(COALESCE(v_existing_tx.notes, '')), '')
       IS DISTINCT FROM NULLIF(btrim(COALESCE(p_notes, '')), '') THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Notes mismatch for key %', p_idempotency_key;
    END IF;

    -- Enforce combined POS retail items parity
    SELECT * INTO v_existing_retail_order
    FROM public.boutique_orders
    WHERE idempotency_key = p_idempotency_key || ':combined_retail';

    IF FOUND THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object('sku', t.sku, 'quantity', t.qty) ORDER BY t.sku), '[]'::jsonb)
      INTO v_existing_retail_canonical
      FROM (
        SELECT COALESCE(sku, sku_snapshot) AS sku, SUM(quantity)::integer AS qty
        FROM public.boutique_order_items
        WHERE boutique_order_id = v_existing_retail_order.id
        GROUP BY COALESCE(sku, sku_snapshot)
      ) t;
    END IF;

    IF v_existing_retail_canonical IS DISTINCT FROM v_req_retail_canonical THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Retail items mismatch for key %', p_idempotency_key;
    END IF;

    -- Enforce attached online pickup boutique order parity
    SELECT bo.id INTO v_existing_attached_id
    FROM public.boutique_orders bo
    WHERE bo.financial_transaction_id = v_existing_tx.id
      AND bo.source <> 'combined_checkout'
    ORDER BY bo.id
    LIMIT 1;

    IF v_existing_attached_id IS DISTINCT FROM p_attached_boutique_order_id THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Attached boutique order mismatch for key %', p_idempotency_key;
    END IF;

    -- Enforce attested discount selections + quote version parity
    SELECT * INTO v_saved_audit FROM public.order_discount_audits WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'bookingId', x->>'bookingId',
        'category', x->>'category',
        'attested', COALESCE((x->'attested')::boolean, false)
      ) ORDER BY x->>'bookingId', x->>'category'), '[]'::jsonb)
      INTO v_saved_discount_canonical
      FROM jsonb_array_elements(COALESCE(v_saved_audit.selections, '[]'::jsonb)) x;

      IF v_req_discount_canonical IS DISTINCT FROM v_saved_discount_canonical
         OR (p_discount_quote_version IS NOT NULL AND p_discount_quote_version IS DISTINCT FROM v_saved_audit.quote_version) THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Discount parameters mismatch for key %', p_idempotency_key;
      END IF;
    ELSE
      IF jsonb_array_length(v_req_discount_canonical) > 0 OR p_discount_quote_version IS NOT NULL THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Unexpected discount payload for key %', p_idempotency_key;
      END IF;
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'description', description, 'amount', amount, 'charge_type', charge_type
    ) ORDER BY sequence NULLS LAST, id), '[]'::jsonb)
    INTO v_items_snapshot FROM public.order_payable_items WHERE order_id = p_order_id;

    IF v_saved_audit.id IS NOT NULL AND v_saved_audit.committed_receipt IS NOT NULL THEN
      RETURN v_saved_audit.committed_receipt || jsonb_build_object('payable_items', v_items_snapshot, 'is_idempotent_replay', true);
    END IF;
    RETURN v_result || jsonb_build_object('payable_items', v_items_snapshot);
  END IF;

  PERFORM boutique_private.release_expired_orders(v_order.branch_id);

  PERFORM 1 FROM public.bookings WHERE order_id = p_order_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.order_payable_items WHERE order_id = p_order_id ORDER BY id FOR UPDATE;

  IF NOT EXISTS (SELECT 1 FROM public.bookings WHERE order_id = p_order_id AND status NOT IN ('cancelled', 'no_show', 'expired')) THEN
    RAISE EXCEPTION 'ORDER_NOT_PAYABLE';
  END IF;

  -- Evaluate discounts BEFORE materializing unmaterialized order_payable_items so quote_order_discounts
  -- sees the exact same item list and computes the exact same version hash as the pre-payment quote.
  IF p_discount_selections IS NOT NULL AND jsonb_typeof(p_discount_selections) = 'array' AND jsonb_array_length(p_discount_selections) > 0 THEN
    v_quote := public.quote_order_discounts(p_order_id, p_discount_selections);
    IF p_discount_quote_version IS NOT NULL AND (v_quote->>'version') IS DISTINCT FROM p_discount_quote_version THEN
      RAISE EXCEPTION 'STALE_DISCOUNT_QUOTE';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.order_payable_items WHERE order_id = p_order_id) THEN
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
      )
      SELECT p_order_id, (x->>'bookingId')::uuid, x->>'itemType', x->>'description',
             (x->>'amount')::numeric, 'PHP', ordinality::integer,
             CASE WHEN x->>'bookingId' IS NULL THEN 'booking_order' ELSE 'booking' END,
             (x->>'bookingId')::uuid, v_staff.id
      FROM jsonb_array_elements(v_quote->'items') WITH ORDINALITY AS q(x, ordinality);
    END IF;
    FOR v_line IN SELECT * FROM jsonb_array_elements(v_quote->'discounts')
    LOOP
      SELECT COALESCE(MAX(sequence), 0) + 1 INTO v_seq FROM public.order_payable_items WHERE order_id = p_order_id;
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
      ) VALUES (
        p_order_id, (v_line->>'bookingId')::uuid, 'discount',
        (CASE v_line->>'category' WHEN 'senior' THEN 'Senior Citizen 20%' WHEN 'pwd' THEN 'PWD 20%' ELSE 'VIP 10%' END)
        || ' — ' || (v_line->>'recipientName'),
        -(v_line->>'amount')::numeric, 'PHP', v_seq,
        'attested_service_discount', (v_line->>'bookingId')::uuid, v_staff.id
      );
    END LOOP;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.order_payable_items WHERE order_id = p_order_id) THEN
    IF EXISTS (
      SELECT 1 FROM public.bookings WHERE order_id = p_order_id
        AND status NOT IN ('cancelled', 'no_show', 'expired')
        AND COALESCE((metadata->>'price_paid') ~ '^[0-9]+([.][0-9]{1,2})?$', false) = false
    ) THEN RAISE EXCEPTION 'BOOKING_PRICE_SNAPSHOT_REQUIRED'; END IF;

    INSERT INTO public.order_payable_items (
      order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
    )
    SELECT p_order_id, b.id, 'service', COALESCE(s.name, 'Spa Service'),
           (b.metadata->>'price_paid')::numeric, 'PHP',
           ROW_NUMBER() OVER (ORDER BY b.id)::integer, 'booking', b.id, v_staff.id
    FROM public.bookings b LEFT JOIN public.services s ON s.id = b.service_id
    WHERE b.order_id = p_order_id AND b.status NOT IN ('cancelled', 'no_show', 'expired') AND (b.metadata->>'price_paid')::numeric > 0;

    IF COALESCE((v_order.metadata->>'home_service_fee')::numeric, 0) > 0 THEN
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
      ) VALUES (
        p_order_id, NULL, 'home_service_fee', 'Home Service travel',
        (v_order.metadata->>'home_service_fee')::numeric, 'PHP',
        (SELECT COALESCE(MAX(sequence), 0) + 1 FROM public.order_payable_items WHERE order_id = p_order_id),
        'booking_order', p_order_id, v_staff.id
      );
    END IF;
  END IF;

  SELECT * INTO v_customer FROM public.customers WHERE id = v_order.organizer_customer_id;

  IF p_attached_boutique_order_id IS NOT NULL THEN
    SELECT * INTO v_attached FROM public.boutique_orders WHERE id = p_attached_boutique_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'BOUTIQUE_ORDER_NOT_FOUND'; END IF;
    IF v_attached.branch_id IS DISTINCT FROM v_order.branch_id THEN RAISE EXCEPTION 'BRANCH_UNAUTHORIZED'; END IF;
    IF v_attached.payment_status = 'paid' THEN RAISE EXCEPTION 'BOUTIQUE_ORDER_ALREADY_PAID'; END IF;
    IF v_attached.status IN ('cancelled', 'expired', 'completed') THEN RAISE EXCEPTION 'BOUTIQUE_ORDER_NOT_PAYABLE'; END IF;
    IF v_attached.booking_order_id IS NOT NULL AND v_attached.booking_order_id IS DISTINCT FROM p_order_id THEN RAISE EXCEPTION 'BOUTIQUE_ORDER_ALREADY_ATTACHED'; END IF;

    FOR v_item IN
      SELECT COALESCE(sku, sku_snapshot) AS item_sku, COALESCE(product_name, product_name_snapshot) AS item_name,
             quantity, line_total, track_inventory
      FROM public.boutique_order_items WHERE boutique_order_id = v_attached.id ORDER BY COALESCE(sku, sku_snapshot), id
    LOOP
      IF v_item.track_inventory THEN
        SELECT * INTO v_inv FROM public.boutique_branch_inventory WHERE branch_id = v_order.branch_id AND sku = v_item.item_sku FOR UPDATE;
        IF NOT FOUND OR v_inv.on_hand < v_item.quantity OR v_inv.reserved < v_item.quantity THEN RAISE EXCEPTION 'STOCK_MISMATCH'; END IF;
        UPDATE public.boutique_branch_inventory SET on_hand = on_hand - v_item.quantity, reserved = reserved - v_item.quantity, updated_at = now()
        WHERE id = v_inv.id RETURNING * INTO v_inv;
        INSERT INTO public.boutique_stock_movements (
          branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
          balance_on_hand, balance_reserved, boutique_order_id, booking_order_id, reason, created_by
        ) VALUES (
          v_order.branch_id, v_inv.product_id, v_item.item_sku, 'sale_deduction', -v_item.quantity, -v_item.quantity,
          v_inv.on_hand, v_inv.reserved, v_attached.id, p_order_id, 'Attached online boutique pickup settled in spa checkout', v_staff.id
        );
      END IF;
      SELECT COALESCE(MAX(sequence), 0) + 1 INTO v_seq FROM public.order_payable_items WHERE order_id = p_order_id;
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
      ) VALUES (
        p_order_id, NULL, 'retail_product', v_item.item_name || ' × ' || v_item.quantity || ' (' || v_attached.order_number || ')',
        v_item.line_total, 'PHP', v_seq, 'retail_sale', v_attached.id, v_staff.id
      );
    END LOOP;

    UPDATE public.boutique_orders
    SET booking_order_id = p_order_id, status = 'completed', payment_status = 'paid',
        amount_paid = GREATEST(total_amount, subtotal_amount, subtotal),
        paid_at = now(), completed_at = now(), fulfilled_by = v_staff.id, fulfilled_at = now(), updated_at = now()
    WHERE id = v_attached.id;
  END IF;

  IF p_retail_items IS NOT NULL AND jsonb_typeof(p_retail_items) = 'array' AND jsonb_array_length(p_retail_items) > 0 THEN
    v_pos_order_num := boutique_private.generate_order_number();
    INSERT INTO public.boutique_orders (
      order_number, branch_id, source, customer_id, customer_name, customer_phone, status, payment_status,
      subtotal, subtotal_amount, discount_amount, voucher_discount_amount, total_amount, amount_paid,
      booking_order_id, idempotency_key, created_by, paid_at, completed_at, fulfilled_by, fulfilled_at
    ) VALUES (
      v_pos_order_num, v_order.branch_id, 'combined_checkout', v_order.organizer_customer_id,
      COALESCE(v_customer.full_name, 'Guest'), v_customer.phone, 'completed', 'paid',
      0, 0, 0, 0, 0, 0, p_order_id, p_idempotency_key || ':combined_retail', v_staff.id, now(), now(), v_staff.id, now()
    ) RETURNING id INTO v_pos_order_id;

    FOR v_req IN SELECT value FROM jsonb_array_elements(p_retail_items) AS value ORDER BY COALESCE(value->>'sku', '') LOOP
      v_sku := btrim(COALESCE(v_req->>'sku', ''));
      v_qty := COALESCE((v_req->>'quantity')::integer, 0);
      IF v_sku = '' OR v_qty <= 0 THEN RAISE EXCEPTION 'INVALID_ITEM_QUANTITY'; END IF;
      SELECT * INTO v_product FROM public.boutique_products WHERE sku = v_sku;
      IF NOT FOUND OR v_product.is_active IS DISTINCT FROM true THEN RAISE EXCEPTION 'PRODUCT_UNAVAILABLE'; END IF;
      IF v_product.sku_type = 'voucher' OR v_product.track_inventory IS DISTINCT FROM true THEN RAISE EXCEPTION 'USE_GIFT_VOUCHER_ISSUANCE'; END IF;

      SELECT * INTO v_inv FROM public.boutique_branch_inventory WHERE branch_id = v_order.branch_id AND product_id = v_product.id FOR UPDATE;
      IF NOT FOUND OR v_inv.is_available IS DISTINCT FROM true THEN RAISE EXCEPTION 'BRANCH_PRODUCT_UNAVAILABLE'; END IF;
      IF (v_inv.on_hand - v_inv.reserved) < v_qty THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK'; END IF;

      UPDATE public.boutique_branch_inventory SET on_hand = on_hand - v_qty, updated_at = now() WHERE id = v_inv.id RETURNING * INTO v_inv;
      v_line_total := v_product.retail_price * v_qty;
      v_pos_subtotal := v_pos_subtotal + v_line_total;

      INSERT INTO public.boutique_order_items (
        boutique_order_id, product_id, sku_snapshot, product_name_snapshot,
        sku, product_name, sku_type, quantity, unit_price, line_total, track_inventory
      ) VALUES (
        v_pos_order_id, v_product.id, v_sku, v_product.name,
        v_sku, v_product.name, v_product.sku_type, v_qty, v_product.retail_price, v_line_total, true
      );

      INSERT INTO public.boutique_stock_movements (
        branch_id, product_id, sku, movement_type, delta_on_hand, delta_reserved,
        balance_on_hand, balance_reserved, boutique_order_id, booking_order_id, reason, created_by
      ) VALUES (
        v_order.branch_id, v_product.id, v_sku, 'sale_deduction', -v_qty, 0,
        v_inv.on_hand, v_inv.reserved, v_pos_order_id, p_order_id, 'Boutique add-on during spa checkout', v_staff.id
      );

      SELECT COALESCE(MAX(sequence), 0) + 1 INTO v_seq FROM public.order_payable_items WHERE order_id = p_order_id;
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
      ) VALUES (
        p_order_id, NULL, 'retail_product', v_product.name || ' × ' || v_qty, v_line_total, 'PHP', v_seq, 'retail_sale', v_pos_order_id, v_staff.id
      );
    END LOOP;

    UPDATE public.boutique_orders
    SET subtotal = v_pos_subtotal, subtotal_amount = v_pos_subtotal, total_amount = v_pos_subtotal, amount_paid = v_pos_subtotal, updated_at = now()
    WHERE id = v_pos_order_id;
  END IF;

  v_result := public.post_order_payment_atomic(
    p_order_id, p_idempotency_key, p_payments, NULL, p_business_date, p_external_reference, p_notes
  );
  v_tx_id := (v_result->>'transaction_id')::uuid;

  IF p_attached_boutique_order_id IS NOT NULL THEN
    UPDATE public.boutique_orders SET financial_transaction_id = v_tx_id WHERE id = p_attached_boutique_order_id;
    UPDATE public.boutique_stock_movements SET financial_transaction_id = v_tx_id
    WHERE boutique_order_id = p_attached_boutique_order_id AND financial_transaction_id IS NULL;
  END IF;
  IF v_pos_order_id IS NOT NULL THEN
    UPDATE public.boutique_orders SET financial_transaction_id = v_tx_id WHERE id = v_pos_order_id;
    UPDATE public.boutique_stock_movements SET financial_transaction_id = v_tx_id
    WHERE boutique_order_id = v_pos_order_id AND financial_transaction_id IS NULL;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', id, 'description', description, 'amount', amount, 'charge_type', charge_type
  ) ORDER BY sequence NULLS LAST, id), '[]'::jsonb),
  COALESCE(jsonb_agg(jsonb_build_object(
    'description', description, 'amount', amount
  ) ORDER BY sequence NULLS LAST, id), '[]'::jsonb)
  INTO v_items_snapshot, v_discount_items FROM public.order_payable_items WHERE order_id = p_order_id;

  IF v_quote IS NOT NULL THEN
    v_receipt := v_result || jsonb_build_object(
      'discount_receipt',
      jsonb_build_object(
        'items', v_discount_items,
        'discounts', v_quote->'discounts',
        'subtotal', v_quote->'subtotal',
        'discountAmount', v_quote->'discountAmount',
        'alreadyPaid', v_quote->'alreadyPaid'
      )
    );
    INSERT INTO public.order_discount_audits (
      order_id, branch_id, actor_staff_id, idempotency_key, quote_version,
      selections, calculation, payment_transaction_id, committed_receipt
    ) VALUES (
      p_order_id, v_order.branch_id, v_staff.id, p_idempotency_key,
      COALESCE(p_discount_quote_version, v_quote->>'version'),
      v_quote->'selections', v_quote, v_tx_id, v_receipt
    );
    RETURN v_receipt || jsonb_build_object('payable_items', v_items_snapshot);
  END IF;

  RETURN v_result || jsonb_build_object('payable_items', v_items_snapshot);
END;
$$;
REVOKE ALL ON FUNCTION public.post_order_payment_with_boutique_atomic(uuid, text, jsonb, jsonb, uuid, jsonb, text, date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_order_payment_with_boutique_atomic(uuid, text, jsonb, jsonb, uuid, jsonb, text, date, text, text) TO authenticated, service_role;

-- ─── 3. AUTHORITATIVE ROOM-TURNOVER GUARD IN START_BOOKING_SERVICE_SESSION ────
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

REVOKE ALL ON FUNCTION public.start_booking_service_session(uuid, text, uuid, uuid)
  FROM public, anon;
GRANT EXECUTE ON FUNCTION public.start_booking_service_session(uuid, text, uuid, uuid)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
