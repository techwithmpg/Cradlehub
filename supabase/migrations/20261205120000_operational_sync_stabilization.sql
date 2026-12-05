-- Operational Synchronization, Integration & Readiness Stabilization (Wave B + Wave C)
-- Strictly idempotent, backward-compatible forward migration packaging verified sync fixes.

BEGIN;

-- ─── 1. ATOMIC SESSION EXTENSION + DOMINO SWAP RPC ─────────────────────────────
CREATE OR REPLACE FUNCTION public.commit_ops_session_extension_atomic(
  p_booking_id uuid,
  p_branch_id uuid,
  p_operator_staff_id uuid,
  p_extra_minutes integer,
  p_additional_price numeric,
  p_expected_end_time time,
  p_new_end_time time,
  p_new_due_at timestamptz DEFAULT NULL,
  p_new_duration_minutes integer DEFAULT NULL,
  p_new_total_price numeric DEFAULT NULL,
  p_swap_booking_id uuid DEFAULT NULL,
  p_swap_staff_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_booking public.bookings;
  v_swap public.bookings;
  v_order public.booking_orders;
  v_meta jsonb;
  v_ext_list jsonb;
  v_order_meta jsonb;
  v_next_seq integer;
  v_pay_status text;
  v_actor_id uuid := NULLIF(p_operator_staff_id, '00000000-0000-0000-0000-000000000000'::uuid);
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_booking_id IS NULL OR p_branch_id IS NULL OR p_extra_minutes IS NULL OR p_extra_minutes <= 0 THEN
    RAISE EXCEPTION 'EXTENSION_INVALID_INPUT';
  END IF;

  SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id AND branch_id = p_branch_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND'; END IF;

  -- Lock parent order first (matches payment writer lock order)
  IF v_booking.order_id IS NOT NULL THEN
    SELECT * INTO v_order FROM public.booking_orders WHERE id = v_booking.order_id FOR UPDATE;
  END IF;

  -- Lock involved booking rows in ascending UUID order to avoid deadlocks
  IF p_swap_booking_id IS NOT NULL AND p_swap_booking_id < p_booking_id THEN
    SELECT * INTO v_swap FROM public.bookings WHERE id = p_swap_booking_id AND branch_id = p_branch_id FOR UPDATE;
    SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id AND branch_id = p_branch_id FOR UPDATE;
  ELSIF p_swap_booking_id IS NOT NULL THEN
    SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id AND branch_id = p_branch_id FOR UPDATE;
    SELECT * INTO v_swap FROM public.bookings WHERE id = p_swap_booking_id AND branch_id = p_branch_id FOR UPDATE;
  ELSE
    SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id AND branch_id = p_branch_id FOR UPDATE;
  END IF;

  IF p_swap_booking_id IS NOT NULL AND v_swap.id IS NULL THEN
    RAISE EXCEPTION 'SWAP_BOOKING_NOT_FOUND';
  END IF;

  IF v_booking.end_time IS DISTINCT FROM p_expected_end_time THEN
    RAISE EXCEPTION 'CONCURRENT_MODIFICATION: Booking schedule changed concurrently.';
  END IF;

  IF p_swap_booking_id IS NOT NULL THEN
    IF p_swap_staff_id IS NULL THEN RAISE EXCEPTION 'SWAP_STAFF_REQUIRED'; END IF;
    UPDATE public.bookings
    SET staff_id = p_swap_staff_id,
        therapist_selection_source = 'front_desk_selected',
        metadata = COALESCE(v_swap.metadata, '{}'::jsonb) || jsonb_build_object(
          'domino_reassigned_at', v_now,
          'domino_reassigned_by', p_operator_staff_id,
          'domino_reassigned_reason', format('Auto-reassigned to accommodate +%sm session extension on prior booking', p_extra_minutes)
        ),
        updated_at = v_now
    WHERE id = v_swap.id;
  END IF;

  v_meta := COALESCE(v_booking.metadata, '{}'::jsonb);
  v_ext_list := CASE WHEN jsonb_typeof(v_meta->'session_extensions') = 'array' THEN v_meta->'session_extensions' ELSE '[]'::jsonb END;
  v_ext_list := v_ext_list || jsonb_build_object(
    'added_minutes', p_extra_minutes,
    'additional_price', p_additional_price,
    'previous_end_time', p_expected_end_time,
    'new_end_time', p_new_end_time,
    'extended_at', v_now,
    'extended_by', p_operator_staff_id,
    'swapped_booking_id', p_swap_booking_id
  );
  v_pay_status := CASE
    WHEN v_booking.payment_status = 'paid' AND COALESCE(p_additional_price, 0) > 0 THEN 'pending'
    ELSE v_booking.payment_status
  END;

  UPDATE public.bookings
  SET end_time = p_new_end_time,
      session_due_at = COALESCE(p_new_due_at, session_due_at),
      payment_status = v_pay_status,
      metadata = v_meta || jsonb_strip_nulls(jsonb_build_object(
        'duration_minutes', p_new_duration_minutes,
        'price_paid', p_new_total_price
      )) || jsonb_build_object('session_extensions', v_ext_list),
      updated_at = v_now
  WHERE id = v_booking.id;

  IF v_booking.order_id IS NOT NULL AND COALESCE(p_additional_price, 0) > 0 AND v_order.id IS NOT NULL THEN
    PERFORM 1 FROM public.order_payable_items WHERE order_id = v_order.id ORDER BY id FOR UPDATE;
    v_order_meta := COALESCE(v_order.metadata, '{}'::jsonb);
    UPDATE public.booking_orders
    SET metadata = v_order_meta || jsonb_build_object(
          'total_amount', ROUND(COALESCE((v_order_meta->>'total_amount')::numeric, 0) + p_additional_price, 2),
          'subtotal_amount', ROUND(COALESCE((v_order_meta->>'subtotal_amount')::numeric, COALESCE((v_order_meta->>'total_amount')::numeric, 0)) + p_additional_price, 2),
          'payment_received', false
        ),
        updated_at = v_now
    WHERE id = v_order.id;

    IF EXISTS (SELECT 1 FROM public.order_payable_items WHERE order_id = v_order.id) THEN
      SELECT COALESCE(MAX(sequence), 0) + 1 INTO v_next_seq
      FROM public.order_payable_items WHERE order_id = v_order.id;
      INSERT INTO public.order_payable_items (
        order_id, booking_id, charge_type, description, amount, currency, sequence, source_type, source_id, created_by
      ) VALUES (
        v_order.id, v_booking.id, 'surcharge',
        format('Session extension (+%s min)', p_extra_minutes),
        ROUND(p_additional_price, 2), 'PHP', v_next_seq,
        'service_continuation', v_booking.id, v_actor_id
      );
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true, 'booking_id', v_booking.id, 'order_id', v_booking.order_id);
END;
$$;
REVOKE ALL ON FUNCTION public.commit_ops_session_extension_atomic(uuid, uuid, uuid, integer, numeric, time, time, timestamptz, integer, numeric, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_ops_session_extension_atomic(uuid, uuid, uuid, integer, numeric, time, time, timestamptz, integer, numeric, uuid, uuid) TO service_role;

-- Update quote_order_discounts so materialized service_continuation surcharges receive the same
-- discount treatment as unmaterialized extended bookings.
CREATE OR REPLACE FUNCTION public.quote_order_discounts(p_order_id uuid, p_selections jsonb DEFAULT '[]')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_actor uuid; v_order public.booking_orders; v_selection jsonb; v_booking record;
  v_items jsonb; v_recipients jsonb; v_lines jsonb := '[]'; v_selections jsonb;
  v_total numeric; v_paid numeric; v_discount numeric := 0; v_amount numeric; v_rate numeric;
  v_category text; v_version text; v_facts jsonb;
BEGIN
  v_actor := discount_private.authorized_actor(p_order_id);
  SELECT * INTO v_order FROM public.booking_orders WHERE id = p_order_id;
  IF v_order.currency IS DISTINCT FROM 'PHP' THEN RAISE EXCEPTION 'UNSUPPORTED_ORDER_CURRENCY'; END IF;
  IF p_selections IS NULL OR jsonb_typeof(p_selections) <> 'array' OR jsonb_array_length(p_selections) > 100 THEN
    RAISE EXCEPTION 'INVALID_DISCOUNT_SELECTIONS';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_selections) x
    WHERE x->>'category' NOT IN ('senior','pwd','vip') OR x->>'category' IS NULL
       OR x->>'bookingId' IS NULL OR x->'attested' IS DISTINCT FROM 'true'::jsonb) THEN
    RAISE EXCEPTION 'ELIGIBILITY_ATTESTATION_REQUIRED';
  END IF;
  IF (SELECT count(DISTINCT x->>'bookingId') FROM jsonb_array_elements(p_selections) x)
      <> jsonb_array_length(p_selections) THEN RAISE EXCEPTION 'DISCOUNT_STACKING_NOT_ALLOWED'; END IF;
  SELECT coalesce(jsonb_agg(x ORDER BY x->>'bookingId'),'[]') INTO v_selections
    FROM jsonb_array_elements(p_selections) x;

  SELECT coalesce(sum(amount),0), coalesce(jsonb_agg(jsonb_build_object(
    'id',id,'bookingId',booking_id,'description',description,'amount',amount,'itemType',charge_type,'sourceType',source_type)
    ORDER BY sequence NULLS LAST,id),'[]')
    INTO v_total,v_items FROM public.order_payable_items WHERE order_id=p_order_id;
  IF v_items='[]' THEN
    IF EXISTS(SELECT 1 FROM public.bookings WHERE order_id=p_order_id AND status NOT IN ('cancelled','no_show','expired')
      AND coalesce((metadata->>'price_paid') ~ '^[0-9]+([.][0-9]{1,2})?$',false)=false) THEN
      RAISE EXCEPTION 'BOOKING_PRICE_SNAPSHOT_REQUIRED';
    END IF;
    IF v_order.metadata ? 'home_service_fee' AND coalesce((v_order.metadata->>'home_service_fee') ~ '^[0-9]+([.][0-9]{1,2})?$',false)=false THEN
      RAISE EXCEPTION 'ORDER_FEE_SNAPSHOT_INVALID';
    END IF;
    SELECT coalesce(sum((b.metadata->>'price_paid')::numeric),0),coalesce(jsonb_agg(jsonb_build_object(
      'id',b.id,'bookingId',b.id,'description','Booking '||left(b.id::text,8),
      'amount',(b.metadata->>'price_paid')::numeric,'itemType','service') ORDER BY b.id),'[]')
      INTO v_total,v_items FROM public.bookings b WHERE b.order_id=p_order_id
      AND b.status NOT IN ('cancelled','no_show','expired') AND (b.metadata->>'price_paid')::numeric>0;
    IF coalesce((v_order.metadata->>'home_service_fee')::numeric,0)>0 THEN
      v_total:=v_total+(v_order.metadata->>'home_service_fee')::numeric;
      v_items:=v_items||jsonb_build_object('id',p_order_id,'bookingId',null,'description','Home Service travel',
        'amount',(v_order.metadata->>'home_service_fee')::numeric,'itemType','home_service_fee');
    END IF;
    IF (v_order.metadata->>'total_amount') ~ '^[0-9]+([.][0-9]{1,2})?$' AND
       v_total<>(v_order.metadata->>'total_amount')::numeric THEN RAISE EXCEPTION 'ORDER_PAYABLE_SNAPSHOT_MISMATCH'; END IF;
    IF v_items='[]' THEN RAISE EXCEPTION 'NO_ELIGIBLE_SERVICE_CHARGES'; END IF;
  END IF;
  SELECT coalesce(sum(amount),0) INTO v_paid FROM public.financial_order_allocations WHERE order_id=p_order_id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'bookingId',b.id,'customerId',CASE WHEN b.attendee_id IS NULL THEN b.customer_id ELSE a.customer_id END,
    'recipientName',coalesce(nullif(btrim(a.display_name),''),CASE WHEN b.attendee_id IS NULL THEN c.full_name ELSE rc.full_name END,'Service recipient'),
    'serviceName',s.name,'status',b.status,'serviceId',b.service_id,
    'deliveryType',b.delivery_type,'attendeeId',b.attendee_id,
    'loyaltyTier',CASE WHEN b.attendee_id IS NULL THEN c.loyalty_tier ELSE rc.loyalty_tier END,
    'coverage','all_service_charges_at_checkout')
    ORDER BY b.id),'[]') INTO v_recipients
    FROM public.bookings b LEFT JOIN public.booking_attendees a ON a.id=b.attendee_id AND a.booking_order_id=b.order_id
    LEFT JOIN public.customers rc ON rc.id=a.customer_id
    LEFT JOIN public.customers c ON c.id=b.customer_id LEFT JOIN public.services s ON s.id=b.service_id
    WHERE b.order_id=p_order_id;

  FOR v_selection IN SELECT * FROM jsonb_array_elements(v_selections) LOOP
    v_category := v_selection->>'category';
    SELECT b.*, CASE WHEN b.attendee_id IS NULL THEN b.customer_id ELSE a.customer_id END AS recipient_customer_id,
      coalesce(nullif(btrim(a.display_name),''),CASE WHEN b.attendee_id IS NULL THEN c.full_name ELSE rc.full_name END,'Service recipient') AS recipient_name
      INTO v_booking FROM public.bookings b
      LEFT JOIN public.booking_attendees a ON a.id=b.attendee_id AND a.booking_order_id=b.order_id
      LEFT JOIN public.customers c ON c.id=b.customer_id
      LEFT JOIN public.customers rc ON rc.id=a.customer_id
      WHERE b.id=(v_selection->>'bookingId')::uuid AND b.order_id=p_order_id;
    IF NOT FOUND OR v_booking.status IN ('cancelled','no_show','expired') THEN RAISE EXCEPTION 'DISCOUNT_RECIPIENT_NOT_ELIGIBLE'; END IF;
    IF v_booking.attendee_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.booking_attendees
       WHERE id=v_booking.attendee_id AND booking_order_id=p_order_id) THEN
      RAISE EXCEPTION 'DISCOUNT_RECIPIENT_NOT_ELIGIBLE: Invalid group recipient relationship';
    END IF;
    IF v_category='vip' AND v_booking.delivery_type IS DISTINCT FROM 'in_spa' THEN
      RAISE EXCEPTION 'VIP_SERVICE_NOT_ELIGIBLE: VIP applies to in-spa services only';
    END IF;
    IF v_category='vip' AND NOT EXISTS(SELECT 1 FROM public.customers
       WHERE id=v_booking.recipient_customer_id AND loyalty_tier='vip') THEN
      RAISE EXCEPTION 'VIP_MEMBERSHIP_REQUIRED: This service recipient has no VIP status on file';
    END IF;
    IF EXISTS (SELECT 1 FROM public.order_payable_items WHERE order_id=p_order_id AND amount<0) THEN
      RAISE EXCEPTION 'EXISTING_ADJUSTMENT_REQUIRES_REVIEW: Additional discounts cannot stack with existing adjustments';
    END IF;
    v_rate := CASE WHEN v_category='vip' THEN 0.10 ELSE 0.20 END;
    v_amount := 0;
    SELECT coalesce(sum(round((x->>'amount')::numeric*v_rate,2)),0) INTO v_amount
      FROM jsonb_array_elements(v_items) x
      WHERE x->>'bookingId'=v_booking.id::text
        AND (x->>'itemType'='service' OR (x->>'itemType'='surcharge' AND x->>'sourceType'='service_continuation'))
        AND (x->>'amount')::numeric>0;
    IF v_amount<=0 THEN RAISE EXCEPTION 'NO_ELIGIBLE_SERVICE_CHARGES'; END IF;
    v_discount := v_discount+v_amount;
    v_lines := v_lines || jsonb_build_object('bookingId',v_booking.id,'customerId',v_booking.recipient_customer_id,
      'attendeeId',v_booking.attendee_id,'recipientName',v_booking.recipient_name,'category',v_category,
      'rate',v_rate,'amount',v_amount,'attested',true);
  END LOOP;
  IF v_total-v_discount<v_paid OR v_total-v_discount<0 THEN
    RAISE EXCEPTION 'DISCOUNT_EXCEEDS_OUTSTANDING: Existing payments require reconciliation';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'amount',amount,'item',payable_item_id) ORDER BY id),'[]')
    INTO v_facts FROM public.financial_order_allocations WHERE order_id=p_order_id;
  v_version := md5(jsonb_build_object('order',p_order_id,'items',v_items,'allocations',v_facts,
    'recipients',v_recipients,'selections',v_selections,'currency',v_order.currency)::text);
  RETURN jsonb_build_object('version',v_version,'orderId',p_order_id,'subtotal',v_total,
    'discountAmount',v_discount,'totalPayable',v_total-v_discount,'alreadyPaid',v_paid,
    'remainingBalance',v_total-v_discount-v_paid,'selections',v_selections,
    'discounts',v_lines,'recipients',v_recipients,'items',v_items);
