-- Complete active service sessions as soon as their countdown finishes (session_due_at <= v_now)
-- instead of waiting an extra 15-minute grace period, and ensure pg_cron processes due sessions every minute.

CREATE OR REPLACE FUNCTION public.complete_due_service_sessions(p_limit integer DEFAULT 100)
 RETURNS TABLE(booking_id uuid, branch_id uuid, completed_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
        (b.session_due_at IS NOT NULL AND b.session_due_at <= v_now)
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
      'Auto-completed due service session when countdown finished'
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
$function$;

DO $$
DECLARE
  v_job_id bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    FOR v_job_id IN
      SELECT jobid FROM cron.job WHERE jobname = 'service-session-auto-complete'
    LOOP
      PERFORM cron.unschedule(v_job_id);
    END LOOP;
    PERFORM cron.schedule(
      'service-session-auto-complete',
      '* * * * *',
      'select public.complete_due_service_sessions(100);'
    );
  END IF;
END;
$$;
