# CradleHub Database and Frontend Performance Audit

**Date:** 2026-12-19
**Branch:** owner-authorized local `main`
**Baseline:** `3b40cedd895dd0b8732b46a24ec72c3bc28395f6`
**Database target:** **PRODUCTION** Supabase project `Creadlehub`, ref `lsrbwqhvzjfpiabeolkv`, region `ap-northeast-1`, PostgreSQL 17.6
**Execution boundary:** read-only production inspection and production reads; application-only optimizations on local `main`. No production DDL, RLS, migration-ledger, cron, booking, payment, attendance-scan or other business-data mutation was performed.

## 1. Executive summary

The connected database is small, well cached and not demonstrating lock contention or slow core branch/date queries. Public tables occupy approximately **18 MB including indexes**; the largest public table is approximately **2 MB**. Read-only `EXPLAIN (ANALYZE, BUFFERS)` examples for the audited branch completed in **0.066–4.835 ms**. These results do not support table size or missing indexes as the primary explanation for multi-second CRM navigation.

The largest confirmed application problem is **request multiplication**: page loaders independently request the same snapshot, schedule, staff, service-catalog and readiness data. Intake originally produced **69 requests** and Schedule **58 requests** in the measured read paths. Attendance also processed exception-date schedule evidence through repeated per-date reads.

Implemented local changes:

- share the existing Intake Today snapshot with readiness instead of evaluating it twice;
- share today's Daily Schedule with readiness on both the Schedule page and its refresh API;
- reuse one selected-date override read for Schedule resolution and display;
- share one assignable-service read between setup health and provider readiness;
- batch Attendance schedule/override evidence across all relevant dates;
- load Owner Reports booking and financial pagination concurrently;
- start Owner Overview's dashboard and Attendance feed together only after Owner authorization, using one business date;
- share one CRM Staff mobile identity/date/booking source between Home and Work projections;
- initialize the public booking wizard from one booking-context response instead of a separate branches request plus context request;
- batch eligibility and authoritative commercial-term reads across every attendee for public availability, public booking creation and CRM booking creation, while retaining independent durations and quote-version checks.

In the matched final read-only trace, Intake fell from **69 to 46 requests** and **706,843 to 430,846 response bytes**. Schedule fell from **58 to 46 requests** and **828,828 to 573,652 bytes**. Attendance fell from **31 to 23 requests**, with identical audited result counts. These are direct production-read data-layer results, not a hosted-browser performance guarantee.

The most serious database-adjacent reliability finding is the Attendance V2 cron schedule: both jobs repeatedly fail with **`job startup timeout`**. This is not evidence that the Attendance function body is intrinsically slow. Scheduler/startup configuration and destination capacity need separate investigation before changing SQL.

**No P0 integrity or performance defect was established by the available evidence.** Payment and cash writers already use atomic RPCs and idempotency keys; they were deliberately not rewritten without transactional and replay tests.

## 2. Evidence classes and limitations

This report distinguishes:

| Label | Meaning |
| --- | --- |
| **Confirmed / measured** | Directly observed in source, metadata, query plans or read-only traces. |
| **Confirmed / static** | Source inspection establishes the behavior, but no representative runtime timing was collected. |
| **Candidate** | Metadata identifies a possible optimization; workload and dependency evidence are insufficient for a change. |
| **Implemented / verified locally** | Application code changed and focused tests/type checks passed. |
| **Approval-gated** | Production database, RLS, trigger, index, function, cron or migration-ledger change requiring exact separate approval. |

Important limitations:

- Direct data-layer traces include network/PostgREST time but are not equivalent to hosted browser navigation.
- Production data and load changed between samples. Single-run latency is reported separately from deterministic request and payload reductions.
- CPU, memory and disk-I/O metrics were not exposed by the available connection. They are **unavailable**, not assumed healthy or unhealthy.
- `pg_stat_statements` and table/index statistics are cumulative and may include older workloads. They do not identify the cause of one current page load by themselves.
- No production booking, payment, scan, dispatch mutation or other write was created for testing. Write-latency and peak-concurrency acceptance remain open.
- Calling the public booking-context route directly outside Next.js could not supply its `unstable_cache` runtime context. That partial result was excluded; the public path is mapped statically rather than claimed as measured end to end.

## 3. Complete database architecture inventory

### 3.1 Schemas and relations

The visible non-system inventory contains **177 tables** across application, private, archive and managed Supabase schemas.

