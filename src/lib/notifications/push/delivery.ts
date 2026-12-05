import "server-only";
import { preferredNativeDriverIds } from "@/lib/driver/native-push";
import { createHash } from "node:crypto";
import { staffNotificationWorkspace, staffNoticeHref, isCurrentNotice, safeAttendanceNoticeCopy } from "@/lib/staff-pwa/notice-policy";
import {
  authorizeBorrowedStaffBookingPush,
  type BorrowedBookingAuthorityRow,
  type StageCAssistanceRowCandidate,
} from "@/lib/staff/stage-c-authorization";

import webpush from "web-push";

import { canonicalizeSystemRole } from "@/constants/staff";
import { isSuperAdmin } from "@/lib/auth/super-admin";
import { logError, logInfo, logWarn } from "@/lib/logger";
import {
  getNotificationTargetPath,
  resolveNotificationHref,
  type NotificationWorkspaceContext,
} from "@/lib/notifications/notification-targets";
import type { WorkspaceNotification } from "@/lib/notifications/types";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/types/supabase";
import { getWebPushConfiguration, isWebPushConfigured } from "./config";
import type { OwnerBookingPreference } from "./schemas";

type PushSubscriptionRow =
  Database["public"]["Tables"]["web_push_subscriptions"]["Row"];

type StaffScope = {
  auth_user_id: string | null;
  branch_id: string;
  id: string;
  is_active: boolean;
  system_role: string;
  staff_type?: string | null;
  archived_at?: string | null;
  merged_into_staff_id?: string | null;
};

export type PushDeliveryResult = {
  attempted: number;
  delivered: number;
  failed: number;
  deactivated: number;
  configured: boolean;
  dispatchFailed: boolean;
  deliveredSubscriptionIds: string[];
};

const BOOKING_TYPES = new Set([
  "booking_created",
  "booking_assigned",
  "home_service_assigned",
  "booking_cancelled",
  "booking_rescheduled",
  "booking_reassigned",
  "booking_status_changed",
  "customer_arrived",
  "payment_pending",
  "payment_overdue",
  "home_service_dispatch_conflict",
  "home_service_location_review",
  "staff_schedule_exception",
]);

function isBookingNotification(notification: WorkspaceNotification) {
  return (
    notification.entity_type === "booking" ||
    BOOKING_TYPES.has(notification.type)
  );
}

function isHomeServiceNotification(notification: WorkspaceNotification) {
  if (notification.type.startsWith("home_service_")) return true;
  const metadata =
    notification.metadata &&
    typeof notification.metadata === "object" &&
    !Array.isArray(notification.metadata)
      ? (notification.metadata as Record<string, unknown>)
      : {};
  return (
    metadata.delivery_type === "home_service" ||
    metadata.booking_type === "home_service" ||
    metadata.is_home_service === true
  );
}

export function ownerPreferenceAllows(
  preference: OwnerBookingPreference,
  notification: WorkspaceNotification
) {
  if (!isBookingNotification(notification)) return true;
  if (preference === "disabled") return false;
  if (preference === "all") return true;
  const urgent =
    notification.priority === "critical" || notification.priority === "high";
  if (preference === "urgent_only") return urgent;
  return urgent || isHomeServiceNotification(notification);
}

function workspaceMatchesStaff(
  subscription: PushSubscriptionRow,
  staff: StaffScope | undefined
) {
  if (subscription.workspace === "owner" && !subscription.staff_id) {
    return isSuperAdmin(subscription.auth_user_id);
  }
  if (
    !staff ||
    !staff.is_active ||
    staff.archived_at ||
    staff.merged_into_staff_id ||
    staff.auth_user_id !== subscription.auth_user_id
  ) {
    return false;
  }
  const role = canonicalizeSystemRole(staff.system_role);
  if (subscription.workspace === "owner") {
    return role === "owner";
  }
  if (subscription.workspace === "manager") {
    return role === "manager" || role === "assistant_manager" || role === "store_manager";
  }
  return staffNotificationWorkspace(staff) === subscription.workspace;
}

