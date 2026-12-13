# Attendance intelligent reconciliation — local implementation review

Date: 13 December 2026, Asia/Singapore. **Local implementation gates passed; production activation is not authorized.**

## Authorization and baseline

The owner authorized ATT-01–08 as one Attendance stabilization stage and designated this agent as the sole implementation writer. Existing Attendance, Booking, Notification and Cradle Live PowerShell corrections were inspected and retained. The latest instruction prohibits commits, merges, pushes, deployments and production mutations without separate authorization.

- Repository: `E:\cradlehub`; branch: `fix/attendance-schedule-auto-recovery`.
- Base and unchanged local/remote HEAD: `4ed92f0abb1a408dd834d0df13b613c81bd967bc`.
- Accepted remote main: `1037909c15b1e0bc802982cb4163c67a2a007157`; it is an ancestor of HEAD.
- This implementation is **uncommitted working-tree content**, not a newly published candidate SHA.
- Authenticated GitHub read confirmed PR #119 OPEN/DRAFT, matching HEAD, auto-merge absent. No GitHub mutation was performed.
- Recovery material, `.gate32-release-476bedbf/`, 13 stashes and 57 existing worktrees were preserved. No new branch/worktree, cleanup, dependency change or environment-file modification was required.

## Reconciliation of existing work

Completed PowerShell work retained: timing-only exception actionability, extreme-lateness highlighting, scan eligibility/intent corrections, live working-shift presentation, notification/toast consistency, Cradle Live presentation isolation, service transition and driver-arrival notifications, and Booking/navigation corrections. Existing multi-guest booking tests were included in consolidated verification. These implementations were not restarted or replaced.

Partially completed Attendance areas were the source of this stage's remaining work: evidence attribution, safe correction transactions, weekly/dated schedule reconciliation, accurate resolution state, historical Review targeting and History response ordering. Those local paths are now implemented and tested. Extended database behavior remains a draft awaiting independent review and separate target-specific authorization.

## Confirmed defects and corrections

| Severity | Confirmed defect | Implemented behavior |
| --- | --- | --- |
| P0 | Quick Fix could suppress a failed correction and subsequently close its issue. | Scope persisted evidence first; require the atomic correction's actual success; never use an unconditional resolve fallback. Missing database contract fails closed. |
| P1 | Historical issues could borrow another record for the same staff member, today's schedule, or the detection date. | Validate exact record/scan, branch, staff and affected date. Unknown dates remain unknown. Review and one-day corrections target the affected date. |
| P1 | Schedule save and issue resolution were separate operations; one-day overrides lacked the shared recovery path. | Weekly and dated saves invoke common authorized reconciliation, with database-locked schedule witnesses and per-cause issue reevaluation. |
| P1 | An acknowledgement or phone reconnect request could imply that the underlying condition was repaired. | Accept/ignore actions use guarded cause checks; phone recovery stays open awaiting verification. Post-commit follow-up failure is distinguished from a failed database commit. |
| P1 | History requests could complete out of order; draft filters could disagree with loaded/exported evidence. | Ignore obsolete responses, retain the last successfully loaded period, export that validated period. |
| P2 | Generic diagnostic fallbacks inferred intent from insufficient evidence. | Display the failed rule, original scan versus detection, effective configuration source, record linkage, expected/actual result and missing evidence; unknown causes require inspection. |

No staff-only matching, invented scan timestamp, inferred historical departure or fabricated authorization source was introduced.

## Scope of implementation

Attendance service/read-model changes:

- `src/app/(dashboard)/crm/attendance/actions.ts`
- `src/lib/attendance/{quick-fix-service,attendance-correction-service,schedule-recovery-service,schedule-recovery-policy,queries,types,crm-attendance-presenter,crm-review,diagnostic-catalog,review-resolution}.ts`
- `src/lib/actions/crm-schedule-availability.ts`
- `src/lib/operations-center/issue-model.ts`

Attendance UI/consumer changes:

- `src/components/features/attendance/{attendance-correction-modal,crm-attendance-workspace}.tsx`
- `src/components/features/attendance/history/attendance-history-view.tsx`
- `src/components/features/attendance/review/{attendance-issue-summary,attendance-review-view,attendance-schedule-dialog}.tsx`
- `src/components/features/operations-center/operations-center-view.tsx`

New/extended focused evidence includes Quick Fix and review-boundary tests, History ordering/export tests, affected-date schedule-dialog tests, diagnostic/presenter/recovery tests and UI fidelity assertions. Database verification extends the existing `tests/database/attendance-lifecycle-local-test.mjs` using `attendance-reconciliation-cases.mjs` and `fixtures/attendance-reconciliation-contracts.json`. The fixture contains schema/function contracts captured read-only, not production operational rows or credentials. Additional dirty Booking, Notification, Cradle Live, scan/intent and timeline files are preserved pre-existing owner work, not unrelated cleanup by this stage.

