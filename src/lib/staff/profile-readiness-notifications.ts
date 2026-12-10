import "server-only";

import { getBranchBusinessDate } from "@/lib/engine/slot-time";
import { logError } from "@/lib/logger";
import { createOrUpdateNotification } from "@/lib/notifications/workflow-notifications-store";
import { OPEN_NOTIFICATION_STATUSES } from "@/lib/notifications/workflow-dedupe";
import { isWebPushConfigured } from "@/lib/notifications/push/config";
import { getStaffAdminName } from "@/lib/staff/display-name";
import type {
  ProfileChecklistItem,
  ProfileChecklistItemId,
} from "@/lib/staff/profile-completeness";
import {
  buildStaffMemberReadinessOverview,
  type StaffDeviceTelemetryRow,
  type StaffOverrideSummaryRow,
  type StaffPushSubscriptionTelemetryRow,
  type StaffReadinessTargetInput,
  type StaffScheduleSummaryRow,
} from "@/lib/staff/staff-readiness-summary";
import { asAttendanceDb } from "@/lib/attendance/db";
import { createAdminClient } from "@/lib/supabase/admin";
import { addDaysToYmd } from "@/lib/engine/slot-time";

export const READINESS_WARNING_REQUIREMENTS = new Set<ProfileChecklistItemId>([
  "working_schedule",
  "service_capabilities",
  "attendance_phone",
  "push_subscription",
]);

export function buildStaffReadinessWarningDedupeKey(
  branchId: string,
  staffId: string,
  requirementId: ProfileChecklistItemId
): string {
  return `staff-readiness-warning:${branchId}:${staffId}:${requirementId}`;
}

export function buildStaffSetupReminderDedupeKey(
  staffId: string,
  requirementId: ProfileChecklistItemId
): string {
  return `staff-setup-reminder:${staffId}:${requirementId}`;
}

export function extractNotificationRequirementId(row: {
  dedupe_key?: string | null;
  metadata?: unknown;
}): ProfileChecklistItemId | null {
  if (row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)) {
    const reqId = (row.metadata as Record<string, unknown>).requirementId;
    if (typeof reqId === "string" && reqId.trim().length > 0) {
      return reqId.trim() as ProfileChecklistItemId;
    }
    const issueKind = (row.metadata as Record<string, unknown>).issueKind;
    if (issueKind === "missing_phone_device") return "attendance_phone";
    if (issueKind === "missing_schedule") return "working_schedule";
  }

  const key = row.dedupe_key ?? "";
  if (key.startsWith("staff-readiness-warning:")) {
    const parts = key.split(":");
    return (parts[3] as ProfileChecklistItemId | undefined) ?? null;
  }
  if (key.startsWith("staff-setup-reminder:")) {
    const parts = key.split(":");
    return (parts[2] as ProfileChecklistItemId | undefined) ?? null;
  }
  if (key.includes(":missing_phone_device:")) return "attendance_phone";
  if (key.includes(":missing_schedule:")) return "working_schedule";
  return null;
}

function warningActionHref(staffId: string, reqId: ProfileChecklistItemId): string {
  if (reqId === "working_schedule") return "/crm/schedule";
  if (reqId === "attendance_phone") return "/crm/attendance?tab=devices";
  return `/crm/staff?staffId=${encodeURIComponent(staffId)}`;
}

function warningCopy(
  staffName: string,
  item: ProfileChecklistItem
): { title: string; body: string; priority: "high" | "normal" } {
  switch (item.id) {
    case "working_schedule":
      return {
        title: `Schedule missing or conflicted for ${staffName}`,
        body: item.detail,
        priority: "high",
      };
    case "service_capabilities":
      return {
        title: `Service capabilities needed for ${staffName}`,
        body: item.detail,
        priority: "high",
      };
    case "attendance_phone":
      return {
        title: `Attendance phone setup required for ${staffName}`,
        body: item.detail,
        priority: "high",
      };
    case "push_subscription":
      return {
        title: `Push notification delivery issue for ${staffName}`,
        body: item.detail,
        priority: "normal",
      };
    default:
      return {
        title: `Staff setup attention needed for ${staffName}`,
        body: item.detail,
        priority: "normal",
      };
  }
}

