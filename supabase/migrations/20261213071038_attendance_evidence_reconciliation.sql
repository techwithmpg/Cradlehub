-- ATT-01..08 forward repair. NOT INSTALLED. Separate production authorization required.
-- LOCAL tests set this guard only after verifying loopback/database identity.
-- The guard is an accidental-execution barrier, not owner approval.
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='10s';
DO $guard$
BEGIN
 IF current_setting('cradlehub.attendance_reconciliation_authorized',true) IS DISTINCT FROM 'yes' THEN
   RAISE EXCEPTION 'ATTENDANCE_RECONCILIATION_REQUIRES_SEPARATE_AUTHORIZATION';
 END IF;
 IF md5(pg_get_functiondef('public.correct_attendance_times_transaction(uuid,uuid,text,text,uuid,timestamptz,timestamptz,uuid,jsonb,boolean)'::regprocedure))
   IS DISTINCT FROM 'edd733272f4ef028008e36fd50b3a45f' THEN
   RAISE EXCEPTION 'ATTENDANCE_CORRECTION_BASELINE_CHANGED';
 END IF;
END $guard$;

CREATE FUNCTION public.assert_attendance_reconciliation_authority(p_branch uuid,p_staff uuid,p_actor uuid,p_test boolean,p_day date DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE home_branch uuid;
BEGIN
 IF p_branch IS NULL OR p_staff IS NULL OR p_actor IS NULL OR p_test IS NULL THEN RAISE EXCEPTION 'ATTENDANCE_SCOPE_REQUIRED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.staff a WHERE a.id=p_actor AND a.is_active
   AND a.archived_at IS NULL AND a.merged_into_staff_id IS NULL
   AND (a.system_role IN ('owner','super_admin','platform_admin') OR
     (a.branch_id=p_branch AND a.system_role IN ('manager','assistant_manager','store_manager','branch_manager','crm','csr','csr_head','csr_staff'))))
 THEN RAISE EXCEPTION 'ATTENDANCE_ACTOR_UNAUTHORIZED'; END IF;
 SELECT s.branch_id INTO home_branch FROM public.staff s WHERE s.id=p_staff AND s.is_active
   AND s.archived_at IS NULL AND s.merged_into_staff_id IS NULL FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'ATTENDANCE_STAFF_BRANCH_MISMATCH'; END IF;
 IF home_branch IS DISTINCT FROM p_branch AND (p_day IS NULL OR NOT EXISTS(
   SELECT 1 FROM public.resolve_effective_attendance_branch(p_staff,p_branch,p_day,p_test) a
   WHERE a.allowed AND a.effective_branch_id=p_branch)) THEN RAISE EXCEPTION 'ATTENDANCE_STAFF_BRANCH_MISMATCH'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.attendance_settings s WHERE s.branch_id=p_branch AND s.test_mode_enabled=p_test)
 THEN RAISE EXCEPTION 'ATTENDANCE_TEST_SCOPE_MISMATCH'; END IF;
END $fn$;

