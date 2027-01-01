import type { getCrmServiceStartSnapshotAction } from "@/app/(dashboard)/crm/service-start-actions";
import type { getCrmPaymentReadySnapshotAction } from "@/app/(dashboard)/crm/service-completion-actions";
import type { PendingCrmBookingSnapshot } from "@/lib/notifications/pending-booking-policy";
import { getCrmSnapshotsAction } from "@/app/(dashboard)/crm/snapshot-actions";
import { isCrmLive, onCrmLiveConnection } from "@/lib/realtime/crm-live-connection";
import {
  WORKSPACE_ENTITY_DELTA_EVENT,
  type WorkspaceEntityDelta,
} from "@/lib/workspace/entity-delta-bus";

export type CrmSnapshotResults = {
  serviceStart: Awaited<ReturnType<typeof getCrmServiceStartSnapshotAction>>;
  paymentReady: Awaited<ReturnType<typeof getCrmPaymentReadySnapshotAction>>;
  pendingBookings: PendingCrmBookingSnapshot;
};
export type CrmSnapshotPart = keyof CrmSnapshotResults;

/** Long enough to join checks started by the same event; too short to notice. */
const BATCH_WINDOW_MS = 25;

type Batch = {
  parts: Set<CrmSnapshotPart>;
  response: Promise<Partial<CrmSnapshotResults>>;
};
let openBatch: Batch | null = null;

/** Fetches one check, sharing a single request with others due at the same time. */
export async function requestCrmSnapshot<Part extends CrmSnapshotPart>(
  part: Part
): Promise<CrmSnapshotResults[Part]> {
  if (!openBatch) {
    const parts = new Set<CrmSnapshotPart>();
    openBatch = {
      parts,
      response: new Promise((resolve, reject) => {
        setTimeout(() => {
          openBatch = null;
          getCrmSnapshotsAction([...parts]).then(resolve, reject);
        }, BATCH_WINDOW_MS);
      }),
    };
  }
  openBatch.parts.add(part);
  const result = (await openBatch.response)[part];
  if (!result) throw new Error(`CRM background check failed: ${part}`);
  return result as CrmSnapshotResults[Part];
}

/** How often to check anyway: rarely while events arrive, more often when they cannot. */
export const CRM_SAFETY_MS = 5 * 60_000;
export const CRM_OFFLINE_MS = 30_000;
const TICK_MS = 5_000;
/** A booking often changes several rows at once; wait for the last of them. */
const EVENT_JOIN_MS = 1_500;

type Watcher = { run: () => void; lastRunAt: number; wakeAt: number | null };
export type CrmCheck = {
  /** Checks again after this many milliseconds, when the next service falls due. */
  wakeIn: (ms: number | null | undefined) => void;
  stop: () => void;
};

const watchers = new Set<Watcher>();
let stopWatching: (() => void) | null = null;

function runWatchers(due: (watcher: Watcher, now: number) => boolean): void {
  // A hidden tab would skip its checks anyway; each one runs again when shown.
  if (document.visibilityState === "hidden") return;
  const now = Date.now();
  for (const watcher of [...watchers]) {
    if (!due(watcher, now)) continue;
    watcher.lastRunAt = now;
    watcher.wakeAt = null;
    watcher.run();
  }
}

function startWatching(): () => void {
  let joinTimer: ReturnType<typeof setTimeout> | null = null;
  const everyone = () => true;
  const onEvent = () => {
    joinTimer ??= setTimeout(() => {
      joinTimer = null;
      runWatchers(everyone);
    }, EVENT_JOIN_MS);
  };
  const onDelta = (event: Event) => {
    const delta = (event as CustomEvent<WorkspaceEntityDelta>).detail;
    if (delta?.kind === "booking.upserted" || delta?.kind === "booking.status_patched") onEvent();
  };
  // Compares clocks only; it does not contact the server.
  const ticker = setInterval(() => {
    const limit = isCrmLive() ? CRM_SAFETY_MS : CRM_OFFLINE_MS;
    runWatchers(
      ({ wakeAt, lastRunAt }, now) => (wakeAt !== null && now >= wakeAt) || now - lastRunAt >= limit
    );
  }, TICK_MS);
  window.addEventListener(WORKSPACE_ENTITY_DELTA_EVENT, onDelta);
  const stopListening = onCrmLiveConnection((connected) => {
    if (connected) onEvent(); // Catch up on anything missed before the connection.
  });
  return () => {
    if (joinTimer) clearTimeout(joinTimer);
    clearInterval(ticker);
    window.removeEventListener(WORKSPACE_ENTITY_DELTA_EVENT, onDelta);
    stopListening();
  };
}

/** Runs a check when bookings change, when something falls due, and as a safety net. */
export function watchCrmCheck(run: () => void): CrmCheck {
  const watcher: Watcher = { run, lastRunAt: Date.now(), wakeAt: null };
  watchers.add(watcher);
  stopWatching ??= startWatching();
  return {
    wakeIn: (ms) => {
      watcher.wakeAt =
        typeof ms === "number" && Number.isFinite(ms) ? Date.now() + Math.max(0, ms) : null;
    },
    stop: () => {
      watchers.delete(watcher);
      if (watchers.size > 0) return;
      stopWatching?.();
      stopWatching = null;
    },
  };
}