/**
 * Re-evaluates a single staff member's authoritative profile completion & operational
 * readiness, resolving ONLY notifications for requirements that are now complete or
 * not applicable, and maintaining deduplicated CRM operational warnings for active
 * staff whose missing configuration affects attendance, bookings, or communication.
 *
 * Best-effort: logs failures without breaking core mutations.
 */
export async function syncStaffReadinessNotificationsForStaff(staffId: string): Promise<void> {
  if (!staffId) return;

  try {
    const admin = createAdminClient();
    const attendanceAdmin = asAttendanceDb(admin);
    const businessDate = getBranchBusinessDate();
    const windowEndDate = addDaysToYmd(businessDate, 20);
    const pushConfigured = isWebPushConfigured();

    const { data: staffRow, error: staffError } = await admin
      .from("staff")
      .select(
        "id, full_name, nickname, avatar_url, phone, system_role, staff_type, branch_id, is_active, archived_at, merged_into_staff_id, tier, metadata"
      )
      .eq("id", staffId)
      .maybeSingle();

    if (staffError || !staffRow) return;

    const typedStaff = staffRow as StaffReadinessTargetInput;
    const isOperationalActive =
      typedStaff.is_active === true &&
      !typedStaff.archived_at &&
      !typedStaff.merged_into_staff_id &&
      Boolean(typedStaff.branch_id);

    const [
      branchServicesRes,
      staffServicesRes,
      schedulesRes,
      overridesRes,
      devicesRes,
      pushRes,
      openNotificationsRes,
    ] = await Promise.allSettled([
      typedStaff.branch_id
        ? admin
            .from("branch_services")
            .select("service_id, is_active, services(id, is_active)")
            .eq("branch_id", typedStaff.branch_id)
            .eq("is_active", true)
        : Promise.resolve({ data: [], error: null }),
      admin.from("staff_services").select("service_id").eq("staff_id", staffId),
      admin
        .from("staff_schedules")
        .select(
          "staff_id, day_of_week, shift_type, start_time, end_time, is_active, window_order, ends_next_day"
        )
        .eq("staff_id", staffId),
      admin
        .from("schedule_overrides")
        .select("staff_id, override_date, shift_type, is_day_off, start_time, end_time")
        .eq("staff_id", staffId)
        .gte("override_date", businessDate)
        .lte("override_date", windowEndDate),
      attendanceAdmin
        .from("staff_devices")
        .select(
          "id, staff_id, status, security_state, device_label, trusted_after, last_seen_at, last_attendance_scan_at, last_service_scan_at, revoked_at"
        )
        .eq("staff_id", staffId),
      admin
        .from("web_push_subscriptions")
        .select(
          "id, staff_id, is_active, device_label, last_success_at, last_failure_at, updated_at"
        )
        .eq("staff_id", staffId),
      admin
        .from("workspace_notifications")
        .select("id, dedupe_key, metadata, target_workspace")
        .eq("entity_type", "staff")
        .eq("entity_id", staffId)
        .eq("type", "staff_profile_incomplete")
        .in("status", [...OPEN_NOTIFICATION_STATUSES]),
    ]);

    let authorizedServiceCount: number | null = null;
    if (
      branchServicesRes.status === "fulfilled" &&
      !branchServicesRes.value.error &&
      staffServicesRes.status === "fulfilled" &&
      !staffServicesRes.value.error
    ) {
      if (!typedStaff.branch_id) {
        authorizedServiceCount = 0;
      } else {
        const authorizedIds = new Set<string>();
        for (const row of (branchServicesRes.value.data ?? []) as Array<{
          service_id: string;
          is_active: boolean;
          services:
            | { id: string; is_active: boolean }
            | Array<{ id: string; is_active: boolean }>
            | null;
        }>) {
          const svc = Array.isArray(row.services) ? row.services[0] : row.services;
          if (row.is_active && svc?.is_active) {
            authorizedIds.add(row.service_id);
          }
        }
        authorizedServiceCount = (staffServicesRes.value.data ?? []).filter((row) =>
          authorizedIds.has(row.service_id)
        ).length;
      }
    }

    const overview = buildStaffMemberReadinessOverview({
      member: typedStaff,
      surface: "crm",
      businessDate,
      authorizedServiceCount,
      scheduleRows:
        schedulesRes.status === "fulfilled" && !schedulesRes.value.error
          ? ((schedulesRes.value.data ?? []) as StaffScheduleSummaryRow[])
          : null,
      overrideRows:
        overridesRes.status === "fulfilled" && !overridesRes.value.error
          ? ((overridesRes.value.data ?? []) as StaffOverrideSummaryRow[])
          : null,
      deviceRows:
        devicesRes.status === "fulfilled" && !devicesRes.value.error
          ? ((devicesRes.value.data ?? []) as unknown as StaffDeviceTelemetryRow[])
          : null,
      pushRows:
        pushRes.status === "fulfilled" && !pushRes.value.error
          ? ((pushRes.value.data ?? []) as StaffPushSubscriptionTelemetryRow[])
          : null,
      pushConfigured,
      notificationPermission: "unavailable",
      realtimeStatus: "unavailable",
      realtimeVerifiedAt: null,
    });

    const itemById = new Map<ProfileChecklistItemId, ProfileChecklistItem>(
      overview.evaluation.items.map((item) => [item.id, item])
    );

    const openRows =
      openNotificationsRes.status === "fulfilled" && !openNotificationsRes.value.error
        ? (openNotificationsRes.value.data ?? [])
        : [];

    const legacyProfileReady =
      itemById.get("full_name")?.status === "complete" &&
      itemById.get("avatar_url")?.status === "complete" &&
      itemById.get("contact_phone")?.status === "complete";

    const idsToResolve: string[] = [];
    for (const row of openRows) {
      if (!isOperationalActive) {
        idsToResolve.push(row.id);
        continue;
      }

      const requirementId = extractNotificationRequirementId(row);
      if (requirementId) {
        const currentItem = itemById.get(requirementId);
        if (
          currentItem &&
          (currentItem.status === "complete" || currentItem.status === "not_applicable")
        ) {
          idsToResolve.push(row.id);
        }
        continue;
      }

      if (row.dedupe_key?.includes(":incomplete_profile:") && legacyProfileReady) {
        idsToResolve.push(row.id);
      }
    }

    if (idsToResolve.length > 0) {
      await admin
        .from("workspace_notifications")
        .update({ status: "resolved", resolved_at: new Date().toISOString() })
        .in("id", idsToResolve)
        .in("status", [...OPEN_NOTIFICATION_STATUSES]);
    }

    if (!isOperationalActive || !typedStaff.branch_id || overview.scheduleSummary.isExempt) {
      return;
    }

    const staffName = getStaffAdminName({
      full_name: typedStaff.full_name ?? "Staff Member",
      nickname: typedStaff.nickname ?? null,
    });

    for (const item of overview.evaluation.items) {
      if (!READINESS_WARNING_REQUIREMENTS.has(item.id)) continue;
      if (item.status !== "incomplete" && item.status !== "requires_management") continue;

      const copy = warningCopy(staffName, item);
      await createOrUpdateNotification({
        branchId: typedStaff.branch_id,
        targetWorkspace: "crm",
        type: "staff_profile_incomplete",
        title: copy.title,
        body: copy.body,
        entityType: "staff",
        entityId: staffId,
        actionHref: warningActionHref(staffId, item.id),
        priority: copy.priority,
        requiresAction: true,
        dedupeKey: buildStaffReadinessWarningDedupeKey(typedStaff.branch_id, staffId, item.id),
        metadata: {
          requirementId: item.id,
          scope: "operational_warning",
          staffName,
          roleGroup: overview.evaluation.roleGroup,
        },
      });
    }
  } catch (error) {
    logError("staff_readiness.notification_sync_failed", { staffId, error });
  }
}
