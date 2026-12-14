import type { WorkspaceNotification } from "./types";

/**
 * A popup is a temporary presentation, not an authorization or task-state transition.
 * Non-urgent updates stay in the bell. Shared action state remains server-owned.
 */
export function shouldPresentActionPopup(
  notification: Pick<WorkspaceNotification, "status" | "requires_action" | "priority">
): boolean {
  return (
    notification.status === "unread" &&
    notification.requires_action === true &&
    (notification.priority === "high" || notification.priority === "critical")
  );
}

/** Read/dismissed is not resolved. Open operational work cannot be dismissed by one viewer. */
export function canDismissNotification(
  notification: Pick<WorkspaceNotification, "requires_action" | "status">
): boolean {
  return (
    !notification.requires_action &&
    (notification.status === "unread" || notification.status === "read")
  );
}

/**
 * Committed operational events eligible for foreground feedback.
 * Presentation does not change operational authority.
 */
export function isOperationalFeedbackToast(
  notification: Pick<WorkspaceNotification, "status" | "type" | "dedupe_key" | "entity_type" | "target_workspace"> & { metadata?: WorkspaceNotification["metadata"] }
): boolean {
  if (notification.status !== "unread" || notification.target_workspace !== "crm") return false;

  const meta =
    notification.metadata && typeof notification.metadata === "object" && !Array.isArray(notification.metadata)
      ? (notification.metadata as Record<string, unknown>)
      : null;

  if (meta?.crm_operational_feedback === true || typeof meta?.service_transition_event_id === "string") {
    return true;
  }

  return (
    notification.entity_type === "branch_resource" &&
    notification.type === "booking_status_changed" &&
    typeof notification.dedupe_key === "string" &&
    (notification.dedupe_key.startsWith("utility-room-ready:") ||
      notification.dedupe_key.startsWith("utility-room-cleaning:"))
  );
}

export type WorkspaceToastTone =
  | "success"
  | "info"
  | "warning"
  | "error";

export const WORKSPACE_TOAST_DURATION_MS = {
  success: 5000,
  info: 7000,
  warning: 12000,
  error: 15000,
} as const;

type WorkspaceToastInput = Pick<WorkspaceNotification, "status" | "requires_action" | "priority" | "type" | "dedupe_key" | "entity_type" | "target_workspace"> & { metadata?: WorkspaceNotification["metadata"] };

// Explicitly allow meaningful booking updates.
// Generic status changes require their own verified
// operational event contract before becoming toasts.
const BOOKING_UPDATE_TYPES = new Set([
  "booking_assigned",
  "home_service_assigned",
  "booking_rescheduled",
  "booking_cancelled",
  "booking_reassigned",
]);

const OPERATIONAL_WORKSPACES = new Set([
  "crm",
  "staff",
  "driver",
  "utility",
]);

export function getWorkspaceToastPresentation(
  notification: WorkspaceToastInput
): {
  tone: WorkspaceToastTone;
  duration: number;
} | null {
  if (notification.status !== "unread") return null;

  let tone: WorkspaceToastTone;

  if (shouldPresentActionPopup(notification)) {
    tone = notification.priority === "critical"
      ? "error"
      : "warning";
  } else if (notification.requires_action) {
    // Keep lower-priority actionable requests in
    // their authorized inbox until explicitly classified.
    return null;
  } else if (
    !notification.requires_action &&
    notification.target_workspace === "crm" &&
    notification.type === "booking_status_changed" &&
    notification.entity_type === "booking" &&
    notification.dedupe_key?.startsWith("driver_arrival:")
  ) {
    tone = "info";
  } else if (isOperationalFeedbackToast(notification)) {
    const meta =
      notification.metadata && typeof notification.metadata === "object" && !Array.isArray(notification.metadata)
        ? (notification.metadata as Record<string, unknown>)
        : null;
    const isCompletionMilestone =
      meta?.service_transition === "completed" ||
      (typeof notification.dedupe_key === "string" &&
        notification.dedupe_key.startsWith("utility-room-ready:"));
    tone = isCompletionMilestone ? "success" : "info";
  } else if (
    OPERATIONAL_WORKSPACES.has(notification.target_workspace) &&
    BOOKING_UPDATE_TYPES.has(notification.type)
  ) {
    tone = "info";
  } else {
    return null;
  }

  return {
    tone,
    duration: WORKSPACE_TOAST_DURATION_MS[tone],
  };
}





