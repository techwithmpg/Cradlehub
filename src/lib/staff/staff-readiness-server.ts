import "server-only";

import { canonicalizeSystemRole } from "@/constants/staff";
import { asAttendanceDb } from "@/lib/attendance/db";
import { addDaysToYmd, getBranchBusinessDate } from "@/lib/engine/slot-time";
import { isWebPushConfigured } from "@/lib/notifications/push/config";
import type { ReadinessSurface } from "@/lib/staff/profile-completeness";
import {
  buildStaffMemberReadinessOverview,
  type StaffDeviceTelemetryRow,
  type StaffMemberReadinessOverview,
  type StaffOverrideSummaryRow,
  type StaffPushSubscriptionTelemetryRow,
  type StaffReadinessTargetInput,
  type StaffScheduleSummaryRow,
} from "@/lib/staff/staff-readiness-summary";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

type AuthorizedServiceRelation =
  | { id: string; is_active: boolean }
  | Array<{ id: string; is_active: boolean }>
  | null;

type BranchServiceRow = {
  branch_id: string;
  service_id: string;
  is_active: boolean;
  services: AuthorizedServiceRelation;
};

type StaffServiceLinkRow = {
  staff_id: string;
  service_id: string;
};

function unwrapServiceActive(rel: AuthorizedServiceRelation): boolean {
  if (!rel) return false;
  const item = Array.isArray(rel) ? rel[0] : rel;
  return item?.is_active === true;
}

