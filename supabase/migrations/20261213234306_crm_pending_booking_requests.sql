-- Prepared only. Apply separately after database review; no historical replay.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.crm_booking_requests (
  id uuid PRIMARY KEY,
  branch_id uuid NOT NULL REFERENCES public.branches(id),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','cancelled')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 65536),
  dependencies jsonb NOT NULL DEFAULT '["arrangement"]'::jsonb
    CHECK (jsonb_typeof(dependencies) = 'array'
      AND dependencies <@ '["therapist","room","driver","time","arrangement"]'::jsonb),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  updated_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  confirmed_order_id uuid REFERENCES public.booking_orders(id),
  confirmation_key text,
  confirmation_result jsonb,
  confirmed_segments jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(confirmed_segments) = 'array'),
  CHECK ((status = 'confirmed') = (confirmed_order_id IS NOT NULL)),
  CHECK ((status = 'confirmed') = (confirmation_key IS NOT NULL AND confirmation_result IS NOT NULL))
);
CREATE INDEX crm_booking_requests_pending_branch_idx
  ON public.crm_booking_requests(branch_id, updated_at DESC) WHERE status = 'pending';
ALTER TABLE public.crm_booking_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_booking_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.crm_booking_requests TO authenticated;
GRANT ALL ON public.crm_booking_requests TO service_role;
CREATE POLICY crm_booking_request_branch_read ON public.crm_booking_requests
  FOR SELECT TO authenticated USING (
    (SELECT public.get_auth_role()) = 'owner'
    OR ((SELECT public.get_auth_role()) IN ('manager','assistant_manager','store_manager','crm','csr','csr_head','csr_staff')
      AND branch_id = (SELECT public.get_auth_branch_id()))
  );
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.crm_booking_requests;
  END IF;
END $$;

-- Server-only API: actor comes from the authenticated server session, never the browser.
CREATE FUNCTION public.save_crm_booking_request(
  p_actor_auth_user_id uuid, p_request_id uuid, p_expected_revision integer,
  p_branch_id uuid, p_payload jsonb, p_dependencies jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_actor public.staff%ROWTYPE;
  v_request public.crm_booking_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_actor FROM public.staff
    WHERE auth_user_id = p_actor_auth_user_id AND is_active LIMIT 1;
  IF NOT FOUND OR v_actor.system_role NOT IN ('owner','manager','assistant_manager','store_manager','crm','csr','csr_head','csr_staff')
    OR (v_actor.system_role <> 'owner' AND v_actor.branch_id IS DISTINCT FROM p_branch_id) THEN
    RAISE EXCEPTION 'REQUEST_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision < 0
    OR p_expected_revision > 2147483646 OR p_payload IS NULL OR p_dependencies IS NULL
    OR p_payload->>'branchId' IS DISTINCT FROM p_branch_id::text
    OR COALESCE((p_payload->>'paymentReceived')::boolean,false)
    OR COALESCE((p_payload->>'markArrived')::boolean,false)
    OR p_payload ?| ARRAY['payments','paymentMethod','paymentReference','paymentNote',
      'financialAccountId','pendingRequestId','pendingRequestRevision','idempotencyKey'] THEN
    RAISE EXCEPTION 'REQUEST_INVALID';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request_id::text, 417));
  SELECT * INTO v_request FROM public.crm_booking_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    IF p_expected_revision <> 0 THEN RAISE EXCEPTION 'REQUEST_REVISION_CONFLICT'; END IF;
    INSERT INTO public.crm_booking_requests(id,branch_id,payload,dependencies,created_by,updated_by)
      VALUES(p_request_id,p_branch_id,p_payload,p_dependencies,p_actor_auth_user_id,p_actor_auth_user_id)
      RETURNING * INTO v_request;
  ELSE
    IF v_request.branch_id <> p_branch_id THEN RAISE EXCEPTION 'REQUEST_FORBIDDEN' USING ERRCODE='42501'; END IF;
    IF v_request.status = 'confirmed' THEN RAISE EXCEPTION 'REQUEST_ALREADY_CONFIRMED'; END IF;
    IF v_request.status = 'cancelled' THEN RAISE EXCEPTION 'REQUEST_CANCELLED'; END IF;
    -- Already-booked guest definitions are immutable through the intake editor.
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_request.confirmed_segments) segment,
        jsonb_array_elements_text(segment->'attendee_ids') booked(id)
      WHERE (SELECT guest FROM jsonb_array_elements(v_request.payload->'attendees') guest WHERE guest->>'id'=booked.id)
        IS DISTINCT FROM (SELECT guest FROM jsonb_array_elements(p_payload->'attendees') guest WHERE guest->>'id'=booked.id)
    ) THEN RAISE EXCEPTION 'REQUEST_CONFIRMED_GUEST_IMMUTABLE'; END IF;
    -- A lost-response retry may acknowledge an identical saved payload; it never overwrites it.
    IF v_request.payload IS DISTINCT FROM p_payload OR v_request.dependencies IS DISTINCT FROM p_dependencies THEN
      IF v_request.revision <> p_expected_revision THEN RAISE EXCEPTION 'REQUEST_REVISION_CONFLICT'; END IF;
      UPDATE public.crm_booking_requests SET payload=p_payload,dependencies=p_dependencies,
        revision=revision+1,updated_by=p_actor_auth_user_id,updated_at=clock_timestamp()
        WHERE id=p_request_id RETURNING * INTO v_request;
    END IF;
  END IF;
  RETURN jsonb_build_object('id',v_request.id,'revision',v_request.revision,'updatedAt',v_request.updated_at);
