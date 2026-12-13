-- REVIEW PROPOSAL ONLY. NOT APPLIED. Production execution requires separate owner authorization.
-- Owner decision: default booking reads are branch scoped; cash reads require a financial role.
-- Explicit cross-branch workflows retain their separately authorized server/RPC paths.
-- Do not infer financial authority from attendance assistance or an unrestricted cross-branch flag.
-- The GUC below prevents accidental runs; it does not constitute owner approval.
-- Review direct multi-branch responsibilities before authorizing this home-branch default correction.
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';
-- Owner authorization in ChatGPT, 2026-12-13; reviewed proposal at 1e8adc16e364702e6b43dff0034df760a74b4c74.
SET LOCAL cradlehub.rc06_policy_review_authorized = 'yes';
-- Do not queue a long-lived exclusive lock behind active production traffic.
LOCK TABLE public.bookings, public.cash_sessions, public.cash_session_handovers IN ACCESS EXCLUSIVE MODE NOWAIT;
DO $live_guard$
BEGIN
 IF (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename IN ('bookings','cash_sessions','cash_session_handovers')) <> 10
 OR (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname,md5(pg_get_functiondef(oid))) IN (
 ('get_auth_branch_id','a1513bfe0f9415a00da8265edbc54177'),
 ('get_auth_role','18c91989c4213df5cdb195bff2e21bbd'),
 ('get_auth_staff_id','c1e1497cdc4e7950bb78af268608f3d6'))) <> 3
 THEN RAISE EXCEPTION 'RC06_POLICY_OR_AUTH_HELPER_BASELINE_CHANGED'; END IF;
 IF EXISTS(SELECT 1 FROM public.bookings WHERE status='in_progress')
 OR EXISTS(SELECT 1 FROM public.staff WHERE is_active AND (archived_at IS NOT NULL OR merged_into_staff_id IS NOT NULL))
 OR EXISTS(SELECT 1 FROM public.staff WHERE is_active AND auth_user_id IS NOT NULL GROUP BY auth_user_id HAVING count(*)>1)
 THEN RAISE EXCEPTION 'RC06_ACTIVE_SERVICE_OR_IDENTITY_BASELINE_CHANGED'; END IF;
 IF EXISTS (
 WITH f AS (SELECT id,branch_id,is_cross_branch FROM public.staff WHERE is_active AND system_role IN ('crm','csr','csr_head','csr_staff','manager','assistant_manager','store_manager'))
 SELECT 1 FROM f WHERE is_cross_branch
 UNION ALL SELECT 1 FROM public.staff_duty_assignments d JOIN f ON f.id=d.staff_id WHERE d.is_active AND d.branch_id IS DISTINCT FROM f.branch_id
 UNION ALL SELECT 1 FROM public.staff_attendance_branch_assignments d JOIN f ON f.id=d.staff_id WHERE d.status='approved' AND d.is_test=false AND d.branch_id IS DISTINCT FROM f.branch_id AND (d.valid_from IS NULL OR d.valid_from<=now()) AND (d.valid_until IS NULL OR d.valid_until>now()) AND (d.assignment_type='approved_cross_branch' OR coalesce(d.attendance_business_date,d.assignment_date)>=(now() AT TIME ZONE 'Asia/Manila')::date)
 UNION ALL SELECT 1 FROM public.staff_assistance_assignments d JOIN f ON f.id=d.staff_id WHERE d.status IN ('approved','home_clocked_out','arrived_clocked_in') AND d.end_at>=now()
 UNION ALL SELECT 1 FROM public.staff_permanent_branch_transfers d JOIN f ON f.id=d.staff_id WHERE d.status IN ('scheduled','effective') AND d.effective_date<=(now() AT TIME ZONE 'Asia/Manila')::date AND d.new_branch_id IS DISTINCT FROM f.branch_id
 UNION ALL SELECT 1 FROM public.crm_station_assignments d JOIN f ON f.id=d.active_staff_id WHERE d.branch_id IS DISTINCT FROM f.branch_id
 ) THEN RAISE EXCEPTION 'RC06_DELEGATED_SCOPE_CHANGED'; END IF;
END;
$live_guard$;

DO $approval$
BEGIN
  IF current_setting('cradlehub.rc06_policy_review_authorized', true) IS DISTINCT FROM 'yes' THEN
    RAISE EXCEPTION 'RC06_POLICY_REQUIRES_SEPARATE_OWNER_AUTHORIZATION';
  END IF;
  IF (SELECT count(*) FROM pg_policies
      WHERE schemaname='public' AND cmd='SELECT' AND roles=ARRAY['authenticated']::name[]
        AND (tablename,policyname,md5(qual)) IN (
          ('bookings','bookings_crm_read_all','a9528318f11da3abbc01b6d672539ff4'),
          ('cash_sessions','cash_sessions_select_unified','5ac2094310ab25d53f6d6a8d897a5acb'),
          ('cash_session_handovers','cash_session_handovers_branch_read','91a2cf9e646c328202da3f1b1b05cc15')
        )) <> 3 THEN
    RAISE EXCEPTION 'RC06_READ_POLICY_BASELINE_CHANGED';
  END IF;
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN ('bookings','cash_sessions','cash_session_handovers')
        AND c.relrowsecurity) <> 3 THEN
    RAISE EXCEPTION 'RC06_RLS_STATE_CHANGED';
  END IF;
END;
$approval$;

-- Owner ALL and existing management/assigned-staff policies remain unchanged.
DROP POLICY bookings_crm_read_all ON public.bookings;
CREATE POLICY bookings_crm_read_branch ON public.bookings
  FOR SELECT TO authenticated
  USING (
    (SELECT public.get_auth_role()) = 'crm'
    AND branch_id = (SELECT public.get_auth_branch_id())
  );

ALTER POLICY cash_sessions_select_unified ON public.cash_sessions
  USING (
    (SELECT public.get_auth_role()) = 'owner'
    OR (
      (SELECT public.get_auth_role()) IN (
        'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff'
      )
      AND branch_id = (SELECT public.get_auth_branch_id())
    )
  );

ALTER POLICY cash_session_handovers_branch_read ON public.cash_session_handovers
  USING (
    (SELECT public.get_auth_role()) IN (
      'manager', 'assistant_manager', 'store_manager', 'crm', 'csr', 'csr_head', 'csr_staff'
    )
    AND branch_id = (SELECT public.get_auth_branch_id())
  );
-- The separate cash_session_handovers_owner_all policy preserves owner cross-branch reads.
-- No table/function grants, custody/payment writers, financial calculations or other policies change.

DO $post_policy$
BEGIN
 IF (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename IN ('bookings','cash_sessions','cash_session_handovers')) <> 10
 OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='bookings' AND policyname='bookings_crm_read_all')
 OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='bookings' AND policyname='bookings_crm_read_branch' AND cmd='SELECT' AND qual LIKE '%get_auth_branch_id%')
 OR (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename IN ('cash_sessions','cash_session_handovers') AND policyname IN ('cash_sessions_select_unified','cash_session_handovers_branch_read') AND cmd='SELECT' AND qual LIKE '%csr_staff%' AND qual LIKE '%get_auth_branch_id%') <> 2
 THEN RAISE EXCEPTION 'RC06_POST_POLICY_ASSERTION_FAILED'; END IF;
END;
$post_policy$;
NOTIFY pgrst, 'reload schema';
COMMIT;
