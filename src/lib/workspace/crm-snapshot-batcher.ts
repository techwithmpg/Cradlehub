import type { getCrmServiceStartSnapshotAction } from "@/app/(dashboard)/crm/service-start-actions";
import type { getCrmPaymentReadySnapshotAction } from "@/app/(dashboard)/crm/service-completion-actions";
import type { PendingCrmBookingSnapshot } from "@/lib/notifications/pending-booking-policy";
import { getCrmSnapshotsAction } from "@/app/(dashboard)/crm/snapshot-actions";

export type CrmSnapshotResults = {
  serviceStart: Awaited<ReturnType<typeof getCrmServiceStartSnapshotAction>>;
  paymentReady: Awaited<ReturnType<typeof getCrmPaymentReadySnapshotAction>>;
  pendingBookings: PendingCrmBookingSnapshot;
};
export type CrmSnapshotPart = keyof CrmSnapshotResults;

export const CRM_POLL_MS = 30_000;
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

const subscribers = new Map<symbol, { everyTicks: number; run: () => void }>();
let timer: ReturnType<typeof setInterval> | null = null;
let ticks = 0;

/** One shared 30-second timer, so that checks fall due together and can be joined. */
export function subscribeToCrmPoll(run: () => void, everyTicks = 1): () => void {
  const id = Symbol("crm-poll");
  subscribers.set(id, { everyTicks, run });
  timer ??= setInterval(() => {
    ticks += 1;
    for (const subscriber of [...subscribers.values()]) {
      if (ticks % subscriber.everyTicks === 0) subscriber.run();
    }
  }, CRM_POLL_MS);
  return () => {
    subscribers.delete(id);
    if (subscribers.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
      ticks = 0;
    }
  };
}
