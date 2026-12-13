# RC-06 production compatibility — 2026-12-13

**Final RC-06 verdict: RELEASE ACCEPTANCE OPEN.** RC-06-C01 remains accepted. The separately installed RLS repair and guarded real-backend compilation pass; effective Vercel configuration/platform parity and full authenticated operational acceptance remain open. Current evidence is consolidated in the final release-gate section below.

**RC-06-C01 verdict: PASS FOR INDEPENDENT REVIEW — application/database alignment.** The previously reported three P1 database contract gaps are repaired in production and independently reverified here. Web alignment, repository reconciliation and final local quality gates are complete. Implementation candidate ca8bc68cc26a5484316e13761dc22372c9cdc710 passed exact-head CI; this following documentation-only checkpoint records that evidence. Final publication references are verified in the completion response. Full production release/operational certification remains conditional on the stated acceptance requirements.

## Authority, baseline and protected boundaries

Owner assignment RC-06-C01 authorizes Web alignment, read-only production verification, recovery of the already-installed migration, isolated tests and publication to the existing consolidation branch. It explicitly prohibits repeating the production repair.

Original checkout: `E:\cradlehub`; origin: `techwithmpg/Cradlehub`; branch: `fix/attendance-schedule-auto-recovery`. Starting head: `d1b7ae902046e7d5f1e9b87ceda848b706b834f0`. Accepted main remains `1037909c15b1e0bc802982cb4163c67a2a007157`, an ancestor. Application checkpoint preceding this correction: `204eb16c37f72946bc84c2fe0af92832aed68468`; reviewed RC-05 head: `2f7e097d42df463f83e05d064384000b0e6a0364`.