| Schema / area | Inventory summary |
| --- | --- |
| `public` | 110 tables, 1,643 columns, 333 foreign keys, 439 indexes, 229 policies; 4 views; 1 sequence; no materialized views found. |
| `attendance_v2_private` | 3 private operational tables. |
| `driver_unified_private` | 5 private journey/dispatch tables. |
| `attendance_reset_archive` | 3 archive tables and 2 sequences. |
| `prelive_backup` | 3 backup tables. |
| Managed schemas | Auth, Storage, Realtime, Cron and other Supabase-managed objects were counted separately and not modified. |

Across the custom application/private/archive schemas, the constraint inventory includes **348 foreign keys**, **120 primary keys**, **61 unique constraints** and **317 check constraints**. No custom enum types were found. Nine extensions are installed. Public relations are ordinary tables rather than partitioned tables; no materialized-view reporting tier exists.

### 3.2 Size, rows, bloat and maintenance

- Public tables total approximately **18 MB**, including indexes.
- The largest public table is approximately **2 MB**.
- The audited dead-tuple counts are small relative to the operational tables; no current bloat emergency is established.
- Recent autoanalyze/autovacuum evidence exists on active operational tables. Some low-activity tables have stale or null maintenance timestamps, which is not itself a performance defect.
- Historical cumulative sequential scans are common on tiny tables such as `bookings`, `cash_sessions` and Attendance private work queues. With current row counts, planner-chosen sequential scans are often appropriate.

The separate Attendance reset archive is materially larger than the active `public.bookings` data, but it is outside the measured operational read paths. Do not repartition active operational tables at their present size.

### 3.3 Connections, locks and cache

At the sampled health check:

- 25 backends were visible: 2 active, 21 idle and 2 with null state.
- No idle-in-transaction clients were reported.
- **0 currently waiting locks** were observed.
- Cumulative cache hit was **100.000%** at the reported precision.
- No conflicts or deadlocks were reported in the inspected database statistics.
- A subsequent active-client check reported 0 other active client backends at that instant.

These are point-in-time observations, not peak-load certification.

### 3.4 Migration history and drift

| Comparison | Count |
| --- | ---: |
| Local migration files | 199 |
| Production ledger entries | 106 |
| Shared versions | 59 |
| Local-only versions | 140 |
| Remote-only versions | 47 |
| Shared-version name mismatches | 0 |
| Duplicate local version numbers | 0 |

This is **confirmed ledger drift**. The live schema must remain authoritative. Do not bulk replay local files, insert ledger rows or mark versions applied merely to make counts match. A future reconciliation must compare individual object definitions and sanctioned release history, then record each decision explicitly.

### 3.5 Functions and RPCs

- **206 custom functions** were inventoried.
- 182 are in `public`.
- **129 are `SECURITY DEFINER`**.
- Only four lack an explicit `search_path`; all four are non-definer functions:
  - `fn_maintain_customer_stats`
  - `fn_on_booking_created`
  - `fn_on_booking_status_changed`
  - `fn_update_updated_at`
- No inventoried custom function body contained a `LOOP` or dynamic `EXECUTE` marker.

The absence of those text markers is not a full proof of optimal SQL. High-impact RPCs still require individual plan and concurrency analysis before modification.

### 3.6 Triggers and dependencies

`public.bookings` has **15 triggers** spanning attendance integration, driver travel, overlap/bed guards, customer statistics, financial reconciliation, notifications and snapshots. This makes booking writes a dependency hub. Removing or combining triggers without behavioral and transaction-latency tests would be unsafe.

`attendance_exceptions` has two `BEFORE UPDATE` triggers calling the same `fn_update_updated_at` function:

- `attendance_exceptions_resolution_updated_at`
- `trg_attendance_exceptions_updated_at`

This is a confirmed duplicate maintenance action and a cleanup candidate, not a demonstrated cause of page latency. Any drop requires exact SQL approval and update-path tests.

### 3.7 Indexes and foreign keys

A metadata comparison found **175 foreign keys without a matching leading-column index** across custom schemas. These are **review candidates only**, not a recommendation to create 175 indexes. Current tables are small and the measured core queries are already fast.

Confirmed duplicate definitions:

- `schedule_overrides(staff_id, override_date)`: non-unique `idx_schedule_overrides_staff_date` overlaps unique `schedule_overrides_staff_id_override_date_key`.
- `staff(auth_user_id) WHERE auth_user_id IS NOT NULL`: non-unique `idx_staff_auth_user_id` overlaps unique `staff_unique_auth_user_id`.

