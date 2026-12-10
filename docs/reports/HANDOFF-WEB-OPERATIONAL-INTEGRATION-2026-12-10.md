# CradleHub Web — Final Verification, Migration Audit & Operational Integration Handoff

**Program:** Controlled Web Stabilization & Operational Integration  
**Repository:** `techwithmpg/Cradlehub`  
**Local Primary Repository:** `E:\cradlehub` (preserved untouched with `52` uncommitted WIP files on `fix/attendance-duty-handover-intelligence` @ `c96844de1fe460b7d6f9a1ceff602cb17af059dc`)  
**Integration Branch:** `stage/web-operational-integration`  
**Integration Worktree:** `C:\Users\eleur\.gemini\antigravity\worktrees\cradlehub\web_operational_integration`  
**Integration Code HEAD SHA (pre-report commit):** `057982b8bce0e866e9393a5826d8fb7c73adc0aa`  
**Driver Assignment Branch:** `stage/home-service-intake-driver-assignment` (`f36190325e5c96c4aa62263cb7a6c2f6468cce06`)  
**Verified Accepted Remote Baseline (`origin/main`):** `ebea94da82b03a5a1910c76253485109c1b8c7c1`  
**Preserved Local `main` SHA:** `b0182c1617fbf3242d308e4840b8476d9d349687`  
**Database Target (`lsrbwqhvzjfpiabeolkv`):** `PRODUCTION`  
**Vercel Target (`prj_JaT7GRruja7vxJ9IvO1wrdYuVHXh`):** `PRODUCTION` (`dpl_4Xvx9Bpa9yREr54BzxVDokTNd1mc`)  
**Report Date:** `2026-12-10`

## Final Release Review Verdict: `CORRECTION REQUIRED`

All code implementations, candidate regression fixes, formatting checks, TypeScript checks, candidate ESLint checks, Desktop v1 API contract checks, and isolated PostgreSQL 17.11 concurrency/rollback suites pass with **`0` candidate-introduced regressions** across all `4,321` repository Vitest tests relative to `origin/main` (`ebea94da`).

Per Section 12 (*"Do not claim release readiness while mandatory checks remain blocked"*), the overall release verdict is **`CORRECTION REQUIRED`** pending four external environment/deployment actions in a connected interactive owner session:

1. **Connected Production Build & Browser Smoke (`Section 4 & 9`):** `pnpm build` and `git push origin stage/web-operational-integration` are blocked in this sandbox by an HTTPS inspection proxy untrusted root CA (`schannel: SEC_E_UNTRUSTED_ROOT (0x80090325)`), which blocks `next/font/google` (`https://fonts.googleapis.com`) and `github.com`.
2. **Interactive Production Migration Confirmation (`Section 6`):** Controlled application of `supabase/migrations/20261210140000_home_service_driver_assignment_integrity.sql` (`SHA-256: C6C6FC1FBDCBFF007811CC200DC692ACE5EBB7ED84409441F3F6D8874E2F3C51`) via `supabase_mcp` `apply_migration` timed out at `3m0s` (`context deadline exceeded`) before reaching PostgreSQL because `mcp.supabase.com` gates `DROP` DDL (`ALTER COLUMN driver_id DROP NOT NULL` / `DROP FUNCTION IF EXISTS`) on an interactive confirmation prompt unavailable in headless MCP calls. Post-check confirmed `PRODUCTION` (`lsrbwqhvzjfpiabeolkv`) remained **100% untouched** (`88` migrations, `0` locks, `0` data changes).
3. **Missing Vercel Production Native Push Environment Configuration (`Section 7 & 8`):** Read-only inspection of Vercel project `prj_JaT7GRruja7vxJ9IvO1wrdYuVHXh` revealed that `CRADLEHUB_DRIVER_NATIVE_PUSH_ENABLED` and `CRADLEHUB_DRIVER_FCM_SERVICE_ACCOUNT_JSON` are **not configured** in Vercel (`0` entries), causing `POST /api/staff/driver/native-device` to return HTTP `503 native_push_inactive` and keeping `driver_unified_private.devices` at `0` rows for driver `mv`.
4. **Post-Build `local main` Consolidation & Physical `mv` Navigation Test (`Section 10 & 11`):** Local `main` is preserved at `b0182c1617fbf3242d308e4840b8476d9d349687` until the connected `pnpm build` check completes; exact non-destructive merge and physical `mv` acceptance steps are documented below.

---

## 1. WP-00 — Complete Integration Inventory & Worktree Safety Audit

| Implementation | Branch | Base SHA | Head SHA | Review Status | Database Dependency | Integration Decision |
| --- | --- | --- | --- | --- | --- | --- |
| Core Platform, O4 Unified Driver Journeys, Live Map, Staff PWA, Gate 3.1/3.2 code | `origin/main` | — | `ebea94da82b0` | Accepted production baseline | Applied on `PRODUCTION` through `20261208230034` | **Already integrated** (baseline) |
| `WEB-ATT-02` Attendance Operational Integrity, Handover Overlap & Cradle Live Alerts | `fix/attendance-operational-integrity` / local `main` | `ebea94da82b0` | `b0182c1617fb` (`+ 47aa2e44` handover overlap fix) | Reviewed & merged into `stage/web-operational-integration` | `20261210120000_attendance_operational_integrity.sql` **applied on `PRODUCTION` as `20261210041356`** (`ATT-OP-006`) | **Integrated** |
| Staff PWA Profile Completion, System Readiness & CRM/Manager/Owner Visibility (`47` files) | `stage/staff-pwa-profile-readiness` | `b0182c1617fb` | `8bfea3053db8` (on integration branch; original worktree untouched) | Byte-for-byte SHA-256 verified (`47/47` files, `0` mismatches) & independently reviewed | None (reuses authoritative schedule, capability, device & push tables) | **Integrated** |
| Home-Service Booking Modal & Cradle Intake Driver Assignment (`CR-01..CR-09`) | `stage/home-service-intake-driver-assignment` | `ebea94da82b0` | `f36190325e5c` | Independently reviewed (`APPROVED_WITH_CONDITIONS`, all P0/P1/P2 findings & conditions resolved) | **Pending interactive apply:** `20261210140000_home_service_driver_assignment_integrity.sql` | **Integrated** (`057982b8bce0`) |
| Gate 3 CRM Operational Acceptance (diverged WIP) | `fix/gate3-crm-operational-acceptance` | pre-`ebea94da` | `d243230b` (`+17` dirty files) | Superseded/diverged WIP | Legacy Gate 3 local SQL files (`Section 5`) | **Deferred / Outside scope** |
| Staff Integration Audit Docs | `stage/staff-integration-audit-20261126` | pre-`ebea94da` | `26520d7a` | Docs-only branch behind `origin/main` by 34 commits | None | **Deferred / Outside scope** |
| Dirty Uncommitted Worktrees (`E:\cradlehub`, `staff_pwa_profile_readiness`, etc.) | Various | Various | `c96844de` (`52` dirty), `b0182c16` (`47` dirty) | Preserved untouched | Unknown | **Preserved untouched** |