[PR #119](https://github.com/techwithmpg/Cradlehub/pull/119) remains open/draft, targeting main with auto-merge disabled. The final publication SHA is verified against local HEAD, origin and PR head in the owner response. No new branch, worktree or PR was created.

All 57 registered worktree paths, the nested Gate 3.2 recovery checkout and archive directory remain accessible; all 13 stashes remain. No competing implementation writer was identified at baseline. Native Android, Driver APKs/signing material, Desktop repositories and recovery files are untouched. No reset, cleanup, main merge/push, deployment, production mutation, production migration execution/ledger repair, account/secret/flag change or real test notification was performed.

## Live production migration verification and exact recovery

**Live verification:** 2026-12-13 approximately 08:21 SGT/Philippine time (00:21 UTC), authenticated Supabase metadata access to verified **PRODUCTION** project `lsrbwqhvzjfpiabeolkv`, name Creadlehub, ACTIVE_HEALTHY, ap-northeast-1. Project identity was checked before SQL. Every query used an explicit READ ONLY transaction, statement timeout 10s and lock timeout 1s; transaction_read_only=on was confirmed. No operational RPC or production negative assertion was executed in this assignment.

Authoritative ledger record:

- Version: `20261213001625`.
- Name: `web_rc06_cash_handover_service_start_guards`.
- Statement count: **1**.
- Statement MD5: `468dff3b4d13e09b565765da3858c812`, calculated in production as `md5(array_to_string(statements, E'\n'))`.
- Recovered file: `supabase/migrations/20261213001625_web_rc06_cash_handover_service_start_guards.sql`.
- Local UTF-8 file MD5 matches the statement MD5 exactly. Original whitespace and absence of a trailing newline are preserved; no formatter touched this SQL.

The installed migration is a guarded forward repair with checks against the exact previous writer definitions. Recovery commits its authoritative source; it does not authorize replay. Existing historical migrations remain intact. Broader restoration of the four earlier Web migration leads and migration-history reconciliation remain RC-10.

All five actual function definitions and grants match the supervising assignment:

| Installed public contract                                                                                                                                                                 | EXECUTE granted to                    | MD5(pg_get_functiondef(oid))       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------- |
| cash_handover_effective_shift(p_staff_id uuid, p_shift_date date, p_at timestamp with time zone) → boolean                                                                                | postgres                              | `155716106d712338994dea06d5e31573` |
| cash_handover_staff_eligible(p_staff_id uuid, p_branch_id uuid, p_at timestamp with time zone) → boolean                                                                                  | postgres                              | `680dc7d97e3ca2574bf985f716b63f83` |
| handover_cash_session_atomic(p_session_id uuid, p_incoming_custodian_id uuid, p_counted_cash numeric, p_notes text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text) → jsonb | authenticated; service_role; postgres | `7a9e43b98294b962ad5b68a8cd2a8cfc` |
| list_cash_handover_candidates(p_branch_id uuid) → TABLE(id uuid, name text)                                                                                                               | authenticated; postgres               | `a0abb9f7e87992d804d2443e0d7547ab` |
| start_booking_service_session(p_booking_id uuid, p_source text DEFAULT 'staff_portal'::text, p_actor_staff_id uuid DEFAULT NULL::uuid, p_resource_id uuid DEFAULT NULL::uuid) → jsonb     | authenticated; service_role; postgres | `8a93a79f985ca689a8c6e88c69d7e3ea` |

All five are SECURITY DEFINER, owned by postgres. Search path is empty for the cash helpers/listing/writer; service start retains public, auth, pg_temp. PUBLIC/anon execute is denied. Internal helpers deny authenticated and service_role; candidate listing also denies service_role. No grants were expanded.

**Owner-supplied supervising-agent evidence, not re-executed here:** migration installation at approximately 08:16 Philippine time; six read-only unauthenticated-identity negative assertions passed (NULL/empty/unknown source, authenticated recovery, candidate listing and handover without staff identity); open cash sessions 2→2, in-progress services 0→0, active non-test checkins 1→1. These observations are not positive authenticated operational acceptance.

## Current compatibility and safeguards

| Dependency                                     | Current assessment                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cash candidate listing and eligibility helpers | **VERIFIED COMPATIBLE** by live definition/ACL review and isolated exact-SQL execution. Valid weekly/override/overnight duty, active operational identity, unique non-test open attendance, successful linked QR proof, effective branch and conflicting-exception checks are installed. Financial home-branch restriction and existing owner exception remain.           |
| Cash handover writer                           | **VERIFIED COMPATIBLE** at the same evidence boundary. Branch authorization precedes replay disclosure. Eligibility is rechecked while preserving custody audit, authoritative posted-ledger expected cash/variance, row/advisory serialization and payload-aware idempotency. Staff-before-checkin NOWAIT locking returns 55P03 under conflicting attendance operations. |
| Service-start writer                           | **VERIFIED COMPATIBLE** at the same boundary. NULL/empty/unsupported sources rejected; recovery restricted to service_role. New sessions require assigned-provider attendance/QR/shift/branch checks with staff-before-checkin NOWAIT locking. Existing-session replay, exact timing, room/bed identity and turnover checks remain.                                       |
| Attendance schedule recovery                   | **VERIFIED COMPATIBLE**, carried from initial RC-06 read-only definition/caller inspection: original scan/device/window/branch evidence, V2 policy, original timestamps, legitimate lateness and atomic duplicate protection. Service-only invocation.                                                                                                                    |
| Persistent bed read/assignment                 | **VERIFIED COMPATIBLE**, carried from initial inspection: service-only RPCs, branch/ownership/capacity, expected updated_at, enabled advisory-locking overlap triggers, NULL-safe attendee handling and bed FK. No backfill.                                                                                                                                              |
| Staff portal clock-out                         | **VERIFIED COMPATIBLE structurally**, carried from initial inspection: server-derived authenticated user/device, unique eligible session, branch/assistance authority, replay and evidence preservation. Canonical clock-out races were not executed in a full Supabase environment here.                                                                                 |
| Atomic Driver assignment                       | **VERIFIED COMPATIBLE structurally**, carried from initial inspection: auth.uid-derived authority, branch/status/revision guards, locks and unified journey writes. No physical Driver or navigation acceptance repeated.                                                                                                                                                 |
| Strict treatment-resource mapping              | **INACTIVE BY CONFIGURATION** under candidate default false; branch_service_resources remains absent in initial production inspection. No activation or mapping repair authorized.                                                                                                                                                                                        |

The original RC-06 inspection on 2026-12-13 around 01:06–01:25 SGT established the unchanged contracts and the four installed Web migration leads. [The original report at the starting commit](https://github.com/techwithmpg/Cradlehub/blob/d1b7ae902046e7d5f1e9b87ceda848b706b834f0/docs/reports/RC-06-PRODUCTION-COMPATIBILITY-2026-12-13.md) preserves their exact signatures/checksums and initial incompatibilities, superseded for the repaired functions above. Aggregate checks then found 13 active treatment resources, no missing/nonpositive capacity or insufficient beds, no future active legacy resource booking missing a bed, and no active archived/merged staff or duplicate active auth groups. No historical data certification is inferred.

## Web corrections and synchronization

- Shared canonical candidate loader distinguishes loading, verified results/empty, authorization denial, verification/network failure and lock conflict. Cash drawer and station wizard show concise feedback and manual refresh; errors never become ordinary empty lists. No staff-directory fallback.
- Candidate state is scoped to branch/session/custodian and activation, with request ordering/cancellation. Attendance, staff, schedule/override, exception and cash-session Realtime changes, focus, existing booking-change signals and periodic checks invalidate eligibility. A new request immediately disables confirmation. Current custodian is excluded; preferred selection must exist in the verified list.
- Drawer state is remounted across branch/session/custodian changes. Failed/uncertain writes preserve count and notes; no success callback or event fires before canonical success. An immediate submission ref blocks duplicate clicks. Existing pinned-attempt tooling retains a key for the same payload and allocates a new one for changed details; no financial write is automatically retried.
- Station wizard uses the same eligibility states, blocks unknown cash-session state and guards duplicate submissions. Its existing pinned retry key remains. Confirmed success updates station display and uses existing mutation signals/snapshot refresh. Retained Cash Flow self-refresh ownership is preserved; no newly added router.refresh or direct /crm/cash-flow revalidation remains.
- Handover action translates all twelve requested domain/lock errors into operational explanations, preserves structured codes and keeps diagnostics in server logs. Unknown SQL detail is not sent to staff.
- CRM, Staff Portal and room QR service-start failures share safe attendance/authorization/lock/turnover/resource translations. Failed starts return before success timestamps, progress, notifications or countdown activation. Existing selection and assignments remain. CRM dialog links to existing Attendance review; no ordinary system_recovery action or attendance bypass was added.
- Generated public types were obtained through authenticated schema generation; only the five repaired function entries were reconciled. Obsolete service-start overload typing was replaced by the installed four-argument contract. Missing optional resource now uses its verified SQL default NULL through an omitted optional value. Existing server-only privileged boundaries remain.
- Notification Island, notification center, toast mechanisms and retained-workspace behavior remain. Existing server notifications retain idempotent replay suppression. No UI redesign, speculative feature or business-rule change.

## Isolated SQL and Web verification

The existing embedded-PostgreSQL approach was restored outside the application repository using pinned `@embedded-postgres/windows-x64@17.6.0-beta.15` (PostgreSQL 17.6) and `pg@8.23.1`, without install scripts or application dependency/lockfile changes.

`tests/database/rc06-cash-service-local.mjs` starts a new disposable **LOCAL** server at **127.0.0.1:55469** with a fresh data directory, synthetic tables/identities and minimal Auth/branch dependencies reused from the established fixture approach. Captured pre-repair writer definitions in its JSON fixture satisfy the real migration's hash preflight; the exact recovered migration is then executed locally without stripping guards. The server is stopped; fixture directories remain outside the repository.

**SQL: exit 0, 36 assertions, 11.27s.** Covers no attendance/test attendance/duplicate/exception rejection; weekly duty, day-off override precedence, approved override and overnight QR attendance; home-branch custody restriction despite assistance; candidate listing; successful/rejected handover, expected cash/variance, simultaneous same-key handovers, replay/payload mismatch/cross-branch replay denial; concurrent clock-out row locks returning 55P03 and subsequent off-duty rejection; valid provider start, invalid sources/recovery denial, trusted recovery, staff/checkin locks, turnover rejection, exact session timing, room/bed preservation and already-started replay after clock-out.

These are actual SQL transactions in an isolated minimal fixture. They do **not** certify full Supabase Auth/RLS, all production triggers, real credentials, canonical clock-out implementation or physical-device/browser acceptance. No production connections or external notifications were made.

| Web gate                      | Final result                                                                                                                                                                                                                                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standalone full TypeScript    | Exit 0, zero diagnostics; 91.70s. Final guarded build/CI also type-check the published code.                                                                                                                                                                                                                      |
| Full ESLint                   | Exit 0, zero errors / 40 existing warnings; 142.75s                                                                                                                                                                                                                                                               |
| Complete isolated Vitest      | Exit 0, **4,574 passed / 0 failed / 2 documented Sheets skips**, 4,576 total; 318.05s. Adds 32 tests to RC-05.                                                                                                                                                                                                    |
| Discovery                     | 600 intended files (597 accepted + three new); no historical checkout contamination                                                                                                                                                                                                                               |
| Focused error/UI/action tests | Eligibility loading/failure/empty, denial/locks, stale branch/request responses, attendance invalidation, input/key retention, duplicate submission, station disabling and failed-service feedback covered. Four CRM action cases and one global-dialog case added.                                               |
| Fixture infrastructure tests  | 5/5, exit 0; 0.37s                                                                                                                                                                                                                                                                                                |
| Full guarded LOCAL build      | Exit 0; 169/169 pages, 14 catalog reads, zero rejected requests/network violations; 202.96s                                                                                                                                                                                                                       |
| Formatting / scope            | Changed files checked; cash handover function checked with its existing single-quote style and range to preserve unrelated source contracts; generated types retain generator format. Recovered SQL excluded by design. Whitespace/conflict/sensitive-content/protected-path checks performed before publication. |

Commands: external `rc05/run-safe.ps1 -Phase rc06c01-final` invokes locked Node 24/Vitest discovery and full run with external safe config; `node node_modules/typescript/bin/tsc --noEmit --incremental false`; installed ESLint `eslint . --format json --output-file <external>`; `node --test scripts/ci/isolated-build-fixture.test.mjs`; `node scripts/ci/isolated-build-fixture.mjs`; installed Prettier checks and `git diff --check`. Exact outputs and timing are retained outside the application repository.

The runner scrubs operational credentials, hides private env files and blocks network/fetch and unapproved child processes; fixtures are LOCAL. The two opt-in external Sheets skips remain documented from RC-05. Initial full regression found five failures: newly added broad refreshes conflicted with retained-workspace ownership and unrelated formatting broke existing source assertions. Removed the conflicting refreshes and restored untouched cash-action regions; existing tests were preserved. Final gate results above supersede that failing attempt.

## Deployment, configuration and remaining acceptance

Authenticated Vercel reinspection on 2026-12-13 approximately 08:40 SGT confirms project `cradlehub` / `prj_JaT7GRruja7vxJ9IvO1wrdYuVHXh`, Next.js/Node24, and READY production deployment `dpl_5e1EAfU93urtS8SuyggCiyFDCWba` at accepted main `1037909c15b1e0bc802982cb4163c67a2a007157`. Initial authenticated aliases identified the apex/www cradlewellnessliving.com domains. The repaired SQL is live; this corrected Web candidate is not claimed deployed.

The reviewed prior candidate preview `dpl_4EDEBPx4MhyFqz7MzGFqdpd4CjjE` was canceled before compilation by the configured non-main Ignored Build Step. No ignore rule, alias, preview or production deployment was changed or initiated. Implementation candidate `ca8bc68cc26a5484316e13761dc22372c9cdc710` passed [Driver Home Service Hotfix QA run 49047925986](https://github.com/techwithmpg/Cradlehub/actions/runs/49047925986) and [SMS QA run 49047925987](https://github.com/techwithmpg/Cradlehub/actions/runs/49047925987). CI TypeScript, Driver/push tests, targeted lint, five fixture checks and the full guarded build all succeeded: 169/169 pages, 14 catalog reads, buildExit 0, zero rejected requests/network violations, build duration 103.53s. The publication following that candidate changes only this report; final-head CI is verified separately in the completion response. Its Vercel preview `dpl_DrQMEvnCzjQEes4CPkTQwq2cnubh` is CANCELED; exact-head logs confirm the same non-main ignore command returned 0 before compilation.

Passing fixture compilation/prerender is **LOCAL — NOT FOR DEPLOYMENT**. It uses six read-only public catalog tables, permits no operational RPC/write/notification requests and audits egress. Never deploy that artifact. Existing real main deployment plus configuration inspection does not prove a production-compatible build of this candidate.

Production/preview Supabase URL, anon, service-role and project-ref setting names/scopes exist; secret/sensitive values were unavailable through the connector. The intended Supabase project is independently verified, but Vercel URL/ref/credential target equality remains unverified. Safe runtime flag observations from initial inspection include Attendance V2 and Driver journeys enabled (matching database controls), notifications/discounts enabled, DEV_ALLOW_ALL_MODULES=false and geofence disabled. No intended policy change is inferred from observed settings.

**Earlier RC-06-C01 requirements (current resolution is recorded in the final closure below):**

1. Verify deployment configuration/credentials consistently target the intended backend through trusted owner-side access; obtain a separately authorized candidate release-build/deployment path without deploying the fixture or overriding the ignore rule here.
2. Complete controlled authenticated operational/role acceptance in an authorized isolated Supabase environment and physical/browser workflows. Local exact-SQL tests narrow the outstanding gap but do not replace full Auth/RLS or canonical clock-out concurrency acceptance.
3. Owner read-policy decisions are now recorded as RC06-READ-001–003. The separate production correction, delegated-scope review and final acceptance gates are detailed below. Strict resource mapping remains disabled.

No known unresolved P0/P1 from the initial three repaired contracts remains at the inspected SQL/application boundary. This is readiness for independent RC-06-C01 review, not unconditional production release certification.

**REPOSITORY-RECORDED PRODUCTION EVIDENCE:** the protected Driver APK SHA-256 remains recorded as `410AD0616E2413ED9333423A4EF8F09C953167BB5E3C285A9F59CA589220A896`; private signing-key custody remains unverified. No new artifact/device/custody claim.

Repository rollback would be an independently reviewed revert of this Web/evidence checkpoint; it would not undo the already-installed database repair. Do not replay or revert migration history to align code. Any database rollback/forward recovery needs separately reviewed authoritative definitions and owner authorization, preserving current financial/attendance records.

Stop for independent acceptance. **RC-07 is not started; main remains unchanged.**

## RC-06 final release-gate closure — 2026-12-13

**Verdict: DATABASE ALIGNMENT AND REAL-BACKEND COMPILATION PASS; RELEASE ACCEPTANCE REMAINS OPEN. RC-07 is not ready or started.** This section supersedes the earlier checkpoint's outstanding RLS/build statements. Verified baseline candidate: `1e8adc16e364702e6b43dff0034df760a74b4c74`; accepted main: `1037909c15b1e0bc802982cb4163c67a2a007157`, still an ancestor. Local HEAD, remote branch and PR head matched before publication. PR #119 remains open/draft with auto-merge disabled.

Application source is unchanged. Retained evidence: **4,574 application tests passed, zero failures, two external integration skips; 130 combined LOCAL SQL assertions (36 repair + 94 role/concurrency/resource); zero TypeScript diagnostics; zero ESLint errors / 40 existing warnings; 169/169 fixture pages.** The application suite and completed SQL tests were not repeated. Exact-baseline [Driver/build CI 49051838648](https://github.com/techwithmpg/Cradlehub/actions/runs/49051838648) and [SMS QA 49051838717](https://github.com/techwithmpg/Cradlehub/actions/runs/49051838717) both passed. The evidence-only publication's exact-head CI is verified separately in the completion response.

### Delegated-branch compatibility and supervising-agent coordination

The owner requested coordination with the separately authorized supervising ChatGPT agent. A handoff was sent to, and a completed production-verification response received from, [the supervising thread](https://chatgpt.com/c/6b1aea45-88a8-83ec-b4b6-ca51f287c4b7). Codex performed read-only verification and exact source recovery; it did not install or duplicate the RLS repair.

Repository review establishes the actual authorization boundaries:

- `getFrontDeskContext` / `getCrmContext` derive ordinary staff scope from `staff.branch_id`; only owner may select another branch. Schedule actions enforce caller/branch scope. `getAllBookings` has an Owner bookings caller.
- `staff_attendance_branch_assignments`, active duty assignments, approved/effective permanent transfers, `staff.is_cross_branch` and live `staff_assistance_assignments` exist. These establish attendance, duty, transfer or receiving-assistance eligibility; they are not a general CRM/financial delegation registry.
- Staff Portal borrowed-provider start uses active receiving assistance and assigned-booking checks. Existing assigned-provider/driver booking policies and branch-checked privileged availability/coordination paths remain.
- CRM Today/Bookings, Quick Booking, Cash Flow/Boutique/Cradle Live, station controls/duty/alerts and Notification Island retain their existing role/branch consumers. Own earnings/payroll/commissions remain through dedicated workflows. Frontend filtering is not treated as authorization.

No general per-user/per-branch financial delegation registry was identified or invented. The supervisor independently inspected **nine active financial-role staff and found zero conflicting records** across cross-branch flags, foreign duty/attendance assignments, assistance, effective transfers and CRM station assignments. This supports the current home-branch default; future explicitly delegated financial responsibilities require an authoritative scope and separately tested authorization, not automatic reuse of attendance/assistance authority. Strict treatment-resource mapping remains disabled.

### Already-installed production RLS repair — verified, not replayed

Verified target: **PRODUCTION, `lsrbwqhvzjfpiabeolkv`**. Codex independently queried only migration/policy/function catalogs in explicit READ ONLY transactions with 10s statement / 1s lock timeouts.

- Installed version/name: **`20261213014317_web_rc06_branch_scoped_booking_financial_reads`**.
- Stored statements: **1**; MD5 of `array_to_string(statements, E'\n')`: **`496817ee83c8baa61f7bf7bd8ce6a7ba`**.
- Exact recovered source: `supabase/migrations/20261213014317_web_rc06_branch_scoped_booking_financial_reads.sql`; local UTF-8 bytes match that MD5. The ledger's original proposal-header wording is preserved verbatim; it does not describe current installation status or authorize replay.
- Policy DDL body matches the already-tested local proposal. All **seven unaffected policies and three auth helpers** match the earlier captured contracts; **10 total policies**, RLS enabled on all three affected tables. Operational writers/grants and owner/assigned-staff access remain.

| Installed SELECT policy | Live MD5(qual) |
| --- | --- |
| bookings.bookings_crm_read_branch | `c57ed522f639952362728e7f3926a5d9` |
| cash_sessions.cash_sessions_select_unified | `3afb1488627442f7597c478a9c27fad3` |
| cash_session_handovers.cash_session_handovers_branch_read | `1847cdb991fc7bfb28411f02710d1838` |

The unrestricted `bookings_crm_read_all` policy is absent. Auth helper MD5s remain `a1513bfe0f9415a00da8265edbc54177` (branch), `18c91989c4213df5cdb195bff2e21bbd` (role), and `c1e1497cdc4e7950bb78af268608f3d6` (staff).

The supervisor reports **246/246 live PostgreSQL visibility-count assertions across 82 active authenticated identities**, zero helper/visibility mismatches, covering CRM, Manager, Owner, Driver, Service Head, Staff, Utility and Digital Marketer. Its read-only before/after verification counts were unchanged: bookings 426, cash sessions 18, handovers 12, staff 105, auth users 103. These are **verification-session counts, not an unavailable original pre-installation snapshot**. Codex independently confirmed the installed fingerprints; the supervisor's identity assertions are attributed to its execution.

This is database-level SET ROLE / simulated-JWT verification, not Supabase Auth token issuance, authenticated PostgREST or browser acceptance. No operational production transaction was manufactured. The original `20261213001625` repair and MD5 `468dff3b4d13e09b565765da3858c812` remain accepted and unreplayed. The review-only operations proposal remains historical test input, not a pending production installation instruction.

### Trusted configuration verification — local evidence versus Vercel

Authenticated Vercel CLI **60.1.3** and account API access verified project `prj_JaT7GRruja7vxJ9IvO1wrdYuVHXh`, team `team_2ZrPfFwSybOsbwGjFx5U3BN5`. The Production snapshot `dpl_5e1EAfU93urtS8SuyggCiyFDCWba` is READY at accepted main. Candidate snapshot `dpl_BSo9TEwE2zDNwjSECmyNP3oSjrBP` is CANCELED by the intentional non-main rule `[ "$VERCEL_GIT_COMMIT_REF" != "main" ]`; this is not a compiler failure.

Both snapshots use Next.js, Node24.x and the default build command. Required Supabase variable names occur in both snapshots; no branch-specific Supabase override was returned by the branch-filtered account query. However, the seven Supabase settings are sensitive/write-only. List/decrypt, single-variable GET and private CLI pulls did not reveal usable values; deployment snapshots expose variable names only. Production `DEV_ALLOW_ALL_MODULES=false` is readable; Preview's flag is sensitive.

The owner then explicitly authorized the original local configuration and private backup inspection for build-only use:

| Check | Verified local original configuration | Effective Vercel Production / Preview |
| --- | --- | --- |
| Supabase URL/ref | MATCH: `lsrbwqhvzjfpiabeolkv` | UNVERIFIED: hidden values |
| Anon and service-role credentials | MATCH: intended project/roles; both accepted, HTTP200 | UNVERIFIED: hidden values |
| Development bypass | DISABLED; legacy flag false, preferred bypass not enabled | Production legacy flag false; Preview configured value UNVERIFIED |
| Configuration equality | Current URL/ref/keys match original production backup | NOT CLAIMED |

`E:\cradlehub.env.local` was absent; the existing ignored `E:\cradlehub\.env.local` was present, modified 2026-11-20. Its four Supabase URL/ref/credential values match `.env.local.production_backup` from 2026-11-03 SGT. The older backup's bypass flag differs and was not inherited. Current JWT project/role/expiry checks passed; two authenticated HTTPS HEAD requests for `branches?select=id&limit=0` returned 200 while requesting zero records. No credential values were printed, committed or copied into the report. No Vercel setting or credential was changed.

Vercel documents sensitive settings as unreadable after saving ([environment-variable management](https://vercel.com/docs/environment-variables/managing-environment-variables)). Original local provenance proves the local target, not equality with hidden deployed snapshots. The shortest remaining resolution is trusted owner provenance for the exact saved settings, or a separately authorized no-secret diagnostic in a trusted Vercel execution context confirming target/key/bypass matches. Do not rotate/change settings or initiate deployment merely to bypass this limitation.

### Authorized guarded real-configuration build — PASS

**Exact source candidate `1e8adc16e364702e6b43dff0034df760a74b4c74`; `next build`; Node24.24.0 / locked Next16.2.4; Windows; exit0; 146.327s; TypeScript completed; 169/169 static pages.** This uses the actual verified local production Supabase configuration and live public catalog responses, with default Next build settings matching the inspected Vercel project. It is not the empty synthetic fixture.

A reviewed external build-child preload admits only GET/HEAD on `branches`, `services`, `branch_services`, `public_site_sections`, `public_site_assets` and `boutique_products` at the verified HTTPS project, required Google font reads and compiler IPC. It denies operational tables, RPCs, mutations, notifications, direct database sockets and unrelated egress. Ambient private env files are excluded after the original configuration is loaded. Non-build operational/provider, management, database-password and Vercel credentials are stripped; application feature flags are retained.

**15 safety assertions passed**, including runtime rejection probes and a permitted zero-record HEAD. Actual build audit: **24 requests / 24 HTTP200 responses**, zero denials or failed responses: branches10, sections8, boutique1, assets3, branch_services1, services1. No operational write, notification or deployment command ran. A post-build scan of **278 client artifact files** found no service-role credential.

Sanitized build log, audit, result and external guard/runner are preserved under `C:\Users\eleur\.codex\visualizations\2026\12\12\01a26a10-2491-74e2-9f98-61af66113d3f\rc06-closure-real-build*`. Guard SHA256: `be70b0fac0a2803be1d3a6ddf887c852a42e26154245a295c2b5c122f993cf18`; runner SHA256: `3adbd42001559b4c1aedb8c7717c899950f8113a9d584588364d004a6cba3ba8`.

This proves real-backend release compilation/prerender of the candidate's unchanged application source. It does **not** certify hidden Vercel credential equality, Linux/Vercel function packaging or a deployed runtime. `vercel build` was not substituted with blank/redacted pulled values. Neither the fixture artifact nor this local artifact is authorized for deployment.

### Remaining operational acceptance and release blockers

The existing PostgreSQL runtime and 130 LOCAL assertions remain accepted, including canonical clock-out/handover races, attendance-gated Staff Portal start, booking/bed integrity and role/branch policy behavior. Full isolated Supabase Auth/PostgREST remains unavailable: LOCAL API54321 has no listener and no working Docker server was established. No full transport or physical pass is claimed.

Complete these activities in an authorized full isolated Supabase environment using synthetic data; any later supervised Production observation must use genuine work only:

- Obtain actual CRM, manager, owner and non-financial sessions; verify permitted branch reads and direct other-branch denial through PostgREST, retained assigned-staff/assistance coordination, and denial of cash balances/history to non-financial roles while own earnings/collections remain.
- Observe real cashier handover: attendance/custody eligibility, physical count/variance, one audit, retained input/idempotency key on uncertain failure, station and Cash Flow feedback.
- Observe CRM/Staff Portal/room start: attendance rejection produces no countdown/status/success notification; permitted start preserves booking/bed and refreshes the correct surfaces.
- Observe legitimate clock-out blockers and completion/audit. Reproduce concurrency in TEST only, not fabricated Production attendance, money movements or bookings.
- Record environment, exact SHA, role and redacted outcomes; distinguish SQL execution, issued-token/PostgREST integration and physical browser/device testing.

**Remaining actionable gates:** effective Vercel Production/Preview target/key/bypass consistency and platform release-path certification; full authenticated transport and supervised operational/browser acceptance; independent acceptance of this final evidence publication. The prior RLS correction/delegation blocker and real-backend compilation blocker are resolved to the evidence boundaries above.

Only this report and exact already-installed migration source are published. No application/native/Desktop/recovery change, migration replay, operational mutation, main merge/push, environment change, ignore-rule override, Netlify repair or deployment was performed. Preserve the existing draft PR and recovery material. Stop for independent acceptance; do not begin RC-07.