Do not drop either unique/constraint index. The non-unique duplicates require write-path/dependency review and separately approved `DROP INDEX CONCURRENTLY` migration handling if removal is later justified.

Several non-unique indexes have zero historical `idx_scan`, including examples on `qr_scan_events`, `bookings`, `staff.metadata`, cash-flow and payroll objects. Zero cumulative scans alone is not sufficient reason to remove them; statistics reset time, constraints, infrequent critical workflows and current query plans must be checked first.

### 3.8 RLS policies

There are **229 policies on public tables**. Notable permissive-policy stacks include:

- `staff_schedules`: 9 permissive policies, with 2 direct helper-call candidates;
- `branch_resources`: 9 permissive policies, with 5 direct helper-call candidates;
- `blocked_times`: 7 policies;
- `schedule_overrides`: 7 policies.

These stacks are candidates for equivalent consolidated expressions and cached auth/helper evaluation, but only after role/branch/cross-branch authorization equivalence tests. The measured Attendance admin path bypasses RLS through the authorized server admin client, so RLS is not the explanation for that measured path. No policy was weakened, disabled or bypassed by this work.

### 3.9 Realtime and background processing

The `supabase_realtime` publication explicitly contains **21 public tables**, all using default replica identity. A separate messages publication contains one table. Application inspection found branch-scoped listeners, but also multiple independent consumers for overlapping booking, attendance, staff and notification changes.

Cumulative statement evidence includes:

- `realtime.list_changes`: over **8.4 million calls**, mean **7.94 ms**, dominating cumulative execution time;
- `get_available_slots`: about **131,826 calls**, mean **13.41 ms**, maximum **5.90 s**;
- `process_due_attendance_v2`: about **10,188 calls**, mean **307 ms**, maximum **83.16 s**;
- `driver_unified_dispatch`: about **4,852 calls**, mean **416 ms**, maximum **6.77 s**.

These are historical aggregates, not proof of current page-level causation.

## 4. Database dependency map

| Hub | Important dependencies and consumers |
| --- | --- |
| `bookings` | Branches, customers, services, staff/provider, driver, resources, orders/attendees, payment snapshots, attendance/service progress, dispatch, notifications and reports. CRM Intake, Bookings, Schedule, Dispatch, Owner dashboards, public availability and Staff PWA all read this hub. |
| `staff` | Branches, service assignments, schedules, overrides, check-ins, assistance, device grants, notifications, payroll and role/access helpers. |
| `staff_schedules` + `schedule_overrides` | Daily Schedule, availability, public slots, provider PWA, Attendance evidence and readiness. |
| `staff_shift_checkins` + `attendance_exceptions` + `qr_scan_events` | Attendance workspaces, Staff PWA, Today readiness, Owner feed, scan activity and corrections. |
| `booking_orders` + financial summaries + `financial_transactions` + account movements | Intake payment display, checkout, Cash Flow, reconciliation, Owner financial reports and audit evidence. |
| `workflow_tasks` + `workspace_notifications` | Owner/CRM action queues, Utility work and Staff notices/realtime. |
| Private Attendance V2 objects | Due-work processing, reminder delivery and scan lifecycle; invoked by scheduled/background routes rather than ordinary page SQL alone. |
| Private Driver objects | Optional journey projections and dispatch coordination; feature-flagged consumers must remain compatible. |

The architectural concern is not missing relational structure. It is that multiple screen-level aggregators repeatedly hydrate overlapping slices of these hubs.

## 5. Frontend-to-database access map