### Worktree Preservation Verification
- `E:\cradlehub`: `fix/attendance-duty-handover-intelligence` @ `c96844de1fe460b7d6f9a1ceff602cb17af059dc` (`52` dirty files intact).
- `C:\Users\eleur\.gemini\antigravity\worktrees\cradlehub\staff_pwa_profile_readiness`: `stage/staff-pwa-profile-readiness` @ `b0182c1617fbf3242d308e4840b8476d9d349687` (`47` dirty files intact).
- `C:\Users\eleur\.gemini\antigravity\worktrees\cradlehub\home_service_intake_driver_assignment`: `stage/home-service-intake-driver-assignment` @ `f36190325e5c96c4aa62263cb7a6c2f6468cce06` (`0` dirty files).
- `C:\Users\eleur\.gemini\antigravity\worktrees\cradlehub\web_operational_integration`: `stage/web-operational-integration` @ `057982b8bce0e866e9393a5826d8fb7c73adc0aa` prior to this report commit (`0` dirty files).

---

## 2. Verification of the 47 Staff PWA & CRM Profile Readiness Files (`Section 2`)

All `47` modified and untracked files from `stage/staff-pwa-profile-readiness` were incorporated at commit `8bfea3053db8f4461b9fecfa97018e5368bad060` without altering the original worktree. Prior to Prettier formatting normalization (`9e982813`), an automated SHA-256 comparison across all `47` paths confirmed **`TOTAL_READINESS_FILES=47, MISMATCHES=0`**.

### Architectural & Security Verification
- **Strict Separation of Profile Completion vs Operational Readiness:** `src/lib/staff/profile-completeness.ts` and `src/lib/staff/staff-readiness-summary.ts` compute dynamic percentage completion strictly over applicable persistent configuration requirements (excluding role-inapplicable items and never penalizing unavailable/offline telemetry), while transient connectivity, browser notification permission, Web Push subscription validity, last delivery telemetry, and trusted/revoked attendance devices are surfaced separately in the Operational Readiness panel.
- **Role-Aware Shared Evaluator Across Surfaces:** Reused identically across Staff PWA (`src/components/features/staff-pwa/staff-profile-readiness-card.tsx`, `basic-staff-more-menu.tsx`, `therapist-more-menu.tsx`, `driver-more-menu.tsx`, `driver-more-content.tsx`), CRM (`crm-staff-workspace.tsx`, `crm-staff-management-tab.tsx`), Manager (`src/app/(dashboard)/manager/staff/`), and Owner (`src/app/(dashboard)/owner/staff/`, `owner-staff-management.tsx`).
- **Mutation-Driven Notification Sync & Role Boundaries:** `src/lib/staff/profile-readiness-notifications.ts` and `src/lib/actions/staff-readiness-actions.ts` synchronize deduplicated per-requirement setup reminders on profile, schedule, capability, device, and push mutations (never during page renders), distinguish staff self-service actions from management-only controls, preserve RLS/branch isolation, and never block attendance or service transitions based on completion percentage.

### Complete 47-File Manifest (`35` Modified, `12` Added)
- **Pages & Routes (`10` modified):** `src/app/(dashboard)/manager/staff/{actions.ts,page.tsx}`, `src/app/(dashboard)/owner/staff/{actions.ts,page.tsx}`, `src/app/(dashboard)/staff-portal/actions.ts`, `src/app/(dashboard)/staff/driver/more/page.tsx`, `src/app/(dashboard)/staff/layout.tsx`, `src/app/(dashboard)/staff/more/page.tsx`, `src/app/(dashboard)/staff/utility/more/page.tsx`, `src/app/api/notifications/push/subscription/route.ts`.
- **CRM, Manager, Owner & Staff PWA Components (`19` modified, `2` added):** `src/components/features/crm/staff/{crm-edit-staff-profile-modal.tsx,crm-staff-management-tab.tsx,crm-staff-workspace-data.ts,crm-staff-workspace.tsx,edit-staff-profile-identity-card.tsx}`, `src/components/features/staff-portal/basic/basic-staff-more-menu.tsx`, `src/components/features/staff-portal/driver/{driver-more-menu.tsx,profile/driver-profile-readiness-card.tsx}`, `src/components/features/staff-portal/therapist/therapist-more-menu.tsx`, `src/components/features/staff-pwa/{driver/driver-more-content.tsx,staff-notifications-provider.tsx,staff-profile-readiness-card.tsx [A]}`, `src/components/features/staff/{owner-staff-management.tsx,staff-branch-section.tsx,staff-filter-bar.tsx,staff-management-utils.ts,staff-management-workspace.tsx,staff-preview-panel.tsx,staff-readiness-panel.tsx [A],staff-table-row.tsx}`.
- **Domain, Schedule, Attendance & Readiness Libraries (`6` modified, `4` added):** `src/lib/actions/{crm-staff-services.ts,staff-readiness-actions.ts [A]}`, `src/lib/attendance/{device-registration.ts,queries.ts}`, `src/lib/queries/crm-staff-workspace.ts`, `src/lib/schedule/schedule-mutations.ts`, `src/lib/staff-pwa/profile-readiness-server.ts [A]`, `src/lib/staff/{profile-completeness.ts,profile-readiness-notifications.ts [A],staff-readiness-server.ts [A],staff-readiness-summary.ts [A]}`.
- **Automated Test Suites (`6` added — `19/19` passing):** `tests/components/staff-pwa/{staff-profile-readiness-card.test.tsx,staff-profile-reminder-toast.test.tsx}`, `tests/components/staff/crm-staff-readiness-ui.test.tsx`, `tests/lib/staff/{profile-completeness-readiness.test.ts,staff-readiness-notifications-and-actions.test.ts,staff-readiness-summary.test.ts}`.