-- Recheck the persisted effective source, including override precedence and conflicts.
CREATE FUNCTION public.attendance_reconciliation_window_matches(p_checkin uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
DECLARE c public.staff_shift_checkins%rowtype; w public.staff_schedules%rowtype;
 o public.schedule_overrides%rowtype; d date; tz text; st time; en time; overnight boolean; sid uuid;
BEGIN
 SELECT * INTO c FROM public.staff_shift_checkins WHERE id=p_checkin;
 IF c.id IS NULL OR c.status IS NOT DISTINCT FROM 'voided' OR c.shift_date IS NULL
   OR c.scheduled_start_at IS NULL OR c.scheduled_end_at IS NULL OR c.scheduled_end_at<=c.scheduled_start_at
 THEN RETURN false; END IF;
 sid:=nullif(c.schedule_source_id,'')::uuid; d:=c.shift_date;
 tz:=coalesce(nullif(c.branch_timezone,''),c.attendance_policy_snapshot->>'timezone');
 IF sid IS NULL OR tz IS NULL THEN RETURN false; END IF;
 IF c.schedule_source='weekly' THEN
   SELECT * INTO w FROM public.staff_schedules WHERE id=sid AND staff_id=c.staff_id AND is_active;
   IF w.id IS NULL OR w.day_of_week IS DISTINCT FROM extract(dow FROM d)::integer
     OR w.shift_type IS DISTINCT FROM c.shift_type
     OR EXISTS(SELECT 1 FROM public.schedule_overrides WHERE staff_id=c.staff_id AND override_date=d)
   THEN RETURN false; END IF;
   st:=w.start_time; en:=w.end_time; overnight:=coalesce(w.ends_next_day,en<=st);
   IF EXISTS(SELECT 1 FROM public.staff_schedules z WHERE z.staff_id=c.staff_id AND z.day_of_week=w.day_of_week
     AND z.is_active AND z.id<>w.id AND (z.start_time IS NULL OR z.end_time IS NULL OR
       tsrange(d+z.start_time,(d+CASE WHEN coalesce(z.ends_next_day,z.end_time<=z.start_time) THEN 1 ELSE 0 END)+z.end_time,'[)')
       && tsrange(d+st,(d+CASE WHEN overnight THEN 1 ELSE 0 END)+en,'[)')))
   THEN RETURN false; END IF;
 ELSIF c.schedule_source='override' THEN
   SELECT * INTO o FROM public.schedule_overrides WHERE id=sid AND staff_id=c.staff_id AND override_date=d;
   IF o.id IS NULL OR o.is_day_off IS DISTINCT FROM false OR o.shift_type IS DISTINCT FROM c.shift_type
     OR (SELECT count(*) FROM public.schedule_overrides WHERE staff_id=c.staff_id AND override_date=d)<>1
   THEN RETURN false; END IF;
   st:=o.start_time; en:=o.end_time; overnight:=coalesce(o.ends_next_day,en<=st);
 ELSE RETURN false; END IF;
 RETURN st IS NOT NULL AND en IS NOT NULL AND
   c.scheduled_start_at IS NOT DISTINCT FROM ((d+st) AT TIME ZONE tz) AND
   c.scheduled_end_at IS NOT DISTINCT FROM (((d+CASE WHEN overnight THEN 1 ELSE 0 END)+en) AT TIME ZONE tz);
EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value THEN RETURN false;
END $fn$;

-- Every primary cause AND anomaly must independently clear. Population is not proof.
CREATE FUNCTION public.attendance_exception_cause_cleared(p_exception uuid,p_checkin uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
DECLARE e public.attendance_exceptions%rowtype; c public.staff_shift_checkins%rowtype; t text; d text;
 q public.qr_scan_events%rowtype; canonical public.qr_scan_events%rowtype; causes text[]; cause text;
 witness boolean; schedule_ok boolean; cleared boolean; departure_verified boolean;
BEGIN
 SELECT * INTO e FROM public.attendance_exceptions WHERE id=p_exception;
 SELECT * INTO c FROM public.staff_shift_checkins WHERE id=p_checkin;
 IF e.id IS NULL OR c.id IS NULL OR e.branch_id IS DISTINCT FROM c.branch_id OR e.staff_id IS DISTINCT FROM c.staff_id
   OR e.is_test IS DISTINCT FROM c.is_test OR c.status='voided'
   OR (e.checkin_id IS NOT NULL AND e.checkin_id IS DISTINCT FROM c.id) THEN RETURN false; END IF;
 d:=coalesce(e.metadata->>'staleBusinessDate',e.metadata->>'staleShiftDate',e.metadata->>'attendanceBusinessDate',e.metadata->>'shiftDate',e.metadata->>'attendanceDate');
 IF d IS NOT NULL AND d IS DISTINCT FROM c.shift_date::text THEN RETURN false; END IF;
 SELECT * INTO canonical FROM public.qr_scan_events WHERE id=c.clock_in_scan_event_id
   AND branch_id=c.branch_id AND staff_id=c.staff_id AND is_test=c.is_test;
 SELECT * INTO q FROM public.qr_scan_events WHERE id=e.scan_event_id AND branch_id=e.branch_id AND staff_id=e.staff_id AND is_test=e.is_test;
 IF e.checkin_id IS NULL AND (e.scan_event_id IS NULL OR
   (e.scan_event_id IS DISTINCT FROM c.clock_in_scan_event_id AND canonical.metadata->>'sourceScanEventId' IS DISTINCT FROM e.scan_event_id::text))
 THEN RETURN false; END IF;
 IF e.latest_scan_event_id IS NOT NULL AND e.latest_scan_event_id IS DISTINCT FROM e.scan_event_id THEN RETURN false; END IF;
 t:=coalesce(e.metadata->>'internalExceptionType',e.metadata->>'internal_exception_type',e.exception_type);
 causes:=ARRAY[t];
 IF e.metadata ? 'anomalyCodes' AND e.metadata->'anomalyCodes'<>'null'::jsonb THEN
   IF jsonb_typeof(e.metadata->'anomalyCodes') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
   SELECT causes||coalesce(array_agg(value),'{}') INTO causes FROM jsonb_array_elements_text(e.metadata->'anomalyCodes');
 END IF;
 schedule_ok:=public.attendance_reconciliation_window_matches(c.id);
 witness:=coalesce(e.metadata->'scheduleReconciliation'->>'recordId'=c.id::text AND
   e.metadata->'scheduleReconciliation'->>'sourceScanId'=e.scan_event_id::text AND
   e.metadata->'scheduleReconciliation'->>'scheduleId'=c.schedule_source_id AND
   (e.metadata->'scheduleReconciliation'->>'startAt')::timestamptz=c.scheduled_start_at AND
   (e.metadata->'scheduleReconciliation'->>'endAt')::timestamptz=c.scheduled_end_at,false);
 departure_verified:=c.checked_out_at IS NOT NULL AND
   c.clock_out_method IN ('qr','manual_review','staff_portal_closing_shift','staff_portal_home_service','driver_portal_final_trip')
   AND c.clock_out_confirmation_required IS NOT DISTINCT FROM false AND c.provisional_auto_closed_at IS NULL;
 FOREACH cause IN ARRAY causes LOOP
   cleared:=false;
   IF cause IN ('late','late_clock_in','early_leave','early_clock_in','early_clock_out','overtime','overtime_clock_out') THEN
     -- Legitimate timing is retained, not an authorization to close its own row.
     IF cause=t THEN RETURN false; END IF;
     CONTINUE;
   ELSIF cause IN ('missing_schedule','no_schedule','unscheduled') THEN
     cleared:=schedule_ok AND q.reason_code IN ('missing_schedule','no_schedule') AND q.action='recovery_required' AND q.outcome='exception'
       AND (witness OR (canonical.metadata->>'source'='schedule_auto_recovery' AND canonical.metadata->>'sourceScanEventId'=q.id::text));
   ELSIF cause IN ('schedule_conflict','overlapping_schedule','overlapping_windows','invalid_schedule') THEN
     cleared:=schedule_ok AND witness;
   ELSIF cause IN ('ambiguous_scan','likely_closing_scan_without_clock_in','outside_schedule_window') THEN
     cleared:=schedule_ok AND witness AND q.action IN ('clock_in','recovery_required')
       AND (q.metadata->>'scannedAt')::timestamptz=c.checked_in_at;
   ELSIF cause='clock_in' THEN
     cleared:=q.id=c.clock_in_scan_event_id AND q.checkin_id=c.id AND q.action='clock_in' AND q.outcome='success'
       AND (q.metadata->>'scannedAt')::timestamptz=c.checked_in_at;
   ELSIF cause IN ('missed_checkout','missing_clock_out','attendance_v2_provisional_auto_close','auto_close_confirmation','stale_open_checkin') THEN
     cleared:=departure_verified;
   ELSIF cause IN ('attendance_work_time_review','unverified_overtime') THEN
     cleared:=departure_verified AND c.attendance_policy_snapshot->'v2'->>'state'='final'
       AND c.attendance_policy_snapshot->'v2'->>'reason'='scheduled_credit'
       AND (c.attendance_policy_snapshot->'v2'->>'creditedEndAt')::timestamptz
         <=(c.attendance_policy_snapshot->'v2'->>'authorizedEndAt')::timestamptz;
   ELSIF cause IN ('duplicate_scan','duplicate_scan_debounced','request_replayed') THEN
     cleared:=q.checkin_id=c.id AND (q.action='duplicate_scan' OR q.outcome='duplicate');
   END IF;
   IF cleared IS DISTINCT FROM true THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow THEN RETURN false;
END $fn$;

CREATE FUNCTION public.reconcile_attendance_related_exceptions(p_checkin uuid,p_actor uuid,p_reason text)
RETURNS uuid[] LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE c public.staff_shift_checkins%rowtype; e public.attendance_exceptions%rowtype; ids uuid[]:='{}';
BEGIN
 SELECT * INTO STRICT c FROM public.staff_shift_checkins WHERE id=p_checkin FOR UPDATE;
 FOR e IN SELECT * FROM public.attendance_exceptions x WHERE x.branch_id=c.branch_id AND x.staff_id=c.staff_id
   AND x.is_test=c.is_test AND x.status='open' AND
   (x.checkin_id=c.id OR x.scan_event_id=c.clock_in_scan_event_id OR x.scan_event_id=c.clock_out_scan_event_id OR
     x.scan_event_id::text=(SELECT q.metadata->>'sourceScanEventId' FROM public.qr_scan_events q WHERE q.id=c.clock_in_scan_event_id))
   ORDER BY x.id FOR UPDATE
 LOOP
   IF public.attendance_exception_cause_cleared(e.id,c.id) IS TRUE THEN
     UPDATE public.attendance_exceptions SET status='resolved',resolution_status='resolved',resolved_at=now(),
       resolved_by=p_actor,resolution_action='accept_recorded_attendance',
       resolution_note=concat_ws(E'\n',nullif(resolution_note,''),p_reason),
       metadata=coalesce(metadata,'{}')||jsonb_build_object('reconciliation',jsonb_build_object('recordId',c.id,'at',now(),'reason',p_reason)),
       checkin_id=c.id,updated_at=now() WHERE id=e.id AND status='open';
     ids:=array_append(ids,e.id);
   END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM public.attendance_exceptions x WHERE x.checkin_id=c.id AND x.branch_id=c.branch_id
   AND x.staff_id=c.staff_id AND x.is_test=c.is_test AND x.status='open' AND
   NOT (x.exception_type IN ('manual','late','late_clock_in','early_leave','early_clock_in','early_clock_out','overtime','overtime_clock_out') AND
     coalesce(x.metadata->>'internalExceptionType',x.exception_type) IN ('late','late_clock_in','early_leave','early_clock_in','early_clock_out','overtime','overtime_clock_out') AND
     (x.metadata->'anomalyCodes' IS NULL OR x.metadata->'anomalyCodes'='[]'::jsonb))) THEN
   UPDATE public.staff_shift_checkins SET exception_state='none',updated_at=now()
   WHERE id=c.id AND exception_state IS DISTINCT FROM 'none';
 END IF;
 RETURN ids;
END $fn$;

-- Preserve the existing application signature. Do not trust caller-computed metrics.
CREATE OR REPLACE FUNCTION public.correct_attendance_times_transaction(
 p_branch_id uuid,p_actor_staff_id uuid,p_action text,p_reason text,p_checkin_id uuid,p_checked_in_at timestamptz,
 p_checked_out_at timestamptz DEFAULT NULL,p_exception_id uuid DEFAULT NULL,p_metrics jsonb DEFAULT '{}',p_is_test boolean DEFAULT false)
RETURNS TABLE(success boolean,code text,message text,correction_id uuid) LANGUAGE plpgsql SET search_path=''
 SET lock_timeout='750ms' SET statement_timeout='5s' AS $fn$
DECLARE c public.staff_shift_checkins%rowtype; e public.attendance_exceptions%rowtype; a uuid; previous jsonb;
 rules jsonb; version_rules jsonb; grace integer; early_grace integer; out_method text; resolved uuid[]; minutes integer;
 late_mins integer; early_mins integer; overtime_mins integer; arrival_only boolean; verify_departure boolean;
 tz text; earliest timestamptz; departure_bound timestamptz;
BEGIN
 SELECT * INTO STRICT c FROM public.staff_shift_checkins WHERE id=p_checkin_id AND branch_id=p_branch_id AND is_test=p_is_test;
 PERFORM public.assert_attendance_reconciliation_authority(p_branch_id,c.staff_id,p_actor_staff_id,p_is_test,c.shift_date);
 SELECT * INTO STRICT c FROM public.staff_shift_checkins WHERE id=p_checkin_id FOR UPDATE NOWAIT;
 IF c.status='voided' THEN RAISE EXCEPTION 'ATTENDANCE_VOIDED_RECORD_CANNOT_BE_CORRECTED'; END IF;
 IF p_action NOT IN ('set_manual_clock_in','set_manual_clock_out','correct_attendance_times') OR nullif(trim(p_reason),'') IS NULL
   OR p_checked_in_at IS NULL OR NOT isfinite(p_checked_in_at) OR p_checked_in_at>now()
   OR (p_checked_out_at IS NOT NULL AND (NOT isfinite(p_checked_out_at) OR p_checked_out_at<=p_checked_in_at OR p_checked_out_at>now()))
 THEN RAISE EXCEPTION 'ATTENDANCE_VERIFIED_TIMES_REQUIRED'; END IF;
 arrival_only:=p_action='set_manual_clock_in';
 IF arrival_only AND p_checked_out_at IS DISTINCT FROM c.checked_out_at
 THEN RAISE EXCEPTION 'ATTENDANCE_ARRIVAL_CORRECTION_CANNOT_CHANGE_DEPARTURE'; END IF;
 verify_departure:=NOT arrival_only AND p_checked_out_at IS NOT NULL AND
   (p_action='set_manual_clock_out' OR p_checked_out_at IS DISTINCT FROM c.checked_out_at);
 IF p_exception_id IS NOT NULL THEN
   SELECT * INTO STRICT e FROM public.attendance_exceptions WHERE id=p_exception_id AND branch_id=p_branch_id
     AND staff_id=c.staff_id AND is_test=p_is_test FOR UPDATE NOWAIT;
   IF (coalesce(nullif(e.metadata->>'staleCheckinId','')::uuid,e.checkin_id) IS NOT NULL AND
       coalesce(nullif(e.metadata->>'staleCheckinId','')::uuid,e.checkin_id) IS DISTINCT FROM c.id) OR
     (e.checkin_id IS NULL AND e.metadata->>'staleCheckinId' IS NULL AND NOT EXISTS(
       SELECT 1 FROM public.qr_scan_events q WHERE q.id=c.clock_in_scan_event_id AND q.checkin_id=c.id
       AND q.staff_id=c.staff_id AND q.branch_id=c.branch_id AND q.is_test=c.is_test AND
       (q.id=e.scan_event_id OR q.metadata->>'sourceScanEventId'=e.scan_event_id::text))) OR
     (coalesce(e.metadata->>'staleBusinessDate',e.metadata->>'staleShiftDate',e.metadata->>'attendanceBusinessDate',c.shift_date::text)<>c.shift_date::text)
   THEN RAISE EXCEPTION 'ATTENDANCE_EXCEPTION_RECORD_MISMATCH'; END IF;
 END IF;
 IF c.checked_out_at IS NOT NULL AND p_checked_out_at IS NULL THEN RAISE EXCEPTION 'ATTENDANCE_ENDED_SHIFT_CANNOT_BE_REOPENED'; END IF;
 rules:=coalesce(c.attendance_policy_snapshot,'{}');
 SELECT rule_values INTO version_rules FROM public.attendance_rule_versions
 WHERE branch_id=p_branch_id AND effective_from<=c.checked_in_at ORDER BY effective_from DESC LIMIT 1;
 tz:=coalesce(nullif(c.branch_timezone,''),rules->>'timezone',version_rules->>'timezone');
 IF tz IS NULL OR c.shift_date IS NULL OR c.shift_type IS NULL OR c.scheduled_start_at IS NULL
   OR c.scheduled_end_at IS NULL OR c.scheduled_end_at<=c.scheduled_start_at
   OR (c.scheduled_start_at AT TIME ZONE tz)::date IS DISTINCT FROM c.shift_date
   OR (c.attendance_business_date IS NOT NULL AND c.attendance_business_date IS DISTINCT FROM c.shift_date)
 THEN RAISE EXCEPTION 'ATTENDANCE_SHIFT_IDENTITY_REQUIRED'; END IF;
 earliest:=c.scheduled_start_at-make_interval(mins=>greatest(0,coalesce(
   (rules->>'earlyClockInAllowedMinutes')::integer,(version_rules->>'early_clock_in_allowed_minutes')::integer,0)));
 IF p_checked_in_at IS DISTINCT FROM c.checked_in_at AND
   (p_checked_in_at<earliest OR p_checked_in_at>=c.scheduled_end_at)
 THEN RAISE EXCEPTION 'ATTENDANCE_CORRECTION_OUTSIDE_SELECTED_SHIFT_SCOPE'; END IF;
 departure_bound:=greatest(c.scheduled_end_at,c.latest_normal_clock_out_at,
   (rules->'v2'->>'authorizedEndAt')::timestamptz,(rules->>'expectedEndAt')::timestamptz,
   (rules->>'resolvedScheduleEndAt')::timestamptz)+make_interval(mins=>greatest(0,coalesce(
     (version_rules->>'clock_out_window_after_shift_end_minutes')::integer,0)));
 IF p_checked_out_at IS DISTINCT FROM c.checked_out_at AND p_checked_out_at>departure_bound
 THEN RAISE EXCEPTION 'ATTENDANCE_DEPARTURE_OUTSIDE_SELECTED_SHIFT_SCOPE'; END IF;
 IF EXISTS(SELECT 1 FROM public.staff_shift_checkins x WHERE x.staff_id=c.staff_id AND x.is_test=c.is_test
   AND x.id<>c.id AND x.status IS DISTINCT FROM 'voided' AND x.checked_in_at IS NOT NULL
   AND x.checked_in_at<coalesce(p_checked_out_at,'infinity'::timestamptz)
   AND coalesce(x.checked_out_at,'infinity'::timestamptz)>p_checked_in_at)
 THEN RAISE EXCEPTION 'ATTENDANCE_CORRECTION_OVERLAPPING_RECORD_SCOPE'; END IF;
 IF c.checked_out_at IS NULL AND p_checked_out_at IS NOT NULL THEN
   PERFORM public.recalculate_attendance_clock_out_policy(c.id,now());
   SELECT * INTO c FROM public.staff_shift_checkins WHERE id=c.id;
   IF coalesce((c.attendance_policy_snapshot->>'hasActiveAssignment')::boolean,false)
     OR EXISTS(SELECT 1 FROM public.bookings b WHERE b.branch_id=p_branch_id AND (b.staff_id=c.staff_id OR b.driver_id=c.staff_id)
       AND (b.status='in_progress' OR b.booking_progress_status='in_service'))
     OR EXISTS(SELECT 1 FROM public.cash_sessions x WHERE x.branch_id=p_branch_id AND x.current_custodian_id=c.staff_id AND x.status='open')
   THEN RAISE EXCEPTION 'ATTENDANCE_ACTIVE_WORK_OR_CUSTODY_BLOCKS_DEPARTURE'; END IF;
 END IF;
 SELECT id INTO a FROM public.attendance_corrections x WHERE x.checkin_id=c.id AND x.is_test=p_is_test AND x.status='applied'
   AND x.action_type=p_action AND x.new_values->>'departureVerified'=verify_departure::text
   AND (x.new_values->>'checkedInAt')::timestamptz=p_checked_in_at
   AND (x.new_values->>'checkedOutAt')::timestamptz IS NOT DISTINCT FROM p_checked_out_at ORDER BY x.corrected_at DESC LIMIT 1;
 IF a IS NOT NULL AND c.checked_in_at=p_checked_in_at AND c.checked_out_at IS NOT DISTINCT FROM p_checked_out_at THEN
   RETURN QUERY SELECT true,'replayed','This exact correction is already committed; no duplicate credit or audit was created.',a; RETURN;
 END IF;
 previous:=to_jsonb(c);
 grace:=coalesce((rules->>'lateGraceMinutes')::integer,(version_rules->>'late_grace_minutes')::integer);
 early_grace:=coalesce((rules->>'earlyLeaveThresholdMinutes')::integer,(version_rules->>'early_leave_threshold_minutes')::integer);
 IF grace IS NULL OR early_grace IS NULL THEN RAISE EXCEPTION 'ATTENDANCE_HISTORICAL_POLICY_EVIDENCE_REQUIRED'; END IF;
 out_method:=CASE WHEN verify_departure THEN 'manual_review' ELSE c.clock_out_method END;
 minutes:=CASE WHEN p_checked_out_at IS NULL THEN 0 ELSE greatest(0,round(extract(epoch FROM (p_checked_out_at-p_checked_in_at))/60)::integer) END;
 late_mins:=CASE WHEN p_checked_in_at>c.scheduled_start_at+make_interval(mins=>grace)
   THEN greatest(0,round(extract(epoch FROM (p_checked_in_at-c.scheduled_start_at))/60)::integer) ELSE 0 END;
 early_mins:=CASE WHEN p_checked_out_at IS NULL THEN 0 WHEN c.earliest_normal_clock_out_at IS NOT NULL
   THEN greatest(0,round(extract(epoch FROM (c.earliest_normal_clock_out_at-p_checked_out_at))/60)::integer)
   WHEN p_checked_out_at<c.scheduled_end_at-make_interval(mins=>early_grace)
   THEN greatest(0,round(extract(epoch FROM (c.scheduled_end_at-p_checked_out_at))/60)::integer) ELSE 0 END;
 overtime_mins:=CASE WHEN p_checked_out_at IS NULL OR rules->'v2'->>'version'='2' THEN 0
   ELSE greatest(0,round(extract(epoch FROM (p_checked_out_at-coalesce(c.latest_normal_clock_out_at,c.scheduled_end_at)))/60)::integer) END;
 UPDATE public.staff_shift_checkins SET checked_in_at=p_checked_in_at,checked_out_at=p_checked_out_at,
   status=CASE WHEN p_checked_out_at IS NULL THEN 'checked_in' ELSE 'checked_out' END,
   clock_in_method=CASE WHEN checked_in_at IS DISTINCT FROM p_checked_in_at THEN 'manual_review' ELSE clock_in_method END,
   clock_out_method=out_method,worked_minutes=minutes,
   late_minutes=late_mins,early_leave_minutes=early_mins,overtime_minutes=overtime_mins,
   attendance_status=CASE WHEN late_mins>0 THEN 'late' WHEN early_mins>0 THEN 'early_leave' WHEN overtime_mins>0 THEN 'overtime' ELSE 'present' END,
   provisional_auto_closed_at=CASE WHEN verify_departure THEN NULL ELSE provisional_auto_closed_at END,
   clock_out_confirmation_required=CASE WHEN verify_departure THEN false ELSE clock_out_confirmation_required END,
   actual_clock_out_reconciled_at=CASE WHEN verify_departure THEN now() ELSE actual_clock_out_reconciled_at END,
   updated_at=now() WHERE id=c.id;
 -- Existing credit trigger owns credited time; original historical policy snapshot is retained.
 resolved:=public.reconcile_attendance_related_exceptions(c.id,p_actor_staff_id,p_reason);
 INSERT INTO public.attendance_corrections(branch_id,staff_id,checkin_id,exception_id,attendance_date,correction_type,action_type,
   previous_values,new_values,reason,status,requested_by,approved_by,corrected_by,applied_at,corrected_at,is_test)
 VALUES(p_branch_id,c.staff_id,c.id,p_exception_id,c.shift_date,p_action,p_action,jsonb_build_object('attendance',previous,'exception',to_jsonb(e)),
   jsonb_build_object('checkedInAt',p_checked_in_at::text,'checkedOutAt',p_checked_out_at::text,'resolvedExceptionIds',to_jsonb(resolved),
     'departureVerified',verify_departure,'clockOutMethod',out_method,'provisionalDepartureRetained',NOT verify_departure AND c.provisional_auto_closed_at IS NOT NULL),
   p_reason,'applied',p_actor_staff_id,p_actor_staff_id,p_actor_staff_id,now(),now(),p_is_test) RETURNING id INTO a;
 RETURN QUERY SELECT true,'committed',CASE WHEN p_exception_id=ANY(resolved) THEN 'Verified attendance correction committed; cleared causes resolved.'
   ELSE 'Verified attendance correction committed. Independent or missing-evidence issues remain in Review.' END,a;
END $fn$;

CREATE FUNCTION public.apply_attendance_evidence_correction(p_branch_id uuid,p_actor_staff_id uuid,p_exception_id uuid,
 p_staff_id uuid,p_checkin_id uuid,p_scan_at timestamptz,p_action text,p_is_test boolean,p_reason text DEFAULT 'Verified persisted evidence reconciliation')
RETURNS jsonb LANGUAGE plpgsql SET search_path='' SET lock_timeout='750ms' SET statement_timeout='5s' AS $fn$
DECLARE e public.attendance_exceptions%rowtype; c public.staff_shift_checkins%rowtype; q public.qr_scan_events%rowtype;
 expected uuid; resolved uuid[]; result record; original timestamptz;
BEGIN
 PERFORM public.assert_attendance_reconciliation_authority(p_branch_id,p_staff_id,p_actor_staff_id,p_is_test,
   (SELECT shift_date FROM public.staff_shift_checkins WHERE id=p_checkin_id AND branch_id=p_branch_id AND staff_id=p_staff_id AND is_test=p_is_test));
 IF nullif(trim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'ATTENDANCE_CORRECTION_REASON_REQUIRED'; END IF;
 SELECT * INTO STRICT e FROM public.attendance_exceptions WHERE id=p_exception_id AND branch_id=p_branch_id
   AND staff_id=p_staff_id AND is_test=p_is_test FOR UPDATE NOWAIT;
 expected:=coalesce(nullif(e.metadata->>'staleCheckinId','')::uuid,e.checkin_id);
 IF expected IS DISTINCT FROM p_checkin_id THEN RAISE EXCEPTION 'ATTENDANCE_EXCEPTION_RECORD_MISMATCH'; END IF;
 IF e.status<>'open' THEN
   IF e.resolution_action=p_action AND EXISTS(SELECT 1 FROM public.attendance_corrections WHERE exception_id=e.id AND action_type=p_action AND is_test=p_is_test)
   THEN RETURN jsonb_build_object('success',true,'message','This verified correction already committed; reload its result.'); END IF;
   RAISE EXCEPTION 'ATTENDANCE_ISSUE_CHANGED_RELOAD';
 END IF;
 IF p_checkin_id IS NULL THEN RAISE EXCEPTION 'ATTENDANCE_LINKED_RECORD_REQUIRED_USE_SCHEDULE_RECOVERY'; END IF;
 SELECT * INTO STRICT c FROM public.staff_shift_checkins WHERE id=p_checkin_id AND branch_id=p_branch_id AND staff_id=p_staff_id AND is_test=p_is_test FOR UPDATE NOWAIT;
 IF c.status='voided' THEN RAISE EXCEPTION 'ATTENDANCE_VOIDED_RECORD_CANNOT_BE_CORRECTED'; END IF;
 IF p_action IN ('confirm_clock_in','confirm_clock_out') THEN
   SELECT * INTO STRICT q FROM public.qr_scan_events WHERE id=e.scan_event_id AND branch_id=p_branch_id AND staff_id=p_staff_id AND is_test=p_is_test FOR SHARE;
   original:=nullif(q.metadata->>'scannedAt','')::timestamptz;
   IF original IS NULL OR original IS DISTINCT FROM p_scan_at OR original>now() OR q.scan_type IS DISTINCT FROM 'attendance'
     OR q.created_at<original OR q.created_at>original+interval '60 seconds'
     OR (q.checkin_id IS NOT NULL AND q.checkin_id<>c.id)
     OR (e.latest_scan_event_id IS NOT NULL AND e.latest_scan_event_id<>q.id)
   THEN RAISE EXCEPTION 'ATTENDANCE_ORIGINAL_SCAN_MISSING_OR_AMBIGUOUS'; END IF;
   IF p_action='confirm_clock_out' AND (q.action IS DISTINCT FROM 'clock_out' OR q.outcome IS DISTINCT FROM 'success') THEN RAISE EXCEPTION 'ATTENDANCE_VERIFIED_DEPARTURE_REQUIRED'; END IF;
   IF p_action='confirm_clock_in' AND (q.action IS DISTINCT FROM 'clock_in' OR q.outcome IS DISTINCT FROM 'success'
     OR c.clock_in_scan_event_id IS DISTINCT FROM q.id OR q.checkin_id IS DISTINCT FROM c.id OR c.checked_in_at IS DISTINCT FROM original)
   THEN RAISE EXCEPTION 'ATTENDANCE_ARRIVAL_REQUIRES_SCHEDULE_RECONCILIATION'; END IF;
   SELECT * INTO result FROM public.correct_attendance_times_transaction(p_branch_id,p_actor_staff_id,
     CASE WHEN p_action='confirm_clock_in' THEN 'set_manual_clock_in' ELSE 'set_manual_clock_out' END,
     p_reason,c.id,
     CASE WHEN p_action='confirm_clock_in' THEN original ELSE c.checked_in_at END,
     CASE WHEN p_action='confirm_clock_out' THEN original ELSE c.checked_out_at END,NULL,'{}',p_is_test);
   IF result.success IS DISTINCT FROM true THEN RAISE EXCEPTION 'ATTENDANCE_CORRECTION_NOT_COMMITTED'; END IF;
 ELSIF p_action='sync_and_close' THEN
   PERFORM public.recalculate_attendance_clock_out_policy(c.id,now());
 ELSIF p_action='dismiss_invalid' THEN
   IF coalesce(e.metadata->>'internalExceptionType',e.exception_type) NOT IN ('duplicate_scan','duplicate_scan_debounced','request_replayed')
   THEN RAISE EXCEPTION 'ATTENDANCE_ACKNOWLEDGEMENT_CANNOT_RESOLVE_A_GENUINE_ISSUE'; END IF;
 ELSE RAISE EXCEPTION 'ATTENDANCE_ACTION_UNSUPPORTED';
 END IF;
 resolved:=public.reconcile_attendance_related_exceptions(c.id,p_actor_staff_id,p_reason);
 IF NOT (e.id=ANY(resolved)) AND NOT EXISTS(SELECT 1 FROM public.attendance_exceptions WHERE id=e.id AND status='resolved')
 THEN RAISE EXCEPTION 'ATTENDANCE_CAUSE_REMAINS_UNRESOLVED'; END IF;
 UPDATE public.attendance_exceptions SET resolution_action=p_action WHERE id=e.id;
 INSERT INTO public.attendance_corrections(branch_id,staff_id,checkin_id,exception_id,attendance_date,correction_type,action_type,
 previous_values,new_values,reason,status,requested_by,approved_by,corrected_by,applied_at,corrected_at,is_test)
 VALUES(p_branch_id,p_staff_id,c.id,e.id,c.shift_date,'accept_recorded_attendance',p_action,jsonb_build_object('exception',to_jsonb(e)),
 jsonb_build_object('resolvedExceptionIds',resolved,'scanAt',p_scan_at),p_reason,'applied',
 p_actor_staff_id,p_actor_staff_id,p_actor_staff_id,now(),now(),p_is_test);
 RETURN jsonb_build_object('success',true,'message','Verified correction committed; independent issues remain in Review.','resolvedExceptionIds',resolved);
END $fn$;

CREATE FUNCTION public.reconcile_attendance_schedule_issue(p_branch_id uuid,p_staff_id uuid,p_actor_staff_id uuid,
 p_exception_id uuid,p_scan_id uuid,p_checkin_id uuid,p_is_test boolean,p_plan jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' SET lock_timeout='750ms' SET statement_timeout='5s' AS $fn$
DECLARE e public.attendance_exceptions%rowtype; q public.qr_scan_events%rowtype; c public.staff_shift_checkins%rowtype;
 w public.staff_schedules%rowtype; o public.schedule_overrides%rowtype; rules jsonb; original timestamptz;
 start_at timestamptz; end_at timestamptz; day date; tz text; source text; sid uuid; shift text;
 reason text; resolved uuid[]; result record; cid uuid; prior jsonb; late_mins integer; grace integer; request_key text; changed boolean;
 canonical public.qr_scan_events%rowtype; affected text;
BEGIN
 PERFORM public.assert_attendance_reconciliation_authority(p_branch_id,p_staff_id,p_actor_staff_id,p_is_test,(p_plan->>'businessDate')::date);
 -- Prevent a new override/window from invalidating the resolver's witness during this short transaction.
 LOCK TABLE public.staff_schedules,public.schedule_overrides IN SHARE MODE NOWAIT;
 SELECT * INTO STRICT e FROM public.attendance_exceptions WHERE id=p_exception_id AND branch_id=p_branch_id AND staff_id=p_staff_id AND is_test=p_is_test FOR UPDATE NOWAIT;
 SELECT * INTO STRICT q FROM public.qr_scan_events WHERE id=p_scan_id AND branch_id=p_branch_id AND staff_id=p_staff_id AND is_test=p_is_test FOR SHARE;
 -- A same-employee scan is not a substitute for this exception's persisted source.
 IF e.scan_event_id IS NOT NULL AND e.scan_event_id IS DISTINCT FROM q.id
 THEN RAISE EXCEPTION 'ATTENDANCE_ORIGINAL_SCAN_LINKAGE_MISMATCH'; END IF;
 IF e.latest_scan_event_id IS NOT NULL AND e.latest_scan_event_id IS DISTINCT FROM coalesce(e.scan_event_id,q.id)
 THEN RAISE EXCEPTION 'ATTENDANCE_LATEST_SCAN_EVIDENCE_AMBIGUOUS'; END IF;
 IF coalesce(p_checkin_id,e.checkin_id) IS NOT NULL THEN
   SELECT * INTO STRICT c FROM public.staff_shift_checkins WHERE id=coalesce(p_checkin_id,e.checkin_id) AND branch_id=p_branch_id
     AND staff_id=p_staff_id AND is_test=p_is_test FOR UPDATE NOWAIT;
   IF c.status='voided' OR (coalesce(nullif(e.metadata->>'staleCheckinId','')::uuid,e.checkin_id) IS NOT NULL AND
     coalesce(nullif(e.metadata->>'staleCheckinId','')::uuid,e.checkin_id) IS DISTINCT FROM c.id)
   THEN RAISE EXCEPTION 'ATTENDANCE_SHIFT_IDENTITY_MISMATCH'; END IF;
   SELECT * INTO STRICT canonical FROM public.qr_scan_events WHERE id=c.clock_in_scan_event_id AND branch_id=p_branch_id
     AND staff_id=p_staff_id AND is_test=p_is_test FOR SHARE;
   IF canonical.checkin_id IS DISTINCT FROM c.id OR canonical.action IS DISTINCT FROM 'clock_in'
     OR canonical.outcome IS DISTINCT FROM 'success' OR canonical.scan_type IS DISTINCT FROM 'attendance'
     OR (canonical.id IS DISTINCT FROM q.id AND canonical.metadata->>'sourceScanEventId' IS DISTINCT FROM q.id::text)
   THEN RAISE EXCEPTION 'ATTENDANCE_CANONICAL_SCAN_LINKAGE_MISMATCH'; END IF;
   IF e.scan_event_id IS NULL AND (e.checkin_id IS DISTINCT FROM c.id OR q.id IS DISTINCT FROM canonical.id OR q.checkin_id IS DISTINCT FROM c.id)
   THEN RAISE EXCEPTION 'ATTENDANCE_CANONICAL_SCAN_FALLBACK_UNVERIFIED'; END IF;
 ELSIF e.scan_event_id IS DISTINCT FROM q.id OR e.checkin_id IS NOT NULL OR q.checkin_id IS NOT NULL
 THEN RAISE EXCEPTION 'ATTENDANCE_EXISTING_SESSION_REQUIRES_VERIFICATION'; END IF;
 affected:=coalesce(e.metadata->>'staleBusinessDate',e.metadata->>'staleShiftDate',e.metadata->>'attendanceBusinessDate',
   e.metadata->>'shiftDate',e.metadata->>'attendanceDate',c.shift_date::text);
 day:=(p_plan->>'businessDate')::date; tz:=p_plan->>'timezone'; source:=p_plan->>'source'; sid:=(p_plan->>'scheduleId')::uuid;
 shift:=p_plan->>'shiftType'; original:=(p_plan->>'scanAt')::timestamptz; start_at:=(p_plan->>'scheduledStartAt')::timestamptz; end_at:=(p_plan->>'scheduledEndAt')::timestamptz;
 reason:=nullif(trim(p_plan->>'correctionReason'),''); request_key:='schedule-reconcile:'||p_scan_id::text||':'||(p_plan->>'shiftKey');
 IF reason IS NULL OR day IS NULL OR tz IS NULL OR source IS NULL OR sid IS NULL OR shift IS NULL
   OR p_plan->>'shiftKey' IS NULL OR affected IS DISTINCT FROM day::text
   OR original IS NULL OR original>now() OR NOT isfinite(original)
   OR (c.id IS NOT NULL AND (c.shift_date IS DISTINCT FROM day OR c.checked_in_at IS DISTINCT FROM original
     OR (canonical.metadata->>'scannedAt')::timestamptz IS DISTINCT FROM original))
   OR start_at IS NULL OR end_at IS NULL OR end_at<=start_at OR original<start_at-interval '8 hours' OR original>=end_at
   OR q.scan_type IS DISTINCT FROM 'attendance' OR jsonb_typeof(q.metadata) IS DISTINCT FROM 'object'
   OR q.metadata->>'scannedAt' IS NULL OR (q.metadata->>'scannedAt')::timestamptz IS DISTINCT FROM original
   OR (q.metadata->>'attendanceBusinessDate' IS NOT NULL AND q.metadata->>'attendanceBusinessDate' IS DISTINCT FROM day::text)
   OR (((q.action IS NOT DISTINCT FROM 'clock_in' AND q.outcome IS NOT DISTINCT FROM 'success' AND c.id IS NOT NULL) OR
     (q.action IS NOT DISTINCT FROM 'recovery_required' AND q.outcome IS NOT DISTINCT FROM 'exception' AND q.reason_code IN ('missing_schedule','no_schedule'))) IS DISTINCT FROM true)
   OR q.created_at<original OR q.created_at>original+interval '60 seconds'
   OR (e.latest_scan_event_id IS NOT NULL AND e.scan_event_id IS NOT NULL AND e.latest_scan_event_id<>e.scan_event_id)
   OR coalesce(e.metadata->>'staleBusinessDate',e.metadata->>'staleShiftDate',e.metadata->>'attendanceBusinessDate',day::text)<>day::text
 THEN RAISE EXCEPTION 'ATTENDANCE_SCHEDULE_EVIDENCE_MISMATCH'; END IF;
 IF EXISTS(SELECT 1 FROM public.attendance_corrections x WHERE x.branch_id=p_branch_id AND x.staff_id=p_staff_id
     AND (x.exception_id=e.id OR x.new_values->'resolvedExceptionIds' @> jsonb_build_array(e.id)) AND x.is_test=p_is_test
     AND x.new_values->'plan'=p_plan AND
     (nullif(x.previous_values->'exception'->>'checkin_id','')::uuid IS NOT DISTINCT FROM p_checkin_id OR
       x.new_values->>'checkinId'=p_checkin_id::text) AND
     x.new_values->>'recordFingerprint'=(SELECT md5(to_jsonb(z)::text) FROM public.staff_shift_checkins z
       WHERE z.id=coalesce(p_checkin_id,e.checkin_id) AND z.branch_id=p_branch_id AND z.staff_id=p_staff_id AND z.is_test=p_is_test))
 THEN RETURN jsonb_build_object('success',true,'checkinId',coalesce(p_checkin_id,e.checkin_id),'remainingReview',e.status='open',
   'message','This exact reconciliation is already committed; unchanged missing-evidence issues remain in Review.'); END IF;
 IF e.status<>'open' THEN
   RAISE EXCEPTION 'ATTENDANCE_ISSUE_CHANGED_RELOAD';
 END IF;
 IF p_checkin_id IS NOT NULL THEN
   SELECT * INTO STRICT c FROM public.staff_shift_checkins WHERE id=p_checkin_id AND branch_id=p_branch_id AND staff_id=p_staff_id AND is_test=p_is_test FOR UPDATE NOWAIT;
   IF c.shift_date IS DISTINCT FROM day OR c.shift_type IS DISTINCT FROM shift OR c.checked_in_at IS DISTINCT FROM original OR c.status='voided' OR
     (e.checkin_id IS NOT NULL AND e.checkin_id<>c.id) OR (q.checkin_id IS NOT NULL AND q.checkin_id<>c.id)
   THEN RAISE EXCEPTION 'ATTENDANCE_SHIFT_IDENTITY_MISMATCH'; END IF;
 ELSIF e.checkin_id IS NOT NULL OR q.checkin_id IS NOT NULL THEN RAISE EXCEPTION 'ATTENDANCE_EXISTING_SESSION_REQUIRES_VERIFICATION';
 END IF;
 PERFORM 1 FROM public.staff_devices d WHERE d.id=q.device_id AND d.staff_id=p_staff_id AND d.branch_id=p_branch_id AND d.status='active' AND d.security_state='clear' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ATTENDANCE_DEVICE_REQUIRES_REVIEW'; END IF;
 PERFORM 1 FROM public.qr_points x WHERE x.id=q.qr_point_id AND x.branch_id=p_branch_id AND x.is_active AND x.point_type='attendance' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ATTENDANCE_QR_REQUIRES_REVIEW'; END IF;
 IF source='individual' THEN
   SELECT * INTO STRICT w FROM public.staff_schedules WHERE id=sid AND staff_id=p_staff_id AND is_active FOR SHARE;
   IF w.day_of_week IS DISTINCT FROM extract(dow FROM day)::integer OR EXISTS(SELECT 1 FROM public.schedule_overrides WHERE staff_id=p_staff_id AND override_date=day)
     OR w.shift_type IS DISTINCT FROM shift OR w.start_time IS DISTINCT FROM (p_plan->>'startTime')::time OR w.end_time IS DISTINCT FROM (p_plan->>'endTime')::time
     OR coalesce(w.ends_next_day,w.end_time<=w.start_time) IS DISTINCT FROM coalesce((p_plan->>'endsNextDay')::boolean,false)
     OR EXISTS(SELECT 1 FROM public.staff_schedules z WHERE z.staff_id=p_staff_id AND z.day_of_week=w.day_of_week AND z.is_active AND z.id<>w.id
       AND tsrange(day+z.start_time,(day+CASE WHEN coalesce(z.ends_next_day,z.end_time<=z.start_time) THEN 1 ELSE 0 END)+z.end_time,'[)')
        && tsrange(day+w.start_time,(day+CASE WHEN coalesce(w.ends_next_day,w.end_time<=w.start_time) THEN 1 ELSE 0 END)+w.end_time,'[)'))
   THEN RAISE EXCEPTION 'ATTENDANCE_EFFECTIVE_SCHEDULE_CHANGED'; END IF;
 ELSIF source='override' THEN
   SELECT * INTO STRICT o FROM public.schedule_overrides WHERE id=sid AND staff_id=p_staff_id AND override_date=day FOR SHARE;
   IF o.is_day_off IS DISTINCT FROM false OR o.shift_type IS DISTINCT FROM shift OR o.start_time IS DISTINCT FROM (p_plan->>'startTime')::time OR o.end_time IS DISTINCT FROM (p_plan->>'endTime')::time
     OR coalesce(o.ends_next_day,o.end_time<=o.start_time) IS DISTINCT FROM coalesce((p_plan->>'endsNextDay')::boolean,false)
   THEN RAISE EXCEPTION 'ATTENDANCE_EFFECTIVE_SCHEDULE_CHANGED'; END IF;
 ELSE RAISE EXCEPTION 'ATTENDANCE_EFFECTIVE_SCHEDULE_REQUIRED'; END IF;
 IF start_at IS DISTINCT FROM ((day+(p_plan->>'startTime')::time) AT TIME ZONE tz) OR
   end_at IS DISTINCT FROM (((day+CASE WHEN coalesce((p_plan->>'endsNextDay')::boolean,false) THEN 1 ELSE 0 END)+(p_plan->>'endTime')::time) AT TIME ZONE tz)
 THEN RAISE EXCEPTION 'ATTENDANCE_OVERNIGHT_WINDOW_MISMATCH'; END IF;
 SELECT to_jsonb(a) INTO rules FROM public.attendance_settings a WHERE a.branch_id=p_branch_id;
 rules:=rules||coalesce((SELECT v.rule_values FROM public.attendance_rule_versions v WHERE v.branch_id=p_branch_id AND v.effective_from<=original ORDER BY v.effective_from DESC LIMIT 1),'{}');
 IF rules->>'timezone' IS DISTINCT FROM tz OR coalesce(rules->>'attendance_day_boundary','06:00:00') IS DISTINCT FROM p_plan->>'dayBoundary'
 THEN RAISE EXCEPTION 'ATTENDANCE_POLICY_CHANGED'; END IF;
 IF day<>((now() AT TIME ZONE tz)-((p_plan->>'dayBoundary')::time-time '00:00'))::date AND coalesce((p_plan->>'historical')::boolean,false) IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'ATTENDANCE_HISTORICAL_SCOPE_REQUIRES_EXPLICIT_CORRECTION'; END IF;
 IF end_at<=now() AND (c.id IS NULL OR c.checked_out_at IS NULL) THEN RAISE EXCEPTION 'ATTENDANCE_ENDED_SHIFT_REQUIRES_VERIFIED_DEPARTURE'; END IF;
 grace:=coalesce((c.attendance_policy_snapshot->>'lateGraceMinutes')::integer,(rules->>'late_grace_minutes')::integer,0);
 late_mins:=CASE WHEN original>start_at+make_interval(mins=>grace) THEN greatest(0,round(extract(epoch FROM (original-start_at))/60)::integer) ELSE 0 END;
 prior:=jsonb_build_object('exception',to_jsonb(e),'attendance',to_jsonb(c));
 IF c.id IS NULL THEN
   IF q.action<>'recovery_required' OR q.reason_code<>'missing_schedule' OR q.outcome<>'exception'
     OR EXISTS(SELECT 1 FROM public.staff_shift_checkins x WHERE x.staff_id=p_staff_id AND x.is_test IS NOT DISTINCT FROM p_is_test AND x.status IS DISTINCT FROM 'voided'
       AND (x.clock_in_scan_event_id=q.id OR x.shift_instance_key=p_plan->>'shiftKey' OR (x.checked_out_at IS NULL AND x.status='checked_in')))
   THEN RAISE EXCEPTION 'ATTENDANCE_NEW_SESSION_CONFLICT_OR_AMBIGUOUS_SCAN'; END IF;
   IF EXISTS(SELECT 1 FROM public.staff_shift_checkins x WHERE x.staff_id=p_staff_id AND x.is_test IS NOT DISTINCT FROM p_is_test
     AND x.status IS DISTINCT FROM 'voided' AND x.checked_in_at IS NOT NULL
     AND x.checked_in_at<'infinity'::timestamptz AND coalesce(x.checked_out_at,'infinity'::timestamptz)>original)
   THEN RAISE EXCEPTION 'ATTENDANCE_CORRECTION_OVERLAPPING_RECORD_SCOPE'; END IF;
   SELECT * INTO result FROM public.commit_attendance_scan_transaction(
     p_request_id=>request_key,p_branch_id=>p_branch_id,p_qr_point_id=>q.qr_point_id,p_staff_id=>p_staff_id,p_device_id=>q.device_id,
     p_scan_type=>'attendance',p_action=>'clock_in',p_outcome=>'success',
     p_reason_code=>CASE WHEN late_mins>0 THEN 'late_clock_in' ELSE 'clock_in' END,
     p_message=>'Original QR arrival recovered after verified schedule correction.',
     p_metadata=>jsonb_build_object('source','schedule_auto_recovery','sourceScanEventId',q.id,'scannedAt',original,'attendanceBusinessDate',day,'actorStaffId',p_actor_staff_id),
     p_is_test=>p_is_test,p_public_result=>jsonb_build_object('ok',true,'outcome','success'),
     p_checkin_insert=>jsonb_build_object('shift_date',day,'shift_type',shift,'shift_instance_key',p_plan->>'shiftKey','checked_in_at',original,
       'status','checked_in','clock_in_method','qr','scheduled_start_at',start_at,'scheduled_end_at',end_at,
       'schedule_source',CASE WHEN source='individual' THEN 'weekly' ELSE 'override' END,'schedule_source_id',sid,
       'branch_timezone',tz,'attendance_business_date',day,'late_minutes',late_mins,
       'attendance_status',CASE WHEN late_mins>0 THEN 'late' ELSE 'present' END,'exception_state','none','notes',reason),p_device_scan_type=>NULL::text);
   IF result.success IS DISTINCT FROM true OR result.checkin_id IS NULL THEN RAISE EXCEPTION 'ATTENDANCE_RECOVERY_NOT_COMMITTED'; END IF;
   cid:=result.checkin_id;
 ELSE
   cid:=c.id;
   IF EXISTS(SELECT 1 FROM public.staff_shift_checkins x WHERE x.staff_id=p_staff_id AND x.is_test IS NOT DISTINCT FROM p_is_test
     AND x.id<>cid AND x.status IS DISTINCT FROM 'voided' AND x.checked_in_at IS NOT NULL
     AND x.checked_in_at<coalesce(c.checked_out_at,'infinity'::timestamptz)
     AND coalesce(x.checked_out_at,'infinity'::timestamptz)>c.checked_in_at)
   THEN RAISE EXCEPTION 'ATTENDANCE_CORRECTION_OVERLAPPING_RECORD_SCOPE'; END IF;
   changed:=c.scheduled_start_at IS DISTINCT FROM start_at OR c.scheduled_end_at IS DISTINCT FROM end_at
     OR c.schedule_source_id IS DISTINCT FROM sid::text
     OR c.schedule_source IS DISTINCT FROM CASE WHEN source='individual' THEN 'weekly' ELSE 'override' END
     OR c.shift_instance_key IS DISTINCT FROM (p_plan->>'shiftKey');
   IF changed THEN
     UPDATE public.staff_shift_checkins SET scheduled_start_at=start_at,scheduled_end_at=end_at,
       schedule_source=CASE WHEN source='individual' THEN 'weekly' ELSE 'override' END,schedule_source_id=sid::text,
       shift_instance_key=p_plan->>'shiftKey',late_minutes=late_mins,updated_at=now() WHERE id=cid;
   END IF;
 END IF;
 UPDATE public.attendance_exceptions SET checkin_id=cid,scan_event_id=coalesce(scan_event_id,q.id),metadata=coalesce(metadata,'{}')||jsonb_build_object('scheduleReconciliation',
   jsonb_build_object('recordId',cid,'sourceScanId',q.id,'scheduleId',sid,'startAt',start_at,'endAt',end_at))
 WHERE id=e.id AND status='open';
 -- Preserve closed historical policy snapshots; the existing credit trigger recalculates from that snapshot.
 IF c.id IS NULL OR c.checked_out_at IS NULL THEN PERFORM public.recalculate_attendance_clock_out_policy(cid,now()); END IF;
 resolved:=public.reconcile_attendance_related_exceptions(cid,p_actor_staff_id,reason);
 INSERT INTO public.attendance_corrections(branch_id,staff_id,checkin_id,exception_id,attendance_date,correction_type,action_type,
 scan_event_ids,previous_values,new_values,reason,status,requested_by,approved_by,corrected_by,applied_at,corrected_at,is_test)
 VALUES(p_branch_id,p_staff_id,cid,e.id,day,'accept_recorded_attendance','accept_recorded_attendance',jsonb_build_array(q.id),prior,
 jsonb_build_object('shiftKey',p_plan->>'shiftKey','sourceScanEventId',q.id,'resolvedExceptionIds',resolved,'scheduleId',sid,'plan',p_plan,'checkinId',cid,
   'recordFingerprint',(SELECT md5(to_jsonb(z)::text) FROM public.staff_shift_checkins z WHERE z.id=cid)),
 reason,'applied',p_actor_staff_id,p_actor_staff_id,p_actor_staff_id,now(),now(),p_is_test);
 RETURN jsonb_build_object('success',true,'checkinId',cid,'resolvedExceptionIds',resolved,
 'remainingReview',EXISTS(SELECT 1 FROM public.attendance_exceptions WHERE id=e.id AND status='open'),
 'message','Attendance schedule reconciled from original evidence. Genuine timing, provisional closure and independent problems remain visible.');
END $fn$;

-- No client role can invoke these privileged correction contracts directly.
REVOKE ALL ON FUNCTION public.assert_attendance_reconciliation_authority(uuid,uuid,uuid,boolean,date),
 public.attendance_reconciliation_window_matches(uuid),
 public.attendance_exception_cause_cleared(uuid,uuid),public.reconcile_attendance_related_exceptions(uuid,uuid,text),
 public.apply_attendance_evidence_correction(uuid,uuid,uuid,uuid,uuid,timestamptz,text,boolean,text),
 public.reconcile_attendance_schedule_issue(uuid,uuid,uuid,uuid,uuid,uuid,boolean,jsonb),
 public.correct_attendance_times_transaction(uuid,uuid,text,text,uuid,timestamptz,timestamptz,uuid,jsonb,boolean)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.assert_attendance_reconciliation_authority(uuid,uuid,uuid,boolean,date),
 public.attendance_reconciliation_window_matches(uuid),
 public.attendance_exception_cause_cleared(uuid,uuid),public.reconcile_attendance_related_exceptions(uuid,uuid,text),
 public.apply_attendance_evidence_correction(uuid,uuid,uuid,uuid,uuid,timestamptz,text,boolean,text),
 public.reconcile_attendance_schedule_issue(uuid,uuid,uuid,uuid,uuid,uuid,boolean,jsonb),
 public.correct_attendance_times_transaction(uuid,uuid,text,text,uuid,timestamptz,timestamptz,uuid,jsonb,boolean)
 TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