| Module / workflow | Actual access path | Evidence and performance conclusion |
| --- | --- | --- |
| Public booking initial context | `BookingWizard` → `/api/branches` and `/api/public/booking-context` → branches, branch services/catalog, staff + embedded staff services, assistance and booking rules. | **Static:** initial branch list and booking context both resolve branches; context is `no-store`. Service/staff payload is immediately useful, but branch duplication and repeated policy/catalog work should be reviewed with browser traces. |
| Public availability | `/api/booking/available-slots` → service eligibility and quote resolution → availability functions/RPCs; home service additionally uses `/api/public/dispatch-slots`. | **Static + cumulative SQL:** eligibility, quotes and availability are sequential dependencies in several variants; order mode can resolve quotes per attendee before slot calculation. `get_available_slots` is usually fast historically but has rare high maxima. Do not cache availability unsafely. |
| Public/CRM booking creation | Wizard → online/in-house server actions → rules, eligibility, quotes, duplicate checks, staff/resource/dispatch evaluation, customer RPC and atomic multi-booking creation path. | **Static:** write path has many protection steps and 15 `bookings` triggers. No production write benchmark was performed. Simplification must preserve atomicity, validation, authorization and replay protection. |
| Intake / Today | Page → duty, scan feed and `getCrmTodayOperationalData` → booking queues, Today snapshot, readiness, notifications, locations and hydration. | **Measured:** readiness previously evaluated the entire Today snapshot again. Shared-promise fix implemented. |
| CRM Bookings | Operational loader → bounded booking reads and related hydration; Realtime bridge emits branch/domain invalidations. | **Measured:** 9 requests, 5,260 bytes, 1.208 s baseline / 0.708 s final sample; no application change in this audit. |
| Customers | Tab-specific workspace loader → customer page plus branch customer IDs and aggregate stats; repeat/lapsed/waitlist use separate paths. | **Measured All tab:** 4 requests, 4,990 bytes, 0.900 s baseline / 0.654 s final sample. **Static scaling risk:** branch filtering reads the full distinct `bookings.customer_id` set, and KPI stats read all matching customer rows. |
| Schedule | Page/API → Daily Schedule, staff availability, stats, resources, readiness and scheduling rules. | **Measured:** readiness duplicated Daily Schedule and Today work; selected-date overrides were also read twice. Shared-promise and override-reuse fixes implemented. Historical-date readiness intentionally remains current-day. |
| Staff management / shifts | CRM staff workspace → auth/context, staff/onboarding/assignment and readiness hydration; Staff shift requests → profile then portal action. | **Static:** some identity/context reads repeat across nested loaders. No representative runtime timing was collected. Preserve active/inactive visibility and assistance semantics. |
| Dispatch / home service | Queue loader → dispatch bookings; optional journey/location/map hydration and branch-scoped events. | **Measured empty current queue:** 2 requests, 312 bytes, 0.245 s baseline / 0.222–0.525 s later samples. This does not certify active-map or busy-queue latency. |
| Attendance | Settings → parallel workspace reads → QR/staff mapping → missing evidence hydration → exception schedule evidence. | **Measured:** per-date schedule/override reads produced a serial waterfall. Batched date resolver implemented. Today and evidence schedules remain separate future consolidation candidates. |
| Checkout / payments | CRM checkout/payment actions → validated financial context → atomic order/booking payment RPCs with idempotency keys; Cash Flow reads sessions/accounts/transactions/bookings/orders. | **Measured Cash Flow:** 11 requests, 13,018 bytes, 0.385 s baseline / 1.129 s final sample; no code change. **Static:** replay fields and atomic writers exist. No live payment or replay test was run. |
| Owner Overview | Auth/access → parallel dashboard sources including 30-day bookings and payroll → Attendance scan feed. | **Static:** Attendance feed waits for the dashboard before starting. Dashboard intentionally aggregates broad data; defer noncritical feed/secondary panels before adding caching to operational numbers. |
| Owner Reports | Auth → branches/scope → paginated bookings and financial transactions → in-memory report projections. | **Static + regression tested:** finance pagination previously began only after all booking pages. Both streams now run concurrently, retaining 500-row loops and financial authority rules. |
| Payroll | Owner auth → payroll dashboard → periods, staff, profiles, branches and history in parallel. | **Static:** no current timing evidence supports schema changes or materialized views. |
| Staff Provider PWA | Page profile → provider runtime repeats profile, resolves business date, then loads attendance, schedule and assigned work concurrently. | **Static:** duplicate profile/context work is a candidate for request-scoped sharing. Do not defer assigned-work truth behind stale cache. |
| Staff CRM PWA | Attendance, work and mobile runtime run concurrently; work/runtime independently resolve context/date and query bookings/tasks/exceptions. | **Static:** overlapping identity/date and booking reads can be shared; several user actions still call `router.refresh()`. |
| Driver / Utility PWA | Driver jobs, attendance and optional journeys load concurrently. Utility loads active/completed tasks concurrently, then resources. | **Static:** Utility's resource hydration is a necessary dependent read, but active/completed task projections overlap. Driver active-map and device acceptance remain unmeasured here. |
| Notifications / realtime | Workspace/notification providers and operational bridges subscribe to filtered table changes and domain events. | **Static + cumulative SQL:** overlapping consumers and residual full-page refreshes create invalidation fan-out. Event-driven narrow Intake creation already exists; extend that pattern deliberately rather than globally refreshing every module. |