---

## 3. Canonical CRM Today Contract & Candidate Regression Fixes (`Section 3 & 4`)

### 3.1 Canonical CRM Today Contract (`tests/lib/crm/crm-today-operational.test.ts`)
- Updated at `1f9cc9f5` / `5079517b` without weakening assertions:
  - Asserts exact **`57` canonical base keys** on `in_spa` queue rows and explicitly verifies that none of the `5` home-service journey keys leak onto `in_spa` bookings.
  - Asserts exact **`62` canonical keys** (`57` base + `journey_stage`, `journey_locked`, `journey_lock_reason`, `vehicle_journey_id`, `collection_decision`) on `home_service` queue rows.
  - Verifies exact field types and nullability across both active locked journeys (`stage: "delivery_enroute"` -> `journey_locked: true`, non-empty `journey_lock_reason`, UUID `vehicle_journey_id`, `"required"` `collection_decision`) and unassigned home-service rows (`journey_stage: null`, `journey_locked: false`, `journey_lock_reason: null`, `vehicle_journey_id: null`, `collection_decision: null`).
  - Preserves server-derived branch isolation (`refreshCrmTodayOperationalDataAction` ignores client branch overrides).

### 3.2 Candidate Regressions Caught & Fixed During Full Baseline Comparison
Comparing all failing repository tests and all 15 Desktop v1 API test suites head-to-head against unchanged `origin/main` (`ebea94da`) surfaced **two** candidate-introduced regressions, both resolved prior to `057982b8`:
1. **Shared `InhouseBookingOperator` Delegation Contract (`tests/api/desktop-v1-bookings.test.ts` — fixed at `f3619032` / `057982b8`):** `createInhouseBookingMultiAction` (`src/lib/actions/inhouse-booking.ts`) had appended `supabase` to the `operator` object passed to `executeInhouseBookingCreation`, breaking the shared Web/Desktop domain boundary assertion (`18/19` -> `19/19`). Restored the exact 4-field `operator` contract (`{ authUserId, staff, staffRole, isDevBypass }`) in `inhouse-booking.ts` and lazily resolved the cookie-authenticated client inside `inhouse-booking-engine.ts` only when `operator.supabase` is omitted on a home-service driver assignment.
2. **60-Minute Relief Handover Overlap Detection (`src/lib/queries/front-desk-duty-contract.ts` — fixed at `47aa2e44`):** `WEB-ATT-02`'s parallel-shift toast suppression (`effectiveEnd - nowMinute <= 30`) inadvertently suppressed legitimate 1-hour opening/closing relief handover overlaps (`09:00–15:00` handing off to `14:00–22:00` at `13:50`, `4/5` -> `5/5`). Added `isReliefHandoverOverlap` (`incomingStart > custodianStart`, `scheduledOverlapMinutes <= 60`, `custodianEffectiveEnd - nowMinute <= 75`) so both 1-hour relief handovers and multi-hour parallel CSR shift suppression (`web-att-02-handover-isolation.test.ts` `3/3`, `web-att-02-regressions.test.ts` `4/4`) pass simultaneously.

---

## 4. Complete Repository Quality Gates & Comparative Failure Inventory (`Section 4`)

### 4.1 Reconciliation of Targeted Vitest Runs
- **`135/135` (`22` files on `3d7e3df0` and `0e6b294f`):** Ran the 22-file targeted list when 2 `WEB-ATT-02` test paths were referenced with outdated directory prefixes.
- **`138/138` (`24` files on `0e6b294f`):** Added exact paths `tests/components/notifications/crm-operational-alert-bar.test.tsx` (`1/1`) and `tests/lib/notifications/past-day-unresolved-bookings.test.ts` (`2/2`).
- **`145/145` (`26` files on `057982b8`):** Added `tests/lib/crm/crm-today-operational.test.ts` (`2/2`) and `src/lib/queries/front-desk-duty-contract.test.ts` (`5/5`) — **`26/26` files, `145/145` tests PASSED** (`task-2222` + `task-2228`).

### 4.2 Quality Gate Commands & Results on `057982b8bce0e866e9393a5826d8fb7c73adc0aa`

