import { addDaysToYmd, getDayOfWeekFromYmd } from "@/lib/engine/slot-time";
import {
  resolveScheduleForStaffDay,
  type IndividualScheduleSourceRow,
  type ScheduleOverrideSourceRow,
} from "@/lib/schedule/resolve-staff-schedule";
import {
  evaluateStaffOperationalProfileReadiness,
  resolveProfileRoleGroup,
  type ReadinessSurface,
  type StaffDeviceOperationalStatus,
  type StaffOperationalReadinessResult,
  type StaffRealtimeConnectivityStatus,
} from "@/lib/staff/profile-completeness";

export interface StaffReadinessTargetInput {
  id: string;
  full_name?: string | null;
  nickname?: string | null;
  avatar_url?: string | null;
  phone?: string | null;
  system_role?: string | null;
  staff_type?: string | null;
  branch_id?: string | null;
  is_active?: boolean | null;
  archived_at?: string | null;
  merged_into_staff_id?: string | null;
  tier?: string | null;
  metadata?: unknown;
}

export interface StaffDeviceTelemetryRow {
  id: string;
  staff_id: string;
  status: string;
  security_state?: string | null;
  device_label?: string | null;
  trusted_after?: string | null;
  last_seen_at?: string | null;
  last_attendance_scan_at?: string | null;
  last_service_scan_at?: string | null;
  revoked_at?: string | null;
}

export interface StaffPushSubscriptionTelemetryRow {
  id: string;
  staff_id?: string | null;
  is_active: boolean;
  device_label?: string | null;
  last_success_at?: string | null;
  last_failure_at?: string | null;
  updated_at?: string | null;
}

export interface StaffScheduleSummaryRow extends IndividualScheduleSourceRow {
  staff_id: string;
  day_of_week: number;
}

export interface StaffOverrideSummaryRow extends NonNullable<ScheduleOverrideSourceRow> {
  staff_id: string;
  override_date: string;
}

export interface AuthoritativeScheduleReadinessResult {
  isExempt: boolean;
  scheduleExists: boolean | null;
  detail: string | null;
  conflictReason: string | null;
  todayStatus: "working" | "day_off" | "missing" | "conflict" | "exempt";
}

export interface StaffDeviceTelemetrySummary {
  hasRegisteredDevice: boolean;
  deviceStatus: StaffDeviceOperationalStatus;
  activeDeviceCount: number;
  trustedDeviceCount: number;
  revokedDeviceCount: number;
  primaryDeviceLabel: string | null;
  lastSeenAt: string | null;
  lastScanAt: string | null;
  lastActivityAt: string | null;
  trustedAfter: string | null;
}

export interface StaffPushTelemetrySummary {
  pushSubscribed: boolean;
  activeCount: number;
  deviceLabel: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  updatedAt: string | null;
}

export interface StaffMemberReadinessOverview {
  staffId: string;
  surface: ReadinessSurface;
  evaluation: StaffOperationalReadinessResult;
  scheduleSummary: AuthoritativeScheduleReadinessResult;
  deviceSummary: StaffDeviceTelemetrySummary | null;
  pushSummary: StaffPushTelemetrySummary | null;
  authorizedServiceCount: number | null;
}

export type StaffReadinessFilterValue =
  | "all"
  | "incomplete"
  | "missing_schedule"
  | "missing_services"
  | "unregistered_device"
  | "notification_issues";

const RESTRICTED_SECURITY_STATES = new Set(["lost", "stolen", "suspicious", "blocked"]);

function readMetadataBoolean(metadata: unknown, key: string): boolean | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const value = (metadata as Record<string, unknown>)[key];
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "t", "1", "yes", "y"].includes(normalized)) return true;
    if (["false", "f", "0", "no", "n"].includes(normalized)) return false;
  }
  return null;
}

/**
 * Recognizes legitimate role-specific scheduling/device exemptions matching
 * `isOperationalStaff`, without falsely treating temporarily inactive profiles
 * as permanently exempt from setup visibility.
 */
export function isStaffScheduleExempt(member: StaffReadinessTargetInput): boolean {
  const roleGroup = resolveProfileRoleGroup(member.system_role, member.staff_type);
  if (roleGroup === "exempt_management") return true;

  if (readMetadataBoolean(member.metadata, "is_test") === true) return true;
  if (readMetadataBoolean(member.metadata, "test") === true) return true;
  if (readMetadataBoolean(member.metadata, "non_schedulable") === true) return true;
  if (readMetadataBoolean(member.metadata, "schedule_exempt") === true) return true;
  if (readMetadataBoolean(member.metadata, "is_schedulable") === false) return true;
  if (readMetadataBoolean(member.metadata, "schedulable") === false) return true;
  return false;
}