export function subscriptionMatchesNotification(
  subscription: PushSubscriptionRow,
  notification: WorkspaceNotification,
  staff: StaffScope | undefined,
  ownerPreference: OwnerBookingPreference,
  validatedAttendanceRecipient?: string,
  validatedBorrowedRecipient?: string
) {
  if (!isCurrentNotice(notification) || !workspaceMatchesStaff(subscription, staff)) return false;

  if (subscription.workspace === "owner") {
    // Only explicit Owner-directed notifications may reach Owner devices.
    // A critical CRM item or ordinary booking must not fan out automatically.
    return notification.target_workspace === "owner" &&
      ownerPreferenceAllows(ownerPreference, notification);
  }

  if (subscription.workspace !== notification.target_workspace) return false;
  const validatedPersonalAttendance = isV2AttendanceReminder(notification) &&
    validatedAttendanceRecipient === notification.recipient_staff_id &&
    validatedAttendanceRecipient === subscription.staff_id && validatedAttendanceRecipient === staff?.id;
  const validatedBorrowedProvider =
    Boolean(validatedBorrowedRecipient) &&
    subscription.workspace === "staff" &&
    notification.target_workspace === "staff" &&
    notification.entity_type === "booking" &&
    validatedBorrowedRecipient === notification.recipient_staff_id &&
    validatedBorrowedRecipient === subscription.staff_id &&
    validatedBorrowedRecipient === staff?.id &&
    Boolean(staff?.branch_id) &&
    subscription.branch_id === staff?.branch_id;
  if (
    !validatedPersonalAttendance &&
    !validatedBorrowedProvider &&
    (!notification.branch_id || subscription.branch_id !== notification.branch_id)
  ) {
    return false;
  }
  if (!validatedPersonalAttendance && !validatedBorrowedProvider && staff?.branch_id !== subscription.branch_id) {
    return false;
  }
  if (
    notification.recipient_staff_id &&
    notification.recipient_staff_id !== subscription.staff_id
  ) {
    return false;
  }
  if (
    subscription.workspace === "staff" &&
    (!notification.recipient_staff_id ||
      notification.recipient_staff_id !== subscription.staff_id)
  ) {
    return false;
  }
  if (
    ["driver", "utility"].includes(subscription.workspace) &&
    notification.recipient_staff_id &&
    notification.recipient_staff_id !== subscription.staff_id
  ) {
    return false;
  }
  if (notification.target_role) {
    return canonicalizeSystemRole(notification.target_role) ===
      canonicalizeSystemRole(staff?.system_role ?? "");
  }
  return true;
}

/** Limit scheduled service start notices to the assigned staff workspace. */
export function candidatePushWorkspaces(
  notification: Pick<WorkspaceNotification, "target_workspace" | "metadata">
): string[] {
  const workspace = notification.target_workspace;
  // Target workspace decides recipient; no automatic Owner copy.
  return ["owner", "manager", "crm", "staff", "driver", "utility"].includes(workspace)
    ? [workspace]
    : [];
}

function safeActionHref(
  notification: WorkspaceNotification,
  workspace: PushSubscriptionRow["workspace"]
) {
  // Only the new pending-confirmation digest needs a branch-wide CRM queue
  // route. Leave every other existing workspace routing contract untouched.
  const metadata = notification.metadata;
  if (workspace === "crm" && metadata && typeof metadata === "object" && !Array.isArray(metadata) &&
      (metadata as Record<string, unknown>).pending_confirmation_digest === true) {
    return resolveNotificationHref({ ...notification, target_workspace: "crm" }) ?? "/crm";
  }
  if (["staff", "driver", "utility", "crm"].includes(workspace)) return staffNoticeHref(notification, workspace);
  const context = workspace as NotificationWorkspaceContext;
  return (
    resolveNotificationHref({
      ...notification,
      target_workspace: workspace,
    }) ??
    getNotificationTargetPath({
      workspace: context,
      entityType: notification.entity_type,
      entityId: notification.entity_id,
    })
  );
}