END $$;

CREATE FUNCTION public.confirm_crm_booking_request_atomic(
  p_actor_auth_user_id uuid, p_idempotency_key text, p_order jsonb,
  p_attendees jsonb, p_service_lines jsonb, p_options jsonb,
  p_request_id uuid, p_request_revision integer, p_request_payload jsonb,
  p_confirm_attendee_ids jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_actor public.staff%ROWTYPE;
  v_request public.crm_booking_requests%ROWTYPE;
  v_result jsonb;
  v_branch uuid := (p_order->>'branch_id')::uuid;
  v_receipt jsonb;
  v_all text[];
  v_completed text[];
  v_selected text[];
  v_remaining text[];
BEGIN
  SELECT * INTO v_actor FROM public.staff
    WHERE auth_user_id=p_actor_auth_user_id AND is_active LIMIT 1;
  IF NOT FOUND OR v_actor.system_role NOT IN ('owner','manager','assistant_manager','store_manager','crm','csr','csr_head','csr_staff')
    OR (v_actor.system_role <> 'owner' AND v_actor.branch_id IS DISTINCT FROM v_branch) THEN
    RAISE EXCEPTION 'REQUEST_FORBIDDEN' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_request FROM public.crm_booking_requests WHERE id=p_request_id FOR UPDATE;
  IF NOT FOUND OR v_request.branch_id <> v_branch THEN RAISE EXCEPTION 'REQUEST_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF v_request.status='cancelled' THEN RAISE EXCEPTION 'REQUEST_CANCELLED'; END IF;
  SELECT COALESCE(array_agg(guest->>'id'),ARRAY[]::text[]) INTO v_all FROM jsonb_array_elements(COALESCE(v_request.payload->'attendees','[]'::jsonb)) guest;
  SELECT COALESCE(array_agg(id),ARRAY[]::text[]) INTO v_completed FROM jsonb_array_elements(v_request.confirmed_segments) segment,
    jsonb_array_elements_text(segment->'attendee_ids') booked(id);
  SELECT COALESCE(array_agg(id),ARRAY[]::text[]) INTO v_remaining FROM unnest(v_all) candidate(id) WHERE NOT id=ANY(v_completed);
  SELECT receipt INTO v_receipt FROM jsonb_array_elements(v_request.confirmed_segments) receipt WHERE receipt->>'key'=p_idempotency_key;
  IF v_receipt IS NOT NULL THEN
    IF v_receipt->>'payload_hash' IS DISTINCT FROM md5(p_request_payload::text) THEN RAISE EXCEPTION 'REQUEST_ALREADY_CONFIRMED'; END IF;
    RETURN v_receipt->'result' || jsonb_build_object('idempotency_status','replayed','remaining_attendee_ids',to_jsonb(v_remaining),'request_revision',v_request.revision);
  END IF;
  IF v_request.status='confirmed' THEN
    IF v_request.confirmation_key=p_idempotency_key AND v_request.payload=p_request_payload THEN
      RETURN v_request.confirmation_result || '{"idempotency_status":"replayed"}'::jsonb;
    END IF;
    RAISE EXCEPTION 'REQUEST_ALREADY_CONFIRMED';
  END IF;
  IF v_request.revision IS DISTINCT FROM p_request_revision OR v_request.payload IS DISTINCT FROM p_request_payload THEN
    RAISE EXCEPTION 'REQUEST_REVISION_CONFLICT';
  END IF;
  IF p_confirm_attendee_ids IS NULL THEN
    SELECT COALESCE(array_agg(id),ARRAY[]::text[]) INTO v_selected FROM unnest(v_all) candidate(id) WHERE NOT id=ANY(v_completed);
  ELSE
    IF jsonb_typeof(p_confirm_attendee_ids)<>'array' OR jsonb_array_length(p_confirm_attendee_ids)=0 THEN RAISE EXCEPTION 'REQUEST_PARTIAL_SELECTION_INVALID'; END IF;
    SELECT array_agg(id) INTO v_selected FROM jsonb_array_elements_text(p_confirm_attendee_ids) chosen(id);
    IF NOT v_selected <@ v_all OR v_selected && v_completed
      OR cardinality(v_selected) <> (SELECT count(DISTINCT id) FROM unnest(v_selected) chosen(id)) THEN RAISE EXCEPTION 'REQUEST_PARTIAL_SELECTION_INVALID'; END IF;
  END IF;
  IF cardinality(v_all)>0 AND (cardinality(v_selected)=0 OR jsonb_array_length(p_attendees)<>cardinality(v_selected)) THEN RAISE EXCEPTION 'REQUEST_PARTIAL_SELECTION_INVALID'; END IF;
  SELECT COALESCE(array_agg(id),ARRAY[]::text[]) INTO v_remaining FROM unnest(v_all) candidate(id) WHERE NOT id=ANY(v_completed || v_selected);
  v_result := public.create_inhouse_order_with_payment_atomic(p_actor_auth_user_id,p_idempotency_key,
    p_order,p_attendees,p_service_lines,p_options);
  IF v_result->>'order_id' IS NULL THEN RAISE EXCEPTION 'REQUEST_CONFIRMATION_INVALID'; END IF;
  v_result := v_result || jsonb_build_object('remaining_attendee_ids',to_jsonb(v_remaining),'request_revision',v_request.revision+1);
  UPDATE public.crm_booking_requests SET status=CASE WHEN cardinality(v_remaining)=0 THEN 'confirmed' ELSE 'pending' END,revision=revision+1,
    confirmed_order_id=CASE WHEN cardinality(v_remaining)=0 THEN (v_result->>'order_id')::uuid ELSE NULL END,
    confirmation_key=CASE WHEN cardinality(v_remaining)=0 THEN p_idempotency_key ELSE NULL END,
    confirmation_result=CASE WHEN cardinality(v_remaining)=0 THEN v_result ELSE NULL END,
    confirmed_segments=confirmed_segments || jsonb_build_array(jsonb_build_object('key',p_idempotency_key,
      'payload_hash',md5(p_request_payload::text),'attendee_ids',to_jsonb(v_selected),'result',v_result,'confirmed_at',clock_timestamp())),
    updated_by=p_actor_auth_user_id,updated_at=clock_timestamp()
    WHERE id=p_request_id;
  RETURN v_result;
END $$;

-- Single-row revision boundary. Expected fields came from the read used for validation.
-- No payment, order, customer, service or journey columns can be patched here.
CREATE FUNCTION public.revise_crm_booking_atomic(
  p_actor_auth_user_id uuid, p_booking_id uuid, p_expected jsonb, p_patch jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '3s' AS $$
DECLARE
  v_actor public.staff%ROWTYPE;
  v_booking public.bookings%ROWTYPE;
  v_next public.bookings%ROWTYPE;
  v_journey record;
BEGIN
  SELECT * INTO v_actor FROM public.staff WHERE auth_user_id=p_actor_auth_user_id AND is_active LIMIT 1;
  IF NOT FOUND OR COALESCE(v_actor.system_role,'') NOT IN ('owner','manager','assistant_manager','store_manager','crm','csr','csr_head','csr_staff') THEN
    RAISE EXCEPTION 'REVISION_FORBIDDEN' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_booking FROM public.bookings WHERE id=p_booking_id FOR UPDATE;
  IF NOT FOUND OR (v_actor.system_role <> 'owner' AND v_actor.branch_id IS DISTINCT FROM v_booking.branch_id) THEN
    RAISE EXCEPTION 'REVISION_FORBIDDEN' USING ERRCODE='42501';
  END IF;
  IF p_expected IS NULL OR jsonb_typeof(p_expected) <> 'object'
    OR NOT p_expected ?& ARRAY['booking_date','start_time','end_time','staff_id','resource_id','status','booking_progress_status','metadata','driver_id','payment_status']
    OR NOT to_jsonb(v_booking) @> p_expected THEN RAISE EXCEPTION 'BOOKING_REVISION_CONFLICT'; END IF;
  IF v_booking.status NOT IN ('pending','confirmed') OR v_booking.session_started_at IS NOT NULL
    OR COALESCE(v_booking.booking_progress_status,'not_started') NOT IN ('not_started','checked_in') THEN
    RAISE EXCEPTION 'BOOKING_REVISION_LIFECYCLE_BLOCKED';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object'
    OR p_patch - ARRAY['booking_date','start_time','end_time','staff_id','resource_id','metadata','therapist_selection_source'] <> '{}'::jsonb
    OR jsonb_typeof(p_patch->'metadata') <> 'object' THEN RAISE EXCEPTION 'BOOKING_REVISION_INVALID'; END IF;
  -- Lock enrolled journeys in the same transaction; ordinary edits never change dispatched travel.
  IF to_regclass('driver_unified_private.journeys') IS NOT NULL THEN
    FOR v_journey IN EXECUTE 'SELECT stage FROM driver_unified_private.journeys WHERE booking_id=$1 FOR UPDATE' USING p_booking_id LOOP
      IF v_journey.stage NOT IN ('pickup_pending','review') THEN RAISE EXCEPTION 'BOOKING_REVISION_DISPATCH_BLOCKED'; END IF;
    END LOOP;
  END IF;
  v_next := jsonb_populate_record(v_booking,p_patch);
  UPDATE public.bookings SET booking_date=v_next.booking_date,start_time=v_next.start_time,
    end_time=v_next.end_time,staff_id=v_next.staff_id,resource_id=v_next.resource_id,
    metadata=v_next.metadata,therapist_selection_source=v_next.therapist_selection_source
    WHERE id=p_booking_id;
  -- The accepted overlap trigger validates provider/room allocation inside this transaction.
  INSERT INTO public.booking_events(booking_id,changed_by,from_status,to_status,notes)
    VALUES(p_booking_id,v_actor.id,v_booking.status,v_booking.status,'CRM atomic booking revision; original order and financial references retained.');
  RETURN jsonb_build_object('booking_id',p_booking_id);
END $$;

REVOKE ALL ON FUNCTION public.revise_crm_booking_atomic(uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.revise_crm_booking_atomic(uuid,uuid,jsonb,jsonb) TO service_role;
ALTER FUNCTION public.save_crm_booking_request(uuid,uuid,integer,uuid,jsonb,jsonb) SET lock_timeout = '3s';
ALTER FUNCTION public.confirm_crm_booking_request_atomic(uuid,text,jsonb,jsonb,jsonb,jsonb,uuid,integer,jsonb,jsonb) SET lock_timeout = '3s';
REVOKE ALL ON FUNCTION public.save_crm_booking_request(uuid,uuid,integer,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.confirm_crm_booking_request_atomic(uuid,text,jsonb,jsonb,jsonb,jsonb,uuid,integer,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_crm_booking_request(uuid,uuid,integer,uuid,jsonb,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_crm_booking_request_atomic(uuid,text,jsonb,jsonb,jsonb,jsonb,uuid,integer,jsonb,jsonb) TO service_role;
COMMIT;