| Gate | Exact Command | Exit Code | Result |
| --- | --- | --- | --- |
| TypeScript Type-Check | `node ./node_modules/typescript/bin/tsc --noEmit` | `0` | **PASS** (`0` errors) |
| Candidate ESLint (`123` files in `ebea94da..HEAD`) | `node ./node_modules/eslint/bin/eslint.js <123 changed files>` | `0` | **PASS** (`0` errors, `19` warnings) |
| Repo-Wide ESLint (`eslint . --quiet`) | `node ./node_modules/eslint/bin/eslint.js . --quiet` | `1` | **PRE-EXISTING BASELINE** (`5` errors in `4` files untouched since `ebea94da`: `attendance-technical-dialog.tsx`, `service-start-action-dialog.tsx`, `notification-bell.tsx`, `shift-swap-panel.tsx`) |
| Candidate Prettier Check (`124` checkable files in `ebea94da..HEAD`) | `node ./node_modules/prettier/bin/prettier.cjs --check <124 changed files>` | `0` | **PASS** (`All matched files use Prettier code style!`) |
| Targeted Operational Vitest (`26` files) | `node ./node_modules/vitest/vitest.mjs run <26 targeted files>` | `0` | **PASS** (`26/26` files, `145/145` tests) |
| Shared Desktop v1 API Vitest (`14` suites + `1` ops suite) | `node ./node_modules/vitest/vitest.mjs run <14 desktop suites>` | `0` | **PASS** (`14/14` suites, `230/230` tests); `desktop-v1-home-service-operations.test.ts` **IMPROVED** from `78/86` (`ebea94da`) to `84/86` (`057982b8`), with only `2` pre-existing `ebea94da` failures remaining |
| PostgreSQL 17.11 Driver Concurrency & Migration Suite | `node tests/database/home-service-driver-assignment-local-test.mjs` | `0` | **PASS** (`db_legacy` bare install + auth/RLS + all 8 concurrency & rollback scenarios) |
| PostgreSQL 17.11 O4 Journey Integration Suite | `node tests/database/driver-o4-integration-local-test.mjs` | `0` | **PASS** (`ALL_O4_SQL_TESTS_PASSED`) |
| Full Repository Vitest Suite (`589` files / `4,321` tests) | `node ./node_modules/vitest/vitest.mjs run` | `1` | **`0` REGRESSIONS vs `ebea94da`** (`4,164` passed, `155` failed across `49` pre-existing failing files; improved from `52` failing files) |
| Production Next.js Build (`Next.js 16.2.4` Turbopack) | `pnpm build` | `1` | **BLOCKED (Sandbox TLS Proxy)** — `next/font/google` failed fetching `Cormorant Garamond`, `DM Sans`, `IBM Plex Mono`, `Manrope`, `Playfair Display` due to proxy `SEC_E_UNTRUSTED_ROOT` |

### 4.3 Full-Suite Pre-Existing Failure Inventory (`49` Files — `100%` Verified Pre-Existing on Unchanged `ebea94da`)

Every single one of the `49` failing files on `057982b8` was executed under identical Vitest conditions on a detached worktree at `ebea94da82b03a5a1910c76253485109c1b8c7c1` (`task-2138` & `task-2186`) and confirmed to fail identically (or with more failures) on `ebea94da`:

1. **Pre-existing `server-only` Client Import Guard Suites (`5` files, `0` runnable tests on both `ebea94da` & `057982b8`):**
   - `tests/components/dispatch/home-service-nav-cleanup.test.tsx`, `tests/lib/schedule/daily-schedule-query.test.ts`, `tests/components/bookings/booking-direct-actions.test.tsx`, `tests/components/bookings/booking-session-workspace.test.tsx`, `tests/components/bookings/bookings-workspace-source-routing.test.tsx`.
   - *Operational impact:* Test harness JSDOM environment imports server-only modules directly without mocking `server-only`; Next.js server/client bundler boundary is unaffected in runtime builds.
2. **Pre-existing Booking Reschedule, Unpaid Notification & Atomic Mock Contract Drift (`12` files):**
   - `tests/api/desktop-v1-home-service-operations.test.ts` (`84/86` on candidate vs `78/86` on `ebea94da` — remaining 2 failures are pre-existing destination-only reschedule `409` and general unpaid in-spa CRM notification count in untouched `crm-booking-operations.ts`), `tests/lib/bookings/reschedule-booking-service.test.ts` (`0/15`), `tests/lib/bookings/ops01-booking-integrity.test.ts` (`14/17`), `tests/app/crm/booking-actions.test.ts` (`6/15`), `tests/lib/bookings/inhouse-atomic-boundary.test.ts` (`8/14`), `tests/lib/bookings/inhouse-booking-engine-auth.test.ts` (`4/7`), `tests/lib/bookings/booking-wizard-confirm.test.ts` (`16/17`), `tests/lib/bookings/crm-order-hydration.test.ts` (`1/6`), `tests/lib/bookings/crm-bookings-page.test.tsx` (`1/5`), `tests/lib/bookings/crm-start-service-rpc-hardening.test.ts` (`1/2`), `tests/lib/bookings/crm-bookings-api.test.ts` (`1/2`), `tests/lib/crm/crm-bookings-operational.test.ts` (`1/6`).
   - *Operational impact:* Legacy mock Supabase builders in older tests lack newer chained `.order()` / `.maybeSingle()` / branch catalog mock responses introduced in prior stabilization merges on `origin/main`. Authoritative live booking creation and driver assignment paths are covered by `inhouse-booking-driver-assignment.test.ts` (`5/5`) and `desktop-v1-bookings.test.ts` (`19/19`).
3. **Pre-existing CRM UI, SWR Generation & Retained Workspace JSDOM Suites (`19` files):**
   - `tests/components/crm/today-generation-swr.test.tsx` (`5/14`), `tests/components/crm/bookings-generation-swr.test.tsx` (`17/21`), `tests/components/bookings/horizontal-bookings-workspace.test.tsx` (`23/30`), `tests/components/crm/quick-booking-customer-autocomplete.test.tsx` (`4/9`), `tests/components/crm/quick-booking-service-duration-dropdown.test.tsx` (`6/8`), `tests/components/crm/quick-booking-failure-diagnostics.test.tsx` (`5/8`), `tests/components/crm/quick-booking-multi-guest-save.test.tsx` (`2/8`), `tests/components/crm/quick-booking-deferred-options.test.tsx` (`2/3`), `tests/components/crm/crm-bookings-realtime-bridge.test.tsx` (`2/5`), `tests/components/crm/cradle-flow-action-feedback.test.tsx` (`1/2`), `tests/components/crm/cradle-flow-order-ticket.test.tsx` (`1/2`), `tests/components/crm/today/cradle-flow-ticket-recipient.test.tsx` (`0/2`), `tests/components/crm/front-desk-duty-banner.test.tsx` (`1/2`), `tests/components/dashboard/retained-workspace-provider.test.tsx` (`10/12`), `tests/components/dispatch/use-live-crm-dispatch-data-generation.test.tsx` (`1/3`), `tests/components/cash-flow/crm-cash-flow-generation-swr.test.tsx` (`1/4`), `tests/components/cash-flow/crm-cash-flow-stale-reactivation.test.tsx` (`1/2`), `tests/components/owner/owner-overview-generation-swr.test.tsx` (`1/4`), `tests/lib/crm/cradle-flow-display.test.ts` (`3/6`).
   - *Operational impact:* Pre-existing UI copy/selector and retained-workspace policy drift already present on `origin/main` (`ebea94da`); not caused or worsened by this integration candidate.