function isV2AttendanceReminder(notification: WorkspaceNotification) {
  const metadata = notification.metadata;
  return notification.type === "attendance_clock_out_reminder" && notification.entity_type === "attendance_record" &&
    Boolean(notification.entity_id && notification.recipient_staff_id) && metadata && typeof metadata === "object" &&
    !Array.isArray(metadata) && metadata.attendanceVersion === 2;
}

/** Zero TTL prevents provider-queued attendance bursts after an offline period. */
export function attendancePushTransport(notification: WorkspaceNotification) {
  if (!isV2AttendanceReminder(notification)) return undefined;
  return {
    TTL: 0,
    topic: createHash("sha256").update(`attendance:${notification.entity_id}`).digest("base64url").slice(0, 32),
    tag: `cradlehub-attendance:${notification.entity_id}`,
  };
}

function pushPayload(
  notification: WorkspaceNotification,
  subscription: PushSubscriptionRow
) {
  return JSON.stringify({
    notificationId: notification.id,
    type: notification.type,
    title: safeAttendanceNoticeCopy(notification).title.slice(0, 120),
    body: (safeAttendanceNoticeCopy(notification).body ?? "Open CradleHub to view this update.").slice(0, 280),
    actionHref: safeActionHref(notification, subscription.workspace),
    tag: attendancePushTransport(notification)?.tag ?? `cradlehub-notification:${notification.id}`,
    priority: notification.priority,
    icon: "/icon.png",
    badge: "/icon.png",
  });
}

function statusCode(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const value = (error as { statusCode?: unknown }).statusCode;
  return typeof value === "number" ? value : null;
}

export function pushFailureOutcome(
  currentFailureCount: number,
  responseCode: number | null
) {
  const failureCount = currentFailureCount + 1;
  return {
    failureCount,
    deactivate:
      responseCode === 404 || responseCode === 410 || failureCount >= 5,
  };
}

async function recordSuccess(subscription: PushSubscriptionRow) {
  const admin = createAdminClient();
  const { error } = await admin
    .from("web_push_subscriptions")
    .update({
      last_success_at: new Date().toISOString(),
      failure_count: 0,
    })
    .eq("id", subscription.id);
  if (error) logError("notification.push_success_record_failed", { subscriptionId: subscription.id, error });
}

async function recordFailure(
  subscription: PushSubscriptionRow,
  responseCode: number | null
) {
  const outcome = pushFailureOutcome(subscription.failure_count, responseCode);
  const admin = createAdminClient();
  await admin
    .from("web_push_subscriptions")
    .update({
      last_failure_at: new Date().toISOString(),
      failure_count: outcome.failureCount,
      ...(outcome.deactivate ? { is_active: false } : {}),
    })
    .eq("id", subscription.id);
  return outcome.deactivate;
}

export async function sendWebPushToSubscription(input: {
  subscription: PushSubscriptionRow;
  payload: string;
  priority: WorkspaceNotification["priority"];
  attendanceTransport?: ReturnType<typeof attendancePushTransport>;
}) {
  const config = getWebPushConfiguration();
  return webpush.sendNotification(
    {
      endpoint: input.subscription.endpoint,
      keys: {
        p256dh: input.subscription.p256dh,
        auth: input.subscription.auth_secret,
      },
    },
    input.payload,
    {
      TTL: input.attendanceTransport?.TTL ?? (input.priority === "critical" ? 86_400 : 3_600),
      ...(input.attendanceTransport ? { topic: input.attendanceTransport.topic } : {}),
      urgency:
        input.priority === "critical"
          ? "high"
          : input.priority === "high"
            ? "normal"
            : "low",
      timeout: 8_000,
      vapidDetails: {
        subject: config.subject,
        publicKey: config.publicKey,
        privateKey: config.privateKey,
      },
    }
  );
}

