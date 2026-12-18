-- LOCAL synthetic transaction fixture, not a complete Supabase or financial schema.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE TABLE public.branches(id uuid PRIMARY KEY);
CREATE TABLE public.staff(id uuid PRIMARY KEY,auth_user_id uuid NOT NULL REFERENCES auth.users,
  branch_id uuid REFERENCES public.branches,system_role text NOT NULL,is_active boolean NOT NULL DEFAULT true);
CREATE FUNCTION public.get_auth_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT system_role FROM public.staff WHERE auth_user_id=nullif(current_setting('request.jwt.claim.sub',true),'')::uuid AND is_active LIMIT 1
$$;
CREATE FUNCTION public.get_auth_branch_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT branch_id FROM public.staff WHERE auth_user_id=nullif(current_setting('request.jwt.claim.sub',true),'')::uuid AND is_active LIMIT 1
$$;
CREATE TABLE public.booking_orders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),idempotency_key text UNIQUE);
CREATE TABLE public.bookings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),order_id uuid REFERENCES public.booking_orders,
  branch_id uuid NOT NULL REFERENCES public.branches,staff_id uuid NOT NULL REFERENCES public.staff,
  booking_date date NOT NULL,start_time time NOT NULL,end_time time NOT NULL,resource_id uuid,
  status text NOT NULL DEFAULT 'confirmed',booking_progress_status text DEFAULT 'not_started',
  session_started_at timestamptz,metadata jsonb NOT NULL DEFAULT '{}',driver_id uuid,payment_status text DEFAULT 'pending',
  therapist_selection_source text DEFAULT 'system_auto');
CREATE TABLE public.booking_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),booking_id uuid REFERENCES public.bookings,
  changed_by uuid,from_status text,to_status text,notes text);
CREATE SCHEMA driver_unified_private;
CREATE TABLE driver_unified_private.journeys(booking_id uuid REFERENCES public.bookings,stage text);

-- Deliberate test double: exercise the new transaction boundary, not claim legacy finance acceptance.
CREATE FUNCTION public.create_inhouse_order_with_payment_atomic(uuid,text,jsonb,jsonb,jsonb,jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_order uuid; v_booking uuid;
BEGIN
  SELECT id INTO v_order FROM public.booking_orders WHERE idempotency_key=$2;
  IF v_order IS NOT NULL THEN
    SELECT id INTO v_booking FROM public.bookings WHERE order_id=v_order LIMIT 1;
    RETURN jsonb_build_object('order_id',v_order,'service_line_ids',jsonb_build_array(v_booking),'idempotency_status','replayed');
  END IF;
  INSERT INTO public.booking_orders(idempotency_key) VALUES($2) RETURNING id INTO v_order;
  INSERT INTO public.bookings(order_id,branch_id,staff_id,booking_date,start_time,end_time)
    VALUES(v_order,($3->>'branch_id')::uuid,($5->0->>'staff_id')::uuid,'2027-01-10','10:00','11:00') RETURNING id INTO v_booking;
  IF $6->>'testFail'='true' THEN RAISE EXCEPTION 'SYNTHETIC_ALLOCATION_FAILURE'; END IF;
  RETURN jsonb_build_object('order_id',v_order,'service_line_ids',jsonb_build_array(v_booking),'idempotency_status','created');
END $$;
REVOKE ALL ON FUNCTION public.create_inhouse_order_with_payment_atomic(uuid,text,jsonb,jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_inhouse_order_with_payment_atomic(uuid,text,jsonb,jsonb,jsonb,jsonb) TO service_role;
GRANT USAGE ON SCHEMA public,auth TO service_role,authenticated;
GRANT SELECT ON public.staff TO service_role;
GRANT ALL ON public.booking_orders,public.bookings,public.booking_events TO service_role;

CREATE FUNCTION public.test_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM public.bookings WHERE id=NEW.booking_id AND metadata->>'testFailAudit'='true') THEN
    RAISE EXCEPTION 'SYNTHETIC_AUDIT_FAILURE';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER test_audit_failure BEFORE INSERT ON public.booking_events FOR EACH ROW EXECUTE FUNCTION public.test_fail_audit();
