# RC-04 historical reconciliation

**Status** — Ready for independent review, subject to publication on `fix/attendance-schedule-auto-recovery`. The owner authorized RC-04 Web reconciliation and review-branch publication. Starting candidate `21145bc27ac89f747d616a4eb091facbc2592e2c` matched its remote ref and was six commits ahead of accepted `main` at `64a32e7c051edc67ede4e75fc03cdcf439a62607`.

## Changes

- Both attendance queue server actions now resolve the current staff identity, check booking authority, and scope the requested branch for non-owner staff before queue reads. Queue status also scopes its staff lookup to the requested branch. Mocked tests cover absent sessions, unauthorized roles, branch restrictions, and authorized CRM, manager and owner access.
- Vitest now discovers suites under `src/**` and `tests/**` using its installed default test patterns and exclusions, plus the existing explicit historical-directory exclusions. The previous config already excluded `.worktrees` and `.gate32-release-476bedbf`.
- Historical reconciliation covered 171 comparison entries through 13 source groups, plus relevant committed history and stashes. The candidate retained Gate 3's daily duty evidence, fresh and overnight attendance, cash handover, customer refresh, bed allocation and payment flow. Current Staff PWA readiness, server-authorized clock-out, catalog mutations and optimizer controls superseded the older variants. Parallel Gemini advisor drafts, temporary duration authority and general Staff APK experiments remain in recovery.

## Verification

| Check | Result |
| --- | --- |
| `node node_modules/vitest/vitest.mjs list --filesOnly --json` | Exit 0. 596 suites matched the current inventory, including 51 colocated suites and zero historical suites. The 595 starting suites are retained. |
| `node node_modules/typescript/bin/tsc --noEmit --incremental false` | Exit 0 at the pre-implementation and final checkpoints with normal access to dependency junctions. |
| `node node_modules/eslint/bin/eslint.js vitest.config.ts src/lib/actions/attendance-queue.ts tests/lib/attendance/attendance-queue-authorization.test.ts` | Exit 0. |
| Focused Vitest with Node networking disabled | Exit 0. 224 tests across 18 suites covering queue authorization, bookings, staff readiness, cash handover, optimizer, driver assignment and notifications. |
| `git diff --check origin/main` and candidate inspection | Branch whitespace passed. Scoped review covered history, conflict markers, sensitive paths and common credential patterns. Pattern checks have limited coverage. |

The previously reported five ESLint errors and 49 warnings remain RC-05 inputs. The earlier contaminated full Vitest run provides no release gate result. The latest accepted `main` has a ready Vercel Production deployment. The starting candidate was classified as Preview, and the candidate branch matched no custom environment or production domain. Repository workflows use pull request or manual triggers. Review publication may create another Preview.

## Recovery and production dependencies

The local reconciliation register links each group to its recovery evidence. A verified thin bundle, reversible patch and hash-checked source copy now cover the independent nested Gate 3.2 checkout's unique commits and source changes. Its original directory and ignored contents remain protected. All 57 registered worktrees remain in place.

The dedicated Driver release APK and its three recovery copies matched SHA-256 `410AD0616E2413ED9333423A4EF8F09C953167BB5E3C285A9F59CA589220A896`. `apksigner` verified the expected certificate. The matching private key remains unverified. Coupled native navigation, GPS and build variants remain available for Driver review.

RC-10 must check the installed cash handover and service-start RPCs against `20261205170000` and `20261205214319`, including role and execute grants. Verify the deployed portal clock-out contract, Driver assignment RPC and branch-to-service treatment mappings through separately authorized checks. Strict treatment mapping requires its server-side flag and complete branch mappings. These are repository and local test observations. The current task made zero database or external delivery calls.

**Next stage** — RC-05 requires external review and owner authorization. Main merge, cleanup, production verification and schema work remain separate owner gates.