## 6. Performance investigation and bottleneck findings

### 6.1 Query plans

Read-only production `EXPLAIN (ANALYZE, BUFFERS)` for branch `c1000000-0000-0000-0000-000000000001`, date `2026-12-19`:

| Query | Execution time | Interpretation |
| --- | ---: | --- |
| Bookings by branch/date | 0.066 ms | Not a database bottleneck at current data size. |
| Today's normal staff check-ins, sorted/limited | 1.753 ms | Fast. |
| Open Attendance exceptions | 4.835 ms | Sequential scan over approximately 21 estimated rows; acceptable at this size. |
| Staff schedules for active branch staff/day 6 | 0.506 ms | Fast. |
| Schedule bookings with staff filter | 0.148 ms | Fast. |

The measured problem is therefore primarily **how often and in what sequence the application calls otherwise fast reads**, plus network/server-rendering overhead.

### 6.2 High-frequency and historical work

- `realtime.list_changes` is the clearest cumulative workload hotspot. Review event volume, listener lifetime and filters before increasing publication or subscription scope.
- Attendance cron failures are dominated by startup timeout messages. Investigate scheduled route startup, region/network, function cold start and destination response behavior before rewriting due-work SQL.
- Historical temp usage is high (about **2.216 TB** cumulative), but available statement evidence does not tie it to a current page. Treat it as an investigation lead, not a diagnosis.
- Current lock, cache and table-size evidence does not justify emergency index, partition or connection-pool changes.

## 7. Prioritized findings and roadmap

| Priority | Finding | Status | Proposed optimization / verification |
| --- | --- | --- | --- |
| **P1** | Intake duplicates the Today snapshot through readiness. | **Implemented / measured** | Share the in-flight snapshot. Compare result counts, requests and bytes; hosted authenticated timing still required. |
| **P1** | Schedule duplicates Daily Schedule through readiness and reads selected-date overrides twice. | **Implemented / measured** | Share today's schedule on SSR and API; reuse override rows. Verify historical-date behavior and output parity. |
| **P1** | Attendance exception evidence repeats per-date schedule/override reads. | **Implemented / measured** | Batch all dates and staff. Preserve evidence counts and resolver output. |
| **P1** | Attendance V2 jobs repeatedly fail at startup. | **Confirmed / not fixed** | Inspect scheduler target startup and logs, stagger jobs if contention is proven, and run controlled delivery/due-work acceptance. No cron change without approval. |
| **P2** | Setup health independently loads assignable services for provider readiness. | **Implemented / measured** | Share one assignable-service promise; preserve service issue output. |
| **P2** | Owner Reports runs financial pagination after booking pagination. | **Implemented / regression verified** | Start both streams concurrently. Validate identical totals and both streams starting before completion. |
| **P2** | Customer branch scope and KPI aggregation require broad ID/row downloads. | **Confirmed static scaling risk** | Replace with branch-aware relational filtering/aggregate RPC only after access-equivalence and large-fixture benchmarks. Avoid unbounded `.in(...)` lists. |
| **P2** | Public slot variants repeat eligibility/quote work and order quotes can add sequential attendee work. | **Implemented / regression verified; runtime timing pending** | One batch now validates the union of service IDs and loads each catalog table once for all attendees. Measure a real Next production runtime and TEST-only group writes; never serve stale slots. |
| **P2** | Residual realtime consumers trigger full-page refreshes and overlapping subscriptions. | **Reviewed / conservative behavior retained** | Existing mobile refresh throttling, retained-state eviction and notification API/server reconciliation serve distinct synchronization duties. Do not remove them without generation, reconnect, hidden-tab and authorization tests. |
| **P2** | Owner Overview starts its Attendance feed after dashboard completion. | **Implemented / regression verified** | Both loaders start after one Owner authorization check and share the business date; access-failure and Attendance fallback behavior remain covered. |
| **P2** | Booking writes have a large trigger/protection dependency tree. | **Confirmed static; latency unmeasured** | Benchmark in TEST with realistic concurrent writes, then simplify only demonstrated redundant work. Never remove overlap/payment/authorization guards for speed. |
| **P2** | Migration ledger differs substantially from local history. | **Confirmed** | Create an object-level reconciliation register; do not bulk replay or mark applied. |
| **P2/P3** | Multiple permissive RLS policies and direct helper calls may multiply evaluation work. | **Candidate** | Benchmark authenticated role plans and consolidate only with equivalent permission tests. |
| **P3** | Two duplicate non-unique index definitions and duplicate Attendance update triggers exist. | **Candidate** | Review dependencies/write cost; use concurrent, reversible migrations only with exact approval. |
| **P3** | 175 FKs lack a matching leading-column index. | **Candidate list, not a defect list** | Prioritize only joins/deletes with measured plans and growing data. |
| **P3** | Cron history contains 22,466 rows, about 23.8 MB. | **Observed maintenance opportunity** | Confirm supported Supabase retention procedure and retention requirement before any cleanup. |
| **P3** | No reporting read model or materialized views exist. | **Not currently justified** | Reconsider only when measured report workloads outgrow small live tables; avoid new architecture now. |

