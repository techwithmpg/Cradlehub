-- Remove only proven, non-constraint duplicate indexes.
-- Retained access paths and all RLS policies remain unchanged.
DO $cleanup$
DECLARE
  pair record;
  keep_oid oid;
  drop_oid oid;
BEGIN
  PERFORM set_config('lock_timeout', '1s', true);
  PERFORM set_config('statement_timeout', '10s', true);
  LOCK TABLE public.attendance_exceptions, public.qr_scan_events IN ACCESS EXCLUSIVE MODE;
  FOR pair IN SELECT * FROM (VALUES
    ('attendance_exceptions', 'idx_attendance_exceptions_branch_status_detected', 'attendance_exceptions_branch_status_idx', '(branch_id, status, detected_at DESC)'),
    ('qr_scan_events', 'qr_scan_events_branch_created_idx', 'idx_qr_scan_events_branch_created', '(branch_id, created_at DESC)')
  ) AS v(table_name, keep_name, drop_name, columns_sql)
  LOOP
    keep_oid := to_regclass(format('public.%I', pair.keep_name));
    drop_oid := to_regclass(format('public.%I', pair.drop_name));
    IF keep_oid IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
      WHERE i.indexrelid=keep_oid
        AND i.indrelid=to_regclass(format('public.%I', pair.table_name))
        AND c.relkind='i' AND i.indisvalid AND i.indisready AND i.indislive
        AND NOT i.indisunique AND NOT i.indisexclusion
        AND pg_get_indexdef(keep_oid)=format('CREATE INDEX %I ON public.%I USING btree %s',pair.keep_name,pair.table_name,pair.columns_sql)
    ) THEN
      RAISE EXCEPTION 'Retained index missing or changed: %', pair.keep_name;
    END IF;
    IF drop_oid IS NULL THEN CONTINUE; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_index a JOIN pg_index b ON b.indexrelid=keep_oid
      JOIN pg_class ca ON ca.oid=a.indexrelid
      JOIN pg_class cb ON cb.oid=b.indexrelid
      WHERE a.indexrelid=drop_oid AND a.indrelid=b.indrelid
        AND ca.relkind='i' AND ca.relam=cb.relam
        AND ca.reltablespace=cb.reltablespace
        AND ca.reloptions IS NOT DISTINCT FROM cb.reloptions
        AND a.indisvalid AND a.indisready AND a.indislive
        AND NOT a.indisunique AND NOT a.indisprimary AND NOT a.indisexclusion
        AND NOT a.indisreplident AND NOT a.indisclustered
        AND a.indnatts=b.indnatts AND a.indnkeyatts=b.indnkeyatts
        AND a.indkey::text=b.indkey::text AND a.indclass::text=b.indclass::text
        AND a.indcollation::text=b.indcollation::text AND a.indoption::text=b.indoption::text
        AND a.indpred IS NULL AND b.indpred IS NULL
        AND a.indexprs IS NULL AND b.indexprs IS NULL
        AND pg_get_indexdef(drop_oid)=format('CREATE INDEX %I ON public.%I USING btree %s',pair.drop_name,pair.table_name,pair.columns_sql)
        AND obj_description(drop_oid,'pg_class') IS NULL
        AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid=drop_oid)
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.refclassid='pg_class'::regclass AND d.refobjid=drop_oid)
    ) THEN
      RAISE EXCEPTION 'Duplicate index safety check failed: %', pair.drop_name;
    END IF;
    EXECUTE format('DROP INDEX public.%I RESTRICT',pair.drop_name);
  END LOOP;
END
$cleanup$;