4. **Pre-existing Scanner, Navigation, Schedule, Cash-Flow & Notification Policy Tests (`13` files):**
   - `src/lib/scanner/__tests__/staff-scan-boundary.test.ts` (`18/19`), `src/lib/scanner/__tests__/use-staff-scanner.test.ts` (`5/11`), `src/lib/scanner/__tests__/staff-camera-policy.test.ts` (`4/18`), `tests/lib/assignments/recommendation-engine.test.ts` (`5/7`), `tests/lib/operations-center/issue-model.test.ts` (`11/14`), `tests/lib/cash-flow/cash-flow-mixed-read-model.test.ts` (`20/23`), `tests/lib/schedule/use-schedule-realtime.test.tsx` (`1/3`), `tests/lib/schedule/use-live-daily-schedule-generation.test.tsx` (`1/2`), `tests/app/pending-booking-reminders-route.test.ts` (`1/4`), `tests/lib/notifications/n3-popup-contract.test.ts` (`2/3`), `tests/lib/navigation/mobile-idle-prefetch.test.ts` (`2/4`), `tests/lib/navigation/workspace-retention-policy-cash-flow.test.ts` (`2/3`), `tests/lib/navigation/workspace-retention-policy-dispatch.test.ts` (`0/2`).
   - *Operational impact:* Pre-existing policy constant expectations (e.g. camera header permissions, retention flags, disabled reminder cron env fixture) identical on `ebea94da`.

---

## 5. Complete Database Migration Inventory (`Section 5`)

Read-only comparison of the integrated repository's `193` SQL files in `supabase/migrations/` against `PRODUCTION` (`lsrbwqhvzjfpiabeolkv`) `supabase_migrations.schema_migrations` (`88` recorded entries) and live `pg_proc` / `information_schema`:

| Migration File / Version | SHA-256 / Production Version | Classification | Evidence & Operational Notes |
| --- | --- | --- | --- |
| `20261210120000_attendance_operational_integrity.sql` | Local SHA-256: `89A8C360...6976` / Prod version: `20261210041356` (`attendance_operational_integrity`) | **Applied** | Applied on `PRODUCTION` (`ATT-OP-006`). Live `pg_proc` verified `480`m early-arrival guard, unified V2 credit, mid-shift QR guard, stale portal guard, and all-category closing lifecycle. |
| `20261210140000_home_service_driver_assignment_integrity.sql` | Local SHA-256: `C6C6FC1FBDCBFF007811CC200DC692ACE5EBB7ED84409441F3F6D8874E2F3C51` | **Pending and required** | Required for atomic CRM booking/Intake driver assignment (`public.assign_home_service_driver_atomic` + nullable `driver_unified_private.journeys.driver_id`). Validated in PG 17.11; awaiting interactive owner DDL confirmation (`Section 6`). |
| Prod `20261208230034` (`install_driver_journeys_o4_with_gps_compatibility`) | Source in `supabase/operations/driver-o4-journeys.sql` + `driver-unified-journeys.sql` | **Applied** (operations source) | Installed live O4 unified journeys (`driver_unified_private.*`, `public.driver_o4_commit_plan`, `driver_unified_dispatch`, `driver_unified_event`, `driver_unified_snapshot`). |
| `20261204120000` .. `20261205160000` (`5` local Dec files) | Applied on Prod as `20261204132119`..`20261205112810` (`10` split entries) | **Applied** (timestamp-remapped) | Boutique integration, gift voucher flow, operational sync stabilization, `shift_requests` + payment replay guard, and `service_transition_push_outbox` all installed in live `PRODUCTION`. |
| `20261205170000_gate3_cash_handover_attendance.sql` | Local SHA-256: `47CBDCBD...B5B0` | **Unrelated / Unapplied `origin/main`** | Pre-existing `origin/main` Gate 3.1 SQL (`0` TS callers in candidate; not required by integrated changes; do not auto-apply). |
| `20261205214319_gate32_service_start_requires_attendance.sql` | Local SHA-256: `45160998...8AE7` | **Unrelated / Unapplied `origin/main`** | Pre-existing `origin/main` Gate 3.2 hardening of `start_booking_service_session`; base RPC is already installed in `PRODUCTION`. Separate release scope. |
| `20261206222459_gate32_service_resource_eligibility.sql` | Local SHA-256: `C6B2F2F8...F4C7` | **Unrelated / Feature-flagged `origin/main`** | Pre-existing `origin/main` `branch_service_resources` migration gated behind `CRADLEHUB_SERVICE_ROOM_ELIGIBILITY_ENABLED` (disabled by default). Separate release scope. |
| `76` matching April–November local files (`20260429000001`..`20261103015926`) | Recorded in `schema_migrations` (`20260429000001`..`20261104004559`) | **Applied** | Exact or timestamp-shifted matches recorded in `PRODUCTION` `schema_migrations`. |
| Remaining `107` April–November local files (`20260429000009`..`20261122120000`) | Consolidated into `20260821020651_reconcile_live_schema...` or applied via dashboard/operations | **Historical local-only / Superseded** | **Never run unrestricted `supabase db push`**, which would attempt to replay historical pre-reconciliation timestamps. |

---

## 6. Final Migration Verification & Controlled Application Status (`Section 6`)

