# CRM Chrome standalone navigation efficiency

## REPOSITORY-RECORDED PRODUCTION EVIDENCE

Base: 6f02637f9919073af1d8eec3f0a79fbc58d92e45. Web controlled stabilization; no native Desktop or Staff PWA changes.

- The repository contains a Staff manifest and worker scoped to /staff/. CRM layout and dashboard shell do not register a CRM worker. public/sw.js is a legacy unregister/cache cleanup script, not a CRM offline cache. Installed Chrome identity and actual service-worker registrations must still be verified on the real workstation.
- CRM sidebar already disables prefetch for CRM subroutes. Do not restore blanket FULL prefetch or introduce authenticated offline caching.
- Dashboard uses retained modules and scoped generations. Current sync-generations clones all entries even when generation fields are unchanged; out-of-scope events notify the store even with an empty dependency list. Preserve identities for unchanged entries, memoize frames and keep registration/active-module dependencies stable. Preserve retained limits, state restoration, authorization, dirty/unsaved protection and server validation.
- Persistent Operations Assistant was executing its background hook before testing route visibility. The hook also aborted/restarted reads on event bursts. Disable background requests/subscriptions on existing excluded routes; use the existing coalesced-refresh helper for the initial read and subsequent invalidations. Keep manual mutation actions, conflict checks and existing route visibility unchanged. Superseded reads cannot commit over an invalidation or accepted authoritative summary.
- No changes to login authorization, routing scope, manifest identity, worker/cache behavior, public booking, database or installed mobile PWA. No new polling, offline persistence or speculative prefetch.

## Evidence and release gate

Source-level correction only until CI and real authenticated Chrome profiling. Existing PR QA extended with focused hook, generation, registry and retained-provider tests; type-check, lint and isolated build. No local/native browser measurement was performed. No speedup percentage or production timing is asserted.

Acceptance: actual installed Chrome cold/warm launch, login, Today, Bookings, Schedule, Attendance, Cash Flow, Dispatch, repeated return navigation, rapid realtime event bursts, wallboard exclusions, branch and role change, protected drafts, logout, and mobile Staff PWA smoke. Compare request waterfall, JS long tasks, heap and navigation p50/p95 against current production. Check optimizer warnings remain visible and authoritative, and no duplicated background reads per affected consumer. Preserve existing server-side mutation validation.

Rollback: revert this PR; no schema changes. Existing installation identity is intentionally unchanged; a separate manifest or update manager would require review and real install/upgrade testing.
