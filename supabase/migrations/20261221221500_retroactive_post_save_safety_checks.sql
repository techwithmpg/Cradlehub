-- Move overlap & bed-capacity checks for Already-Started (retroactive) CRM entries from blocking pre-save
-- to post-save auditing: create_inhouse_order_with_payment_atomic sets transaction-local
-- app.crm_retroactive_override='true' only when p_options->>'retroactive_execution'='true' on today's Manila date,
-- allowing active physical sessions to be saved even when therapist/room overlap or bed buffer conflicts exist.

CREATE OR REPLACE FUNCTION public.guard_booking_assignment_overlap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_conflict_id uuid;
  v_retroactive_override boolean := current_setting('app.crm_retroactive_override', true) = 'true';

  v_resource_capacity integer;
  v_resource_branch_id uuid;
  v_resource_active boolean;
  v_resource_occupancy integer;
begin

  -- The booking end time must be later than the start time.
  if new.end_time <= new.start_time then
    raise exception using
      errcode = '22007',
      message = 'BOOKING_END_TIME_MUST_BE_AFTER_START_TIME';
  end if;

  -- Cancelled, rejected, expired and other non-blocking bookings
  -- do not need therapist or room conflict protection.
  if not public.crm_booking_row_blocks_availability(
    new.status,
    new.hold_expires_at
  ) then
    return new;
  end if;

  -- The selected service must be active for this branch and
  -- allowed for the chosen booking type.
  if not exists (
    select 1
    from public.branch_services as branch_service
    where branch_service.branch_id = new.branch_id
      and branch_service.service_id = new.service_id
      and branch_service.is_active = true
      and case
        when new.delivery_type = 'home_service'
          then branch_service.available_home_service
        else branch_service.available_in_spa
      end = true
  ) then
    raise exception using
      errcode = 'P0001',
      message = 'BOOKING_SERVICE_NOT_AVAILABLE_AT_BRANCH';
  end if;

  -- ----------------------------------------------------------
  -- Therapist overlap protection
  -- ----------------------------------------------------------

  if new.staff_id is not null and not v_retroactive_override then

    perform pg_advisory_xact_lock(
      hashtext(
        'booking-staff:'
        || new.staff_id::text
        || ':'
        || new.booking_date::text
      )::bigint
    );

    select existing_booking.id
    into v_conflict_id
    from public.bookings as existing_booking
    where existing_booking.id is distinct from new.id
      and existing_booking.staff_id = new.staff_id
      and existing_booking.booking_date = new.booking_date
      and public.crm_booking_row_blocks_availability(
        existing_booking.status,
        existing_booking.hold_expires_at
      )
      and new.start_time < existing_booking.end_time
      and new.end_time > existing_booking.start_time
    limit 1;

    if v_conflict_id is not null then
      raise exception using
        errcode = '23P01',
        message = 'BOOKING_STAFF_TIME_CONFLICT',
        detail = v_conflict_id::text;
    end if;

  end if;

  -- ----------------------------------------------------------
  -- Room and resource capacity protection
  -- ----------------------------------------------------------

  if new.resource_id is not null then

    select
      resource.capacity,
      resource.branch_id,
      resource.is_active
    into
      v_resource_capacity,
      v_resource_branch_id,
      v_resource_active
    from public.branch_resources as resource
    where resource.id = new.resource_id;

    -- Room must exist, be active and belong to the booking branch.
    if v_resource_capacity is null
      or v_resource_capacity < 1
      or v_resource_branch_id is distinct from new.branch_id
      or v_resource_active is distinct from true
    then
      raise exception using
        errcode = '23503',
        message = 'BOOKING_RESOURCE_INVALID_FOR_BRANCH';
    end if;

    if not v_retroactive_override then
      perform pg_advisory_xact_lock(
        hashtext(
          'booking-resource:'
          || new.resource_id::text
          || ':'
          || new.booking_date::text
        )::bigint
      );

      select count(*)::integer
      into v_resource_occupancy
      from public.bookings as existing_booking
      where existing_booking.id is distinct from new.id
        and existing_booking.resource_id = new.resource_id
        and existing_booking.booking_date = new.booking_date
        and public.crm_booking_row_blocks_availability(
          existing_booking.status,
          existing_booking.hold_expires_at
        )
        and new.start_time < existing_booking.end_time
        and new.end_time > existing_booking.start_time;

      if v_resource_occupancy >= v_resource_capacity then
        raise exception using
          errcode = '23P01',
          message = 'BOOKING_RESOURCE_TIME_CONFLICT';
      end if;
    end if;

  end if;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION cradle_bed_private.guard_booking_bed_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  r public.branch_resources%ROWTYPE;
  chosen uuid;
  blocker text;
  assignment_changed boolean := true;
  v_retroactive_override boolean := current_setting('app.crm_retroactive_override', true) = 'true';
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.resource_id IS DISTINCT FROM OLD.resource_id
       AND NEW.resource_bed_id IS NOT DISTINCT FROM OLD.resource_bed_id THEN
      NEW.resource_bed_id := NULL;
    END IF;
    assignment_changed := NEW.resource_id IS DISTINCT FROM OLD.resource_id
      OR NEW.resource_bed_id IS DISTINCT FROM OLD.resource_bed_id
      OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
      OR NEW.booking_date IS DISTINCT FROM OLD.booking_date
      OR NEW.start_time IS DISTINCT FROM OLD.start_time
      OR NEW.end_time IS DISTINCT FROM OLD.end_time
      OR NEW.delivery_type IS DISTINCT FROM OLD.delivery_type
      OR NEW.order_id IS DISTINCT FROM OLD.order_id
      OR NEW.attendee_id IS DISTINCT FROM OLD.attendee_id;
    IF NOT assignment_changed
      AND public.crm_booking_row_blocks_availability(OLD.status,OLD.hold_expires_at)
      AND (NEW.resource_bed_id IS NOT NULL OR
        OLD.session_started_at IS NOT NULL OR
        (NEW.booking_date+NEW.start_time) <= (now() AT TIME ZONE 'Asia/Manila'))
    THEN RETURN NEW; END IF;
  END IF;
  IF NEW.resource_id IS NULL OR NEW.delivery_type='home_service' THEN
    NEW.resource_bed_id := NULL;
    RETURN NEW;
  END IF;
  IF NOT public.crm_booking_row_blocks_availability(NEW.status,NEW.hold_expires_at) THEN
    IF TG_OP='INSERT' THEN NEW.resource_bed_id:=NULL;
    ELSIF NEW.resource_bed_id IS DISTINCT FROM OLD.resource_bed_id THEN NEW.resource_bed_id:=NULL;
    END IF;
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('booking-resource:'||NEW.resource_id::text||':'||NEW.booking_date::text)::bigint);
  SELECT * INTO r FROM public.branch_resources WHERE id=NEW.resource_id FOR SHARE;
  IF NOT FOUND THEN
    IF TG_OP='UPDATE' AND NEW.resource_bed_id IS NULL AND OLD.resource_bed_id IS NOT NULL THEN RETURN NEW; END IF;
    RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='BOOKING_RESOURCE_INVALID_FOR_BRANCH';
  END IF;
  IF r.type NOT IN ('room','bed','chair') THEN
    IF NEW.resource_bed_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='BOOKING_BED_INVALID_FOR_RESOURCE';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT r.is_active OR r.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='BOOKING_RESOURCE_INVALID_FOR_BRANCH';
  END IF;
  IF NEW.resource_bed_id IS NOT NULL THEN
    IF NOT EXISTS(SELECT 1 FROM public.branch_resource_beds bed
      WHERE bed.id=NEW.resource_bed_id AND bed.resource_id=r.id AND bed.bed_number<=r.capacity) THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='BOOKING_BED_INVALID_FOR_RESOURCE';
    END IF;
    blocker:=cradle_bed_private.bed_block_reason(NEW,r.id,NEW.resource_bed_id);
    IF blocker IS NOT NULL THEN
      IF v_retroactive_override THEN
        NEW.resource_bed_id := NULL;
        RETURN NEW;
      END IF;
      RAISE EXCEPTION USING ERRCODE='23P01',MESSAGE=CASE WHEN blocker='legacy_assignment_unknown'
        THEN 'BOOKING_BED_LEGACY_ASSIGNMENT_REQUIRED' ELSE 'BOOKING_BED_TIME_CONFLICT' END;
    END IF;
    RETURN NEW;
  END IF;
  SELECT bed.id INTO chosen FROM public.branch_resource_beds bed
  WHERE bed.resource_id=r.id AND bed.bed_number<=r.capacity
    AND cradle_bed_private.bed_block_reason(NEW,r.id,bed.id) IS NULL
  ORDER BY EXISTS(SELECT 1 FROM public.bookings b WHERE b.id IS DISTINCT FROM NEW.id
    AND b.resource_bed_id=bed.id AND NEW.attendee_id IS NOT NULL AND b.attendee_id=NEW.attendee_id
    AND NEW.order_id IS NOT NULL AND b.order_id=NEW.order_id AND b.booking_date=NEW.booking_date
    AND b.end_time=NEW.start_time AND public.crm_booking_row_blocks_availability(b.status,b.hold_expires_at)) DESC,
    bed.bed_number LIMIT 1;
  IF chosen IS NULL THEN
    IF v_retroactive_override THEN
      NEW.resource_bed_id := NULL;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION USING ERRCODE='23P01',MESSAGE='BOOKING_BED_NO_VERIFIED_SPACE';
  END IF;
  NEW.resource_bed_id:=chosen;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.create_inhouse_order_with_payment_atomic(
  p_actor_auth_user_id UUID, p_idempotency_key TEXT, p_order JSONB,
  p_attendees JSONB, p_service_lines JSONB, p_options JSONB
)
RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $create$
DECLARE
  v_staff RECORD;
  v_branch UUID;
  v_order JSONB;
  v_result JSONB;
  v_order_id UUID;
  v_booking_id UUID;
  v_line JSONB;
  v_index INT := 0;
  v_price NUMERIC(12,2);
  v_fee NUMERIC(12,2);
  v_total NUMERIC(12,2) := 0;
  v_paid BOOLEAN;
  v_parts JSONB;
  v_normalized JSONB := '[]'::jsonb;
  v_part JSONB;
  v_method TEXT;
  v_account_type TEXT;
  v_account_id UUID;
  v_count INT;
  v_amount NUMERIC(12,2);
  v_tender_total NUMERIC(12,2) := 0;
  v_account RECORD;
  v_payment JSONB;
  v_existing UUID;
  v_order_currency TEXT;
  v_ordered_ids JSONB;
  v_cash_session_id UUID;
  v_retroactive BOOLEAN;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_booking_date DATE;
  v_line_start_text TEXT;
  v_line_end_text TEXT;
  v_line_duration INT;
  v_line_resource_id UUID;
  v_line_started_at TIMESTAMPTZ;
  v_line_due_at TIMESTAMPTZ;
  v_line_is_completed BOOLEAN;
  v_room_name TEXT;
  v_service_name TEXT;