END $$;
REVOKE ALL ON FUNCTION public.quote_order_discounts(uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.quote_order_discounts(uuid,jsonb) TO authenticated;

-- ─── 2. RESTORE ROOM TURNOVER & NOTIFICATIONS IN AUTO-COMPLETION ───────────────
CREATE OR REPLACE FUNCTION public.complete_due_service_sessions(
  p_limit integer DEFAULT 100
)
RETURNS TABLE (
  booking_id uuid,
  branch_id uuid,
  completed_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $func$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_row record;
  v_recipient text;
  v_service text;
  v_room text;
  v_event_id text;
  v_metadata jsonb;
  v_body text;
BEGIN
  FOR v_row IN
    SELECT b.id, b.branch_id, b.status, b.type, b.delivery_type, b.resource_id,
           b.staff_id, b.service_id
    FROM public.bookings b
    WHERE b.status = 'in_progress'
      AND b.session_completed_at IS NULL
      AND (
        (b.session_due_at IS NOT NULL AND b.session_due_at + interval '15 minutes' <= v_now)
        OR (b.session_due_at IS NULL AND b.booking_date < (v_now AT TIME ZONE 'Asia/Manila')::date)
      )
    ORDER BY COALESCE(b.session_due_at, b.updated_at) ASC
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 500))
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.bookings AS b
    SET
      status = 'completed',
      booking_progress_status = 'completed',
      home_service_tracking_status = CASE
        WHEN b.delivery_type = 'home_service' OR b.type = 'home_service' THEN 'completed'
        ELSE b.home_service_tracking_status
      END,
      session_completed_at = v_now,
      completed_at = COALESCE(b.completed_at, v_now),
      session_auto_completed_at = v_now,
      session_completion_source = 'auto_due',
      updated_at = v_now
    WHERE b.id = v_row.id;

    INSERT INTO public.booking_events (booking_id, from_status, to_status, notes)
    VALUES (
      v_row.id,
      v_row.status,
      'completed',
      'Auto-completed due service session (15m grace elapsed)'
    );

    SELECT COALESCE(NULLIF(btrim(a.display_name), ''), NULLIF(btrim(c.full_name), ''), 'Guest'),
           COALESCE(NULLIF(btrim(s.name), ''), 'Service'),
           COALESCE(NULLIF(btrim(r.name), ''), 'Room')
    INTO v_recipient, v_service, v_room
    FROM public.bookings b
    LEFT JOIN public.booking_attendees a ON a.id = b.attendee_id
    LEFT JOIN public.customers c ON c.id = b.customer_id
    LEFT JOIN public.services s ON s.id = b.service_id
    LEFT JOIN public.branch_resources r ON r.id = b.resource_id
    WHERE b.id = v_row.id;

    -- Restore automatic Utility room turnover creation and alert for in-spa bookings
    IF COALESCE(v_row.delivery_type, 'in_spa') <> 'home_service'
       AND COALESCE(v_row.type, 'appointment') <> 'home_service'
       AND v_row.resource_id IS NOT NULL THEN
      INSERT INTO public.workflow_tasks (
        branch_id, workspace_scope, assigned_to_role, task_type, title, body,
        entity_type, entity_id, action_href, priority, status, dedupe_key, metadata
      ) VALUES (
        v_row.branch_id, 'utility', 'utility', 'room_turnover',
        'Turnover: ' || v_room,
        v_service || ' completed. Room requires turnover cleaning.',
        'branch_resource', v_row.resource_id, NULL, 'normal', 'open',
        'room_turnover:' || v_row.branch_id::text || ':' || v_row.resource_id::text,
        jsonb_build_object(
          'booking_id', v_row.id,
          'resource_id', v_row.resource_id,
          'room_name', v_room,
          'service_id', v_row.service_id,
          'service_name', v_service,
          'completed_at', v_now,
          'triggered_by_staff_id', NULL
        )
      )
      ON CONFLICT DO NOTHING;

      INSERT INTO public.workspace_notifications (
        branch_id, target_workspace, target_role, type, title, body,
        entity_type, entity_id, action_href, priority, status, requires_action, dedupe_key, metadata
      ) VALUES (
        v_row.branch_id, 'utility', 'utility', 'room_turnover_needed',
        'Room turnover needed: ' || v_room,
        v_service || ' completed. Clean and mark ' || v_room || ' ready.',
        'branch_resource', v_row.resource_id, '/staff/utility/work', 'normal', 'unread', true,
        'room_turnover:' || v_row.branch_id::text || ':' || v_row.resource_id::text,
        jsonb_build_object(
          'booking_id', v_row.id,
          'resource_id', v_row.resource_id,
          'room_name', v_room,
          'service_name', v_service
        )
      )
      ON CONFLICT DO NOTHING;
    END IF;

    v_event_id := 'service_completed:' || v_row.id::text || ':' ||
      to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    v_metadata := jsonb_build_object(
      'service_transition', 'completed',
      'service_transition_event_id', v_event_id,
      'service_transition_at', v_now,
      'service_completion_source', 'auto_due'
    );
    v_body := v_recipient || ' - ' || v_service || ' - ' ||
      to_char(v_now AT TIME ZONE 'Asia/Manila', 'HH12:MI AM');

    INSERT INTO public.workspace_notifications (
      branch_id, target_workspace, type, title, body, entity_type, entity_id,
      action_href, priority, status, requires_action, dedupe_key, metadata
    ) VALUES
      (v_row.branch_id, 'crm', 'booking_status_changed',
       'Service Completed Automatically', v_body, 'booking', v_row.id,
       '/crm/bookings', 'normal', 'unread', false,
       v_event_id || ':crm:' || v_row.branch_id::text, v_metadata),
      (v_row.branch_id, 'manager', 'booking_status_changed',
       'Service Completed Automatically', v_body, 'booking', v_row.id,
       '/manager/bookings', 'normal', 'unread', false,
       v_event_id || ':manager:' || v_row.branch_id::text, v_metadata)
    ON CONFLICT DO NOTHING;

    IF v_row.staff_id IS NOT NULL THEN
      INSERT INTO public.workspace_notifications (
        branch_id, target_workspace, recipient_staff_id, type, title, body,
        entity_type, entity_id, action_href, priority, status, requires_action,
        dedupe_key, metadata
      ) VALUES (
        v_row.branch_id, 'staff', v_row.staff_id,
        'booking_status_changed', 'Service Completed Automatically', v_body,
        'booking', v_row.id, '/staff/work', 'normal', 'unread', false,
        v_event_id || ':staff:' || v_row.staff_id::text, v_metadata
      )
      ON CONFLICT DO NOTHING;
    END IF;

    booking_id := v_row.id;
    branch_id := v_row.branch_id;
    completed_at := v_now;
    RETURN NEXT;
  END LOOP;
