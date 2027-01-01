"use server";

import type { CrmSnapshotPart, CrmSnapshotResults } from "@/lib/workspace/crm-snapshot-batcher";

/**
 * Runs the CRM background checks that came due together in one request. Each
 * part keeps its own authorization and branch scoping; one failing part is
 * omitted so that the others still reach the page.
 */
export async function getCrmSnapshotsAction(
  parts: CrmSnapshotPart[]
): Promise<Partial<CrmSnapshotResults>> {
  const wanted = new Set(Array.isArray(parts) ? parts : []);
  const results: Partial<CrmSnapshotResults> = {};
  const jobs: Promise<void>[] = [];

  if (wanted.has("serviceStart")) {
    jobs.push(
      import("./service-start-actions")
        .then((module) => module.getCrmServiceStartSnapshotAction())
        .then((value) => void (results.serviceStart = value))
    );
  }
  if (wanted.has("paymentReady")) {
    jobs.push(
      import("./service-completion-actions")
        .then((module) => module.getCrmPaymentReadySnapshotAction())
        .then((value) => void (results.paymentReady = value))
    );
  }
  if (wanted.has("pendingBookings")) {
    jobs.push(
      import("./pending-booking-actions")
        .then((module) => module.getCrmPendingBookingSnapshotAction())
        .then((value) => void (results.pendingBookings = value))
    );
  }

  const settled = await Promise.allSettled(jobs);
  const failed = settled.find((job) => job.status === "rejected");
  // Nothing succeeded: let redirects and authorization errors surface as before.
  if (failed && Object.keys(results).length === 0) throw failed.reason;
  return results;
}