function maxTimestamp(values: Array<string | null | undefined>): string | null {
  let latestIso: string | null = null;
  let latestMs = -Infinity;
  for (const val of values) {
    if (!val) continue;
    const ms = new Date(val).getTime();
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latestIso = val;
    }
  }
  return latestIso;
}

export function evaluateAuthoritativeScheduleReadiness(params: {
  member: StaffReadinessTargetInput;
  individualRows: StaffScheduleSummaryRow[] | null;
  overrideRows: StaffOverrideSummaryRow[] | null;
  businessDate: string;
}): AuthoritativeScheduleReadinessResult {
  const isExempt = isStaffScheduleExempt(params.member);
  if (isExempt) {
    return {
      isExempt: true,
      scheduleExists: true,
      detail: "Weekly schedule template not required for exempt role.",
      conflictReason: null,
      todayStatus: "exempt",
    };
  }

  if (params.individualRows === null || params.overrideRows === null) {
    return {
      isExempt: false,
      scheduleExists: null,
      detail: "Schedule availability could not be verified right now.",
      conflictReason: null,
      todayStatus: "missing",
    };
  }

  const individualByDay = new Map<number, StaffScheduleSummaryRow[]>();
  for (const row of params.individualRows) {
    const existing = individualByDay.get(row.day_of_week);
    if (existing) existing.push(row);
    else individualByDay.set(row.day_of_week, [row]);
  }

  const overridesByDate = new Map<string, StaffOverrideSummaryRow>();
  for (const row of params.overrideRows) {
    if (!overridesByDate.has(row.override_date)) {
      overridesByDate.set(row.override_date, row);
    }
  }

  const dayResults = Array.from({ length: 7 }, (_, offset) => {
    const date = addDaysToYmd(params.businessDate, offset);
    const dow = getDayOfWeekFromYmd(date);
    const resolved = resolveScheduleForStaffDay({
      override: overridesByDate.get(date) ?? null,
      individualRows: individualByDay.get(dow) ?? [],
      staff: {
        system_role: params.member.system_role ?? null,
        staff_type: params.member.staff_type ?? null,
      },
      operational: true,
    });
    return { offset, date, resolved };
  });

  // Also examine future overrides beyond +6 days in case an override is scheduled later
  const coveredDates = new Set(dayResults.map((d) => d.date));
  const futureOverrides = params.overrideRows.filter(
    (row) => !coveredDates.has(row.override_date) && row.override_date >= params.businessDate
  );

  const todayResolved = dayResults[0]!.resolved;

  const firstConflict =
    dayResults.find((entry) => entry.resolved.status === "conflict")?.resolved ??
    futureOverrides
      .map((override) =>
        resolveScheduleForStaffDay({
          override,
          individualRows: [],
          staff: {
            system_role: params.member.system_role ?? null,
            staff_type: params.member.staff_type ?? null,
          },
          operational: true,
        })
      )
      .find((resolved) => resolved.status === "conflict") ??
    null;

  if (firstConflict) {
    return {
      isExempt: false,
      scheduleExists: false,
      detail: `Schedule conflict detected: ${firstConflict.conflictReason ?? "Invalid shift configuration."}`,
      conflictReason: firstConflict.conflictReason ?? "Schedule conflict detected.",
      todayStatus: "conflict",
    };
  }

  const workingDays = dayResults.filter((entry) => entry.resolved.status === "resolved");
  const hasFutureWorkingOverride = futureOverrides.some((override) => {
    const resolved = resolveScheduleForStaffDay({
      override,
      individualRows: [],
      staff: {
        system_role: params.member.system_role ?? null,
        staff_type: params.member.staff_type ?? null,
      },
      operational: true,
    });
    return resolved.status === "resolved";
  });

  if (workingDays.length === 0 && !hasFutureWorkingOverride) {
    const hasConfiguredDaysOff = dayResults.some((entry) => entry.resolved.isDayOff);
    return {
      isExempt: false,
      scheduleExists: false,
      detail: hasConfiguredDaysOff
        ? "All inspected days are off with no active working shift configured."
        : "No active schedule configured. Set weekly schedule or shift override.",
      conflictReason: null,
      todayStatus: hasConfiguredDaysOff ? "day_off" : "missing",
    };
  }

  if (todayResolved.isDayOff) {
    const dayOffSource =
      todayResolved.source === "override" ? "Approved day off today" : "Scheduled rest day today";
    return {
      isExempt: false,
      scheduleExists: true,
      detail: `${dayOffSource}; active working shifts verified across remaining days.`,
      conflictReason: null,
      todayStatus: "day_off",
    };
  }

  if (todayResolved.status === "resolved") {
    const firstWindow = todayResolved.windows[0];
    const windowSummary = firstWindow
      ? ` (${firstWindow.startTime.slice(0, 5)}–${firstWindow.endTime.slice(0, 5)})`
      : "";
    const kindLabel =
      todayResolved.state === "VALID_OVERNIGHT_SHIFT"
        ? "Overnight shift active today"
        : todayResolved.state === "VALID_SPLIT_SHIFT"
          ? "Split shift schedule active today"
          : todayResolved.source === "override"
            ? "Shift override / swap active today"
            : "Scheduled shift active today";
    return {
      isExempt: false,
      scheduleExists: true,
      detail: `${kindLabel}${windowSummary}.`,
      conflictReason: null,
      todayStatus: "working",
    };
  }

  return {
    isExempt: false,
    scheduleExists: true,
    detail: "Active weekly schedule or upcoming shift override verified.",
    conflictReason: null,
    todayStatus: "missing",
  };
}