export async function loadStaffReadinessMapForAuthorizedScope(params: {
  staffMembers: StaffReadinessTargetInput[];
  actorRole: string;
  actorBranchId?: string | null;
  surface: ReadinessSurface;
  /** Optional override primarily for tests. */
  businessDate?: string;
}): Promise<Record<string, StaffMemberReadinessOverview>> {
  const canonicalRole = canonicalizeSystemRole(params.actorRole);
  const isOwner = canonicalRole === "owner";

  // Enforce branch isolation for non-owner roles regardless of UI filtering.
  const scopedMembers = isOwner
    ? params.staffMembers
    : params.actorBranchId
      ? params.staffMembers.filter((member) => member.branch_id === params.actorBranchId)
      : [];

  if (scopedMembers.length === 0) return {};

  const staffIds = Array.from(new Set(scopedMembers.map((m) => m.id)));
  const branchIds = Array.from(
    new Set(scopedMembers.map((m) => m.branch_id).filter((id): id is string => Boolean(id)))
  );
  const businessDate = params.businessDate ?? getBranchBusinessDate();
  const windowEndDate = addDaysToYmd(businessDate, 6);
  const pushConfigured = isWebPushConfigured();

  const supabase = await createClient();
  const admin = createAdminClient();
  const attendanceAdmin = asAttendanceDb(admin);

  const [branchServicesRes, staffServicesRes, schedulesRes, overridesRes, devicesRes, pushSubsRes] =
    await Promise.allSettled([
      branchIds.length > 0
        ? supabase
            .from("branch_services")
            .select("branch_id, service_id, is_active, services(id, is_active)")
            .in("branch_id", branchIds)
            .eq("is_active", true)
        : Promise.resolve({ data: [] as BranchServiceRow[], error: null }),
      supabase.from("staff_services").select("staff_id, service_id").in("staff_id", staffIds),
      supabase
        .from("staff_schedules")
        .select(
          "staff_id, day_of_week, shift_type, start_time, end_time, is_active, window_order, ends_next_day"
        )
        .in("staff_id", staffIds),
      supabase
        .from("schedule_overrides")
        .select("staff_id, override_date, shift_type, is_day_off, start_time, end_time")
        .in("staff_id", staffIds)
        .gte("override_date", businessDate)
        .lte("override_date", addDaysToYmd(windowEndDate, 14)),
      attendanceAdmin
        .from("staff_devices")
        .select(
          "id, staff_id, status, security_state, device_label, trusted_after, last_seen_at, last_attendance_scan_at, last_service_scan_at, revoked_at"
        )
        .in("staff_id", staffIds),
      // Admin client selects strictly non-secret readiness telemetry columns scoped to already-authorized staffIds.
      admin
        .from("web_push_subscriptions")
        .select(
          "id, staff_id, is_active, device_label, last_success_at, last_failure_at, updated_at"
        )
        .in("staff_id", staffIds),
    ]);

  const authorizedServicesByBranch = new Map<string, Set<string>>();
  const branchServicesVerified =
    branchServicesRes.status === "fulfilled" && !branchServicesRes.value.error;

  if (branchServicesVerified) {
    for (const row of (branchServicesRes.value.data ?? []) as BranchServiceRow[]) {
      if (!row.is_active || !unwrapServiceActive(row.services)) continue;
      const set = authorizedServicesByBranch.get(row.branch_id) ?? new Set<string>();
      set.add(row.service_id);
      authorizedServicesByBranch.set(row.branch_id, set);
    }
  }

  const staffServicesVerified =
    staffServicesRes.status === "fulfilled" &&
    !staffServicesRes.value.error &&
    branchServicesVerified;
  const serviceIdsByStaff = new Map<string, Set<string>>();
  if (staffServicesVerified) {
    for (const row of (staffServicesRes.value.data ?? []) as StaffServiceLinkRow[]) {
      const set = serviceIdsByStaff.get(row.staff_id) ?? new Set<string>();
      set.add(row.service_id);
      serviceIdsByStaff.set(row.staff_id, set);
    }
  }

  const schedulesVerified = schedulesRes.status === "fulfilled" && !schedulesRes.value.error;
  const schedulesByStaff = new Map<string, StaffScheduleSummaryRow[]>();
  if (schedulesVerified) {
    for (const row of (schedulesRes.value.data ?? []) as StaffScheduleSummaryRow[]) {
      const arr = schedulesByStaff.get(row.staff_id) ?? [];
      arr.push(row);
      schedulesByStaff.set(row.staff_id, arr);
    }
  }

  const overridesVerified = overridesRes.status === "fulfilled" && !overridesRes.value.error;
  const overridesByStaff = new Map<string, StaffOverrideSummaryRow[]>();
  if (overridesVerified) {
    for (const row of (overridesRes.value.data ?? []) as StaffOverrideSummaryRow[]) {
      const arr = overridesByStaff.get(row.staff_id) ?? [];
      arr.push(row);
      overridesByStaff.set(row.staff_id, arr);
    }
  }

  const devicesVerified = devicesRes.status === "fulfilled" && !devicesRes.value.error;
  const devicesByStaff = new Map<string, StaffDeviceTelemetryRow[]>();
  if (devicesVerified) {
    for (const row of (devicesRes.value.data ?? []) as unknown as StaffDeviceTelemetryRow[]) {
      const arr = devicesByStaff.get(row.staff_id) ?? [];
      arr.push(row);
      devicesByStaff.set(row.staff_id, arr);
    }
  }

  const pushVerified = pushSubsRes.status === "fulfilled" && !pushSubsRes.value.error;
  const pushByStaff = new Map<string, StaffPushSubscriptionTelemetryRow[]>();
  if (pushVerified) {
    for (const row of (pushSubsRes.value.data ?? []) as StaffPushSubscriptionTelemetryRow[]) {
      if (!row.staff_id) continue;
      const arr = pushByStaff.get(row.staff_id) ?? [];
      arr.push(row);
      pushByStaff.set(row.staff_id, arr);
    }
  }

  const nowMs = Date.now();
  const result: Record<string, StaffMemberReadinessOverview> = {};

  for (const member of scopedMembers) {
    let authorizedServiceCount: number | null = null;
    if (staffServicesVerified) {
      const assigned = serviceIdsByStaff.get(member.id);
      if (!assigned || !member.branch_id) {
        authorizedServiceCount = 0;
      } else {
        const branchAuthorized = authorizedServicesByBranch.get(member.branch_id);
        let count = 0;
        for (const serviceId of assigned) {
          if (branchAuthorized?.has(serviceId)) count += 1;
        }
        authorizedServiceCount = count;
      }
    }

    result[member.id] = buildStaffMemberReadinessOverview({
      member,
      surface: params.surface,
      businessDate,
      authorizedServiceCount,
      scheduleRows: schedulesVerified ? (schedulesByStaff.get(member.id) ?? []) : null,
      overrideRows: overridesVerified ? (overridesByStaff.get(member.id) ?? []) : null,
      deviceRows: devicesVerified ? (devicesByStaff.get(member.id) ?? []) : null,
      pushRows: pushVerified ? (pushByStaff.get(member.id) ?? []) : null,
      pushConfigured,
      notificationPermission: "unavailable",
      realtimeStatus: "unavailable",
      realtimeVerifiedAt: null,
      nowMs,
    });
  }

  return result;
}