### 6.1 Pre-Application Live Compatibility Verification (`PRODUCTION` `lsrbwqhvzjfpiabeolkv`)
- **Artifact Checksum Verified:** `C6C6FC1FBDCBFF007811CC200DC692ACE5EBB7ED84409441F3F6D8874E2F3C51` (`supabase/migrations/20261210140000_home_service_driver_assignment_integrity.sql`).
- **Advisory & Row Lock Parity:** Confirmed live `public.driver_o4_commit_plan(uuid, jsonb)` uses `pg_advisory_xact_lock(hashtext('driver_o4_commit'), hashtext(p_branch_id::text))` — identical to line 133 of `assign_home_service_driver_atomic`, serializing manual assignments and optimizer commits per branch without deadlock.
- **Trigger & Projection Compatibility:** Confirmed live `driver_unified_private.booking_changed()` and `guard_booking_travel()` short-circuit when `current_setting('cradlehub.o4_internal', true) = 'true'`, and live `driver_unified_private.project(bookings, driver_unified_private.journeys)` safely handles `driver_id IS NULL` via `coalesce(j.delivery_driver_id, j.driver_id, b.driver_id)`.
- **Before-State Snapshot:** `schema_migrations = 88`, `assign_home_service_driver_atomic = absent`, `journeys.driver_id is_nullable = 'NO'`, `total_journeys = 0`, `bookings_today = 1`.

### 6.2 Controlled MCP Application Attempt & Blocker Diagnosis
- Invoked `supabase_mcp` `apply_migration` (`project_id: "lsrbwqhvzjfpiabeolkv"`, `name: "home_service_driver_assignment_integrity"`, exact 867-line SQL).
- **Result:** `MCP tool call to server "supabase_mcp" timed out after 3m0s: context deadline exceeded`.
- **Post-Timeout Verification (`execute_sql`):** `pg_stat_activity` showed `0` DDL sessions ever reached PostgreSQL, `pg_locks` on `driver_unified_private.journeys` = `0`, `schema_migrations` count = `88` (unchanged), `func_exists = false`, `driver_id_is_nullable = 'NO'`.
- **Root Cause:** `mcp.supabase.com` classifies `DROP` statements (`ALTER COLUMN driver_id DROP NOT NULL` / `DROP FUNCTION IF EXISTS`) as destructive operations requiring interactive MCP user confirmation, which blocks until the 180s deadline in headless MCP execution. Per `<guidelines>` and `DB-01 Step E`, no unsanctioned bypass was attempted and the approved artifact was retained unmodified.

### 6.3 Owner Interactive Application & Post-Verification Procedure
1. Verify SHA-256 locally: `Get-FileHash supabase/migrations/20261210140000_home_service_driver_assignment_integrity.sql -Algorithm SHA256` -> `C6C6FC1FBDCBFF007811CC200DC692ACE5EBB7ED84409441F3F6D8874E2F3C51`.
2. Execute the exact file once in the Supabase Dashboard SQL Editor for project `lsrbwqhvzjfpiabeolkv` (confirming the destructive-statement prompt) and record the migration entry:
   ```sql
   INSERT INTO supabase_migrations.schema_migrations (version, name)
   VALUES ('20261210140000', 'home_service_driver_assignment_integrity')
   ON CONFLICT (version) DO NOTHING;
   ```
3. Run post-application verification SQL:
   ```sql
   SELECT
     (SELECT is_nullable FROM information_schema.columns
      WHERE table_schema = 'driver_unified_private' AND table_name = 'journeys' AND column_name = 'driver_id') AS driver_id_nullable,
     p.prosecdef AS security_definer,
     p.proconfig AS search_path_config,
     has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_exec,
     has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_can_exec,
     has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc_can_exec
   FROM pg_proc p
   JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'assign_home_service_driver_atomic';
   ```
   Expected: `driver_id_nullable = 'YES'`, `security_definer = true`, `search_path_config = {"search_path=\"\""}`, `anon_can_exec = false`, `auth_can_exec = true`, `svc_can_exec = true`.

---

## 7. Vercel Production Runtime Configuration Verification (`Section 7`)

Read-only inspection via `vercel-plugin_vercel` (`list_deployments` + `filter_project_envs` with `decrypt: "false"`, zero secrets exposed) on project `prj_JaT7GRruja7vxJ9IvO1wrdYuVHXh` (`team_2ZrPfFwSybOsbwGjFx5U3BN5`):

- **Current Active Production Deployment:** `dpl_4Xvx9Bpa9yREr54BzxVDokTNd1mc` (`READY`, `target: "production"`, commit `ebea94da82b03a5a1910c76253485109c1b8c7c1`, `created: 1796770962097`).

| Environment Variable | Configured in Vercel? | Target | Type | `updatedAt` vs Deployment `created` | Active in Current Deployment? |
| --- | --- | --- | --- | --- | --- |
| `CRADLEHUB_DRIVER_JOURNEYS_ENABLED` | **Yes** (`"true"`) | `production` | `plain` | `1796770954350 <= 1796770962097` | **Yes (Active)** |
| `CRADLEHUB_DRIVER_NATIVE_LOCATION_ENABLED` | **Yes** (value encrypted) | `production` | `encrypted` | `1796471785676 <= 1796770962097` | **Yes (Active; verify decrypted value is `"true"`)** |
| `CRADLEHUB_DRIVER_APK_*` (`9` APK distribution vars) | **Yes** | `production` | `encrypted` | `<= 1795134693293` | **Yes (Active)** |
| `CRADLEHUB_DRIVER_NATIVE_PUSH_ENABLED` | **NO (`0` entries)** | — | — | — | **NO (Missing)** |
| `CRADLEHUB_DRIVER_FCM_SERVICE_ACCOUNT_JSON` | **NO (`0` entries)** | — | — | — | **NO (Missing)** |

**Required Configuration Correction (Report Before Applying):** Provision `CRADLEHUB_DRIVER_NATIVE_PUSH_ENABLED="true"` and valid Firebase service-account JSON in `CRADLEHUB_DRIVER_FCM_SERVICE_ACCOUNT_JSON` on Vercel Production (`prj_JaT7GRruja7vxJ9IvO1wrdYuVHXh`) and trigger/deploy a production build so native FCM device registration becomes active.