## Preserved business rules and limits

- Retain genuine late/early/overtime classifications; timing alone is not an unresolved intervention.
- Validate the original arrival and the uniquely selected effective weekly/override window, including split/overnight attribution. Detect changed or overlapping windows before committing.
- Preserve historical policy snapshots/versions and authorized extensions. Derive timing and credited work from the authoritative database contracts; do not trust caller-supplied credit metrics.
- Provisional closure is not verified departure. Never reopen an ended historical shift. Historical missing sessions without verified departure/policy evidence remain for supervised correction.
- Existing active-service, cash custody, driver return buffer, cashier closing, attendance eligibility and device/branch authorization controls remain enforced.
- Use the existing effective-attendance-branch resolver and approved assignments for remote eligibility. No delegation system was invented. Automatic schedule recovery remains within the existing schedule-edit scope; unresolved remote schedule authority is reported rather than bypassed.
- Resolve related issues individually. Independent device/branch/credit problems remain open. Replays must not duplicate sessions, credited work or audit entries.
- Reuse existing revalidation, CRM invalidation and optimization reevaluation paths for Attendance, Today, Bookings, Schedule and Staff surfaces. Component/logic checks do not certify physical multi-device delivery.

## Database draft and rollout gate

**NOT APPLIED:** `supabase/migrations/20261213071038_attendance_evidence_reconciliation.sql`.

- SHA-256: `953dfebbb647b4fc33d60c079bf4b7cb58296cc95454ba438c9f3174704e543c`.
- Generated through the installed local Supabase CLI. No historical migration was edited or replayed.
- Adds restricted service-role evidence correction/reconciliation helpers and replaces the existing time-correction function without changing its signature. Public/anon/authenticated execution is revoked for the new helpers.
- Exact existing time-correction definition MD5 guard: `edd733272f4ef028008e36fd50b3a45f`.
- Explicit authorization GUC is an accidental-execution barrier, **not owner approval**. Production needs independent SQL/security review, fresh identity/fingerprint verification and separate owner authorization before use.
- Transactions validate actor, staff, branch, test mode, source scan, target record, schedule witness and historical policy. Staff/record locks and short-lived SHARE locks on `staff_schedules`/`schedule_overrides` serialize witnesses; SHARE locks can briefly block concurrent schedule writes. Principal locks use NOWAIT; some supporting row reads use ordinary SHARE/UPDATE locks. The installation transaction sets lock timeout to 1 second and statement timeout to 10 seconds; these installation settings do not establish runtime RPC timeouts. Runtime timeout/contended-write behavior needs review before production authorization. Contention must return an actionable failure, not a false success.
- Failure/contradiction raises and rolls back the correction. Unresolved independent causes are retained. Audits preserve original evidence and correction reasons.
- New evidence/override behavior fails closed if its RPC is absent. Existing narrow weekly recovery is retained when applicable. Existing manual correction still shares the legacy function name: application publication and approved database installation must be coordinated; this source-only stage is not a production rollout.
- Rollback review: preserve the captured original function definition/ACLs and installed definitions before an authorized installation. Reverting application code does not undo corrected attendance/audit history. Any restoration must be separately reviewed; no destructive rollback or bulk data reversal is supplied or executed.

## Actual verification

Supported runtime: Node 24.24.0, Next.js 16.2.4, TypeScript 5.9.3, Vitest 4.1.5. Normal authenticated filesystem access was necessary: sandbox dependency-resolution failures produced spurious type errors; the final normal-access compiler run passed. The offline frozen dependency check changed neither package manifest nor lockfile.

| Gate | Actual result / environment |
| --- | --- |
| Consolidated relevant application/UI tests | **140 files, 1,117 passed, 0 failed**, Vitest JSON evidence. Includes preserved Booking, Notification and Cradle Live checks plus Attendance/schedule/Staff scan and closing checks. |
| TypeScript | `tsc --noEmit --incremental --tsBuildInfoFile <external evidence cache>`: exit 0, zero diagnostics. |
| ESLint changed/new TS/TSX/MJS | Exit 0, zero errors, 8 warnings: six preserved Booking unused symbols, one preserved Operations Center symbol, one compatibility timezone parameter. |
| New reconciliation transactions | **17 scenarios passed**, actual PostgreSQL 17.6 execution on fresh synthetic **LOCAL** database, no production connection. Includes authorization guard, Sunday/override recovery, historical closed session, overnight attribution, mismatched identifiers, rollback, replay/audit idempotence, provisional closure, related causes, historical credit, authorized extension and existing remote-branch authorization. |
| Existing lifecycle regression | **14 scenarios passed**, fresh synthetic **LOCAL PostgreSQL 17.6**: scan concurrency, overnight and stale recovery, scheduled reminders, home-service/driver buffers, cash handover, authorized release/extension rules and no false automatic completion. |
| Production-mode compilation | `node scripts/ci/isolated-build-fixture.mjs`: exit 0; **169/169** static pages; `LOCAL_READ_ONLY_BUILD_FIXTURE`, 0 rejected requests, 0 network violations, 143.441 seconds. Read-only catalog fixture only; **not a deployable artifact or full Supabase integration certification**. |
| Git scope / whitespace | `git diff --check`: exit 0; accepted main ancestor check passed; local/remote HEAD unchanged. |

