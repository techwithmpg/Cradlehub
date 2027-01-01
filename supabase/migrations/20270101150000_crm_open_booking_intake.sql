-- CRM open booking intake.
--
-- Front desk staff may save, move, reassign or confirm a booking even when the
-- therapist is already booked; the optimizer then reports the conflict. The app
-- calls these functions only after the normal function has refused with a conflict.
-- Public booking is unchanged and can still never double-book.
--
-- app.crm_retroactive_override is the bypass that 20261221221500 added to the overlap
-- and bed guards for sessions that had started; it lasts for one transaction. That
-- file also has a fault, corrected here: on a connection where the setting was never
-- used it reads as NULL, and NOT NULL made the overlap guard skip its checks.
-- Safe to run more than once.

BEGIN;

-- Changes only the faulty expression, so any other difference on this database is kept.
DO $$
DECLARE
  v_guard regprocedure;
  v_source text;
BEGIN
  FOREACH v_guard IN ARRAY ARRAY[
    to_regprocedure('public.guard_booking_assignment_overlap()'),
    to_regprocedure('cradle_bed_private.guard_booking_bed_assignment()')
  ] LOOP
    CONTINUE WHEN v_guard IS NULL;
    v_source := pg_catalog.pg_get_functiondef(v_guard);
    IF pg_catalog.strpos(v_source,
      ':= current_setting(''app.crm_retroactive_override'', true) = ''true''') > 0 THEN
      EXECUTE pg_catalog.replace(v_source,
        ':= current_setting(''app.crm_retroactive_override'', true) = ''true''',
        ':= COALESCE(current_setting(''app.crm_retroactive_override'', true), '''') = ''true''');
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.create_inhouse_order_with_payment_despite_conflict(
  p_actor_auth_user_id uuid, p_idempotency_key text, p_order jsonb,
  p_attendees jsonb, p_service_lines jsonb, p_options jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_result jsonb;
BEGIN
  PERFORM pg_catalog.set_config('app.crm_retroactive_override', 'true', true);
  v_result := public.create_inhouse_order_with_payment_atomic(
    p_actor_auth_user_id, p_idempotency_key, p_order, p_attendees, p_service_lines, p_options);
  PERFORM pg_catalog.set_config('app.crm_retroactive_override', '', true);
  RETURN v_result;
END $$;

CREATE OR REPLACE FUNCTION public.confirm_crm_booking_request_despite_conflict(
  p_actor_auth_user_id uuid, p_idempotency_key text, p_order jsonb,
  p_attendees jsonb, p_service_lines jsonb, p_options jsonb,
  p_request_id uuid, p_request_revision integer, p_request_payload jsonb,
  p_confirm_attendee_ids jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_result jsonb;
BEGIN
  PERFORM pg_catalog.set_config('app.crm_retroactive_override', 'true', true);
  v_result := public.confirm_crm_booking_request_atomic(
    p_actor_auth_user_id, p_idempotency_key, p_order, p_attendees, p_service_lines, p_options,
    p_request_id, p_request_revision, p_request_payload, p_confirm_attendee_ids);
  PERFORM pg_catalog.set_config('app.crm_retroactive_override', '', true);
  RETURN v_result;
END $$;

CREATE OR REPLACE FUNCTION public.revise_crm_booking_despite_conflict(
  p_actor_auth_user_id uuid, p_booking_id uuid, p_expected jsonb, p_patch jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_result jsonb;
BEGIN
  PERFORM pg_catalog.set_config('app.crm_retroactive_override', 'true', true);
  v_result := public.revise_crm_booking_atomic(
    p_actor_auth_user_id, p_booking_id, p_expected, p_patch);
  PERFORM pg_catalog.set_config('app.crm_retroactive_override', '', true);
  RETURN v_result;
END $$;

-- Confirms an online request as it stands. Rooms stay as requested, or unassigned.
CREATE OR REPLACE FUNCTION public.confirm_online_booking_order_despite_conflict(
  p_booking_id uuid, p_branch_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_order_id uuid;
  v_changed jsonb;
BEGIN
  SELECT b.order_id INTO v_order_id FROM public.bookings b
  WHERE b.id = p_booking_id AND b.branch_id = p_branch_id;
  IF v_order_id IS NULL THEN
    RAISE EXCEPTION 'BOOKING_ORDER_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM public.booking_orders o WHERE o.id = v_order_id FOR UPDATE;
  PERFORM 1 FROM public.bookings b WHERE b.order_id = v_order_id ORDER BY b.id FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.bookings b
    WHERE b.order_id = v_order_id
      AND (b.branch_id <> p_branch_id OR b.type <> 'online'
           OR b.status NOT IN ('pending_crm_confirmation', 'confirmed')
           OR b.booking_progress_status IS DISTINCT FROM 'not_started')
  ) THEN
    RAISE EXCEPTION 'BOOKING_ORDER_STATE_CHANGED' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.bookings b
    WHERE b.order_id = v_order_id AND b.status = 'pending_crm_confirmation'
      AND b.booking_date < (pg_catalog.now() AT TIME ZONE 'Asia/Manila')::date
  ) THEN
    RAISE EXCEPTION 'BOOKING_REQUEST_EXPIRED' USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.set_config('app.crm_retroactive_override', 'true', true);
  WITH changed AS (
    UPDATE public.bookings b SET status = 'confirmed', hold_expires_at = NULL
    WHERE b.order_id = v_order_id AND b.status = 'pending_crm_confirmation'
    RETURNING b.id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(changed.id), '[]'::jsonb) INTO v_changed FROM changed;
  PERFORM pg_catalog.set_config('app.crm_retroactive_override', '', true);

  RETURN pg_catalog.jsonb_build_object('ok', true, 'order_id', v_order_id,
    'changed_ids', v_changed, 'idempotency_status', 'confirmed');
END $$;

-- The overlap guard also ran whenever a saved booking's status was touched. A
-- double booking could then not be paid, confirmed or started. It now checks an
-- update only when the booking moves, changes hands or becomes active again.
-- If the guard was switched off or removed on this database, it is left that way.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.bookings'::regclass
      AND t.tgname = 'trg_guard_booking_assignment_overlap' AND t.tgenabled <> 'D'
  ) THEN
    DROP TRIGGER trg_guard_booking_assignment_overlap ON public.bookings;
    DROP TRIGGER IF EXISTS trg_guard_booking_assignment_overlap_update ON public.bookings;
    CREATE TRIGGER trg_guard_booking_assignment_overlap
      BEFORE INSERT ON public.bookings
      FOR EACH ROW EXECUTE FUNCTION public.guard_booking_assignment_overlap();
    CREATE TRIGGER trg_guard_booking_assignment_overlap_update
      BEFORE UPDATE OF branch_id, service_id, staff_id, resource_id, booking_date,
        start_time, end_time, delivery_type, status, hold_expires_at ON public.bookings
      FOR EACH ROW WHEN (
        (NEW.branch_id, NEW.service_id, NEW.staff_id, NEW.resource_id, NEW.booking_date,
         NEW.start_time, NEW.end_time, NEW.delivery_type)
        IS DISTINCT FROM
        (OLD.branch_id, OLD.service_id, OLD.staff_id, OLD.resource_id, OLD.booking_date,
         OLD.start_time, OLD.end_time, OLD.delivery_type)
        -- Same rule as crm_booking_row_blocks_availability, written out because a
        -- trigger condition runs as the signed-in user, who may not call it.
        OR NOT (
          OLD.status IN ('pending', 'confirmed', 'in_progress', 'completed')
          OR (OLD.status IN ('pending_payment', 'pending_crm_confirmation')
              AND OLD.hold_expires_at IS NOT NULL AND OLD.hold_expires_at > pg_catalog.now())
        )
      )
      EXECUTE FUNCTION public.guard_booking_assignment_overlap();
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.create_inhouse_order_with_payment_despite_conflict(uuid, text, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_crm_booking_request_despite_conflict(uuid, text, jsonb, jsonb, jsonb, jsonb, uuid, integer, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revise_crm_booking_despite_conflict(uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_online_booking_order_despite_conflict(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_inhouse_order_with_payment_despite_conflict(uuid, text, jsonb, jsonb, jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_crm_booking_request_despite_conflict(uuid, text, jsonb, jsonb, jsonb, jsonb, uuid, integer, jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.revise_crm_booking_despite_conflict(uuid, uuid, jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_online_booking_order_despite_conflict(uuid, uuid) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