---

## 8. Driver `mv` Native Android Device Registration Audit (`Section 8`)

Read-only `PRODUCTION` query verified at `2026-12-10T08:42:24.55429+00:00`:
- **Profile:** `id = 35614315-6688-4599-b234-60071945333e`, `full_name = malcom patem`, `nickname = mv`, `system_role = driver`, `branch_id = c1000000-0000-0000-0000-000000000001` (`Main Spa`), `is_active = true`, `has_auth_user = true`.
- **Schedule & Attendance:** `7` active weekly schedule rows; `1` open `checked_in` attendance record today; `1` active attendance device in `public.staff_devices` (`3d5fc92b-b91a-4553-b056-c1eda0a63d7e`, `Android - Chrome`, `last_seen_at = 2026-12-10T01:45:37.973003+00:00`).
- **Native Driver Push Registry (`driver_unified_private.devices`):** **`0` rows for `mv` (`0` total rows across all drivers).**
- **Exact Root Cause:** When the Android app calls `POST /api/staff/driver/native-device` (`src/app/api/staff/driver/native-device/route.ts:17-18`), the endpoint checks `if (!nativeDriverPushReady()) throw new DriverApiError(503, "native_push_inactive", "Native alerts are not enabled.")`. `nativeDriverPushReady()` (`src/lib/driver/native-push.ts:10-28`) requires `CRADLEHUB_DRIVER_NATIVE_PUSH_ENABLED === "true"`, `CRADLEHUB_DRIVER_JOURNEYS_ENABLED === "true"`, and valid RSA credentials in `CRADLEHUB_DRIVER_FCM_SERVICE_ACCOUNT_JSON`. Because those two FCM push variables are absent in Vercel (`Section 7`), native push token registration returns `503 native_push_inactive` even though `public.driver_native_register(jsonb)` is installed in PostgreSQL and unified trip loading (`/api/staff/driver/journeys`) + native GPS (`/api/staff/driver/native-location`) are active. Zero fake device rows were inserted.

---

## 9. Connected Browser Verification (`QA-01`, `Section 9`)

- **Simulated / Component Verification Completed:** Vitest + Testing Library component suites verified CRM Home-Service Quick Booking driver selection, conflict feedback, and assignment-only retry (`home-service-driver-surfaces.test.tsx`), CRM Today & Bookings delta synchronization (`patchCrmTodayDataFromDelta`, `patchCrmBookingsDataFromDelta`), CRM Live Map trip rail and GPS staleness handling (`dispatch-live-map-tab.test.tsx`), Staff PWA Profile Readiness Card & periodic deduplicated reminder toasts (`staff-profile-readiness-card.test.tsx`, `staff-profile-reminder-toast.test.tsx`), CRM Staff Readiness filters/drawer (`crm-staff-readiness-ui.test.tsx`), Attendance QR scan feedback (`web-att-02-scan-feedback.test.tsx`), CRM Operational Alert Bar (`crm-operational-alert-bar.test.tsx`), and Cradle Live floating toast overlay (`cradle-live-toast-overlay.test.tsx`).
- **Connected Live Browser Verification Status:** **BLOCKED in current sandbox** because `next build` / `next dev` cannot download the 5 `next/font/google` stylesheets in `src/app/layout.tsx` through the sandbox HTTPS proxy (`SEC_E_UNTRUSTED_ROOT`), and `.env.local` is intentionally not copied out of dirty `E:\cradlehub`. Execute live browser QA (`CRM`, `Staff PWA`, `Cradle Live` fullscreen & extended display) immediately after running `pnpm build && pnpm start` (or `pnpm dev`) in the owner's connected local shell.

---

## 10. Local `main` Consolidation Status & Non-Destructive Commands (`Section 10`)

Per Section 10 (*"Approved in principle to consolidate the integrated candidate into local main after all mandatory integration gates have passed. Before merging: ... Complete required build and regression checks"*), **local `main` was intentionally held at `b0182c1617fbf3242d308e4840b8476d9d349687`** rather than prematurely merged while connected `pnpm build` and interactive migration confirmation remain open.

Once `pnpm build` exits `0` in a connected Windows terminal inside `C:\Users\eleur\.gemini\antigravity\worktrees\cradlehub\web_operational_integration`:

```powershell
# 1. Run connected production build on the reviewed integration worktree
Set-Location "C:\Users\eleur\.gemini\antigravity\worktrees\cradlehub\web_operational_integration"
pnpm build

# 2. Preserve a recoverable backup tag for previous local main (b0182c16) without touching dirty E:\cradlehub
git tag backup/local-main-pre-web-integration-20261210 b0182c1617fbf3242d308e4840b8476d9d349687

# 3. Advance local main non-destructively (fast-forward from b0182c16 -> stage/web-operational-integration)
# Note: main is not currently checked out in E:\cradlehub (which is on fix/attendance-duty-handover-intelligence)
git fetch . stage/web-operational-integration:main

# 4. Publish review branch only (DO NOT push main without separate release approval)
git push -u origin stage/web-operational-integration
```

---

## 11. Physical Driver Navigation Acceptance Runbook — `mv` (`QA-02`, `Section 11`)

Execute **only after**: (a) migration `20261210140000_home_service_driver_assignment_integrity.sql` is applied to `lsrbwqhvzjfpiabeolkv`, (b) `CRADLEHUB_DRIVER_NATIVE_PUSH_ENABLED=true` and `CRADLEHUB_DRIVER_FCM_SERVICE_ACCOUNT_JSON` are configured on Vercel Production, and (c) the integrated Web candidate is deployed to the target environment.

