"use client";

import { useContext, useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import { useSWRConfig } from "swr";
import { WorkspaceGenerationContext } from "@/components/features/dashboard/use-workspace-generation";
import { getWorkspaceBusinessDate } from "@/components/features/dashboard/workspace-swr-cache";
import {
  pruneStaleTemporalData,
  readAllTemporalSnapshotsForScope,
  writeTemporalSnapshot,
  writeTemporalSyncState,
} from "@/lib/workspace/crm-temporal-db";
import { isCrmLive, onCrmLiveConnection } from "@/lib/realtime/crm-live-connection";
import { emitWorkspaceEntityDelta } from "@/lib/workspace/entity-delta-bus";
import { emitWorkspaceDomainEvent } from "@/components/features/dashboard/workspace-domain-events";
import { isColdPwaLogoutPending } from "@/lib/pwa/desktop-pwa-session";
import type {
  TemporalSyncBootstrapResponse,
  TemporalSyncDeltaResponse,
} from "@/app/api/crm/temporal-sync/route";
import type { RetainedModuleId } from "@/components/features/dashboard/workspace-retention-policy";

// The pages opened most. Each one costs dozens of database reads to preload, so the
// others load when the pointer or keyboard focus reaches their sidebar link. Their
// data is warmed separately below.
const CORE_CRM_ROUTES = ["/crm/today", "/crm/bookings", "/crm/schedule"] as const;

type WarmModuleName =
  | "bookings"
  | "schedule"
  | "cash-flow"
  | "attendance"
  | "dispatch"
  | "customers";

const MODULE_NAME_TO_RETAINED_ID: Record<WarmModuleName, RetainedModuleId> = {
  bookings: "crm-bookings",
  schedule: "crm-schedule",
  "cash-flow": "crm-cash-flow",
  attendance: "crm-attendance",
  dispatch: "crm-dispatch",
  customers: "crm-customers",
};

const CORE_WARM_MODULES: readonly WarmModuleName[] = [
  "bookings",
  "schedule",
  "cash-flow",
  "attendance",
  "dispatch",
  "customers",
];

/** Allows for a front desk computer whose clock is off. */
const CLOCK_MARGIN_MS = 5 * 60_000;
const ALIVE_TICK_MS = 30_000;
/** A longer pause means the computer slept or the tab was frozen. */
const MAX_TICK_GAP_MS = 2 * 60_000;

function isSaveDataEnabled(): boolean {
  if (typeof navigator === "undefined") return false;
  const conn = (navigator as unknown as { connection?: { saveData?: boolean } }).connection;
  return Boolean(conn?.saveData);
}

function buildScopedSwrTuple(scopeKey: string, moduleId: string, requestKey: string) {
  return ["cradlehub-workspace-scope", scopeKey, [moduleId, requestKey] as const] as const;
}

export function CrmWorkspaceWarmup({
  scopeKey,
  branchId,
  enabled = true,
}: {
  scopeKey: string;
  branchId: string;
  enabled?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { mutate } = useSWRConfig();
  const store = useContext(WorkspaceGenerationContext);
  const prefetchedRef = useRef(new Set<string>());
  const deltaInFlightRef = useRef(false);
  const pathnameRef = useRef(pathname);
  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    if (!enabled || !scopeKey || !branchId || typeof window === "undefined") return;
    if (isColdPwaLogoutPending()) return;

    let disposed = false;
    const businessDate = getWorkspaceBusinessDate();
    const timers: number[] = [];

    const runDeltaSync = async (sinceIso: string): Promise<boolean> => {
      if (disposed || deltaInFlightRef.current || !navigator.onLine) return false;
      deltaInFlightRef.current = true;
      try {
        const res = await fetch(
          `/api/crm/temporal-sync?date=${encodeURIComponent(businessDate)}&since=${encodeURIComponent(sinceIso)}`,
          { cache: "no-store", credentials: "same-origin" }
        );
        if (!res.ok || disposed) return false;
        const body = (await res.json()) as
          | TemporalSyncDeltaResponse
          | TemporalSyncBootstrapResponse;
        if (disposed || !body.ok) return false;

        if (body.mode === "bootstrap") {
          await Promise.all(
            body.modules.map(async (entry) => {
              await mutate(
                buildScopedSwrTuple(scopeKey, entry.moduleId, entry.requestKey),
                entry.payload,
                { revalidate: false }
              );
              await writeTemporalSnapshot({
                scopeKey,
                branchId,
                businessDate,
                moduleId: entry.moduleId,
                requestKey: entry.requestKey,
                payload: entry.payload,
                cursorIso: body.serverTime,
              });
            })
          );
          await writeTemporalSyncState({
            scopeKey,
            branchId,
            businessDate,
            cursorIso: body.serverTime,
            lastBootstrapAtMs: Date.now(),
          });
          return true;
        }

        // Apply surgical booking, task, attendance, and payment deltas into mounted SWR + listeners.
        for (const booking of body.changes.bookings) {
          emitWorkspaceEntityDelta({
            kind: "booking.status_patched",
            branchId,
            timestamp: Date.now(),
            booking: {
              id: booking.id,
              branchId,
              bookingDate: booking.booking_date,
              orderId: booking.order_id,
              status: booking.status,
              bookingProgressStatus: booking.booking_progress_status,
              paymentStatus: booking.payment_status,
              paymentMethod: booking.payment_method,
              amountPaid: booking.amount_paid,
              staffId: booking.staff_id,
              driverId: booking.driver_id,
              resourceId: booking.resource_id,
              startTime: booking.start_time,
              endTime: booking.end_time,
              deliveryType: booking.delivery_type,
            },
          });
        }

        for (const task of body.changes.workflowTasks) {
          if (task.task_type === "room_turnover") {
            emitWorkspaceDomainEvent({
              name: "room.changed",
              branchId,
              payload: { resourceId: task.entity_id },
            });
          }
          emitWorkspaceEntityDelta({
            kind: "workflow.task_changed",
            branchId,
            taskId: task.id,
            timestamp: Date.now(),
          });
        }

        for (const checkin of body.changes.shiftCheckins) {
          emitWorkspaceDomainEvent({
            name: "attendance.changed",
            branchId,
            payload: { staffId: checkin.staff_id },
          });
        }

        for (const tx of body.changes.financialTransactions) {
          emitWorkspaceDomainEvent({
            name: "booking.payment_changed",
            branchId,
            payload:
              tx.source_type === "booking_order"
                ? { orderId: tx.source_id ?? undefined }
                : { bookingId: tx.source_id ?? undefined },
          });
        }

        // More changes than one answer can carry: reload each screen when it is opened.
        store?.invalidateMany(
          body.truncated ? Object.values(MODULE_NAME_TO_RETAINED_ID) : body.staleModules
        );
        if (body.truncated) store?.invalidate("crm-work-queue");

        await writeTemporalSyncState({
          scopeKey,
          branchId,
          businessDate,
          cursorIso: body.serverTime,
          lastDeltaSyncAtMs: Date.now(),
        });
        return true;
      } catch {
        // Keep the saved data; the sync is tried again on the next tick.
        return false;
      } finally {
        deltaInFlightRef.current = false;
      }
    };

    let aliveAt = Date.now();
    /** When set, changes since this moment may be missing here. The first sync also
     *  covers the seconds between the page being built and the live connection starting. */
    let behindSince: number | null = aliveAt;
    const catchUp = () => {
      const since = behindSince;
      if (since === null || document.visibilityState === "hidden") return;
      void runDeltaSync(new Date(since - CLOCK_MARGIN_MS).toISOString()).then((done) => {
        if (!done || behindSince !== since) return;
        behindSince = null;
        aliveAt = Date.now();
      });
    };

    const runBootstrap = async (modules: readonly WarmModuleName[]) => {
      if (disposed || modules.length === 0 || !navigator.onLine) return;
      try {
        const res = await fetch(
          `/api/crm/temporal-sync?bootstrap=1&date=${encodeURIComponent(businessDate)}&modules=${encodeURIComponent(modules.join(","))}`,
          { cache: "no-store", credentials: "same-origin" }
        );
        if (!res.ok || disposed) return;
        const body = (await res.json()) as TemporalSyncBootstrapResponse;
        if (disposed || !body.ok || body.mode !== "bootstrap") return;

        await Promise.all(
          body.modules.map(async (entry) => {
            await mutate(
              buildScopedSwrTuple(scopeKey, entry.moduleId, entry.requestKey),
              entry.payload,
              { revalidate: false }
            );
            await writeTemporalSnapshot({
              scopeKey,
              branchId,
              businessDate,
              moduleId: entry.moduleId,
              requestKey: entry.requestKey,
              payload: entry.payload,
              cursorIso: body.serverTime,
            });
          })
        );

        await writeTemporalSyncState({
          scopeKey,
          branchId,
          businessDate,
          cursorIso: body.serverTime,
          lastBootstrapAtMs: Date.now(),
        });
      } catch {
        // Progressive enhancement: never block normal navigation if warmup fails.
      }
    };

    // 1. Hydrate SWR immediately from IndexedDB + prune stale scopes/dates.
    void (async () => {
      await pruneStaleTemporalData({ scopeKey, businessDate });
      const snapshots = await readAllTemporalSnapshotsForScope({ scopeKey, businessDate });
      if (disposed) return;

      const cachedModuleIds = new Set<string>();
      for (const snapshot of snapshots) {
        cachedModuleIds.add(snapshot.moduleId);
        // The open screen just came from the server; never cover it with a saved copy.
        if (store?.getSnapshot(snapshot.moduleId as RetainedModuleId).isActive) continue;
        void mutate(
          buildScopedSwrTuple(scopeKey, snapshot.moduleId, snapshot.requestKey),
          snapshot.payload,
          { revalidate: false }
        );
      }
      // Ask for everything since the oldest saved screen, so none is left behind.
      if (snapshots.length > 0) {
        behindSince = Math.min(
          behindSince ?? aliveAt,
          ...snapshots.map((snapshot) => snapshot.updatedAtMs)
        );
      }
      if (isCrmLive()) catchUp();

      const missingModules = CORE_WARM_MODULES.filter(
        (name) => !cachedModuleIds.has(MODULE_NAME_TO_RETAINED_ID[name])
      );

      if (missingModules.length > 0) {
        // Fresh sign-in / new business day: warm-populate missing core CRM modules in background.
        const priorityBatch = missingModules.filter(
          (m) => m === "bookings" || m === "schedule" || m === "cash-flow"
        );
        const secondaryBatch = missingModules.filter(
          (m) => m !== "bookings" && m !== "schedule" && m !== "cash-flow"
        );
        timers.push(
          window.setTimeout(() => {
            if (priorityBatch.length > 0) {
              void runBootstrap(priorityBatch);
            }
          }, 220)
        );
        if (secondaryBatch.length > 0) {
          timers.push(
            window.setTimeout(() => {
              void runBootstrap(secondaryBatch);
            }, 950)
          );
        }
      }
    })();

    // 2. Stagger full route JS/RSC prefetches so sidebar switches feel native & instant.
    if (!isSaveDataEnabled()) {
      CORE_CRM_ROUTES.filter((route) => route !== pathnameRef.current).forEach((route, index) => {
        if (prefetchedRef.current.has(route)) return;
        const delayMs = 120 + index * 140;
        timers.push(
          window.setTimeout(() => {
            if (disposed || prefetchedRef.current.has(route)) return;
            try {
              router.prefetch(route, { kind: PrefetchKind.FULL });
              prefetchedRef.current.add(route);
            } catch {
              // Best-effort prefetch.
            }
          }, delayMs)
        );
      });
    }

    // While the live connection holds, events keep every screen current and nothing is
    // asked. This compares clocks only, to notice sleep, freezing or a lost connection.
    const onTick = () => {
      // Without the live connection no event arrives, so every tick has to ask.
      if (!isCrmLive() || Date.now() - aliveAt > MAX_TICK_GAP_MS) behindSince ??= aliveAt;
      if (behindSince !== null) catchUp();
      else aliveAt = Date.now();
    };
    const ticker = window.setInterval(onTick, ALIVE_TICK_MS);
    const stopListening = onCrmLiveConnection((connected) => {
      if (connected) catchUp();
      else behindSince ??= aliveAt;
    });
    document.addEventListener("visibilitychange", onTick);

    return () => {
      disposed = true;
      for (const timer of timers) window.clearTimeout(timer);
      window.clearInterval(ticker);
      stopListening();
      document.removeEventListener("visibilitychange", onTick);
    };
  }, [branchId, enabled, mutate, router, scopeKey, store]);

  return null;
}