END;
$func$;
REVOKE ALL ON FUNCTION public.complete_due_service_sessions(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_due_service_sessions(integer) TO service_role;

-- ─── 3. PENDING BOOKING CRM PUSH REMINDER LEDGER (CRON RPC SUPPORT) ──────────
CREATE TABLE IF NOT EXISTS public.crm_pending_booking_push_state (
  branch_id uuid PRIMARY KEY REFERENCES public.branches(id) ON DELETE CASCADE,
  next_due_at timestamptz NOT NULL DEFAULT '-infinity'::timestamptz,
  lease_token uuid,
  leased_until timestamptz,
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  last_pending_count integer NOT NULL DEFAULT 0 CHECK (last_pending_count >= 0),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0)
);

ALTER TABLE public.crm_pending_booking_push_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_pending_booking_push_state FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.crm_pending_booking_push_state TO service_role;

CREATE OR REPLACE FUNCTION public.claim_crm_pending_booking_push(
  p_branch_id uuid, p_token uuid, p_now timestamptz
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE claimed_token uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service role required' USING ERRCODE = '42501';
  END IF;
  IF p_branch_id IS NULL OR p_token IS NULL OR p_now IS NULL THEN RETURN false; END IF;
  INSERT INTO public.crm_pending_booking_push_state AS s (branch_id, lease_token, leased_until)
  VALUES (p_branch_id, p_token, p_now + interval '2 minutes')
  ON CONFLICT (branch_id) DO UPDATE SET
    lease_token = EXCLUDED.lease_token,
    leased_until = EXCLUDED.leased_until
  WHERE s.next_due_at <= p_now
    AND (s.leased_until IS NULL OR s.leased_until <= p_now)
  RETURNING lease_token INTO claimed_token;
  RETURN claimed_token = p_token;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_crm_pending_booking_push(
  p_branch_id uuid, p_token uuid, p_now timestamptz, p_next_due_at timestamptz, p_success boolean, p_pending_count integer
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service role required' USING ERRCODE = '42501';
  END IF;
  IF p_next_due_at IS NULL OR p_now IS NULL OR p_pending_count < 0 THEN RETURN false; END IF;
  UPDATE public.crm_pending_booking_push_state
  SET next_due_at = GREATEST(p_now, p_next_due_at),
      lease_token = NULL, leased_until = NULL, last_attempt_at = p_now,
      last_success_at = CASE WHEN p_success THEN p_now ELSE last_success_at END,
      last_pending_count = p_pending_count,
      failed_attempts = CASE WHEN p_success THEN 0 ELSE failed_attempts + 1 END
  WHERE branch_id = p_branch_id AND lease_token = p_token;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.reset_crm_pending_booking_push(
  p_branch_id uuid, p_now timestamptz
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service role required' USING ERRCODE = '42501';
  END IF;
  UPDATE public.crm_pending_booking_push_state
  SET next_due_at = '-infinity'::timestamptz, last_pending_count = 0
  WHERE branch_id = p_branch_id AND (leased_until IS NULL OR leased_until <= p_now);
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_crm_pending_booking_push(uuid,uuid,timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_crm_pending_booking_push(uuid,uuid,timestamptz,timestamptz,boolean,integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reset_crm_pending_booking_push(uuid,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_crm_pending_booking_push(uuid,uuid,timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_crm_pending_booking_push(uuid,uuid,timestamptz,timestamptz,boolean,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.reset_crm_pending_booking_push(uuid,timestamptz) TO service_role;

-- ─── 4. WEB PUSH WORKSPACE CHECK & ROLE RLS (MANAGER / SERVICE_STAFF / HEAD) ─
ALTER TABLE public.web_push_subscriptions DROP CONSTRAINT IF EXISTS web_push_subscriptions_workspace_check;
ALTER TABLE public.web_push_subscriptions
  ADD CONSTRAINT web_push_subscriptions_workspace_check
  CHECK (workspace IN ('owner', 'crm', 'manager', 'staff', 'driver', 'utility'));

DROP POLICY IF EXISTS "push_subscriptions_insert_own_scope" ON public.web_push_subscriptions;
CREATE POLICY "push_subscriptions_insert_own_scope"
  ON public.web_push_subscriptions FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) = auth_user_id
    AND staff_id IS NOT DISTINCT FROM (SELECT public.get_auth_staff_id())
    AND (
      (workspace = 'owner' AND (SELECT public.get_auth_role()) = 'owner' AND branch_id IS NULL)
      OR (workspace = 'crm' AND (SELECT public.get_auth_role()) IN ('crm', 'csr', 'csr_head', 'csr_staff', 'manager', 'assistant_manager', 'store_manager') AND branch_id = (SELECT public.get_auth_branch_id()))
      OR (workspace = 'manager' AND (SELECT public.get_auth_role()) IN ('manager', 'assistant_manager', 'store_manager') AND branch_id = (SELECT public.get_auth_branch_id()))
      OR (workspace = 'staff' AND (SELECT public.get_auth_role()) IN ('staff', 'service_staff', 'service_head') AND branch_id = (SELECT public.get_auth_branch_id()))
      OR (workspace = 'driver' AND (
        (SELECT public.get_auth_role()) = 'driver'
        OR EXISTS (SELECT 1 FROM public.staff st WHERE st.id = web_push_subscriptions.staff_id AND st.is_active AND st.archived_at IS NULL AND st.merged_into_staff_id IS NULL AND st.staff_type = 'driver')
      ) AND branch_id = (SELECT public.get_auth_branch_id()))
      OR (workspace = 'utility' AND (
        (SELECT public.get_auth_role()) = 'utility'
        OR EXISTS (SELECT 1 FROM public.staff st WHERE st.id = web_push_subscriptions.staff_id AND st.is_active AND st.archived_at IS NULL AND st.merged_into_staff_id IS NULL AND st.staff_type = 'utility')
      ) AND branch_id = (SELECT public.get_auth_branch_id()))
    )
  );

DROP POLICY IF EXISTS "push_subscriptions_update_own_scope" ON public.web_push_subscriptions;
CREATE POLICY "push_subscriptions_update_own_scope"
  ON public.web_push_subscriptions FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = auth_user_id)
  WITH CHECK (
    (SELECT auth.uid()) = auth_user_id
    AND staff_id IS NOT DISTINCT FROM (SELECT public.get_auth_staff_id())
    AND (
      (workspace = 'owner' AND (SELECT public.get_auth_role()) = 'owner' AND branch_id IS NULL)
      OR (workspace = 'crm' AND (SELECT public.get_auth_role()) IN ('crm', 'csr', 'csr_head', 'csr_staff', 'manager', 'assistant_manager', 'store_manager') AND branch_id = (SELECT public.get_auth_branch_id()))
      OR (workspace = 'manager' AND (SELECT public.get_auth_role()) IN ('manager', 'assistant_manager', 'store_manager') AND branch_id = (SELECT public.get_auth_branch_id()))
      OR (workspace = 'staff' AND (SELECT public.get_auth_role()) IN ('staff', 'service_staff', 'service_head') AND branch_id = (SELECT public.get_auth_branch_id()))
      OR (workspace = 'driver' AND (
        (SELECT public.get_auth_role()) = 'driver'
        OR EXISTS (SELECT 1 FROM public.staff st WHERE st.id = web_push_subscriptions.staff_id AND st.is_active AND st.archived_at IS NULL AND st.merged_into_staff_id IS NULL AND st.staff_type = 'driver')
      ) AND branch_id = (SELECT public.get_auth_branch_id()))
      OR (workspace = 'utility' AND (
        (SELECT public.get_auth_role()) = 'utility'
        OR EXISTS (SELECT 1 FROM public.staff st WHERE st.id = web_push_subscriptions.staff_id AND st.is_active AND st.archived_at IS NULL AND st.merged_into_staff_id IS NULL AND st.staff_type = 'utility')
      ) AND branch_id = (SELECT public.get_auth_branch_id()))
    )
  );

-- ─── 5. WORKFLOW TASKS REALTIME RLS & ACTION HREF CONSTRAINTS (/staff ROUTES) ─
ALTER TABLE public.workspace_notifications DROP CONSTRAINT IF EXISTS workspace_notifications_action_href_check;
ALTER TABLE public.workspace_notifications
  ADD CONSTRAINT workspace_notifications_action_href_check
  CHECK ((action_href IS NULL) OR (action_href ~ '^/(owner|manager|crm|staff|staff-portal|driver|utility)(/|$)'::text));

ALTER TABLE public.workflow_tasks DROP CONSTRAINT IF EXISTS workflow_tasks_action_href_check;
ALTER TABLE public.workflow_tasks
  ADD CONSTRAINT workflow_tasks_action_href_check
  CHECK ((action_href IS NULL) OR (action_href ~ '^/(owner|manager|crm|staff|staff-portal|driver|utility)(/|$)'::text));

DROP POLICY IF EXISTS "workflow_select_unified" ON public.workflow_tasks;
CREATE POLICY "workflow_select_unified" ON public.workflow_tasks
  AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    ((SELECT public.get_auth_role()) = 'owner'::text)
    OR (
      ((SELECT public.get_auth_role()) = ANY (ARRAY['crm'::text, 'csr'::text, 'csr_head'::text, 'csr_staff'::text]))
      AND ((workspace_scope = 'crm'::text) OR (workspace_scope = 'utility'::text AND task_type = 'room_turnover'::text))
      AND (branch_id = (SELECT public.get_auth_branch_id()))
    )
    OR (
      ((SELECT public.get_auth_role()) = ANY (ARRAY['manager'::text, 'assistant_manager'::text, 'store_manager'::text]))
      AND ((workspace_scope = 'manager'::text) OR (workspace_scope = 'utility'::text AND task_type = 'room_turnover'::text))
      AND (branch_id = (SELECT public.get_auth_branch_id()))
    )
    OR (
      ((SELECT public.get_auth_role()) = ANY (ARRAY['staff'::text, 'service_head'::text, 'service_staff'::text]))
      AND (workspace_scope = 'staff'::text)
      AND (assigned_to_staff_id = (SELECT public.get_auth_staff_id()))
    )
    OR (
      ((SELECT public.get_auth_role()) = 'driver'::text)
      AND (workspace_scope = 'driver'::text)
      AND (assigned_to_staff_id = (SELECT public.get_auth_staff_id()))
    )
    OR (
      ((SELECT public.get_auth_role()) = 'utility'::text)
      AND (workspace_scope = 'utility'::text)
      AND (branch_id = (SELECT public.get_auth_branch_id()))
      AND (
        task_type = 'room_turnover'::text
        OR assigned_to_staff_id = (SELECT public.get_auth_staff_id())
        OR assigned_to_staff_id IS NULL
      )
    )
  );

-- ─── 6. BORROWED-BRANCH PERSONAL ATTENDANCE REMINDERS RLS ─────────────────────
DROP POLICY IF EXISTS attendance_reminder_recipient_read ON public.workspace_notifications;
CREATE POLICY attendance_reminder_recipient_read
  ON public.workspace_notifications FOR SELECT TO authenticated
  USING (
    type = 'attendance_clock_out_reminder'
    AND dedupe_key LIKE 'staff-clock-out-reminder:%'
    AND recipient_staff_id = (SELECT public.get_auth_staff_id())
  );

DROP POLICY IF EXISTS attendance_reminder_recipient_update ON public.workspace_notifications;
CREATE POLICY attendance_reminder_recipient_update
  ON public.workspace_notifications FOR UPDATE TO authenticated
  USING (
    type = 'attendance_clock_out_reminder'
    AND dedupe_key LIKE 'staff-clock-out-reminder:%'
    AND recipient_staff_id = (SELECT public.get_auth_staff_id())
  )
  WITH CHECK (
    type = 'attendance_clock_out_reminder'
    AND dedupe_key LIKE 'staff-clock-out-reminder:%'
    AND recipient_staff_id = (SELECT public.get_auth_staff_id())
  );

-- ─── 7. ATTENDANCE V2 AUTO-CLOSE EXCEPTIONS, UNSCHEDULED SHIFTS & PORTAL CLOCKOUT ─
CREATE OR REPLACE FUNCTION public.process_due_attendance_v2(
  p_processed_at timestamptz DEFAULT now(), p_batch_size integer DEFAULT 50
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  candidate record;
  c public.staff_shift_checkins%rowtype;
  w attendance_v2_private.work%rowtype;
  p jsonb;
  snapshot jsonb;
  v_plan record;
  v_settings_boundary time;
  v_end timestamptz;
  v_midnight timestamptz;
  v_business_day_end timestamptz;
  v_auto_close_at timestamptz;
  v_interval integer;
  v_elapsed_sec double precision;
  v_delay_sec double precision;
  v_repeat_sec double precision := 900.0;
  v_next_reminder_at timestamptz;
  v_key text;
  v_title text;
  v_body text;
  v_notice uuid;
  v_timezone text;
  v_workspace text;
  v_owns_closing boolean;
  v_examined integer := 0;
  v_reminded integer := 0;
  v_closed integer := 0;
  v_failed integer := 0;
  v_started timestamptz := clock_timestamp();
  v_staff_name text;
BEGIN
  IF p_processed_at IS NULL OR p_batch_size IS NULL OR p_batch_size NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid Attendance V2 batch';
  END IF;
  IF NOT public.attendance_v2_enabled() THEN RETURN jsonb_build_object('inactive', true); END IF;
  SELECT owns_closing INTO v_owns_closing FROM attendance_v2_private.control WHERE id;

  FOR candidate IN
    SELECT q.checkin_id, a.branch_id, a.staff_id, a.is_test
    FROM attendance_v2_private.work q JOIN public.staff_shift_checkins a ON a.id = q.checkin_id
    WHERE q.next_due_at <= p_processed_at
    ORDER BY q.next_due_at, q.checkin_id LIMIT p_batch_size
  LOOP
    IF NOT pg_try_advisory_xact_lock(hashtext('attendance_scan_staff'),
      hashtext(concat_ws(':', candidate.branch_id, candidate.staff_id, candidate.is_test))) THEN CONTINUE; END IF;
    SELECT * INTO c FROM public.staff_shift_checkins WHERE id = candidate.checkin_id FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN CONTINUE; END IF;
    SELECT * INTO w FROM attendance_v2_private.work WHERE checkin_id = c.id FOR UPDATE;
    IF NOT FOUND OR w.next_due_at > p_processed_at THEN CONTINUE; END IF;
    v_examined := v_examined + 1;

    BEGIN
      IF c.checked_out_at IS NOT NULL OR c.status <> 'checked_in' OR c.is_test THEN
        DELETE FROM attendance_v2_private.work WHERE checkin_id = c.id;
        CONTINUE;
      END IF;

      SELECT coalesce(attendance_day_boundary, '06:00:00'::time)
        INTO v_settings_boundary
      FROM public.attendance_settings WHERE branch_id = c.branch_id;
      v_timezone := coalesce(nullif(c.branch_timezone, ''), 'Asia/Manila');
      v_business_day_end := (((coalesce(c.attendance_business_date, c.shift_date) + 1)::timestamp + coalesce(v_settings_boundary, '06:00:00'::time)) AT TIME ZONE v_timezone);

      IF EXISTS(SELECT 1 FROM public.staff s WHERE s.id = c.staff_id
        AND public.resolve_attendance_staff_category(s) = 'crm_front_desk')
         AND lower(coalesce(c.shift_type, '')) = 'closing'
         AND NOT v_owns_closing THEN
        UPDATE attendance_v2_private.work
           SET next_due_at = p_processed_at + interval '5 minutes', last_reason = 'legacy_closing_owner'
         WHERE checkin_id = c.id;
        CONTINUE;
      END IF;

      -- Unscheduled shifts must not roll forward indefinitely once the branch business day ends.
      IF c.scheduled_end_at IS NULL OR c.scheduled_start_at IS NULL THEN
        IF p_processed_at >= v_business_day_end THEN
          SELECT full_name INTO v_staff_name FROM public.staff WHERE id = c.staff_id;
          UPDATE public.staff_shift_checkins
             SET checked_out_at = GREATEST(c.checked_in_at, v_business_day_end),
                 status = 'checked_out',
                 clock_out_method = 'system_auto_close',
                 clock_out_scan_event_id = NULL,
                 provisional_auto_closed_at = p_processed_at,
                 clock_out_confirmation_required = true,
                 exception_state = 'open',
                 updated_at = p_processed_at
           WHERE id = c.id;
          UPDATE public.staff_assistance_assignments
             SET status = 'completed', completed_at = p_processed_at, updated_at = p_processed_at
           WHERE staff_id = c.staff_id AND status = 'arrived_clocked_in';
          INSERT INTO public.attendance_exceptions(branch_id, staff_id, checkin_id, exception_type, severity,
            message, metadata, dedupe_key, recommended_action, priority, is_test)
          SELECT c.branch_id, c.staff_id, c.id, 'missed_checkout', 'warning',
            coalesce(v_staff_name, 'Staff member') || ' checked in without schedule bounds and was provisionally closed at business-day end.',
            jsonb_build_object('internalExceptionType', 'unscheduled_shift_provisional_close', 'closedAt', p_processed_at),
            'attendance-v2-provisional-close:' || c.id::text, 'confirm_provisional_clock_out', 'high', false
          WHERE NOT EXISTS (SELECT 1 FROM public.attendance_exceptions e WHERE e.dedupe_key = 'attendance-v2-provisional-close:' || c.id::text AND e.status = 'open');
          DELETE FROM attendance_v2_private.work WHERE checkin_id = c.id;
          v_closed := v_closed + 1;
        ELSE
          UPDATE attendance_v2_private.work
             SET next_due_at = v_business_day_end, last_reason = 'missing_schedule_end'
           WHERE checkin_id = c.id;
        END IF;
        CONTINUE;
      END IF;

      IF NOT EXISTS(SELECT 1 FROM public.staff s JOIN public.branches b ON b.id = c.branch_id
        WHERE s.id = c.staff_id AND s.is_active AND s.archived_at IS NULL AND s.merged_into_staff_id IS NULL
          AND s.auth_user_id IS NOT NULL AND b.is_active)
         OR NOT EXISTS(SELECT 1 FROM public.resolve_effective_attendance_branch(
           c.staff_id, c.branch_id, coalesce(c.attendance_business_date, c.shift_date), c.is_test) authority
           WHERE authority.allowed AND authority.effective_branch_id = c.branch_id) THEN
        UPDATE attendance_v2_private.work
           SET next_due_at = p_processed_at + interval '1 day', last_reason = 'staff_branch_unverified'
         WHERE checkin_id = c.id;
        CONTINUE;
      END IF;

      p := public.recalculate_attendance_clock_out_policy(c.id, p_processed_at);
      IF p->>'has_active_assignment' IS NULL OR p->>'has_upcoming_assignment' IS NULL THEN
        RAISE EXCEPTION 'Dynamic work evidence unavailable';
      END IF;

      SELECT * INTO c FROM public.staff_shift_checkins WHERE id = c.id;
      snapshot := coalesce(p->'attendance_policy_snapshot', '{}'::jsonb);
      v_timezone := coalesce(nullif(snapshot->>'timezone', ''), c.branch_timezone);
      IF v_timezone IS NULL THEN RAISE EXCEPTION 'Branch timezone unavailable'; END IF;

      SELECT * INTO v_plan
      FROM attendance_v2_private.resolve_reminder_schedule(c, p, p_processed_at);
      v_end := v_plan.authorized_end_at;

      UPDATE public.attendance_exceptions
         SET status = 'resolved', resolution_status = 'resolved',
             resolved_at = p_processed_at, resolution_action = 'accept_recorded_attendance',
             resolution_note = 'Work evidence revalidated by an automatic Attendance V2 retry.',
             metadata = metadata || jsonb_build_object('automaticResolution', 'work_evidence_revalidated', 'resolvedAt', p_processed_at)
       WHERE checkin_id = c.id AND dedupe_key = 'attendance-v2-processing:' || c.id::text
         AND status = 'open' AND reviewed_by IS NULL;
      UPDATE attendance_v2_private.work SET failures = 0 WHERE checkin_id = c.id;

      IF v_plan.has_active_duty THEN
        PERFORM attendance_v2_private.suppress_reminders(c.id, p_processed_at);
        IF coalesce((p->>'has_active_assignment')::boolean, false) OR coalesce(v_plan.cash_end_at, '-infinity'::timestamptz) > p_processed_at - interval '1 minute' THEN
          v_end := greatest(v_end, p_processed_at);
        END IF;
        UPDATE public.staff_shift_checkins
           SET attendance_policy_snapshot = attendance_policy_snapshot ||
               jsonb_build_object('v2', coalesce(attendance_policy_snapshot->'v2', '{}'::jsonb) ||
                 jsonb_build_object('authorizedEndAt', v_end, 'activeWork', true))
         WHERE id = c.id;
        UPDATE attendance_v2_private.work
           SET next_due_at = p_processed_at + interval '5 minutes',
               generation = CASE WHEN last_interval <> 0 THEN generation + 1 ELSE generation END,
               last_interval = 0,
               last_reason = 'active_or_upcoming_work',
               updated_at = p_processed_at
         WHERE checkin_id = c.id;
        CONTINUE;
      END IF;

      UPDATE public.staff_shift_checkins
         SET attendance_policy_snapshot = attendance_policy_snapshot ||
             jsonb_build_object('v2', coalesce(attendance_policy_snapshot->'v2', '{}'::jsonb) ||
               jsonb_build_object('authorizedEndAt', v_end, 'activeWork', false, 'reminderKind', v_plan.reminder_kind, 'reminderDelayMinutes', v_plan.delay_minutes))
       WHERE id = c.id;

      IF w.deadline IS DISTINCT FROM v_end THEN
        PERFORM attendance_v2_private.suppress_reminders(c.id, p_processed_at);
        w.generation := w.generation + 1;
        w.last_interval := 0;
        UPDATE attendance_v2_private.work
           SET deadline = v_end, generation = w.generation, last_interval = 0
         WHERE checkin_id = c.id;
      END IF;

      v_midnight := ((c.shift_date + 1)::timestamp AT TIME ZONE v_timezone);
      IF c.scheduled_end_at >= v_midnight OR v_end + make_interval(mins => v_plan.delay_minutes) >= v_midnight THEN
        v_auto_close_at := greatest(v_business_day_end, v_end + make_interval(mins => v_plan.delay_minutes + 40));
      ELSE
        v_auto_close_at := greatest(v_midnight, v_end + make_interval(mins => v_plan.delay_minutes + 40));
      END IF;

      IF p_processed_at >= v_auto_close_at AND p_processed_at >= v_end THEN
        SELECT full_name INTO v_staff_name FROM public.staff WHERE id = c.staff_id;
        SELECT CASE WHEN s.system_role = 'driver' THEN 'driver'
                    WHEN s.system_role = 'utility' THEN 'utility'
                    WHEN s.system_role IN ('crm', 'csr', 'csr_head', 'csr_staff') THEN 'crm'
                    ELSE 'staff' END
          INTO v_workspace FROM public.staff s WHERE s.id = c.staff_id;

        UPDATE public.staff_shift_checkins
           SET checked_out_at = v_end,
               status = 'checked_out',
               clock_out_method = 'system_auto_close',
               clock_out_scan_event_id = NULL,
               provisional_auto_closed_at = p_processed_at,
               clock_out_confirmation_required = true,
               exception_state = 'open',
               updated_at = p_processed_at
         WHERE id = c.id;

        UPDATE public.staff_assistance_assignments
           SET status = 'completed', completed_at = p_processed_at, updated_at = p_processed_at
         WHERE staff_id = c.staff_id AND status = 'arrived_clocked_in';

        INSERT INTO public.attendance_corrections(branch_id,staff_id,checkin_id,attendance_date,
          correction_type,action_type,previous_values,new_values,reason,status,applied_at,corrected_at,is_test)
        VALUES(c.branch_id,c.staff_id,c.id,coalesce(c.attendance_business_date, c.shift_date),'system_auto_close','system_auto_close',
          to_jsonb(c),jsonb_build_object('creditedEndAt',v_end,'actualClockOutAt',null,'version',2),
          'Attendance V2: expired shift provisionally reconciled; no employee clock-out recorded.',
          'applied',p_processed_at,p_processed_at,false);

        INSERT INTO public.attendance_exceptions(branch_id,staff_id,checkin_id,exception_type,severity,
          message,metadata,dedupe_key,recommended_action,priority,is_test)
        SELECT c.branch_id, c.staff_id, c.id, 'missed_checkout', 'warning',
          coalesce(v_staff_name, 'Staff member') || ' missed clock-out; shift was provisionally closed for CRM confirmation.',
          jsonb_build_object('internalExceptionType', 'attendance_v2_provisional_auto_close', 'creditedEndAt', v_end, 'autoClosedAt', p_processed_at),
          'attendance-v2-provisional-close:' || c.id::text, 'confirm_provisional_clock_out', 'normal', false
        WHERE NOT EXISTS(SELECT 1 FROM public.attendance_exceptions e
          WHERE e.dedupe_key = 'attendance-v2-provisional-close:' || c.id::text AND e.status = 'open');

        INSERT INTO public.workspace_notifications(
          branch_id, target_workspace, recipient_staff_id, type, title, body,
          entity_type, entity_id, action_href, priority, status, requires_action, dedupe_key, metadata, created_at
        ) VALUES
          (c.branch_id, 'crm', NULL, 'attendance_provisional_auto_close',
           'Provisional Attendance Auto-Close',
           coalesce(v_staff_name, 'Staff member') || ' missed clock-out and was provisionally closed.',
           'attendance_record', c.id, '/crm/attendance', 'normal', 'unread', true,
           'attendance-v2-provisional-close:crm:' || c.id::text,
           jsonb_build_object('attendanceVersion', 2, 'checkinId', c.id), p_processed_at),
          (c.branch_id, v_workspace, c.staff_id, 'attendance_provisional_auto_close',
           'Shift Provisionally Closed',
           'Your shift ended without a recorded clock-out and was provisionally closed for CRM review.',
           'attendance_record', c.id, '/staff/attendance', 'normal', 'unread', false,
           'attendance-v2-provisional-close:staff:' || c.id::text,
           jsonb_build_object('attendanceVersion', 2, 'checkinId', c.id), p_processed_at)
        ON CONFLICT DO NOTHING;

        DELETE FROM attendance_v2_private.work WHERE checkin_id = c.id;
        v_closed := v_closed + 1;
        CONTINUE;
      END IF;

      v_elapsed_sec := extract(epoch FROM (p_processed_at - v_end));
      v_delay_sec := v_plan.delay_minutes * 60.0;
      IF v_elapsed_sec >= v_delay_sec THEN
        v_interval := 1 + floor((v_elapsed_sec - v_delay_sec) / v_repeat_sec)::integer;
      ELSE
        v_interval := 0;
      END IF;

      IF v_interval >= 1 AND v_interval > w.last_interval THEN
        UPDATE public.workspace_notifications
           SET status = 'resolved', resolved_at = p_processed_at, requires_action = false
         WHERE entity_type = 'attendance_record'
           AND entity_id = c.id
           AND type = 'attendance_clock_out_reminder'
           AND status IN ('unread', 'read');

        v_key := concat_ws(':', 'staff-clock-out-reminder', 'v2', c.id, w.generation, v_plan.reminder_kind, v_interval);
        SELECT CASE WHEN s.system_role = 'driver' THEN 'driver'
                    WHEN s.system_role = 'utility' THEN 'utility'
                    WHEN s.system_role IN ('crm', 'csr', 'csr_head', 'csr_staff') THEN 'crm'
                    ELSE 'staff' END
          INTO v_workspace FROM public.staff s WHERE s.id = c.staff_id;

        v_title := 'You forgot to clock out';
        IF v_plan.reminder_kind = 'final_home_service' THEN
          IF v_plan.portal_eligible THEN
            v_body := 'Your final home-service assignment and wrap-up buffer are complete with no remaining duty. Open My Attendance and tap "Clock out" if eligible, or use the branch QR.';
          ELSE
            v_body := 'Your final home-service assignment and wrap-up buffer are complete with no remaining duty. Open My Attendance to scan the branch QR or contact CRM for help.';
          END IF;
        ELSE
          IF v_plan.portal_eligible THEN
            v_body := 'Your authorized shift has ended with no active duty remaining. Open My Attendance and tap "Clock out" if eligible, or use the branch QR.';
          ELSE
            v_body := 'Your authorized shift has ended with no active duty remaining. Open My Attendance to scan the branch QR to clock out, or contact CRM for assistance.';
          END IF;
        END IF;

        INSERT INTO public.workspace_notifications(branch_id,target_workspace,recipient_staff_id,
          type,title,body,entity_type,entity_id,action_href,priority,status,requires_action,dedupe_key,metadata,created_at)
        VALUES(
          c.branch_id, v_workspace, c.staff_id, 'attendance_clock_out_reminder',
          v_title, v_body, 'attendance_record', c.id, '/staff/attendance',
          'normal', 'unread', false, v_key,
          jsonb_build_object(
            'attendanceVersion', 2,
            'deadline', v_end,
            'interval', v_interval,
            'reminderKind', v_plan.reminder_kind,
            'delayMinutes', v_plan.delay_minutes,
            'portalClockOutEligible', v_plan.portal_eligible,
            'portalClockOutMethod', v_plan.portal_method
          ),
          p_processed_at
        )
        RETURNING id INTO v_notice;

        INSERT INTO attendance_v2_private.delivery(notification_id,checkin_id,dedupe_key,next_attempt_at)
          VALUES(v_notice, c.id, v_key, p_processed_at);

        UPDATE attendance_v2_private.work SET last_interval = v_interval WHERE checkin_id = c.id;
        v_reminded := v_reminded + 1;
      END IF;

      v_next_reminder_at := CASE
        WHEN v_interval < 1 THEN v_end + make_interval(mins => v_plan.delay_minutes)
        ELSE v_end + make_interval(mins => v_plan.delay_minutes) + make_interval(secs => v_interval * v_repeat_sec)
      END;

      UPDATE attendance_v2_private.work
         SET next_due_at = least(v_next_reminder_at, v_auto_close_at),
             last_reason = 'awaiting_clock_out',
             updated_at = p_processed_at
       WHERE checkin_id = c.id;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      UPDATE attendance_v2_private.work
         SET next_due_at = p_processed_at + interval '5 minutes',
             failures = failures + 1,
             last_reason = 'processing_failed:' || sqlstate,
             updated_at = p_processed_at
       WHERE checkin_id = c.id;
      INSERT INTO public.attendance_exceptions(branch_id,staff_id,checkin_id,exception_type,severity,
        message,metadata,dedupe_key,recommended_action,priority,is_test)
      SELECT c.branch_id,c.staff_id,c.id,'manual','warning',
        'Attendance work evidence could not be verified. This shift was left unchanged for review.',
        jsonb_build_object('internalExceptionType','attendance_work_evidence_unavailable','reasonCode',sqlstate),
        'attendance-v2-processing:'||c.id::text,'review_work_evidence','high',false
      WHERE NOT EXISTS(SELECT 1 FROM public.attendance_exceptions e
        WHERE e.dedupe_key='attendance-v2-processing:'||c.id::text AND e.status='open');
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'examined', v_examined,
    'reminded', v_reminded,
    'provisionallyClosed', v_closed,
    'failed', v_failed,
    'durationMs', extract(epoch FROM (clock_timestamp() - v_started)) * 1000,
    'dueBacklog', (SELECT count(*) FROM attendance_v2_private.work WHERE next_due_at <= p_processed_at)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.process_due_attendance_v2(timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_due_attendance_v2(timestamptz, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.commit_attendance_portal_clock_out(
  p_auth_user_id uuid,
  p_device_fingerprint_hash text,
  p_request_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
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

  -- Resolve open check-in matching the check-in branch test_mode_enabled (supports borrowed inter-branch shifts)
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

  -- Accept registered device on check-in branch OR on home branch for approved inter-branch shifts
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
        WHEN v_reason = 'active_assignment' THEN 'Complete your current assignment'
        WHEN v_reason = 'upcoming_assignment' THEN 'Another assignment is still scheduled'
        WHEN v_reason = 'open_cash_session' THEN 'Open cash session remains'
        WHEN v_reason = 'closing_duties_remain' THEN 'Closing duties remain'
        ELSE 'Use the branch QR' END,
      'message', CASE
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
  v_worked_minutes := greatest(0, round(extract(epoch FROM (v_now - v_checkin.checked_in_at)) / 60.0)::integer);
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
$$;
REVOKE ALL ON FUNCTION public.commit_attendance_portal_clock_out(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_attendance_portal_clock_out(uuid, text, text) TO service_role;

-- ─── 8. ENABLE REALTIME FOR OPERATIONAL SYNC TABLES ────────────────────────────
DO $pub$
DECLARE v_tbl text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_tbl IN ARRAY ARRAY['financial_transactions', 'attendance_exceptions', 'booking_orders', 'cash_sessions']
    LOOP
      IF to_regclass('public.' || v_tbl) IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = v_tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_tbl);
      END IF;
    END LOOP;
  END IF;
END;
$pub$;

NOTIFY pgrst, 'reload schema';

COMMIT;