BEGIN
  IF p_actor_auth_user_id IS NULL OR p_idempotency_key IS NULL
     OR length(trim(p_idempotency_key)) < 1 OR length(p_idempotency_key) > 240
     OR jsonb_typeof(p_options) <> 'object'
     OR jsonb_typeof(p_service_lines) <> 'array'
     OR jsonb_array_length(p_service_lines) < 1 THEN
    RAISE EXCEPTION 'INVALID_CREATION_PAYLOAD: Actor, key, options and lines required';
  END IF;
  v_branch := (p_order->>'branch_id')::uuid;
  SELECT s.id, s.branch_id, s.system_role, s.is_active INTO v_staff
  FROM public.staff s WHERE s.auth_user_id = p_actor_auth_user_id;
  IF NOT FOUND OR NOT v_staff.is_active OR v_staff.system_role NOT IN (
    'owner', 'manager', 'assistant_manager', 'store_manager', 'crm'
  ) THEN RAISE EXCEPTION 'CREATION_ROLE_UNAUTHORIZED: Active staff actor required'; END IF;
  IF v_staff.system_role <> 'owner' AND v_staff.branch_id IS DISTINCT FROM v_branch THEN
    RAISE EXCEPTION 'BRANCH_UNAUTHORIZED: Actor cannot create for this branch';
  END IF;
  IF p_options->>'type' NOT IN ('walkin', 'home_service')
     OR (p_options->>'type' = 'home_service') IS DISTINCT FROM
        (p_order->>'delivery_type' = 'home_service') THEN
    RAISE EXCEPTION 'DELIVERY_TYPE_MISMATCH: In-house type and delivery must agree';
  END IF;
  v_retroactive := COALESCE((p_options->>'retroactive_execution')::boolean, false);
  v_booking_date := (p_order->>'booking_date')::date;
  IF v_retroactive AND v_booking_date IS DISTINCT FROM (v_now AT TIME ZONE 'Asia/Manila')::date THEN
    RAISE EXCEPTION 'INVALID_RETROACTIVE_DATE: Retroactive entries must use the current business date';
  END IF;
  v_paid := COALESCE((p_options->>'payment_received')::boolean, false);
  v_fee := COALESCE((p_order->'metadata'->>'home_service_fee')::numeric, 0);
  IF v_fee < 0 OR round(v_fee, 2) <> v_fee OR
     (v_fee > 0 AND p_order->>'delivery_type' <> 'home_service') THEN
    RAISE EXCEPTION 'INVALID_HOME_SERVICE_FEE';
  END IF;
  IF v_paid THEN
    IF NULLIF(p_options->'payments', 'null'::jsonb) IS NULL THEN
      v_parts := jsonb_build_array(jsonb_build_object(
        'payment_method', p_options->>'payment_method',
        'financial_account_id', p_options->>'financial_account_id'
      ));
    ELSE
      v_parts := p_options->'payments';
    END IF;
    IF jsonb_typeof(v_parts) <> 'array' OR jsonb_array_length(v_parts) < 1 THEN
      RAISE EXCEPTION 'INVALID_TENDER';
    END IF;
    FOR v_part IN SELECT value FROM jsonb_array_elements(v_parts) LOOP
      v_method := v_part->>'payment_method';
      IF v_method IS NULL OR v_method NOT IN (
        'cash', 'gcash', 'maya', 'card', 'bank_transfer') THEN
        RAISE EXCEPTION 'INVALID_PAYMENT_RAIL';
      END IF;
      v_account_type := CASE v_method
        WHEN 'cash' THEN 'cash_drawer' WHEN 'card' THEN 'card_terminal'
        ELSE v_method END;
      v_account_id := NULLIF(v_part->>'financial_account_id', '')::uuid;
      IF v_account_id IS NULL THEN
        SELECT count(*), min(fa.id) INTO v_count, v_account_id
        FROM public.financial_accounts fa
        WHERE fa.is_active AND fa.currency = 'PHP'
          AND (fa.branch_id = v_branch OR fa.branch_id IS NULL)
          AND fa.account_type = v_account_type;
        IF v_count = 0 THEN RAISE EXCEPTION 'ACCOUNT_NOT_CONFIGURED'; END IF;
        IF v_count > 1 THEN RAISE EXCEPTION 'ACCOUNT_SELECTION_REQUIRED'; END IF;
      ELSE
        SELECT fa.id, fa.branch_id, fa.account_type, fa.currency, fa.is_active
          INTO v_account FROM public.financial_accounts fa WHERE fa.id = v_account_id;
        IF NOT FOUND OR NOT v_account.is_active OR v_account.currency <> 'PHP'
           OR v_account.account_type <> v_account_type
           OR (v_account.branch_id IS NOT NULL AND v_account.branch_id <> v_branch) THEN
          RAISE EXCEPTION 'ACCOUNT_BRANCH_OR_RAIL_MISMATCH';
        END IF;
      END IF;
      IF v_method = 'cash' THEN
        v_cash_session_id := NULL;
        SELECT cs.id INTO v_cash_session_id
        FROM public.cash_sessions cs
        WHERE cs.cash_drawer_account_id = v_account_id
          AND cs.branch_id = v_branch
          AND cs.status = 'open'
        FOR SHARE;
        IF v_cash_session_id IS NULL THEN
          RAISE EXCEPTION 'CASH_DRAWER_SESSION_REQUIRED: Open the selected cash drawer before recording a cash payment.';
        END IF;
      END IF;
    END LOOP;
  END IF;

  IF v_retroactive THEN
    PERFORM pg_catalog.set_config('app.crm_retroactive_override', 'true', true);
  END IF;

  v_order := jsonb_set(p_order, '{metadata}',
    COALESCE(p_order->'metadata', '{}'::jsonb) || jsonb_build_object(
      'cf8_inhouse', true,
      'cf8_creation_options_hash',
      pg_catalog.encode(extensions.digest(p_options::text::bytea, 'sha256'), 'hex')
    ));
  v_result := public.create_booking_order_atomic(
    p_idempotency_key, v_order, p_attendees, p_service_lines);
  v_order_id := (v_result->>'order_id')::uuid;
  SELECT bo.currency INTO v_order_currency
  FROM public.booking_orders bo WHERE bo.id = v_order_id;
  IF v_paid AND v_order_currency IS DISTINCT FROM 'PHP' THEN
    RAISE EXCEPTION 'UNSUPPORTED_ORDER_CURRENCY: Cash Flow currently supports PHP orders only';
  END IF;
  IF v_result->>'idempotency_status' = 'replayed' THEN
    PERFORM pg_catalog.set_config('app.crm_retroactive_override', '', true);
    IF v_paid THEN
      SELECT tx.id INTO v_existing FROM public.financial_transactions tx
      WHERE tx.idempotency_key = 'cf8create:' || p_idempotency_key
        AND tx.source_type = 'booking_order' AND tx.source_id = v_order_id::text;
      IF v_existing IS NULL THEN RAISE EXCEPTION 'PAID_CREATION_RECEIPT_MISSING'; END IF;
    END IF;
    RETURN v_result || jsonb_build_object('transaction_id', v_existing);
  END IF;

  FOR v_line IN SELECT value FROM jsonb_array_elements(p_service_lines) LOOP
    v_index := v_index + 1;
    SELECT b.id INTO STRICT v_booking_id
    FROM public.bookings b
    JOIN public.booking_attendees ba ON ba.id = b.attendee_id
    WHERE b.order_id = v_order_id
      AND ba.sequence = COALESCE((v_line->>'attendee_sequence')::int, 1)
      AND b.line_sequence = COALESCE((v_line->>'line_sequence')::int, 1);
    v_price := (v_line->'metadata'->>'price_paid')::numeric;
    IF v_price IS NULL OR v_price < 0 OR round(v_price, 2) <> v_price THEN
      RAISE EXCEPTION 'INVALID_SERVICE_PRICE';
    END IF;
    v_total := v_total + v_price;
    v_line_duration := GREATEST(1, COALESCE(NULLIF(v_line->'metadata'->>'duration_minutes', '')::int, 60));
    v_line_resource_id := COALESCE(NULLIF(v_line->>'resource_id', '')::uuid, NULLIF(p_options->>'resource_id', '')::uuid);
    v_line_start_text := NULLIF(btrim(v_line->>'start_time'), '');
    v_line_end_text := NULLIF(btrim(v_line->>'end_time'), '');
    v_line_started_at := NULL;
    v_line_due_at := NULL;
    v_line_is_completed := false;

    IF v_retroactive AND v_line_start_text IS NOT NULL THEN
      v_line_started_at := ((v_booking_date::text || ' ' || v_line_start_text)::timestamp AT TIME ZONE 'Asia/Manila');
      IF v_line_started_at <= v_now THEN
        v_line_due_at := v_line_started_at + make_interval(mins => v_line_duration);
        v_line_is_completed := (v_line_due_at + interval '15 minutes') <= v_now;
      ELSE
        v_line_started_at := NULL;
      END IF;
    END IF;

    IF v_line_started_at IS NOT NULL THEN
      UPDATE public.bookings b SET
        type = p_options->>'type',
        payment_status = 'pending',
        resource_id = v_line_resource_id,
        status = CASE WHEN v_line_is_completed THEN 'completed' ELSE 'in_progress' END,
        booking_progress_status = CASE WHEN v_line_is_completed THEN 'completed' ELSE 'session_started' END,
        home_service_tracking_status = CASE
          WHEN p_order->>'delivery_type' = 'home_service'
          THEN CASE WHEN v_line_is_completed THEN 'completed' ELSE 'session_started' END
          ELSE b.home_service_tracking_status
        END,
        checked_in_at = v_line_started_at,
        session_started_at = v_line_started_at,
        session_started_by = v_staff.id,
        session_start_source = 'crm',
        session_due_at = v_line_due_at,
        session_extension_minutes_total = 0,
        session_completed_at = CASE WHEN v_line_is_completed THEN v_line_due_at ELSE NULL END,
        completed_at = CASE WHEN v_line_is_completed THEN v_line_due_at ELSE NULL END,
        session_completed_by = CASE WHEN v_line_is_completed THEN v_staff.id ELSE NULL END,
        session_completion_source = CASE WHEN v_line_is_completed THEN 'manager_manual' ELSE NULL END,
        session_duration_minutes_snapshot = v_line_duration
      WHERE b.id = v_booking_id AND b.order_id = v_order_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_LINE_MISSING'; END IF;

      INSERT INTO public.booking_events (booking_id, from_status, to_status, changed_by, notes)
      VALUES (
        v_booking_id,
        'confirmed',
        CASE WHEN v_line_is_completed THEN 'completed' ELSE 'in_progress' END,
        v_staff.id,
        CASE
          WHEN v_line_is_completed THEN 'Retroactive CRM entry (session already completed)'
          ELSE 'Retroactive CRM entry (session already started)'
        END
      );

      IF v_line_is_completed
         AND COALESCE(p_order->>'delivery_type', 'in_spa') <> 'home_service'
         AND v_line_resource_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1
           FROM public.bookings nb
           WHERE nb.resource_id = v_line_resource_id
             AND nb.booking_date = v_booking_date
             AND nb.id <> v_booking_id
             AND nb.status <> 'cancelled'
             AND v_line_end_text IS NOT NULL
             AND nb.start_time >= v_line_end_text::time
         )
      THEN
        SELECT
          COALESCE(NULLIF(btrim(r.name), ''), 'Room'),
          COALESCE(NULLIF(btrim(v_line->'metadata'->>'service_name'), ''), 'Service')
        INTO v_room_name, v_service_name
        FROM public.branch_resources r
        WHERE r.id = v_line_resource_id;

        INSERT INTO public.workflow_tasks (
          branch_id, workspace_scope, assigned_to_role, task_type, title, body,
          entity_type, entity_id, action_href, priority, status, dedupe_key, metadata
        ) VALUES (
          v_branch, 'utility', 'utility', 'room_turnover',
          'Turnover: ' || COALESCE(v_room_name, 'Room'),
          COALESCE(v_service_name, 'Service') || ' completed. Room requires turnover cleaning.',
          'branch_resource', v_line_resource_id, NULL, 'normal', 'open',
          'room_turnover:' || v_branch::text || ':' || v_line_resource_id::text,
          jsonb_build_object(
            'booking_id', v_booking_id,
            'resource_id', v_line_resource_id,
            'room_name', COALESCE(v_room_name, 'Room'),
            'service_name', COALESCE(v_service_name, 'Service'),
            'completed_at', v_line_due_at,
            'triggered_by_staff_id', v_staff.id
          )
        )
        ON CONFLICT DO NOTHING;
      END IF;
    ELSE
      UPDATE public.bookings b SET
        type = p_options->>'type',
        payment_status = 'pending',
        resource_id = v_line_resource_id,
        booking_progress_status = CASE
          WHEN COALESCE((p_options->>'mark_arrived')::boolean, false)
            AND p_order->>'delivery_type' <> 'home_service'
          THEN 'checked_in' ELSE 'not_started' END,
        checked_in_at = CASE
          WHEN COALESCE((p_options->>'mark_arrived')::boolean, false)
            AND p_order->>'delivery_type' <> 'home_service'
          THEN v_now ELSE NULL END,
        session_duration_minutes_snapshot =
          NULLIF(v_line->'metadata'->>'duration_minutes', '')::int
      WHERE b.id = v_booking_id AND b.order_id = v_order_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_LINE_MISSING'; END IF;
    END IF;

    IF v_price > 0 THEN
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount,
        currency, sequence, source_type, source_id, created_by
      ) VALUES (
        v_order_id, v_booking_id, 'service',
        COALESCE(v_line->'metadata'->>'service_name', 'Service'),
        v_price, 'PHP', v_index, 'booking', v_booking_id, v_staff.id
      );
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('app.crm_retroactive_override', '', true);

  IF jsonb_array_length(v_result->'service_line_ids') <> v_index THEN
    RAISE EXCEPTION 'BOOKING_LINE_COUNT_MISMATCH';
  END IF;
  SELECT jsonb_agg(b.id ORDER BY ba.sequence, b.line_sequence) INTO v_ordered_ids
  FROM public.bookings b
  JOIN public.booking_attendees ba ON ba.id = b.attendee_id
  WHERE b.order_id = v_order_id;
  v_result := v_result || jsonb_build_object('service_line_ids', v_ordered_ids);
  IF v_fee > 0 THEN
    INSERT INTO public.order_payable_items (
      order_id, booking_id, charge_type, description, amount,
      currency, sequence, source_type, created_by
    ) VALUES (
      v_order_id, NULL, 'home_service_fee', 'Home Service travel',
      v_fee, 'PHP', v_index + 1, 'booking_order', v_staff.id
    );
  END IF;
  v_total := v_total + v_fee;
  IF (v_order->'metadata'->>'total_amount')::numeric IS DISTINCT FROM v_total THEN
    RAISE EXCEPTION 'ORDER_PAYABLE_SNAPSHOT_MISMATCH';
  END IF;
  IF NOT v_paid THEN
    IF NULLIF(p_options->'payments', 'null'::jsonb) IS NOT NULL THEN
      RAISE EXCEPTION 'PAYMENT_INTENT_MISMATCH: Unpaid creation has tenders';
    END IF;
    RETURN v_result || jsonb_build_object(
      'total_payable', v_total, 'transaction_id', NULL);
  END IF;
  IF v_total <= 0 THEN
    RAISE EXCEPTION 'ZERO_PAYABLE_ORDER: No positive amount can be collected';
  END IF;

  IF NULLIF(p_options->'payments', 'null'::jsonb) IS NULL THEN
    IF p_options->>'payment_method' NOT IN (
      'cash', 'gcash', 'maya', 'card', 'bank_transfer') THEN
      RAISE EXCEPTION 'INVALID_PAYMENT_RAIL';
    END IF;
    v_parts := jsonb_build_array(jsonb_build_object(
      'amount', v_total, 'payment_method', p_options->>'payment_method',
      'financial_account_id', p_options->>'financial_account_id',
      'external_reference', p_options->>'payment_reference'
    ));
  ELSE
    v_parts := p_options->'payments';
    IF jsonb_typeof(v_parts) <> 'array' OR jsonb_array_length(v_parts) < 1
       OR (jsonb_array_length(v_parts) > 1
           AND p_options->>'payment_method' <> 'other') THEN
      RAISE EXCEPTION 'INVALID_SPLIT_TENDER';
    END IF;
  END IF;
  FOR v_part IN SELECT value FROM jsonb_array_elements(v_parts) LOOP
    v_amount := (v_part->>'amount')::numeric;
    v_method := v_part->>'payment_method';
    IF v_amount IS NULL OR v_amount <= 0 OR round(v_amount, 2) <> v_amount
       OR v_method NOT IN ('cash', 'gcash', 'maya', 'card', 'bank_transfer') THEN
      RAISE EXCEPTION 'INVALID_TENDER';
    END IF;
    v_account_type := CASE v_method
      WHEN 'cash' THEN 'cash_drawer' WHEN 'card' THEN 'card_terminal'
      ELSE v_method END;
    v_account_id := NULLIF(v_part->>'financial_account_id', '')::uuid;
    IF v_account_id IS NULL THEN
      SELECT count(*), min(fa.id) INTO v_count, v_account_id
      FROM public.financial_accounts fa
      WHERE fa.is_active AND fa.currency = 'PHP'
        AND (fa.branch_id = v_branch OR fa.branch_id IS NULL)
        AND fa.account_type = v_account_type;
      IF v_count = 0 THEN RAISE EXCEPTION 'ACCOUNT_NOT_CONFIGURED'; END IF;
      IF v_count > 1 THEN RAISE EXCEPTION 'ACCOUNT_SELECTION_REQUIRED'; END IF;
    END IF;
    SELECT fa.id, fa.branch_id, fa.account_type, fa.currency, fa.is_active
      INTO v_account FROM public.financial_accounts fa WHERE fa.id = v_account_id;
    IF NOT FOUND OR NOT v_account.is_active OR v_account.currency <> 'PHP'
       OR v_account.account_type <> v_account_type
       OR (v_account.branch_id IS NOT NULL AND v_account.branch_id <> v_branch) THEN
      RAISE EXCEPTION 'ACCOUNT_BRANCH_OR_RAIL_MISMATCH';
    END IF;
    v_tender_total := v_tender_total + v_amount;
    v_normalized := v_normalized || jsonb_build_object(
      'amount', v_amount, 'payment_method', v_method,
      'financial_account_id', v_account_id,
      'external_reference', v_part->>'external_reference'
    );
  END LOOP;
  IF v_tender_total <> v_total THEN RAISE EXCEPTION 'PAYMENT_DELTA_MISMATCH'; END IF;

  PERFORM pg_catalog.set_config('request.jwt.claim.sub', p_actor_auth_user_id::text, true);
  v_payment := public.post_order_payment_atomic(
    v_order_id, 'cf8create:' || p_idempotency_key, v_normalized, NULL,
    CURRENT_DATE, p_options->>'payment_reference', p_options->>'payment_note'
  );
  RETURN v_result || jsonb_build_object(
    'total_payable', v_total,
    'transaction_id', v_payment->>'transaction_id',
    'payment_state', v_payment->>'payment_state'
  );
END;
$create$;

REVOKE ALL ON FUNCTION public.create_inhouse_order_with_payment_atomic(UUID, TEXT, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_inhouse_order_with_payment_atomic(UUID, TEXT, JSONB, JSONB, JSONB, JSONB) TO service_role;
