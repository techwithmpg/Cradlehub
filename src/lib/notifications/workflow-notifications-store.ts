import { createAdminClient } from "@/lib/supabase/admin";
import type { CreateNotificationInput, MarkNotificationResolvedInput } from "./types";
import {
  isUniqueViolation,
  notificationDedupeKey,
  OPEN_NOTIFICATION_STATUSES,
  validateSignalHref,
} from "./workflow-dedupe";
import { logError } from "@/lib/logger";
import type { Json } from "@/types/supabase";
import { deliverWorkspaceNotificationPush } from "./push/delivery";

function notificationPayload(input: CreateNotificationInput, dedupeKey: string) {
  return {
    branch_id: input.branchId ?? null,
    target_workspace: input.targetWorkspace,
    target_role: input.targetRole ?? null,
    recipient_staff_id: input.recipientStaffId ?? null,
    actor_staff_id: input.actorStaffId ?? null,
    type: input.type,
    title: input.title,
    body: input.body ?? null,
    entity_type: input.entityType ?? null,
    entity_id: input.entityId ?? null,
    action_href: validateSignalHref(input.actionHref),
    priority: input.priority ?? "normal",
    status: "unread",
    read_at: null,
    resolved_at: null,
    requires_action: input.requiresAction ?? false,
    dedupe_key: dedupeKey,
    metadata: (input.metadata ?? {}) as Json,
    created_at: new Date().toISOString(),
  };
}

export async function createOrUpdateNotification(input: CreateNotificationInput): Promise<boolean> {
  const admin = createAdminClient();
  const dedupeKey = notificationDedupeKey(input);
  const payload = notificationPayload(input, dedupeKey);
  // Repeated signals may refresh copy, never revive an already-read alert or
  // rewrite its original event time, ownership, assignment, or resolution.
  const refresh = {
    title: payload.title,
    body: payload.body,
    action_href: payload.action_href,
    priority: payload.priority,
    requires_action: payload.requires_action,
    metadata: payload.metadata,
  };
  const existing = await admin
    .from("workspace_notifications")
    .select("id")
    .eq("dedupe_key", dedupeKey)
    .in("status", [...OPEN_NOTIFICATION_STATUSES])
    .maybeSingle();

  if (existing.data) {
    const { error } = await admin.from("workspace_notifications").update(refresh).eq("id", existing.data.id).in("status", [...OPEN_NOTIFICATION_STATUSES]);
    if (error) {
      logError("notification.update_failed", { type: input.type, error });
      return false;
    }
    return true;
  }

  const { data: inserted, error } = await admin
    .from("workspace_notifications")
    .insert(payload)
    .select("*")
    .single();
  if (!error && inserted) {
    // Delivery happens only for the process that won the insert. Dedupe updates
    // do not resend the same durable notification ID. The dispatcher catches
    // every endpoint/configuration failure so persistence and bookings succeed.
    // The opt-in pending-booking scheduler consolidates CSR pushes by branch
    // and respects staffed hours; do not send an immediate night-time push.
    if (!(process.env.CRADLEHUB_PENDING_BOOKING_ALERTS_ENABLED === "true" &&
      inserted.target_workspace === "crm" && inserted.type === "booking_created")) {
      void Promise.resolve(deliverWorkspaceNotificationPush(inserted)).catch(() => undefined);
    }
    return true;
  }
  if (isUniqueViolation(error)) {
    const retry = await admin
      .from("workspace_notifications")
      .update(refresh)
      .eq("dedupe_key", dedupeKey)
      .in("status", [...OPEN_NOTIFICATION_STATUSES]);
    if (retry.error) {
      logError("notification.race_update_failed", { type: input.type, error: retry.error });
      return false;
    }
    return true;
  }
  logError("notification.insert_failed", { type: input.type, error });
  return false;
}

/** Adds alerts known to be new in one call, with the same fallback as createWorkflowTasks. */
export async function createNotifications(inputs: CreateNotificationInput[]): Promise<void> {
  if (inputs.length === 0) return;
  const { data, error } = await createAdminClient()
    .from("workspace_notifications")
    .insert(inputs.map((input) => notificationPayload(input, notificationDedupeKey(input))))
    .select("*");
  if (error || !Array.isArray(data)) {
    for (const input of inputs) await createOrUpdateNotification(input);
    return;
  }
  for (const row of data) {
    void Promise.resolve(deliverWorkspaceNotificationPush(row)).catch(() => undefined);
  }
}

/** A transition event is immutable: a dismissed notification must not reappear on retry. */
export async function createNotificationOnce(input: CreateNotificationInput): Promise<boolean> {
  const admin = createAdminClient();
  const dedupeKey = notificationDedupeKey(input);
  const existing = await admin.from("workspace_notifications")
    .select("id")
    .eq("dedupe_key", dedupeKey)
    .limit(1);
  if (existing.error) {
    logError("notification.once_lookup_failed", { type: input.type, error: existing.error });
    return false;
  }
  if (existing.data?.length) return true;

  const { data: inserted, error } = await admin.from("workspace_notifications")
    .insert(notificationPayload(input, dedupeKey))
    .select("*")
    .single();
  if (isUniqueViolation(error)) return true;
  if (error || !inserted) {
    logError("notification.once_insert_failed", { type: input.type, error });
    return false;
  }
  void Promise.resolve(deliverWorkspaceNotificationPush(inserted)).catch(() => undefined);
  return true;
}

/** Dispatches background Web Push for notification rows inserted inside transactional SQL RPCs. */
export async function dispatchPushForNotificationIds(ids: readonly (string | null | undefined)[]): Promise<void> {
  const uniqueIds = [...new Set(ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0))];
  if (uniqueIds.length === 0) return;

  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("workspace_notifications")
      .select("*")
      .in("id", uniqueIds);
    if (error || !Array.isArray(data)) return;
    await Promise.allSettled(
      data.map((row) => Promise.resolve(deliverWorkspaceNotificationPush(row)))
    );
  } catch {
    // Non-fatal: notification persistence and Realtime remain intact even if push dispatch fails
  }
}

export async function markNotificationResolved(input: MarkNotificationResolvedInput): Promise<void> {
  const admin = createAdminClient();
  let query = admin
    .from("workspace_notifications")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .in("status", [...OPEN_NOTIFICATION_STATUSES]);

  if (input.dedupeKey) query = query.eq("dedupe_key", input.dedupeKey);
  if (input.entityType) query = query.eq("entity_type", input.entityType);
  if (input.entityId) query = query.eq("entity_id", input.entityId);
  if (input.targetWorkspace) query = query.eq("target_workspace", input.targetWorkspace);
  if (input.type) query = query.eq("type", input.type);
  if (input.branchId) query = query.eq("branch_id", input.branchId);
  if (input.recipientStaffId) query = query.eq("recipient_staff_id", input.recipientStaffId);
  if (input.targetRole) query = query.eq("target_role", input.targetRole);

  const { error } = await query;
  if (error) logError("notification.resolve_failed", { error });
}