export async function deliverWorkspaceNotificationPush(
  notification: WorkspaceNotification,
  options?: { skipSubscriptionIds?: ReadonlySet<string>; eligibleStaffIds?: ReadonlySet<string>; validatedAttendanceRecipient?: string }
): Promise<PushDeliveryResult> {
  const result: PushDeliveryResult = {
    attempted: 0,
    delivered: 0,
    failed: 0,
    deactivated: 0,
    configured: isWebPushConfigured(),
    dispatchFailed: false,
    deliveredSubscriptionIds: [],
  };
  if (!result.configured) {
    logWarn("notification.push_skipped_unconfigured", {
      notificationId: notification.id,
      workspace: notification.target_workspace,
    });
    return result;
  }

  try {
    const admin = createAdminClient();
    const candidateWorkspaces = candidatePushWorkspaces(notification);
    const subscriptionsResult = await admin
      .from("web_push_subscriptions")
      .select("*")
      .eq("is_active", true)
      .in("workspace", [...new Set(candidateWorkspaces)]);
    if (subscriptionsResult.error) throw subscriptionsResult.error;
    const subscriptions = subscriptionsResult.data ?? [];
    if (!subscriptions.length) return result;

    const staffIds = subscriptions
      .map((subscription) => subscription.staff_id)
      .filter((id): id is string => Boolean(id));
    const staffResult = staffIds.length
      ? await admin
          .from("staff")
          .select("id, auth_user_id, branch_id, system_role, staff_type, is_active, archived_at, merged_into_staff_id")
          .in("id", staffIds)
      : { data: [] as StaffScope[], error: null };
    if (staffResult.error) throw staffResult.error;
    const staffById = new Map(
      (staffResult.data as StaffScope[]).map((staff) => [staff.id, staff])
    );

    const ownerIds = subscriptions
      .filter((subscription) => subscription.workspace === "owner")
      .map((subscription) => subscription.auth_user_id);
    const preferenceResult = ownerIds.length
      ? await admin
          .from("notification_delivery_preferences")
          .select("auth_user_id, owner_booking_preference")
          .in("auth_user_id", ownerIds)
      : { data: [], error: null };
    if (preferenceResult.error) throw preferenceResult.error;
    const ownerPreferences = new Map(
      (preferenceResult.data ?? []).map((preference) => [
        preference.auth_user_id,
        preference.owner_booking_preference as OwnerBookingPreference,
      ])
    );

    let validatedBorrowedRecipient: string | undefined;
    if (
      notification.target_workspace === "staff" &&
      notification.entity_type === "booking" &&
      notification.recipient_staff_id &&
      notification.branch_id &&
      notification.entity_id
    ) {
      const targetStaff = staffById.get(notification.recipient_staff_id);
      if (
        targetStaff &&
        targetStaff.is_active &&
        !targetStaff.archived_at &&
        !targetStaff.merged_into_staff_id &&
        targetStaff.branch_id &&
        targetStaff.branch_id !== notification.branch_id
      ) {
        const assistanceDb = admin as unknown as {
          from: (table: "staff_assistance_assignments") => {
            select: (cols: string) => {
              eq: (c: string, v: string) => {
                eq: (c: string, v: string) => {
                  eq: (c: string, v: string) => {
                    limit: (n: number) => Promise<{
                      data: StageCAssistanceRowCandidate[] | null;
                      error: unknown;
                    }>;
                  };
                };
              };
            };
          };
        };

        const [bookingRes, assistanceRes] = await Promise.all([
          admin
            .from("bookings")
            .select(
              "id, branch_id, staff_id, booking_date, status, booking_progress_status, session_started_at, session_completed_at"
            )
            .eq("id", notification.entity_id)
            .eq("branch_id", notification.branch_id)
            .maybeSingle(),
          assistanceDb
            .from("staff_assistance_assignments")
            .select(
              "id, staff_id, receiving_branch_id, assistance_date, start_at, end_at, status"
            )
            .eq("staff_id", notification.recipient_staff_id)
            .eq("receiving_branch_id", notification.branch_id)
            .eq("status", "arrived_clocked_in")
            .limit(20),
        ]);

        const booking = !bookingRes.error
          ? (bookingRes.data as BorrowedBookingAuthorityRow | null)
          : null;
        const assistanceRows = !assistanceRes.error ? assistanceRes.data : null;

        validatedBorrowedRecipient = authorizeBorrowedStaffBookingPush({
          notification,
          targetStaff,
          booking,
          assistanceRows,
          nowMs: Date.now(),
        });
      }
    }

    const noticeMeta =
      notification.metadata &&
      typeof notification.metadata === "object" &&
      !Array.isArray(notification.metadata)
        ? (notification.metadata as Record<string, unknown>)
        : {};
    const isDriverNativeRouteNotice =
      notification.target_workspace === "driver" &&
      ((notification.entity_type === "booking" &&
        [
          "home_service_assigned",
          "booking_reassigned",
          "booking_cancelled",
          "booking_rescheduled",
          "booking_status_changed",
        ].includes(notification.type)) ||
        (notification.entity_type === "branch" &&
          notification.type === "booking_status_changed" &&
          typeof noticeMeta.snapshotId === "string"));
    const nativePreferred = isDriverNativeRouteNotice
      ? await preferredNativeDriverIds(staffIds)
      : new Set<string>();
    const eligible = subscriptions.filter((subscription) =>
      subscriptionMatchesNotification(
        subscription,
        notification,
        subscription.staff_id
          ? staffById.get(subscription.staff_id)
          : undefined,
        ownerPreferences.get(subscription.auth_user_id) ??
          "home_service_and_urgent",
        options?.validatedAttendanceRecipient,
        validatedBorrowedRecipient
      ) && !(subscription.staff_id && nativePreferred.has(subscription.staff_id)) && !options?.skipSubscriptionIds?.has(subscription.id) &&
      (!options?.eligibleStaffIds || (Boolean(subscription.staff_id) && options.eligibleStaffIds.has(subscription.staff_id!)))
    );
    result.attempted = eligible.length;

    await Promise.all(
      eligible.map(async (subscription) => {
        try {
          const response = await sendWebPushToSubscription({
            subscription,
            payload: pushPayload(notification, subscription),
            priority: notification.priority,
            attendanceTransport: attendancePushTransport(notification),
          });
          result.delivered += 1;
          result.deliveredSubscriptionIds.push(subscription.id);
          try {
            await recordSuccess(subscription);
          } catch (error) {
            logError("notification.push_success_record_failed", { subscriptionId: subscription.id, error });
          }
          logInfo("notification.push_delivered", {
            notificationId: notification.id,
            subscriptionId: subscription.id,
            workspace: subscription.workspace,
            resultCode: response.statusCode,
          });
        } catch (error) {
          const responseCode = statusCode(error);
          const deactivated = await recordFailure(subscription, responseCode);
          result.failed += 1;
          if (deactivated) result.deactivated += 1;
          logError("notification.push_failed", {
            notificationId: notification.id,
            subscriptionId: subscription.id,
            workspace: subscription.workspace,
            resultCode: responseCode,
            deactivated,
            errorName: error instanceof Error ? error.name : "UnknownPushError",
          });
        }
      })
    );
  } catch (error) {
    result.dispatchFailed = true;
    logError("notification.push_dispatch_failed", {
      notificationId: notification.id,
      workspace: notification.target_workspace,
      errorName: error instanceof Error ? error.name : "UnknownPushError",
    });
  }

  return result;
}

