import "server-only";

import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { addDaysToYmd, getBranchBusinessDate } from "@/lib/engine/slot-time";
import { DEVICE_COOKIE_NAME } from "@/lib/attendance/tokens";
import { ATTENDANCE_REGISTRATION_COOKIE_NAME } from "@/lib/attendance/scan-continuation";
import { getOwnAttendancePhoneState } from "@/lib/attendance/device-registration";
import { asAttendanceDb } from "@/lib/attendance/db";
import { isWebPushConfigured } from "@/lib/notifications/push/config";
import {
  evaluateStaffOperationalProfileReadiness,
  type StaffDeviceOperationalStatus,
  type StaffOperationalReadinessResult,
} from "@/lib/staff/profile-completeness";
import { getStaffDisplayName } from "@/lib/staff/display-name";
import {
  evaluateAuthoritativeScheduleReadiness,
  summarizePushTelemetry,
  summarizeStaffDevicesTelemetry,
  type StaffDeviceTelemetryRow,
  type StaffOverrideSummaryRow,
  type StaffPushSubscriptionTelemetryRow,
  type StaffScheduleSummaryRow,
} from "@/lib/staff/staff-readiness-summary";
import { createAdminClient } from "@/lib/supabase/admin";

export interface StaffReadinessSourceStaff {
  id: string;
  full_name: string | null;
  nickname?: string | null;
  avatar_url?: string | null;
  system_role: string | null;
  staff_type: string | null;
  tier?: string | null;
  branch_id: string | null;
  phone?: string | null;
  is_active?: boolean | null;
  metadata?: unknown;
}

export interface StaffMoreReadinessData {
  staffId: string;
  displayName: string;
  avatarUrl: string | null;
  systemRole: string;
  staffType: string | null;
  tier: string | null;
  branchId: string | null;
  branchName: string | null;
  fullName: string | null;
  phone: string | null;
  isActive: boolean;
  isScheduleExempt?: boolean;
  serviceCount: number | null;
  scheduleExists: boolean | null;
  scheduleDetail?: string | null;
  scheduleConflictReason?: string | null;
  hasRegisteredDevice: boolean | null;
  deviceStatus?: StaffDeviceOperationalStatus | null;
  registeredDeviceLabel: string | null;
  registeredDeviceLastSeenAt: string | null;
  deviceLastScanAt?: string | null;
  deviceLastActivityAt?: string | null;
  deviceTrustedAfter?: string | null;
  activeDeviceCount?: number | null;
  trustedDeviceCount?: number | null;
  revokedDeviceCount?: number | null;
  serverPushSubscribed: boolean | null;
  serverPushConfigured: boolean;
  pushSubscriptionCount?: number | null;
  pushLastSuccessAt?: string | null;
  pushLastFailureAt?: string | null;
  pushUpdatedAt?: string | null;
  initialEvaluation: StaffOperationalReadinessResult;
}

export interface StaffProfileReminderPayload {
  outstandingCount: number;
  summaryText: string;
  primaryHref: string;
  signature: string;
}