## 8. Implemented application changes

### Attendance

- `src/lib/queries/resolved-staff-schedules.ts`
  - added a shared schedule-map builder;
  - added `getResolvedStaffSchedulesForDates`;
  - deduplicates staff/dates and loads weekly rows by relevant weekdays plus overrides by relevant dates;
  - optionally accepts an existing override-row promise to avoid another read.
- `src/lib/attendance/queries.ts`
  - resolves only operational staff involved in open exceptions;
  - replaces serial per-date schedule/override reads with the batched resolver;
  - preserves existing evidence fields.
- `tests/lib/schedule/resolved-staff-schedule-batch.test.ts`
  - proves parity with independent single-date resolution and empty-input behavior.

### Intake, Schedule and readiness

- `src/lib/queries/crm-readiness.ts`
  - accepts optional existing Today snapshot and Daily Schedule promises;
  - preserves existing failure-to-readiness-issue behavior and the ordinary cached entry point.
- `src/lib/queries/crm-today-operational.ts`
  - creates one Today snapshot promise and shares it with readiness.
- `src/app/(dashboard)/crm/schedule/page.tsx`
  - shares Daily Schedule only when the selected date is today;
  - preserves the existing timeline error fallback.
- `src/app/api/crm/schedule/route.ts`
  - applies the same sharing rule to API refreshes.
- `src/lib/queries/schedule.ts`
  - uses one selected-date override query for both resolver input and `current_override` output, including reason/date/time details.
- `src/lib/queries/crm-setup.ts` and `src/lib/services/service-catalog.ts`
  - share one assignable-service promise with provider readiness.

### Owner Reports

- `src/lib/queries/owner-reports.ts`
  - retains independent 500-row pagination for bookings and financial transactions;
  - starts both pagination streams together after branch scope is validated.

### Regression coverage

Updated or added tests cover:

- batched schedule parity;
- one Schedule override read with unchanged display details;
- readiness reuse without duplicate loader calls;
- Intake sharing its snapshot;
- setup-health service sharing;
- canonical Intake output and server-derived branch authorization;
- Owner Reports financial totals and concurrent stream startup.

## 9. Before-and-after measurements

### 9.1 Direct production-read data-layer traces

All listed requests returned HTTP 200. Traces recorded object paths, status, timing, bytes and result counts without printing business records or credentials.

| Module | Before requests | After requests | Request change | Before bytes | After bytes | Before end-to-end | After end-to-end |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Intake | 69 | 46 | **−23 / −33.3%** | 706,843 | 430,846 | 2.342 s | 2.190 s |
| Schedule | 58 | 46 | **−12 / −20.7%** | 828,828 | 573,652 | 2.946 s | 1.977 s |
| Bookings | 9 | 9 | unchanged | 5,260 | 5,260 | 1.208 s | 0.708 s |
| Customers, All tab | 4 | 4 | unchanged | 4,990 | 4,990 | 0.900 s | 0.654 s |
| Dispatch, current empty queue | 2 | 2 | unchanged | 312 | 312 | 0.245 s | 0.525 s |
| Cash Flow | 11 | 11 | unchanged | 13,018 | 13,018 | 0.385 s | 1.129 s |

The Intake and Schedule after columns use the same final trace run. Additional after samples showed Schedule at 1.130 s and 0.993 s; Intake also showed slower/busier samples as live work changed. Therefore only request-count reductions should be treated as structurally deterministic; network timing varies and hosted improvement is not claimed.

The matched traces preserved available business-result counts: Intake queue 1, Bookings 1, Customers page 10 and Dispatch items 0. Schedule's aggregate trace did not expose a comparable result count; unit parity tests cover its resolver and override fields.

### 9.2 Attendance