export function summarizeStaffDevicesTelemetry(
  rows: StaffDeviceTelemetryRow[],
  options: { nowMs?: number; isExempt: boolean }
): StaffDeviceTelemetrySummary {
  const nowMs = options.nowMs ?? Date.now();
  const activeRows = rows.filter((row) => row.status === "active" && !row.revoked_at);
  const revokedRows = rows.filter((row) => row.status === "revoked" || Boolean(row.revoked_at));
  const blockedRows = activeRows.filter(
    (row) => row.security_state && RESTRICTED_SECURITY_STATES.has(row.security_state)
  );
  const cleanActiveRows = activeRows.filter(
    (row) => !row.security_state || !RESTRICTED_SECURITY_STATES.has(row.security_state)
  );
  const trustedRows = cleanActiveRows.filter((row) => {
    if (!row.trusted_after) return true;
    const trustedAt = new Date(row.trusted_after).getTime();
    return !Number.isFinite(trustedAt) || trustedAt <= nowMs;
  });

  let deviceStatus: StaffDeviceOperationalStatus = "unregistered";
  if (options.isExempt) {
    deviceStatus = "not_required";
  } else if (trustedRows.length > 0) {
    deviceStatus = "trusted";
  } else if (cleanActiveRows.length > 0) {
    deviceStatus = "pending_trust";
  } else if (blockedRows.length > 0) {
    deviceStatus = "security_blocked";
  } else if (revokedRows.length > 0) {
    deviceStatus = "revoked";
  }

  const lastSeenAt = maxTimestamp(rows.map((r) => r.last_seen_at));
  const lastScanAt = maxTimestamp(
    rows.flatMap((r) => [r.last_attendance_scan_at, r.last_service_scan_at])
  );
  const lastActivityAt = maxTimestamp([lastSeenAt, lastScanAt]);
  const trustedAfter = maxTimestamp(cleanActiveRows.map((r) => r.trusted_after));
  const primaryLabel =
    trustedRows[0]?.device_label ??
    cleanActiveRows[0]?.device_label ??
    activeRows[0]?.device_label ??
    null;

  return {
    hasRegisteredDevice: cleanActiveRows.length > 0,
    deviceStatus,
    activeDeviceCount: activeRows.length,
    trustedDeviceCount: trustedRows.length,
    revokedDeviceCount: revokedRows.length,
    primaryDeviceLabel: primaryLabel?.trim() || null,
    lastSeenAt,
    lastScanAt,
    lastActivityAt,
    trustedAfter,
  };
}

export function summarizePushTelemetry(
  rows: StaffPushSubscriptionTelemetryRow[]
): StaffPushTelemetrySummary {
  const activeRows = rows.filter((row) => row.is_active === true);
  return {
    pushSubscribed: activeRows.length > 0,
    activeCount: activeRows.length,
    deviceLabel: activeRows.find((r) => r.device_label)?.device_label ?? null,
    lastSuccessAt: maxTimestamp(rows.map((r) => r.last_success_at)),
    lastFailureAt: maxTimestamp(rows.map((r) => r.last_failure_at)),
    updatedAt: maxTimestamp(rows.map((r) => r.updated_at)),
  };
}

