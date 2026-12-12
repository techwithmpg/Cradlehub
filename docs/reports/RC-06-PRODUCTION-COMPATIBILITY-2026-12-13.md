# RC-06 production compatibility — 2026-12-13

**Verdict: CORRECTION REQUIRED.** Five critical RPC contracts are structurally compatible; one required RPC is absent and two installed writers lack required attendance controls. Candidate production-compatible release-build and authenticated operational acceptance remain unverified. No application change can safely substitute for the missing database safeguards.

## Scope, baseline and evidence boundary

Owner-authorized RC-06 only, in the original `E:\cradlehub` checkout on `fix/attendance-schedule-auto-recovery`. Reviewed base/candidate: `2f7e097d42df463f83e05d064384000b0e6a0364`; application checkpoint: `204eb16c37f72946bc84c2fe0af92832aed68468`; accepted main: `1037909c15b1e0bc802982cb4163c67a2a007157`, confirmed ancestor of HEAD. Origin is `techwithmpg/Cradlehub`. [PR #119](https://github.com/techwithmpg/Cradlehub/pull/119) is open/draft, targets main, auto-merge off. This evidence-only commit follows the reviewed candidate; its publication SHA is verified in the owner response and PR head.

**Live inspection:** 2026-12-13, approximately 01:06–01:25 SGT (2026-12-12 17:06–17:25 UTC), authenticated Supabase/Vercel/GitHub connectors and bounded public HTTP reads. Verified **PRODUCTION** Supabase project `lsrbwqhvzjfpiabeolkv`, name Creadlehub, ap-northeast-1, ACTIVE_HEALTHY, PostgreSQL 17.6. All database queries used explicit READ ONLY transactions, a 10-second statement timeout and 1-second lock timeout; `transaction_read_only=on` was confirmed. Only catalogs, function definitions, non-sensitive settings and bounded aggregate integrity checks were read. No operational RPC was invoked; no customer/staff/financial record payload was exported.

The original repository, nested `.gate32-release-476bedbf`, archive directory and all 57 registered worktree paths are accessible. All 13 stashes remain. No competing repository writer was identified at baseline or publication preflight. No branch/worktree creation, reset, cleanup or historical reconciliation was performed.

## Live deployment and build evidence

| Target                  | Observed evidence                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Vercel project          | `cradlehub`, `prj_JaT7GRruja7vxJ9IvO1wrdYuVHXh`, team `techwithmpg-6128s-projects`; Next.js, Node 24                                                                                 |
| Current PRODUCTION      | `dpl_5e1EAfU93urtS8SuyggCiyFDCWba`, READY, main SHA `1037909c15b1e0bc802982cb4163c67a2a007157`; available build logs say “Build Completed in /vercel/output [2m]”                    |
| Production domains      | Authenticated alias lookup resolves both `cradlewellnessliving.com` and `www.cradlewellnessliving.com` to that deployment; verified domains, apex redirects to www                   |
| Reviewed candidate      | `dpl_4EDEBPx4MhyFqz7MzGFqdpd4CjjE`, preview/target null, exact SHA `2f7e097d42df463f83e05d064384000b0e6a0364`, CANCELED before Next.js compilation                                   |
| Reason for cancellation | Build log executes `[ "$VERCEL_GIT_COMMIT_REF" != "main" ]`; the configured Ignored Build Step returned 0. This is an intentional non-main skip, not a demonstrated compiler failure |

Production READY does not certify this candidate or its operational workflows. No preview override, redeploy, promotion, alias/configuration change or production deployment was initiated.

The unchanged candidate's [exact-head GitHub build run 49000582268](https://github.com/techwithmpg/Cradlehub/actions/runs/49000582268) is completed/success. [SMS QA 49000582232](https://github.com/techwithmpg/Cradlehub/actions/runs/49000582232) is retained from accepted RC-05. Compilation/prerender generated 169/169 static pages through the guarded **LOCAL HTTP fixture — NOT FOR DEPLOYMENT**. This proves compilation only, not Supabase schema/Auth/RLS or real-data behavior.

Build inspection: `package.json` uses the normal `next build`, Next 16.2.4 and Node >=24 <25; `next.config.ts` retains compiler checks, server-action limits, image allowlists and service-worker response headers. Public cached catalog loaders use server-only admin clients for six read dependencies: branches, services, branch_services, public_site_sections, public_site_assets and boutique_products. Browser clients use only public URL/anon configuration; the service-role client imports `server-only`. Runtime secrets remain required; TypeScript non-null assertions are not credential or target validation.

Vercel metadata lists Supabase URL/anon/service-role/project-ref settings for production/preview, plus operational push/mail/Maps settings. Sensitive URL/ref values were not exposed by the connector, so Vercel-to-database target equality and credential consistency remain **UNVERIFIED**, despite independent verification of the intended Supabase target. No secrets were printed or changed. A build using ambient `.env.local` or production service-role credentials was deliberately not run: full read-only enforcement of that execution boundary was not established. Existing deployment/configuration evidence plus the verified fixture is the safe fallback authorized for this stage.

`vercel.json` schedules follow-up, pending-booking, service-transition and native-driver endpoints; these operational handlers were not executed. The legacy `sw.js` unregisters its registration and clears browser caches; staff/push workers handle push and subscription renewal at runtime. Build-time fixture auditing recorded zero write/RPC/notification requests or network violations. Physical push delivery and service-worker/browser upgrade behavior remain operational acceptance items.

## Critical database compatibility matrix

“VERIFIED COMPATIBLE” below means installed SQL, caller contract and inspected dependencies match structurally. It does not claim authenticated production execution or end-to-end acceptance.

| RPC / application caller                                                                         | Result and security assessment                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recover_attendance_after_weekly_schedule`; `src/lib/attendance/schedule-recovery-service.ts`    | **VERIFIED COMPATIBLE.** Saved-window/actor IDs are server-derived. SQL validates operational actor, staff/branch, original QR scan and timestamp evidence, active clear device/QR point, exactly one eligible weekly window, exception state, timezone/day boundary/test mode and V2 policy. Advisory locks, canonical scan commit and post-validation preserve original attendance time, legitimate lateness and existing timing review; conflicts roll back atomically. Returns recovered/checkinId/mode/lateMinutes/timingReviewRetained contract. Service-only boundary. |
| `get_booking_bed_options`; `src/lib/bookings/bed-assignment-server.ts`                           | **VERIFIED COMPATIBLE.** Returns resourceId/bedId/bedNumber/isCurrent/available/reason array. Privileged read stays server-only; CRM caller verifies access and booking scope.                                                                                                                                                                                                                                                                                                                                                                                                |
| `assign_booking_bed`; same server module and CRM booking actions                                 | **VERIFIED COMPATIBLE.** Branch and booking status, resource/bed ownership/capacity, expected updated_at and row lock protect mutation. Returns ok/bookingId/resourceId/bedId. Trigger serializes overlaps and reset buffers; same-attendee exemption requires both attendee IDs non-null. Legacy null assignments do not waive overlap checks.                                                                                                                                                                                                                               |
| `list_cash_handover_candidates`; `handover-drawer-modal.tsx` and `crm-station-control-bar.tsx`   | **NOT INSTALLED — P1.** Expected `(p_branch_id uuid) RETURNS TABLE(id uuid, name text)`. Active browser callers convert RPC errors into empty candidates, blocking recipient selection. Supporting eligibility/shift helpers are also absent.                                                                                                                                                                                                                                                                                                                                 |
| `handover_cash_session_atomic`; `src/lib/cash-flow/cash-flow-actions.ts`                         | **INCOMPATIBLE — P1.** Signature/response match; auth.uid-backed active staff/role/branch checks, distinct custodians, row/advisory locks, idempotent payload comparison, posted-ledger expected cash and immutable handover audit exist. Installed writer omits the repository's incoming-custodian attendance, effective-shift, fresh QR and non-test eligibility checks. A UI restriction cannot secure the authenticated RPC.                                                                                                                                             |
| `start_booking_service_session`; CRM booking operations, staff-portal actions and room QR engine | **INCOMPATIBLE — P1.** Signature/JSON response match. Installed actor/assigned-provider/branch authorization, row lock, closed-state checks, duration and turnover safeguards exist. Required provider attendance lock/check and service-role-only system_recovery restriction are absent. Identity helper does not supply attendance enforcement; authenticated direct RPC access remains.                                                                                                                                                                                   |
| `commit_attendance_portal_clock_out`; staff-portal `clockOutFromStaffPortalAction`               | **VERIFIED COMPATIBLE.** Server derives authenticated user/device hash; SQL validates operational identity, exactly one matching open session, branch/effective assistance, active clear device and eligibility/service policy. Request/staff/row locks, replay handling and evidence audit preserve the canonical transition. Service-only.                                                                                                                                                                                                                                  |
| `assign_home_service_driver_atomic`; `src/lib/home-service/dispatch-operations.ts`               | **VERIFIED COMPATIBLE.** Caller supplies all nine expected keys. SQL derives active operational actor via auth.uid, checks roles/branch, serializes branch and bookings, checks expected status/driver/revision and request replay, validates driver schedule/capacity and atomically updates unified journeys/events.                                                                                                                                                                                                                                                        |

### Exact installed contracts

All seven functions are in public, owned by postgres and return jsonb. Grants below include owner; PUBLIC/anon have no execute on these critical writers/readers. `timestamp with time zone` is timestamptz.

```sql
public.recover_attendance_after_weekly_schedule(p_branch_id uuid, p_staff_id uuid, p_actor_staff_id uuid, p_exception_id uuid, p_scan_id uuid, p_schedule_id uuid, p_business_date date, p_scan_at timestamp with time zone, p_start_at timestamp with time zone, p_end_at timestamp with time zone, p_timezone text, p_day_boundary time without time zone, p_shift_key text, p_is_test boolean, p_v2 boolean) RETURNS jsonb
```

SECURITY INVOKER; search_path: ""; EXECUTE: service_role, postgres; anon: denied. Definition MD5: `4ea3249659f53b7b341c540d7012f1f0`.

```sql
public.get_booking_bed_options(p_booking_id uuid) RETURNS jsonb
```

SECURITY INVOKER; search_path: pg_catalog; EXECUTE: service_role, postgres; anon: denied. Definition MD5: `05f8ea5edd9657a0ece1565e547a6b60`.

```sql
public.assign_booking_bed(p_booking_id uuid, p_branch_id uuid, p_resource_id uuid, p_bed_id uuid, p_expected_updated_at timestamp with time zone) RETURNS jsonb
```

SECURITY INVOKER; search_path: pg_catalog; EXECUTE: service_role, postgres; anon: denied. Definition MD5: `a2ce4047b6dd1a97032a17bfe88e78e3`.

```sql
public.handover_cash_session_atomic(p_session_id uuid, p_incoming_custodian_id uuid, p_counted_cash numeric, p_notes text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text) RETURNS jsonb
```

SECURITY DEFINER; search_path: ""; EXECUTE: authenticated, service_role, postgres; anon: denied. Definition MD5: `6568336eb4c643a3b1b4bdbfcc7a739d`.

```sql
public.start_booking_service_session(p_booking_id uuid, p_source text DEFAULT 'staff_portal'::text, p_actor_staff_id uuid DEFAULT NULL::uuid, p_resource_id uuid DEFAULT NULL::uuid) RETURNS jsonb
```

SECURITY DEFINER; search_path: public, auth, pg_temp; EXECUTE: authenticated, service_role, postgres; anon: denied. Definition MD5: `4d71c5a0e3867745216e0f983a5f9bde`.

```sql
public.commit_attendance_portal_clock_out(p_auth_user_id uuid, p_device_fingerprint_hash text, p_request_id text) RETURNS jsonb
```

SECURITY DEFINER; search_path: pg_catalog, public, extensions; EXECUTE: service_role, postgres; anon: denied. Definition MD5: `a284a414b91f678d3d264c6eb02c2a12`.

```sql
public.assign_home_service_driver_atomic(p_branch_id uuid, p_booking_ids uuid[], p_driver_id uuid DEFAULT NULL::uuid, p_expected_statuses text[] DEFAULT NULL::text[], p_preserve_existing_plan boolean DEFAULT true, p_expected_driver_id uuid DEFAULT NULL::uuid, p_enforce_expected_driver boolean DEFAULT false, p_expected_revisions jsonb DEFAULT NULL::jsonb, p_request_id text DEFAULT NULL::text) RETURNS jsonb
```

SECURITY DEFINER; search_path: ""; EXECUTE: authenticated, service_role, postgres; anon: denied. Definition MD5: `5c298c6a03bebaa0e68ea54e2210f481`.

### Supporting objects and integrity

`branch_resource_beds` exists with RLS, unique(resource_id, bed_number), positive bed numbers and service-role access; anon/authenticated cannot SELECT it or use the private bed schema. `bookings.resource_bed_id` is nullable UUID with bed FK ON DELETE SET NULL. Bed and booking-overlap triggers are enabled. Private trigger code validates active treatment resources/capacity and uses per-resource/date advisory locking; no historical backfill was attempted.

Aggregate snapshot: 13 active treatment resources; zero missing/nonpositive capacities; zero insufficient bed slots; zero future active legacy resource bookings missing a bed. Active archived staff, active merged staff and duplicate active auth-identity groups each count zero. These checks are bounded structural signals, not a complete historical data audit.

## Authoritative migration-ledger evidence

The four RC-04 leads are installed, each with one statement. Checksums are `MD5(array_to_string(statements, E'\n'))` from the production ledger; RPC checksums above use `MD5(pg_get_functiondef(oid))`.

| Version        | Actual migration name                     | Statement-definition MD5           |
| -------------- | ----------------------------------------- | ---------------------------------- |
| 20261211042131 | web_schedule_attendance_auto_recovery     | `4fa84392eb9bb301b6be949bbd7163ba` |
| 20261211062103 | web_persistent_treatment_bed_assignments  | `0a1b3f52d0bb6c1e260f826dca70d806` |
| 20261211062138 | web_bed_conflict_nullable_attendee_safety | `0308440c965e71d0bf28e29f65b4101b` |
| 20261211062648 | web_atomic_bed_assignment_confirmation    | `abf1b733fc5450f756c666852a7680a3` |

Definitions establish the observed recovery and persistent-bed objects, including NULL-safe attendee conflict handling and atomic confirmation. Authoritative catalog/ledger snapshots are retained outside the application repository for this inspection. Restoration/reconciliation of historical migration files remains RC-10.

Other actual ledger versions: `20261002033043_p1_cash_session_close_handover` (older installed cash writer), `20260724133000_repair_exact_service_session_lifecycle`, `20261210041356_attendance_operational_integrity`, and `20261210132808_home_service_driver_assignment_integrity`. The latter two differ from local version IDs `20261210120000` and `20261210140000`; their actual definitions, not version equality, support clock-out/driver compatibility.

Tracked Gate 3 cash eligibility `20261205170000`, Gate 3.2 service attendance `20261205214319` and strict resource eligibility `20261206222459` are absent from the installed ledger and their relevant objects/guards are missing. No ledger repair or bulk replay was performed.

## Configuration, authorization and release prerequisites

| Observed production configuration                                                                                       | Assessment                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CRADLEHUB_ATTENDANCE_V2_ENABLED=true                                                                                    | Active; installed attendance_v2_enabled() returns true. Private control owns_closing=true with enabled_at null; that null timestamp does not disable the installed switch. Recovery dependency is structurally satisfied.                                                                                                        |
| CRADLEHUB_DRIVER_JOURNEYS_ENABLED=true; unified control enabled=true                                                    | Active, compatible assignment contract inspected. Native location, APK distribution and interbranch-assistance flags also true; this does not certify APK distribution or physical navigation.                                                                                                                                   |
| CRADLEHUB_SERVICE_REMINDERS_ENABLED=true; CRADLEHUB_THERAPIST_START_PUSH_ENABLED=true; CRADLEHUB_DISCOUNTS_ENABLED=true | Active configuration observed; production notification delivery not exercised.                                                                                                                                                                                                                                                   |
| CRADLEHUB_SERVICE_ROOM_ELIGIBILITY_ENABLED not listed                                                                   | **INACTIVE BY CONFIGURATION** under candidate default false. branch_service_resources table is absent. Core persistent beds work independently; strict service-to-treatment mapping cannot be certified or enabled until mappings/dependencies are separately approved and verified. Intentional disablement is not established. |
| CRADLEHUB_PENDING_BOOKING_ALERTS_ENABLED not listed                                                                     | Default-off scheduled handler; no delivery guarantee or automatic activation.                                                                                                                                                                                                                                                    |
| DEV_ALLOW_ALL_MODULES=false in production                                                                               | No production development bypass observed; preview sensitive value unverified.                                                                                                                                                                                                                                                   |
| ATTENDANCE_GEOFENCE_MODE=disabled                                                                                       | Observed, not inferred owner acceptance. Two configured branches use Asia/Manila, test mode off, active-service clock-out blocking and CRM closing policies. Generic registered-device-required setting is false in both; recovery/portal SQL still has its own device checks.                                                   |

Role/branch helpers derive authority from active staff rows linked to auth.uid, not client metadata. RLS is enabled on inspected booking, staff, scheduling, attendance/device, cash, financial and notification tables. Owner access, branch-limited management/CRM reads, self/recipient-scoped staff/PWA access and service-only mutation boundaries are present. Booking-order/attendee reads enforce owner or branch-scoped financial roles. Driver/therapist/utility role behavior has not been impersonated in production.

Payment/discount quote, history and canonical posting functions are installed with matching caller signatures, security definer/empty search_path and authenticated/service-only execute. Order-discount operations delegate identity to `discount_private.authorized_actor(uuid)`: auth.uid, active permitted financial role and same branch unless owner are checked. Inspected writers retain locking/idempotency and canonical ledger authority. Existence/definition review does not prove settlement correctness with real accounts.

Two least-privilege questions require owner intent and isolated role testing: `bookings_crm_read_all` permits CRM cross-branch booking reads (also present in tracked SQL), and same-branch cash-session/handover SELECT policies are broader by role than financial_transactions. UI filtering is not a database security boundary. No ad hoc policy/grant expansion or reduction was made. Together with the missing service-start source/attendance controls, these prevent an unconditional security acceptance claim.

## Operational checks, quality and performance

No application, test, dependency, SQL, workflow or runtime configuration changed. Reuse [accepted RC-05 evidence](RC-05-QUALITY-GATES-2026-12-13.md): TypeScript zero diagnostics, ESLint zero errors/40 existing warnings, 4,542 Vitest passes/zero failures/two opt-in Sheets skips, 597 intended files, zero historical checkout contamination, 97 Driver/push tests, five fixture checks and 169/169 fixture-build pages with zero audited network violations.

Additional RC-06 LOCAL fixture/mocked integration run: **exit 0, 265 passed, zero failed/skipped, 21 files, 16.58 seconds including discovery**. Command: external `rc05/run-safe.ps1 -Phase rc06-integrations -TestFiles <21 selected files>`, invoking locked Node 24/Vitest `list --filesOnly --json` then `run --config <external vitest.safe.config.mts> --reporter=json`. JSON contains 83 nested suite groups; actual file count is 21. Selected coverage: attendance recovery/queue authorization/clock-out; bed and booking integrity; individual/group payment commands; exact service lifecycle; driver assignment; cash custody/payment/session/concurrency; Today, Bookings and Cash Flow generation isolation; handover query isolation. Exact invocation and JSON results are retained outside the repository.

The runner scrubbed service credentials, hid private env files, supplied synthetic loopback configuration and blocked network/fetch and unapproved child processes. Tests make no production calls or notifications. Notification/push coverage is retained from accepted RC-05. These are fixture/mock results, not live SQL/Auth/RLS or browser/device acceptance.

No authorized hosted TEST backend was established; LOCAL API 54321 and Docker daemon were stopped, and no usable local PostgreSQL runtime was available. The existing Gate 3 embedded-Postgres harness could not run without its absent pg/runtime dependencies. To close SQL/role acceptance, supply an authorized isolated PostgreSQL/Supabase environment with the inspected schema and synthetic data; run existing cash SQL scenarios plus off-duty/cross-branch/test-mode/replay/concurrent-clock-out/service-start cases. Do not use production or a paid new project as a substitute.

Historical repeated-refresh issues are covered by RC-05 retained-generation/Cash Flow fixes and the passing selected Today/Bookings/Cash Flow tests. Current production runs earlier main, so those corrections are not claimed live. Historical dev stale-module/missing-proxy logs do not establish a production defect; src/proxy.ts exists. No speculative cache/refactor change was made.

Two unauthenticated reads of the verified www domain returned HTTP 200: home TTFB 3.028s/total 4.195s, login TTFB 0.844s/total 1.004s. These single samples include client DNS/TLS/network and cannot isolate server/DB latency or establish a performance percentile. Authenticated Vercel error/fatal aggregate logs for a 30-minute window returned no matching groups; this does not establish operational correctness or absence of errors outside that window. No additional production load was generated. Further operational performance certification belongs to RC-11.

## Required corrections and stopping point

**P1 release blockers, not performed:**

1. Restore the authoritative cash candidate/eligibility helpers and attendance-gated handover contract, preserving existing cash reconciliation, custody audit and idempotency.
2. Restore the canonical service-start provider-attendance lock/check and service-role-only recovery source boundary, preserving exact-session/turnover behavior.
3. Validate these repairs and role boundaries in an authorized isolated database before any separately authorized production forward change.

Use the already tracked definitions as review inputs, not invented SQL or a blind migration replay:

| Review input                                                                    | SHA-256 of current source                                          |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| supabase/migrations/20261205170000_gate3_cash_handover_attendance.sql           | `47cbdcbda07d9fb96a2321f34ac8a65433b7401219c0693444d1fcc1bca3b5b0` |
| supabase/migrations/20261205214319_gate32_service_start_requires_attendance.sql | `45160998e0d0624ffa74d2baf348769cc01acc89b485cf26d6ffa4cf02188ae7` |

Prepare a narrowly reviewed forward repair against captured production definitions, verify dependencies/grants and isolated negative/concurrency cases, then seek separate owner authorization for production execution. Reinspect installed definitions/checksums afterwards. Production SQL/configuration changes and RC-10 reconciliation are outside this publication.

Remaining certification requirements: trusted verification that Vercel URL/ref/credentials resolve to the same intended backend; a candidate release-build path approved independently of the current non-main ignore rule; isolated authenticated operational/role acceptance and review of broad read policies. Strict treatment mapping is an additional gate if that optional feature is required for training. No demonstrated P0; the missing cash candidate RPC and two attendance-guard gaps are the three P1 findings.

**Changed file:** this report only. Publication checks: installed Prettier `--write` and `--check` exit 0 (combined 0.92s); `git diff --cached --check` exit 0; conflict/credential-pattern inspection zero matches; staged scope exactly this report; unstaged tracked diff empty. This checkpoint does not authorize deployment or acceptance of main. No database, production setting, migration, native artifact or Desktop repository changed; no notification sent, Netlify repair or production deployment initiated.

**REPOSITORY-RECORDED PRODUCTION EVIDENCE:** the protected Driver APK SHA-256 remains recorded as `410AD0616E2413ED9333423A4EF8F09C953167BB5E3C285A9F59CA589220A896`. No new APK/certificate/device verification or private signing-key custody claim is made. Recovery material, native source, all worktrees/stashes and Desktop repositories are preserved.

Rollback of this report-only commit requires no schema/data rollback. Any future database repair needs its own owner-reviewed rollback/forward-recovery plan; do not reset or bulk-replay history. Stop for independent RC-06 review with **CORRECTION REQUIRED**. RC-07 corrected-main acceptance remains pending and is not started.