| Measurement | Before | After |
| --- | ---: | ---: |
| PostgREST requests | 31 | 23 |
| End-to-end trace | 7.56 s | 4.369 s |
| Function execution after import/startup | about 4.4 s | 2.948 s |

Both runs returned:

- 2 normal Attendance records;
- 0 test records;
- 13 open exceptions;
- 69 staff;
- 4 scan events;
- 87 devices;
- 13 evidence rows across 5 dates.

This confirms reduced work with identical audited counts in the sampled state. It does not establish hosted Attendance navigation latency.

### 9.3 Owner Reports

A regression test blocks both booking and financial reads until both have started. The test passes, proving concurrent startup after scope resolution. Existing financial-authority assertions also pass. No production before/after report timing is claimed.

## 10. Verification and release status

Focused final verification:

- **7 Vitest files, 41 tests passed** across Attendance, Schedule, Intake/readiness, setup health and Owner Reports.
- Repository TypeScript `tsc --noEmit` passed after the final application changes.
- Scoped ESLint passed for changed implementation/test files.
- `git diff --check` passed after normalizing the Schedule API's mixed line endings.
- Production-read traces completed with zero failed measured requests.

- `next build --webpack` passed compilation, TypeScript and static generation for all **170 routes**.

No commit, push, deployment, production migration or hosted-performance outcome is claimed by this report.

## 11. Recommended controlled next stages

1. **Authenticated acceptance:** run the local production build with the existing live-read configuration; measure cold and retained navigation for Intake, Schedule, Attendance and Bookings. Do not create production business records.
2. **Cron reliability:** inspect both scheduled destinations and startup behavior, then propose one exact scheduler/configuration change with rollback and due-work/delivery acceptance tests.
3. **Realtime consolidation:** produce an event-to-consumer matrix and replace remaining broad refreshes with narrow, authorized, generation-aware updates. Test hidden/offline/reconnect behavior.
4. **Public booking benchmark:** measure real Next-runtime booking context, single/multi/group availability and TEST-only writes. Share rules/catalog inputs where parity is proven.
5. **Customer scale correction:** replace broad branch ID downloads only after large-fixture benchmarks and RLS-equivalence checks.
6. **Database change review:** consider the two non-unique duplicate indexes and duplicate Attendance trigger only after write-path evidence. Review FK indexes by actual joins/deletes, not by count.
7. **Migration governance:** reconcile object definitions and release provenance incrementally. Never normalize the ledger by replaying unknown local migrations.

## 12. Changes requiring approval

No production SQL is authorized or applied by this audit. Separate exact approval is required for:

- any index creation or removal;
- any RLS/policy/function/trigger modification;
- any cron schedule, destination, secret or configuration change;
- migration-ledger repair or object reconciliation writes;
- retention/cleanup of cron history or archive data;
- any production booking/payment/scan/dispatch write test.

The recommended immediate release action is application-only review of the measured local changes. Database objects should remain unchanged until their individual evidence gates pass.

## 13. Final assessment

CradleHub does **not** need a database rewrite, indiscriminate indexing, table partitioning or a new reporting architecture to address the observed slowness. The highest-value path is simpler: one shared read per logical screen input, fewer serial hydration waves, narrow event-driven updates, and reliable background startup.

The implemented changes reduce redundant work while preserving operational contracts. Further database changes should be justified by measured authenticated workloads and tested in an isolated TEST/STAGING target before exact production approval.


## 14. Follow-up request consolidation and approval-gated cleanup

### 14.1 Additional application changes

- **Owner Overview:** `requireOwnerOverviewAccess()` is the shared authorization boundary. Dashboard and Attendance feed work start concurrently only after it succeeds, with one explicitly computed branch-local business date. Access failure starts neither loader; the existing Attendance fallback remains.
- **CRM Staff mobile Home/Work:** both pages create one shared CRM source. One identity/date/booking read feeds the mobile runtime and Work attention projection without changing the 14-day bounds, branch/status filters, 121-row query limit, 120-row presentation limit, workflow tasks or Attendance exceptions. Wrong operational groups still fail closed before date/booking reads.
- **Public booking initialization:** `/api/public/booking-context` now includes branch address and supplies both the branch list and initial workspace. The wizard no longer calls `/api/branches` on mount. It ignores stale responses, aborts superseded branch reads and does not refetch an automatically selected branch whose context is already loaded.
- **Availability and quote resolution:** `resolveBookingLineQuotesForAttendees` validates all line alignment before reading, deduplicates the union of service IDs, performs one eligibility validation and loads `services` plus active `branch_services` once each. Ordered line results, independent requested durations, deterministic quote versions, stale-version rejection and fail-closed missing/duplicate/error behavior are preserved. The single-attendee API delegates to this batch resolver.
- **Availability routes:** order and multi-service availability use the batch directly instead of an outer eligibility check followed by per-attendee/per-line quote resolvers. The default-duration single-service path remains eligibility-only and gains no quote read. Existing HTTP 400 `service_ineligible` responses are retained.
- **Booking creation:** public multi-booking and CRM in-house creation use the same batch across all attendees. Pricing remains server-derived; atomic RPCs, idempotency, resource/staff assignment, consultation rules, payment handling and commercial snapshots were not rewritten. Existing service-ineligible result contracts are retained.