export function buildStaffMemberReadinessOverview(params: {
  member: StaffReadinessTargetInput;
  surface: ReadinessSurface;
  businessDate: string;
  authorizedServiceCount: number | null;
  scheduleRows: StaffScheduleSummaryRow[] | null;
  overrideRows: StaffOverrideSummaryRow[] | null;
  deviceRows: StaffDeviceTelemetryRow[] | null;
  pushRows: StaffPushSubscriptionTelemetryRow[] | null;
  pushConfigured: boolean;
  notificationPermission?: NotificationPermission | "unsupported" | "unavailable";
  realtimeStatus?: StaffRealtimeConnectivityStatus;
  realtimeVerifiedAt?: string | null;
  nowMs?: number;
}): StaffMemberReadinessOverview {
  const scheduleSummary = evaluateAuthoritativeScheduleReadiness({
    member: params.member,
    individualRows: params.scheduleRows,
    overrideRows: params.overrideRows,
    businessDate: params.businessDate,
  });

  const deviceSummary =
    params.deviceRows !== null
      ? summarizeStaffDevicesTelemetry(params.deviceRows, {
          nowMs: params.nowMs,
          isExempt: scheduleSummary.isExempt,
        })
      : null;

  const pushSummary =
    params.pushRows !== null ? summarizePushTelemetry(params.pushRows) : null;

  const evaluation = evaluateStaffOperationalProfileReadiness({
    staffId: params.member.id,
    surface: params.surface,
    fullName: params.member.full_name ?? null,
    avatarUrl: params.member.avatar_url ?? null,
    phone: params.member.phone ?? null,
    systemRole: params.member.system_role ?? null,
    staffType: params.member.staff_type ?? null,
    branchId: params.member.branch_id ?? null,
    isActive: params.member.is_active === true,
    tier: params.member.tier ?? null,
    isScheduleExempt: scheduleSummary.isExempt,
    serviceCount: params.authorizedServiceCount,
    scheduleExists: scheduleSummary.scheduleExists,
    scheduleDetail: scheduleSummary.detail,
    scheduleConflictReason: scheduleSummary.conflictReason,
    hasRegisteredDevice: deviceSummary ? deviceSummary.hasRegisteredDevice : null,
    deviceStatus: deviceSummary ? deviceSummary.deviceStatus : null,
    activeDeviceCount: deviceSummary ? deviceSummary.activeDeviceCount : null,
    trustedDeviceCount: deviceSummary ? deviceSummary.trustedDeviceCount : null,
    revokedDeviceCount: deviceSummary ? deviceSummary.revokedDeviceCount : null,
    deviceLastSeenAt: deviceSummary ? deviceSummary.lastSeenAt : null,
    deviceLastScanAt: deviceSummary ? deviceSummary.lastScanAt : null,
    deviceLastActivityAt: deviceSummary ? deviceSummary.lastActivityAt : null,
    deviceTrustedAfter: deviceSummary ? deviceSummary.trustedAfter : null,
    notificationPermission: params.notificationPermission ?? "unavailable",
    pushSubscribed: pushSummary ? pushSummary.pushSubscribed : null,
    pushConfigured: params.pushConfigured,
    pushSubscriptionCount: pushSummary ? pushSummary.activeCount : null,
    pushLastSuccessAt: pushSummary ? pushSummary.lastSuccessAt : null,
    pushLastFailureAt: pushSummary ? pushSummary.lastFailureAt : null,
    pushUpdatedAt: pushSummary ? pushSummary.updatedAt : null,
    realtimeStatus: params.realtimeStatus ?? "unavailable",
    realtimeVerifiedAt: params.realtimeVerifiedAt ?? null,
  });

  return {
    staffId: params.member.id,
    surface: params.surface,
    evaluation,
    scheduleSummary,
    deviceSummary,
    pushSummary,
    authorizedServiceCount: params.authorizedServiceCount,
  };
}

export function matchesStaffReadinessFilter(
  overview: StaffMemberReadinessOverview | undefined,
  filter: string | undefined
): boolean {
  if (!filter || filter === "all") return true;
  if (!overview) return false;
  const { evaluation } = overview;

  if (filter === "incomplete") {
    return evaluation.percentComplete < 100 || evaluation.outstandingCount > 0;
  }

  if (filter === "missing_schedule") {
    const item = evaluation.items.find((entry) => entry.id === "working_schedule");
    return item?.status === "incomplete" || item?.status === "requires_management";
  }

  if (filter === "missing_services") {
    const item = evaluation.items.find((entry) => entry.id === "service_capabilities");
    return item?.status === "incomplete" || item?.status === "requires_management";
  }

  if (filter === "unregistered_device") {
    const item = evaluation.items.find((entry) => entry.id === "attendance_phone");
    return item?.status === "incomplete" || item?.status === "requires_management";
  }

  if (filter === "notification_issues") {
    const pushStatus = evaluation.operationalReadiness.pushSubscriptionStatus;
    const permStatus = evaluation.operationalReadiness.notificationPermissionStatus;
    return (
      pushStatus === "missing" ||
      pushStatus === "failing" ||
      permStatus === "denied" ||
      permStatus === "default"
    );
  }

  return true;
}
