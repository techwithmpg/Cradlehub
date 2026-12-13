# RC-04 historical reconciliation

**Verdict — PASS FOR INDEPENDENT REVIEW.** The owner authorized completing remaining RC-04 reconciliation, evidence corrections, a fast-forward of the existing branch, targeted checks, candidate publication and one replacement draft PR. This supersedes the earlier RC-04-C01 dispatch and baseline instructions. This correction changes three report files. Application implementation, SQL, native code and assets have no correction diff. RC-05 requires independent review and explicit owner authorization.

## Reconciled baseline and premature merge

| Checkpoint | SHA |
| --- | --- |
| Original local main, preserved | `c242efe5c745a072b93a330b021493aa074c3257` |
| Previous accepted remote main | `64a32e7c051edc67ede4e75fc03cdcf439a62607` |
| Original comparison checkpoint | `21145bc27ac89f747d616a4eb091facbc2592e2c` |
| Previous published RC-04 candidate | `ddedeac9236655754eb2506cc51b08b9b55501ee` |
| Current remote main and correction base | `1037909c15b1e0bc802982cb4163c67a2a007157` |
| Candidate and merge tracked tree | `eb7acbaf724e2fcbcd429cc0df2c70e589290667` |

[PR #118](https://github.com/techwithmpg/Cradlehub/pull/118) merged at 12:03:01 UTC on December 12, 2026, before stage acceptance. Its merge commit has parents `64a32e7c` and `ddedeac9`. The previous branch had zero branch-only commits and was one commit behind main, with identical trees. After exact remote-ref verification and a fetch without pruning, `git switch --no-guess fix/attendance-schedule-auto-recovery` and `git merge --ff-only refs/remotes/origin/main` both exited 0. HEAD and tree matched the table. Local main stayed at its original SHA. The assignment watch was paused, its mutex was available, and the process inventory showed no competing process explicitly using this checkout.

The premature merge is an open governance incident. It does not establish RC-04 acceptance or completion of RC-05 through RC-07. Read-only GitHub inspection reported main `protected: false` and an empty applicable branch-rule list. Owner action is needed to establish protection and review gates. Repository administration stayed outside this correction.

## Resolution of RC-04 findings

| Finding | Published correction and evidence |
| --- | --- |
| Historical decisions were only local | [Sanitized register](RC-04-HISTORICAL-REGISTER-2026-12-12.md) accounts for all 171 entries across 13 source groups, gives current equivalents and disposition reasons, and summarizes 57 worktrees and related recovery evidence. The numeric columns total 21 identical, 95 changed, 54 absent and one missing entry without double-counting. |
| Three database dependencies omitted | [Database register](RC-04-DATABASE-DEPENDENCIES-2026-12-12.md) documents actual recovery and bed-assignment callers, expected parameters, validation, error handling and required grants. It carries cash handover, service-start, clock-out, Driver and strict-resource dependencies. Missing authoritative SQL and installed Production evidence are explicit. |
| Netlify failure remained in release scope | Owner decision retires Netlify from CradleHub release scope and identifies Vercel as the intended Web platform. The historical preview failure is an obsolete integration status. Its bot comment and status show attachment at the prior candidate. Unlinking is unverified. With no applicable main protection/rules reported, a required Netlify gate was not established. Integration cleanup remains separate. |
| Verification gaps | Current authorization tests deny absent session, absent profile, unauthorized role and cross-branch CRM access before admin-client creation, and allow CRM, manager and cross-branch owner use. Discovery is uncontaminated. The expanded focused run covers schedule recovery, bed validation/conflicts, resource eligibility and preserved operations. Results below are newly executed. |

The three files are this completion report, the historical register and the database register. No new P0/P1 application defect was established by inspection or focused tests. Urgent Production compatibility evidence remains open.

## Current verification

The correction base and final application tree are identical. Tests use mocks, fixtures or source inspection with no database target or real delivery. Node's network permission was checked as disabled. Vitest needed native addons, workers and child-process permissions for Windows compiler/path resolution. Those allowances reduce the Node permission model's isolation, so selected suites were inspected and the results do not establish a system-wide network barrier.

| Command or check | Outcome |
| --- | --- |
| `node node_modules/typescript/bin/tsc --noEmit --incremental false` | Normal-access rerun exited 0 with zero diagnostics. The first restricted run exited 2 with dependency-resolution-related diagnostics consistent with the earlier recorded dependency-junction limitation. |
| `node node_modules/eslint/bin/eslint.js vitest.config.ts src/lib/actions/attendance-queue.ts tests/lib/attendance/attendance-queue-authorization.test.ts` | Exit 0. Preserved security and discovery code inspected. This correction modifies documentation only. |
| `node --permission --allow-addons --allow-fs-read=* --allow-fs-write=* --allow-worker --allow-child-process node_modules/vitest/vitest.mjs list --filesOnly --json` | Exit 0. 596 suites, 545 under tests and 51 under src. Zero historical paths and zero difference from tracked test-file inventory. All 595 original suites plus the queue authorization suite remain. |
| Focused command below | Exit 0. 22 suites and 290 tests passed. A Node TimeoutNaN warning occurred without test failure. |
| `git diff --check` and `git diff --cached --check` | Exit 0 on the final correction. A trailing line-ending whitespace finding was corrected before staging. |
| Scope, links, conflict markers and sensitive-content checks | All relative links resolve. Conflict-marker and credential/private-path pattern scans passed. Manual review of all three documents found no raw recovery patches, private records or signing material. Pattern scanning has limited coverage. Protected application/configuration paths have zero diff. Register arithmetic matches 13 groups and 171 entries. |
| Ancestry and remote refs | The previous candidate is an ancestor of the reconciled base. The correction is committed directly on that base and remote main is rechecked before publication. |

```powershell
node --permission --allow-addons --allow-fs-read=* --allow-fs-write=* --allow-worker --allow-child-process node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=3 tests/lib/attendance/attendance-queue-authorization.test.ts src/lib/queries/front-desk-duty-contract.test.ts src/lib/engine/exact-crm-booking-time.test.ts src/lib/engine/group-booking-attendance.test.ts src/lib/engine/service-resource-eligibility.test.ts tests/lib/engine/resource-availability-strict.test.ts tests/lib/cash-flow/cash-session-close-handover.test.ts tests/lib/attendance/smart-dynamic-clock-out.test.ts tests/lib/queries/web-att-02-handover-isolation.test.ts tests/lib/staff/staff-readiness-notifications-and-actions.test.ts tests/components/dashboard/workspace-generation-swr.test.tsx tests/api/crm-customer-search-scope.test.ts tests/lib/services/service-mutation.test.ts tests/lib/optimization/unified-engine.test.ts tests/lib/optimization/crm-operations-pipeline.test.ts tests/lib/home-service/driver-assignment-integrity.test.ts tests/components/crm/cradle-flow-quick-payment-modal.test.tsx tests/lib/notifications/push-subscription-schema.test.ts tests/lib/attendance/schedule-recovery-policy.test.ts tests/lib/bookings/bed-assignment-contract.test.ts tests/lib/crm/crm-bookings-operational.test.ts tests/lib/attendance/v2-policy.test.ts
```

Previous checkpoint evidence remains 224 tests across 18 suites, TypeScript exit 0 with normal dependency access, scoped ESLint exit 0 and 596 discovered suites. Those are prior results. The five previously reported ESLint errors, 49 warnings and complete uncontaminated regression execution remain RC-05 work.

## CI and deployed baseline

- At `ddedeac9`, [Driver Native Navigation Foundation QA](https://github.com/techwithmpg/Cradlehub/actions/runs/48968892044) completed successfully, including the isolated Android foundation and server contracts.
- At that same candidate, [Driver Home Service Hotfix QA](https://github.com/techwithmpg/Cradlehub/actions/runs/48968892016) failed in the Next.js build after its type check, targeted tests and ESLint passed. Available job logs confirm missing Supabase URL/key during prerender. No workflow artifacts were available from either run. Carry isolated TEST build configuration into RC-05/RC-06. Production credentials must stay out of this gate.
- Vercel metadata for [the merge deployment](https://vercel.com/techwithmpg-6128s-projects/cradlehub/5e1EAfU93urtS8SuyggCiyFDCWba) reports `1037909c`, `main`, `READY` and `production`. Read-only alias queries assigned both public domains to that deployment. This establishes deployment metadata, with application and database operation still awaiting authorized verification.

## Recovery, Production dependencies and rollback

The [historical register](RC-04-HISTORICAL-REGISTER-2026-12-12.md) carries the prior read-only integrity checks for 57 worktrees, 17 backup directories, both bundles, Gate 3.2 reversible patch and saved source. Three original Driver APKs and three recovery copies matched SHA-256 `410AD0616E2413ED9333423A4EF8F09C953167BB5E3C285A9F59CA589220A896`. Previously verified public certificate SHA-256 is `b1a13afa4154ef930bd44c93536e1b6f6568e8487cb268b540495461603354b1`. Matching private signing-key custody remains unverified and blocks destructive cleanup or signed-release replacement.

**REPOSITORY-RECORDED PRODUCTION EVIDENCE** — The existing migration references and reports describe expected cash, attendance, clock-out, Driver, persistent bed and strict service-resource contracts. Authoritative SQL for the three omitted RPCs could not be established from available local evidence. Request separately authorized read-only Production compatibility verification urgently because this application tree has already reached Production. RC-10 owns full database reconciliation.

This correction has documentation-only runtime impact. Publication to the existing review branch may trigger a normal Preview. Production access, database execution, external notification delivery, native/Desktop changes and deployment initiation were outside the execution. For a documentation rollback, revert the correction commit through normal review. Any response to the premature merge or incompatible Production contract requires a separate owner-approved rollback or forward-fix plan. Preserve original attendance, bookings, custody, migration history and recovery evidence.

## Publication and next stage

Commit the three-document correction on `fix/attendance-schedule-auto-recovery`, verify its fast-forward publication and create one replacement draft PR targeting `main`. The PR records the exact final candidate SHA and references closed PR #118. Independent review, RC-05 quality gates, RC-06 compatibility/build evidence and the RC-07 owner acceptance gate remain open. No auto-merge is authorized.

**Next stage — RC-05, full quality gates and regression remediation, pending independent review and explicit owner authorization.**