Final application command: supported Node invoked `node_modules/vitest/vitest.mjs run <140-file manifest> --maxWorkers=4 --testTimeout=30000 --reporter=json`. The manifest and JSON retain the exact selected files and individual outcomes. The longer timeout was needed for the existing whole-source security scan under disk/worker load; its assertions were not weakened. Earlier outdated UI expectations were aligned to the preserved live timeline and cause-specific correction labels. The final consolidated run is clean.

Evidence directory (outside Git): `C:\Users\eleur\.codex\visualizations\2026\12\12\01a26a10-2491-74e2-9f98-61af66113d3f`:

- `att-final-test-files.txt`, `att-final-vitest.json`, `att-final-vitest.log`
- `att-final-types.log`, `att-final-eslint.log`, `att-production-build.log`
- `att-final-lifecycle-sql.log`; stopped/preserved LOCAL clusters `attendance-lifecycle-WsOcha` (reconciliation) and `attendance-lifecycle-tjSLu5` (lifecycle).
- Preserved original/current working-tree patch evidence; final changed-file hashes in `att-final-working-tree-manifest.json`.

## Current operational diagnosis — read only

Trusted authenticated read-only SQL identified **PRODUCTION Supabase `lsrbwqhvzjfpiabeolkv`**, PostgreSQL 17.6. Queries explicitly used read-only transactions with bounded timeouts. No correction RPC, migration, attendance update, notification or operational write was executed.

Observed snapshot: **28 open non-test exception rows**, affected dates 11–13 December; **20 actionable rows and 8 timing classifications** (6 late, 2 overtime). Six missing-schedule cases were identified; the current effective schedules of the inspected cases had **zero conflicts**. These are current configuration observations, not proof of configuration history at scan time. Other rows include provisional/working-credit reviews and ambiguous or likely closing scans. They must not be relabeled en masse as schedule conflicts or dismissed as timing noise.

The private owner report `ATTENDANCE-CURRENT-REVIEW-DIAGNOSIS-PRIVATE.md` in the external evidence directory contains one entry per issue: staff/date, exact linked record and original scan versus log/detection, current effective configuration/source, failed condition, recommended CRM action, expected reconciliation and remaining evidence requirement. Private staff details were deliberately excluded from this repository report. No bulk resolution, reset or historical correction occurred.

## Remaining acceptance and next permitted action

**Ready for external review of the local implementation, conditional on database review. Not production-complete.**

1. Independently review the migration, authorization predicates, schedule-write contention and captured production fingerprint. Obtain separate target-specific authorization before installation; do not replay migrations.
2. After an authorized deployment/install, verify genuine staff/CRM auth plus Supabase PostgREST/RLS and cross-role branch boundaries. The LOCAL suite executed real SQL with synthetic identities and SQL role denials; it did not run full Supabase Auth/PostgREST end to end.
3. Supervised physical acceptance: original QR arrival → authorized weekly/dated correction → recovered original timestamp/credit → CRM Today/Review/History and Staff refresh; overnight/date targeting; valid remote assignment; authorized work extension; active service/cash custody blocking departure; actual QR/portal departure; phone reconnect verification; independent remaining issue still visible; second workstation refresh; rapid History range changes and CSV export. Use isolated synthetic data where available. Production testing must use genuine authorized work and must not fabricate attendance, bookings or financial transactions.
4. Current historical rows missing verified departure or policy evidence need owner-supervised evidence review; do not invent or auto-open ended shifts. Current read-only findings are a snapshot, not proof that production issues are resolved or automation is healthy end to end.

No fresh live browser, physical device, native Android, deployment-target credential parity or production write verification is claimed. Prior report statements about installed production repairs are **REPOSITORY-RECORDED PRODUCTION EVIDENCE** unless separately supported by this stage's explicit read-only observations. Native and Desktop repositories, recovery material, production operational data and retired Netlify integration were untouched. Stop for external review; no commit, push, merge, deployment or subsequent stage is authorized by this report.
