import "server-only";

import { logError } from "@/lib/logger";
import { markNotificationResolved } from "@/lib/notifications/workflow-notifications-store";
import { resolveWorkflowTask } from "@/lib/notifications/workflow-task-store";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Read/claim/dismissal is not business resolution.
 * Only call these reconcilers after the owning booking/attendance writer
 * successfully commits the corresponding authoritative state transition.
 * A notification cleanup failure must never turn a committed business write
 * into a misleading "booking failed" response.
 */
async function bestEffortReconcile(
  context: string,
  entityId: string,
  work: () => Promise<void>
): Promise<boolean> {
  try {
    await work();
    return true;
  } catch (error) {
    logError("notification.shared_resolution_failed", { context, entityId, error });
    return false;
  }
}

/** Clears the shared branch CRM confirmation request, NOT payment/staff work. */
export async function resolveConfirmedBookingRequestAlerts(input: {
  branchId: string;
  bookingIds: readonly string[];
}): Promise<void> {
  const ids = [...new Set(input.bookingIds.filter(Boolean))];
  await Promise.all(
    ids.map((bookingId) =>
      bestEffortReconcile("booking_confirmed", bookingId, () =>
        markNotificationResolved({
          branchId: input.branchId,
          targetWorkspace: "crm",
          type: "booking_created",
          entityType: "booking",
          entityId: bookingId,
        })
      )
    )
  );
}

/** Clears only actions made obsolete by the authoritative closed exception. */
export async function resolveClosedAttendanceExceptionAlerts(input: {
  branchId: string;
  exceptionId: string;
  actorStaffId: string | null;
  isTest?: boolean;
}): Promise<{ complete: boolean }> {
  try {
    const source = await createAdminClient()
      .from("attendance_exceptions")
      .select("status, is_test")
      .eq("id", input.exceptionId)
      .eq("branch_id", input.branchId)
      .maybeSingle();
    if (
      source.error ||
      source.data?.status !== "resolved" ||
      (input.isTest !== undefined && source.data.is_test !== input.isTest)
    )
      return { complete: false };
  } catch (error) {
    logError("notification.attendance_resolution_source_unverified", {
      exceptionId: input.exceptionId,
      error,
    });
    return { complete: false };
  }
  const scope = {
    branchId: input.branchId,
    entityType: "attendance_exception" as const,
    entityId: input.exceptionId,
  };
  const results = await Promise.all([
    bestEffortReconcile("attendance_staff_question", input.exceptionId, () =>
      markNotificationResolved({
        ...scope,
        targetWorkspace: "staff",
        type: "attendance_issue_question",
      })
    ),
    bestEffortReconcile("attendance_crm_response", input.exceptionId, () =>
      markNotificationResolved({
        ...scope,
        targetWorkspace: "crm",
        type: "attendance_issue_response",
      })
    ),
    bestEffortReconcile("attendance_crm_follow_up", input.exceptionId, () =>
      resolveWorkflowTask({
        branchId: input.branchId,
        workspaceScope: "crm",
        taskType: "attendance_issue_follow_up",
        entityType: "attendance_exception",
        entityId: input.exceptionId,
        completedByStaffId: input.actorStaffId,
        dedupeKey: `attendance-follow-up:${input.exceptionId}`,
      })
    ),
    bestEffortReconcile("attendance_owner_technical_escalation", input.exceptionId, () =>
      resolveWorkflowTask({
        branchId: input.branchId,
        workspaceScope: "owner",
        assignedToRole: "owner",
        taskType: "attendance_technical_escalation",
        entityType: "attendance_exception",
        entityId: input.exceptionId,
        completedByStaffId: input.actorStaffId,
        dedupeKey: `attendance-technical:${input.exceptionId}`,
      })
    ),
  ]);
  return { complete: results.every(Boolean) };
}