1. **Android Registration Check:** Open the CradleHub Driver Android app on `mv`'s phone, sign in as `mv`, grant Location (`Allow all the time` / `While using`) and Notifications, and verify `SELECT count(*) FROM driver_unified_private.devices WHERE staff_id = '35614315-6688-4599-b234-60071945333e' AND disabled_at IS NULL;` returns `1`.
2. **Internal Test Booking Creation:** In CRM (`Main Spa`), open Quick Booking -> **Home Service** -> use synthetic customer `INTERNAL QA TEST - DO NOT CONTACT` (SMS disabled, unpaid / pay-later, zero cash drawer mutation), consenting test therapist, and a safe test pin near `Main Spa` -> select **`mv`** in the **Driver Assignment** selector -> click Save.
3. **Authoritative Journey & Cross-Surface Check:** Verify `bookings.driver_id = '35614315-6688-4599-b234-60071945333e'` and `driver_unified_private.journeys` row exists at `stage = 'pickup_pending'`, `delivery_driver_id = mv`. Confirm **Cradle Intake**, **CRM Bookings**, **CRM Dispatch**, **CRM Live Map**, and **Cradle Live** all display `mv` with no unassigned-driver warning.
4. **Physical Navigation & Arrival Progression:** Confirm FCM assignment push arrives on `mv`'s phone and trip card renders -> tap **Start Navigation** (`pickup_enroute` / `delivery_enroute`) -> verify real GPS coordinates move `mv`'s marker on **CRM Live Map** and update **Cradle Live** ETA -> complete **Pickup Arrival**, **Customer Arrival**, **Collection / Return** progression, and **Final Journey Completion** (`stage = 'complete'`).
5. **Authorized Cleanup:** Cancel/close the internal test booking through the standard CRM cancellation workflow so audit, journey, and attendance ledgers remain intact without destructive SQL deletes.

---

## 12. Production Impact & Application / Database Rollback Strategies (`Section 12`)

- **Production Impact:**
  - Zero historical September, November, or December attendance, booking, or cash-session records were modified (`ae55af90-...` from `2026-09-29` and `f3b01f0d-...` from `2026-11-24` remain untouched).
  - `assign_home_service_driver_atomic` eliminates split-brain `bookings.driver_id` vs `driver_unified_private.journeys` writes, prevents concurrent double-booking against `driver_o4_commit_plan`, deduplicates multi-service passenger counts per customer/attendee, and preserves collection decisions.
- **Application Rollback Strategy:**
  - Local `main` can be restored immediately to `backup/local-main-pre-web-integration-20261210` (`b0182c1617fbf3242d308e4840b8476d9d349687`).
  - Once deployed to Vercel, instant rollback to prior production deployment `dpl_4Xvx9Bpa9yREr54BzxVDokTNd1mc` (`ebea94da`) remains compatible even after `20261210140000` is applied because `20261210140000` is strictly additive (`driver_o4_commit_plan` and all existing RPCs are preserved unchanged).
- **Database Rollback Strategy (Forward-Only):**
  - If `public.assign_home_service_driver_atomic` ever needs to be retired after application, apply a forward migration executing:
    ```sql
    DROP FUNCTION IF EXISTS public.assign_home_service_driver_atomic(uuid, uuid[], uuid, text[], boolean, uuid, boolean, jsonb, text);
    ```
  - Retain `driver_unified_private.journeys.driver_id` as nullable (`is_nullable = 'YES'`), which is strictly safer for `driver_unified_private.booking_changed()` when `bookings.driver_id` is cleared.

---

## 13. Independent Senior Engineering & Security Review Result (`Section 2 & 12`)

- **Pass 1 (`0e6b294f`, Reviewer `28ce81ce-0c02-4f1f-9ff6-604f3152851f`):** `APPROVED_WITH_CONDITIONS` — verified resolution of all prior P0/P1/P2 findings on Home-Service Driver Assignment and requested updating `tests/lib/crm/crm-today-operational.test.ts` and executing the local PostgreSQL 17.11 concurrency suite (both completed).
- **Pass 2 (`2fec2a22` / code tree `057982b8`, Reviewer `1164087e-99a8-46a9-bb06-e8df6ba731ef`):** **`APPROVED_WITH_EXTERNAL_GATES`** (`0` P0 · `0` P1 · `2` non-blocking P2 follow-ups):
  - Independently executed `tsc --noEmit --incremental false` (`exit 0`, `0` errors) and `14` targeted Vitest suites (`14/14` files, `72/72` tests `PASS`).
  - Verified post-`0e6b294f` commits: exact `57` `in_spa` / `62` `home_service` canonical CRM Today keys with zero leakage (`1f9cc9f5`), shared 4-field `InhouseBookingOperator` Desktop v1 contract restoration (`f3619032`), and 60-minute relief handover overlap detection alongside multi-hour parallel CSR shift suppression (`47aa2e44`).
  - Audited all `47` Staff PWA & CRM/Manager/Owner Profile Readiness files (`8bfea305`): confirmed separation of persistent profile completion from transient operational readiness, role-inapplicable exclusion, honest `"unavailable"`/`"unverified"` handling, self-approval prevention (`staff-portal/actions.ts`), non-owner branch isolation (`staff-readiness-server.ts`, `staff-readiness-actions.ts`), and mutation-only notification synchronization across all 16 call sites (`0` render-time calls).
  - Confirmed `supabase/migrations/20261210140000_home_service_driver_assignment_integrity.sql` (`SHA-256: C6C6FC1FBDCBFF007811CC200DC692ACE5EBB7ED84409441F3F6D8874E2F3C51`) security/concurrency hardening and verified the **`CORRECTION REQUIRED`** release verdict pending the four external connected gates.
  - **Non-blocking P2 follow-ups noted for future work:**
    1. `[P2]` If Desktop v1 (`POST /api/desktop/v1/bookings`) later adopts inline `driverId` during booking creation, forward `authResult.client` and return `driverAssignmentStatus` in the v1 JSON response (current Desktop v1 assigns drivers via `POST /api/desktop/v1/home-service/mutations`).
    2. `[P2]` Consider wrapping `syncStaffReadinessNotificationsForStaff` background invocations in Next.js `after()` to guarantee completion on serverless runtimes that freeze immediately post-response.