These changes establish deterministic code-level request consolidation, not a new hosted timing claim. No additional direct production timing was collected for these follow-up paths; their Next-runtime acceptance remains open.

### 14.2 Realtime decision

The remaining mobile retained-tab host already throttles route refreshes and evicts stale background entries. Staff notification actions separately reconcile the notice API, unread count and server-rendered surfaces, with cross-tab and reconnect behavior owned by the notification provider. Those are not interchangeable reads. No broad realtime removal was made; future consolidation requires generation, authorization, hidden/offline and reconnect tests.

### 14.3 Current verification

- **19 focused Vitest files, 191 tests passed**, covering all earlier focused performance tests plus Owner Overview access/concurrency, Staff Home/Work reuse, public wizard initialization, batched quote parity, availability responses, group booking lifecycle, failure diagnostics, atomic writes and driver assignment.
- Final repository `tsc --noEmit` passed after correcting one test-wrapper type error.
- Scoped ESLint passed for every changed TypeScript implementation/test file, including new tests.
- `git diff --check` passed.
- A fresh `next build --webpack` passed compilation, TypeScript and static generation for all **170 routes**.
- Expected diagnostic logging inside failure-path tests does not represent a test failure or production error.

### 14.4 Exact database changes that remain unapplied

The following are **independent proposals**, not one authorized migration bundle. Each requires its own explicit production approval, pre-change object capture and TEST/STAGING verification where available. None was executed.

**A. Remove only the redundant non-unique Schedule Override index.** Keep the unique constraint index `schedule_overrides_staff_id_override_date_key`.

```sql
DROP INDEX CONCURRENTLY public.idx_schedule_overrides_staff_date;
```

**B. Remove only the redundant non-unique Staff auth lookup index.** Keep the unique constraint index `staff_unique_auth_user_id`.

```sql
DROP INDEX CONCURRENTLY public.idx_staff_auth_user_id;
```

Each `DROP INDEX CONCURRENTLY` must run separately outside a transaction. These are write-maintenance/storage cleanups, not demonstrated page-latency fixes. Confirm current plans and dependencies immediately before approval; do not drop either unique/constraint index.

**C. Remove the later duplicate Attendance exception timestamp trigger.** The original `trg_attendance_exceptions_updated_at` remains and continues to set `updated_at` through `fn_update_updated_at`.

```sql
DROP TRIGGER attendance_exceptions_resolution_updated_at
  ON public.attendance_exceptions;
```

Verify one `BEFORE UPDATE` trigger remains and that create/update/resolution behavior and `updated_at` still pass before considering this complete.

**D. Set explicit function search paths.** Read-only inspection confirmed all four zero-argument trigger functions are non-definer and currently have `proconfig = NULL`. Their bodies use unqualified application relations, so `pg_catalog, public` preserves name resolution while making the setting explicit. This is security/maintenance hygiene, not a demonstrated speed improvement.

```sql
ALTER FUNCTION public.fn_maintain_customer_stats()
  SET search_path = pg_catalog, public;
ALTER FUNCTION public.fn_on_booking_created()
  SET search_path = pg_catalog, public;
ALTER FUNCTION public.fn_on_booking_status_changed()
  SET search_path = pg_catalog, public;
ALTER FUNCTION public.fn_update_updated_at()
  SET search_path = pg_catalog, public;
```

Test the associated booking insert/status/customer-stat paths and every `updated_at` trigger before production application. Do not combine these alterations with trigger/index removal without separate approval.

Attendance jobs 7 and 8, RLS consolidation and migration-ledger drift remain outside these proposals. Their current evidence does not justify speculative SQL or scheduler changes.