export async function getStaffProfileReadinessServerSnapshot(
  staff: StaffReadinessSourceStaff
): Promise<StaffMoreReadinessData> {
  const supabase = await createClient();
  const cookieStore = await cookies();
  const deviceToken =
    cookieStore.get(DEVICE_COOKIE_NAME)?.value ??
    cookieStore.get(ATTENDANCE_REGISTRATION_COOKIE_NAME)?.value ??
    null;
  const businessDate = getBranchBusinessDate();
  const windowEndDate = addDaysToYmd(businessDate, 20);
  const pushConfigured = isWebPushConfigured();
  const attendanceAdmin = asAttendanceDb(createAdminClient());

  const [
    staffExtraRes,
    branchRes,
    branchServicesRes,
    staffServicesRes,
    weeklyScheduleRes,
    overrideRes,
    phoneStateRes,
    devicesRes,
    pushSubRes,
  ] = await Promise.allSettled([
    staff.phone === undefined ||
    staff.is_active === undefined ||
    staff.tier === undefined ||
    staff.metadata === undefined
      ? supabase
          .from("staff")
          .select("phone, is_active, tier, metadata")
          .eq("id", staff.id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    staff.branch_id
      ? supabase.from("branches").select("name").eq("id", staff.branch_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    staff.branch_id
      ? supabase
          .from("branch_services")
          .select("service_id, is_active, services(id, is_active)")
          .eq("branch_id", staff.branch_id)
          .eq("is_active", true)
      : Promise.resolve({ data: [], error: null }),
    supabase.from("staff_services").select("service_id").eq("staff_id", staff.id),
    supabase
      .from("staff_schedules")
      .select(
        "staff_id, day_of_week, shift_type, start_time, end_time, is_active, window_order, ends_next_day"
      )
      .eq("staff_id", staff.id),
    supabase
      .from("schedule_overrides")
      .select("staff_id, override_date, shift_type, is_day_off, start_time, end_time")
      .eq("staff_id", staff.id)
      .gte("override_date", businessDate)
      .lte("override_date", windowEndDate),
    getOwnAttendancePhoneState(deviceToken),
    attendanceAdmin
      .from("staff_devices")
      .select(
        "id, staff_id, status, security_state, device_label, trusted_after, last_seen_at, last_attendance_scan_at, last_service_scan_at, revoked_at"
      )
      .eq("staff_id", staff.id),
    supabase
      .from("web_push_subscriptions")
      .select("id, staff_id, is_active, device_label, last_success_at, last_failure_at, updated_at")
      .eq("staff_id", staff.id),
  ]);

  const extraRow =
    staffExtraRes.status === "fulfilled" && !staffExtraRes.value.error
      ? staffExtraRes.value.data
      : null;
  const resolvedPhone =
    staff.phone !== undefined ? (staff.phone ?? null) : (extraRow?.phone ?? null);
  const resolvedIsActive =
    staff.is_active !== undefined ? staff.is_active === true : extraRow?.is_active === true;
  const resolvedTier = staff.tier !== undefined ? (staff.tier ?? null) : (extraRow?.tier ?? null);
  const resolvedMetadata =
    staff.metadata !== undefined ? staff.metadata : (extraRow?.metadata ?? null);

  const branchName =
    branchRes.status === "fulfilled" && !branchRes.value.error
      ? (branchRes.value.data?.name ?? null)
      : null;

  let serviceCount: number | null = null;
  if (
    branchServicesRes.status === "fulfilled" &&
    !branchServicesRes.value.error &&
    staffServicesRes.status === "fulfilled" &&
    !staffServicesRes.value.error
  ) {
    if (!staff.branch_id) {
      serviceCount = 0;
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
      serviceCount = (staffServicesRes.value.data ?? []).filter((row) =>
        authorizedIds.has(row.service_id)
      ).length;
    }
  }

  const scheduleRows =
    weeklyScheduleRes.status === "fulfilled" && !weeklyScheduleRes.value.error
      ? ((weeklyScheduleRes.value.data ?? []) as StaffScheduleSummaryRow[])
      : null;
  const overrideRows =
    overrideRes.status === "fulfilled" && !overrideRes.value.error
      ? ((overrideRes.value.data ?? []) as StaffOverrideSummaryRow[])
      : null;

  const scheduleReadiness = evaluateAuthoritativeScheduleReadiness({
    member: {
      id: staff.id,
      system_role: staff.system_role,
      staff_type: staff.staff_type,
      metadata: resolvedMetadata,
    },
    individualRows: scheduleRows,
    overrideRows,
    businessDate,
  });

  const devicesRows =
    devicesRes.status === "fulfilled" && !devicesRes.value.error
      ? ((devicesRes.value.data ?? []) as unknown as StaffDeviceTelemetryRow[])
      : null;
  const deviceSummary =
    devicesRows !== null
      ? summarizeStaffDevicesTelemetry(devicesRows, { isExempt: scheduleReadiness.isExempt })
      : null;

  const ownPhone = phoneStateRes.status === "fulfilled" ? phoneStateRes.value : null;
  const hasRegisteredDevice =
    ownPhone !== null
      ? Boolean(ownPhone.registeredDevice) || (deviceSummary?.hasRegisteredDevice ?? false)
      : deviceSummary
        ? deviceSummary.hasRegisteredDevice
        : null;
  const registeredDeviceLabel =
    ownPhone?.registeredDevice?.label ?? deviceSummary?.primaryDeviceLabel ?? null;
  const registeredDeviceLastSeenAt =
    ownPhone?.registeredDevice?.lastSeenAt ?? deviceSummary?.lastSeenAt ?? null;
  const deviceStatus =
    ownPhone?.registeredDevice && deviceSummary?.deviceStatus === "unregistered"
      ? "trusted"
      : (deviceSummary?.deviceStatus ?? (hasRegisteredDevice ? "trusted" : null));

  const pushRows =
    pushSubRes.status === "fulfilled" && !pushSubRes.value.error
      ? ((pushSubRes.value.data ?? []) as StaffPushSubscriptionTelemetryRow[])
      : null;
  const pushSummary = pushRows !== null ? summarizePushTelemetry(pushRows) : null;
  const serverPushSubscribed = pushSummary ? pushSummary.pushSubscribed : null;

  const initialEvaluation = evaluateStaffOperationalProfileReadiness({
    staffId: staff.id,
    surface: "staff_pwa",
    fullName: staff.full_name,
    avatarUrl: staff.avatar_url ?? null,
    phone: resolvedPhone,
    systemRole: staff.system_role,
    staffType: staff.staff_type,
    branchId: staff.branch_id,
    isActive: resolvedIsActive,
    tier: resolvedTier,
    isScheduleExempt: scheduleReadiness.isExempt,
    serviceCount,
    scheduleExists: scheduleReadiness.scheduleExists,
    scheduleDetail: scheduleReadiness.detail,
    scheduleConflictReason: scheduleReadiness.conflictReason,
    hasRegisteredDevice,
    deviceStatus,
    activeDeviceCount: deviceSummary?.activeDeviceCount ?? null,
    trustedDeviceCount: deviceSummary?.trustedDeviceCount ?? null,
    revokedDeviceCount: deviceSummary?.revokedDeviceCount ?? null,
    deviceLastSeenAt: registeredDeviceLastSeenAt,
    deviceLastScanAt: deviceSummary?.lastScanAt ?? null,
    deviceLastActivityAt: deviceSummary?.lastActivityAt ?? registeredDeviceLastSeenAt,
    deviceTrustedAfter: deviceSummary?.trustedAfter ?? null,
    notificationPermission: "unavailable",
    pushSubscribed: serverPushSubscribed,
    pushConfigured,
    pushSubscriptionCount: pushSummary?.activeCount ?? null,
    pushLastSuccessAt: pushSummary?.lastSuccessAt ?? null,
    pushLastFailureAt: pushSummary?.lastFailureAt ?? null,
    pushUpdatedAt: pushSummary?.updatedAt ?? null,
    realtimeStatus: "unavailable",
    realtimeVerifiedAt: null,
  });

  return {
    staffId: staff.id,
    displayName: getStaffDisplayName({
      full_name: staff.full_name ?? "Staff Member",
      nickname: staff.nickname ?? null,
    }),
    avatarUrl: staff.avatar_url ?? null,
    systemRole: staff.system_role ?? "staff",
    staffType: staff.staff_type,
    tier: resolvedTier,
    branchId: staff.branch_id,
    branchName,
    fullName: staff.full_name,
    phone: resolvedPhone,
    isActive: resolvedIsActive,
    isScheduleExempt: scheduleReadiness.isExempt,
    serviceCount,
    scheduleExists: scheduleReadiness.scheduleExists,
    scheduleDetail: scheduleReadiness.detail,
    scheduleConflictReason: scheduleReadiness.conflictReason,
    hasRegisteredDevice,
    deviceStatus,
    registeredDeviceLabel,
    registeredDeviceLastSeenAt,
    deviceLastScanAt: deviceSummary?.lastScanAt ?? null,
    deviceLastActivityAt: deviceSummary?.lastActivityAt ?? registeredDeviceLastSeenAt,
    deviceTrustedAfter: deviceSummary?.trustedAfter ?? null,
    activeDeviceCount: deviceSummary?.activeDeviceCount ?? null,
    trustedDeviceCount: deviceSummary?.trustedDeviceCount ?? null,
    revokedDeviceCount: deviceSummary?.revokedDeviceCount ?? null,
    serverPushSubscribed,
    serverPushConfigured: pushConfigured,
    pushSubscriptionCount: pushSummary?.activeCount ?? null,
    pushLastSuccessAt: pushSummary?.lastSuccessAt ?? null,
    pushLastFailureAt: pushSummary?.lastFailureAt ?? null,
    pushUpdatedAt: pushSummary?.updatedAt ?? null,
    initialEvaluation,
  };
}

export function buildStaffProfileReminderPayload(
  readiness: StaffMoreReadinessData
): StaffProfileReminderPayload {
  const { outstandingItems, primaryActionHref } = readiness.initialEvaluation;
  const topLabels = outstandingItems.slice(0, 2).map((item) => item.label);
  const moreCount = Math.max(0, outstandingItems.length - topLabels.length);
  const suffix = moreCount > 0 ? ` (+${moreCount} more)` : "";
  return {
    outstandingCount: outstandingItems.length,
    summaryText:
      topLabels.length > 0
        ? `Missing setup: ${topLabels.join(", ")}${suffix}.`
        : "Your setup is complete.",
    primaryHref: primaryActionHref,
    signature: outstandingItems.map((item) => `${item.id}:${item.status}`).join("|"),
  };
}
