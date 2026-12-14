# CRM attendance index maintenance — 2026-12-14

## REPOSITORY-RECORDED PRODUCTION EVIDENCE

Target: CradleHub Web production Supabase. Authorized database performance maintenance, not a new feature or Desktop change.

Base: d4a4d11457e2e4fe6602d641f7b09726a1df6634.

Applied migration: 20261214080509_crm_attendance_duplicate_index_cleanup, recorded by the live migration ledger. The SQL file in this PR is retrieved from the applied statement, not a newly invented version. Do not replay this migration on the already-corrected production database; do not bulk push or mark older local migrations applied. Its timestamp predates a repository migration; preserve the recorded version and reconcile history independently if needed.

## Before and after

Production catalog inspection: both index pairs were valid nonunique btree indexes with identical columns, ordering, opclasses, collation, expressions, predicates, tablespace and options. Neither dropped index backed a constraint, served as replica identity or cluster index, or had inbound catalog dependencies. No references were found in public/private function bodies; GitHub search returned no matches but is not a comprehensive source scan.

| Table | Removed | Retained | Cumulative scans removed / retained |
| --- | --- | --- | --- |
| attendance_exceptions | attendance_exceptions_branch_status_idx | idx_attendance_exceptions_branch_status_detected | 305 / 4690 |
| qr_scan_events | idx_qr_scan_events_branch_created | qr_scan_events_branch_created_idx | 8022 / 13891 |

Removed index sizes: 163840 + 147456 bytes = 311296 bytes. Migration guards catalog equivalence, dependencies and retained index validity, acquires table locks with 1-second lock timeout, uses RESTRICT, and makes no business-row or policy changes.

Direct live SQL and advisor verification:
- Both retained indexes valid and ready; both duplicate names absent.
- Counts before/after: attendance exceptions 2/2, QR scan events 18/18.
- RLS enabled both before and after; policy counts 2 and 3; policy fingerprints unchanged.
- No lock waiters or idle-in-transaction sessions in post-change sample.
- Performance advisor completed: duplicate-index warnings 2 -> 0; remaining RLS initialization-plan findings 12, multiple permissive-policy findings 108.
- Applied version verified in supabase_migrations.schema_migrations.

These checks establish index cleanup, not end-to-end improvement. No authenticated browser/role mutation regression test or production latency measurement was performed in this pass. The retained equivalent indexes and unchanged policy definitions preserve the existing database access paths. Further RLS work needs an isolated authorization matrix and review, not broad policy rewriting. No compute changes or historical migration repair.

## Rollback

If independently justified and authorized, recreate the original indexes in a low-traffic window, preferably using separate nontransactional CREATE INDEX CONCURRENTLY statements supported by PostgreSQL. Do not execute these as part of normal deployment; they intentionally restore duplicate maintenance.

```sql
CREATE INDEX CONCURRENTLY attendance_exceptions_branch_status_idx
ON public.attendance_exceptions USING btree (branch_id, status, detected_at DESC);
CREATE INDEX CONCURRENTLY idx_qr_scan_events_branch_created
ON public.qr_scan_events USING btree (branch_id, created_at DESC);
```

Check both recreated index definitions and validity, rerun the advisor, and record any rollback as a new authorized change. Do not delete or falsify migration ledger records.

## Review gate

Repository reconciliation only; migration already applied under the owner's direct database maintenance request. Independent review and owner approval before merging the record. No application source changes, no additional production deployment or migrations authorized by this PR.
