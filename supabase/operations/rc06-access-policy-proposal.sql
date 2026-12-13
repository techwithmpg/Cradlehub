-- REVIEW PROPOSAL ONLY. NOT APPLIED. Production execution requires separate owner authorization.
-- Owner decision: default booking reads are branch scoped; cash reads require a financial role.
-- Explicit cross-branch workflows retain their separately authorized server/RPC paths.
-- Do not infer financial authority from attendance assistance or an unrestricted cross-branch flag.
-- The GUC below prevents accidental runs; it does not constitute owner approval.
-- Review direct multi-branch responsibilities before authorizing this home-branch default correction.
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';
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
COMMIT;
