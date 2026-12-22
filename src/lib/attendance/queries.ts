import { cache } from "react";
import "server-only";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { logError } from "@/lib/logger";
import { drainServiceTransitionPushOutbox } from "@/lib/notifications/push/service-transition-outbox";
import { resolveClosedAttendanceExceptionAlerts } from "@/lib/notifications/shared-resolution";
import { runAttendanceCorrectionRpc } from "@/lib/attendance/correction-outcome";
import { createClient } from "@/lib/supabase/server";
import { isDevAuthBypassEnabled } from "@/lib/dev-bypass";
import { getDevBypassBranchContext } from "@/lib/dev-bypass-server";
import { canAccessCrmWorkspace } from "@/lib/auth/crm-permissions";
import { canonicalizeSystemRole } from "@/constants/staff-roles";
import { asAttendanceDb, type AttendanceDb } from "@/lib/attendance/db";
import { getAttendanceDeviceRegistry } from "@/lib/attendance/device-registry";
import { buildActivationUrl, getAppBaseUrl, renderQrSvg } from "@/lib/attendance/qr-code";
import { createAttendanceDataError, createAttendanceScanError } from "@/lib/attendance/scan-errors";
import { createActivationToken, createPublicCode, hashSecret } from "@/lib/attendance/tokens";
import { addDaysToYmd } from "@/lib/engine/slot-time";
import type {
  AttendanceCorrection,
  AttendanceDevice,
  AttendanceException,
  AttendanceQrConfiguration,
  AttendanceQrPoint,
  AttendanceRecord,
  AttendanceScanEvent,
  AttendanceSession,
  AttendanceSettings,
  AttendanceWorkspaceData,
} from "@/lib/attendance/types";
import { resolveAttendanceDayStaffStates } from "@/lib/attendance/day-model";
import {
  filterAttendanceExceptionsForBusinessDay,
  staleOpenCheckinTargetId,
} from "@/lib/attendance/attendance-exception-actionability";
import {
  branchDateTimeToIsoInTimezone,
  getAttendanceBranchNow,
} from "@/lib/attendance/shift-instance";
import {
  getResolvedStaffSchedulesForDate,
  getResolvedStaffSchedulesForDates,
} from "@/lib/queries/resolved-staff-schedules";
import { isOperationalStaff } from "@/lib/staff/operational-staff";
import { resolveOwnerFrontDeskBranch } from "@/lib/queries/front-desk-branch";
import { syncStaffReadinessNotificationsForStaff } from "@/lib/staff/profile-readiness-notifications";
import {
  attendanceExceptionBusinessDate,
  findExceptionRecord,
} from "@/lib/attendance/crm-attendance-presenter";

export type AttendanceActionContext = {
  branchId: string;
  branchName: string;
  actorStaffId: string | null;
  role: string;
  canSwitchBranch: boolean;
};

const DEFAULT_SETTINGS: Omit<AttendanceSettings, "branch_id"> = {
  duplicate_scan_window_seconds: 90,
  clock_in_early_grace_minutes: 15,
  clock_in_late_grace_minutes: 5,
  clock_out_early_grace_minutes: 5,
  clock_out_late_grace_minutes: 15,
  overnight_shift_cutoff_time: "06:00:00",
  active_service_blocks_clock_out: true,
  require_registered_device_for_attendance: false,
  timezone: "Asia/Manila",
  attendance_day_boundary: "06:00:00",
  early_clock_in_allowed_minutes: 30,
  late_grace_minutes: 10,
  clock_in_window_before_shift_minutes: 30,
  clock_in_window_after_shift_start_minutes: 120,
  clock_out_window_before_shift_end_minutes: 120,
  clock_out_window_after_shift_end_minutes: 120,
  early_leave_threshold_minutes: 5,
  overtime_threshold_minutes: 15,
  branch_operating_close_time: "22:30:00",
  crm_closing_policy_enabled: true,
  crm_closing_buffer_minutes: 30,
  crm_manager_escalation_delay_minutes: 30,
  crm_hard_cutoff_delay_minutes: 60,
  closing_intervention_last_run_at: null,
  closing_intervention_last_error: null,
  duplicate_scan_debounce_minutes: 3,
  first_scan_closing_behavior: "flag_for_recovery",
  missing_schedule_behavior: "flag_for_recovery",
  off_day_scan_behavior: "flag_for_recovery",
  ambiguous_scan_behavior: "flag_for_recovery",
  launch_recovery_enabled: false,
  launch_recovery_start_date: null,
  launch_recovery_end_date: null,
  launch_recovery_closing_start_time: "20:30:00",
  launch_recovery_closing_end_time: "23:59:00",
  launch_recovery_reason: null,
  test_mode_enabled: false,
  test_mode_reason: null,
  test_mode_enabled_at: null,
  test_mode_enabled_by: null,
  test_mode_disabled_at: null,
  test_mode_disabled_by: null,
  updated_by: null,
};

type Relation<T> = T | T[] | null | undefined;
type BranchRow = { id: string; name: string | null };

function first<T>(value: Relation<T>): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function safeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function safeJsonRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

type AttendancePageResult = {
  data: unknown[] | null;
  error: { message: string } | null;
};

async function loadAllAttendancePages(params: {
  label: string;
  fetchPage: (from: number, to: number) => PromiseLike<AttendancePageResult>;
}): Promise<unknown[]> {
  const pageSize = 1000;
  const rows: unknown[] = [];
  for (let from = 0; ; from += pageSize) {
    const page = await params.fetchPage(from, from + pageSize - 1);
    if (page.error) throw new Error(`${params.label} could not be loaded: ${page.error.message}`);
    const pageRows = page.data ?? [];
    rows.push(...pageRows);
    if (pageRows.length < pageSize) return rows;
  }
}

function normalizeAttendanceSettings(row: unknown, branchId: string): AttendanceSettings {
  const value = (row ?? {}) as Partial<AttendanceSettings>;
  const duplicateScanWindowSeconds =
    typeof value.duplicate_scan_window_seconds === "number"
      ? value.duplicate_scan_window_seconds
      : DEFAULT_SETTINGS.duplicate_scan_window_seconds;
  const clockInLateGrace =
    typeof value.clock_in_late_grace_minutes === "number"
      ? value.clock_in_late_grace_minutes
      : DEFAULT_SETTINGS.clock_in_late_grace_minutes;

  return {
    ...DEFAULT_SETTINGS,
    ...value,
    branch_id: value.branch_id ?? branchId,
    duplicate_scan_window_seconds: duplicateScanWindowSeconds,
    clock_in_late_grace_minutes: clockInLateGrace,
    late_grace_minutes:
      typeof value.late_grace_minutes === "number" ? value.late_grace_minutes : clockInLateGrace,
    duplicate_scan_debounce_minutes:
      typeof value.duplicate_scan_debounce_minutes === "number"
        ? value.duplicate_scan_debounce_minutes
        : Math.max(1, Math.min(10, Math.ceil(duplicateScanWindowSeconds / 60))),
  };
}

async function requireBranch(admin: AttendanceDb, branchId: string): Promise<BranchRow> {
  const { data, error } = await admin
    .from("branches")
    .select("id, name")
    .eq("id", branchId)
    .maybeSingle();

  if (error) {
    throw createAttendanceDataError({
      error,
      fallback: "ATTENDANCE_TRANSACTION_FAILED",
      stage: "require_branch",
      details: { branchId },
    });
  }
  if (!data) {
    throw createAttendanceScanError(
      "BRANCH_MISMATCH",
      "Attendance needs a real active branch before QR codes can be generated.",
      {
        details: {
          stage: "require_branch",
          branchId,
        },
      }
    );
  }

  return data as unknown as BranchRow;
}

export async function getAttendanceActionContext(options?: {
  branchId?: string | null;
}): Promise<AttendanceActionContext | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  const { data: me } = await supabase
    .from("staff")
    .select("id, branch_id, branches(name), system_role")
    .eq("auth_user_id", user.id)
    .eq("is_active", true)
    .is("archived_at", null)
    .is("merged_into_staff_id", null)
    .maybeSingle();

  if (
    me &&
    canAccessCrmWorkspace(me.system_role) &&
    (me.branch_id || canonicalizeSystemRole(me.system_role) === "owner")
  ) {
    const role = canonicalizeSystemRole(me.system_role);
    const requestedBranchId = options?.branchId?.trim() || null;

    if (role === "owner") {
      const selectedBranch = requestedBranchId
        ? null
        : await resolveOwnerFrontDeskBranch(user.id, me.branch_id);
      const targetBranchId = requestedBranchId ?? selectedBranch?.id ?? me.branch_id;
      if (!targetBranchId) return null;
      const branch = await requireBranch(asAttendanceDb(createAdminClient()), targetBranchId);
      return {
        branchId: branch.id,
        branchName: branch.name ?? "Branch",
        actorStaffId: me.id,
        role,
        canSwitchBranch: true,
      };
    }

    if (requestedBranchId && requestedBranchId !== me.branch_id) return null;
    const branch = first(me.branches as Relation<{ name: string | null }>);
    return {
      branchId: me.branch_id!,
      branchName: branch?.name ?? "Branch",
      actorStaffId: me.id,
      role,
      canSwitchBranch: false,
    };
  }

  if (isDevAuthBypassEnabled()) {
    const devBranch = await getDevBypassBranchContext();
    if (!devBranch) return null;
    return {
      branchId: devBranch.branchId,
      branchName: devBranch.branchName,
      actorStaffId: null,
      role: canonicalizeSystemRole(devBranch.role),
      canSwitchBranch: true,
    };
  }

  return null;
}

export async function getAttendanceSettings(branchId: string): Promise<AttendanceSettings> {
  const admin = asAttendanceDb(createAdminClient());
  const [{ data, error }, effectiveVersion] = await Promise.all([
    admin.from("attendance_settings").select("*").eq("branch_id", branchId).maybeSingle(),
    admin
      .from("attendance_rule_versions")
      .select("rule_values")
      .eq("branch_id", branchId)
      .lte("effective_from", new Date().toISOString())
      .order("effective_from", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (error) {
    throw createAttendanceDataError({
      error,
      fallback: "ATTENDANCE_TRANSACTION_FAILED",
      stage: "get_attendance_settings",
      details: { branchId },
    });
  }

  if (effectiveVersion.error) {
    throw createAttendanceDataError({
      error: effectiveVersion.error,
      fallback: "ATTENDANCE_TRANSACTION_FAILED",
      stage: "get_effective_attendance_rule_version",
      details: { branchId },
    });
  }
  if (data) {
    return normalizeAttendanceSettings(
      { ...data, ...safeJsonRecord(effectiveVersion.data?.rule_values) },
      branchId
    );
  }

  await requireBranch(admin, branchId);
  const fallback = { branch_id: branchId, ...DEFAULT_SETTINGS };
  const { data: inserted, error: insertError } = await admin
    .from("attendance_settings")
    .insert(fallback)
    .select("*")
    .maybeSingle();

  if (insertError) {
    throw createAttendanceDataError({
      error: insertError,
      fallback: "ATTENDANCE_WRITE_FAILED",
      stage: "create_attendance_settings",
      details: { branchId },
    });
  }

  return normalizeAttendanceSettings(inserted ?? fallback, branchId);
}

/**
 * Pure, side-effect-free reader for Attendance settings.
 *
 * SELECTs attendance_settings and applicable attendance_rule_versions.
 * If attendance_settings does NOT exist for the branch, returns normalized
 * DEFAULT_SETTINGS in memory.
 *
 * Performs ZERO inserts, updates, deletes, upserts, or RPC mutations.
 */
const getAttendanceSettingsReadOnlyCached = cache(
  async (branchId: string, effectiveAt?: string): Promise<AttendanceSettings> => {
    const admin = asAttendanceDb(createAdminClient());
    const { data, error } = await admin
      .from("attendance_settings")
      .select("*")
      .eq("branch_id", branchId)
      .maybeSingle();

    if (error) {
      throw createAttendanceDataError({
        error,
        fallback: "ATTENDANCE_TRANSACTION_FAILED",
        stage: "get_attendance_settings_read_only",
        details: { branchId },
      });
    }

    const effectiveVersion = await admin
      .from("attendance_rule_versions")
      .select("rule_values")
      .eq("branch_id", branchId)
      .lte("effective_from", effectiveAt ?? new Date().toISOString())
      .order("effective_from", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (effectiveVersion.error) {
      throw createAttendanceDataError({
        error: effectiveVersion.error,
        fallback: "ATTENDANCE_TRANSACTION_FAILED",
        stage: "get_effective_attendance_rule_version_read_only",
        details: { branchId },
      });
    }

    const ruleValues = safeJsonRecord(effectiveVersion.data?.rule_values);

    if (data) {
      return normalizeAttendanceSettings({ ...data, ...ruleValues }, branchId);
    }

    // Missing row in database: return normalized default settings in memory with zero writes
    const fallback = { branch_id: branchId, ...DEFAULT_SETTINGS, ...ruleValues };
    return normalizeAttendanceSettings(fallback, branchId);
  }
);

export async function getAttendanceSettingsReadOnly(
  branchId: string,
  effectiveAt?: string
): Promise<AttendanceSettings> {
  if (effectiveAt && !Number.isFinite(Date.parse(effectiveAt)))
    throw new Error("Invalid Attendance policy evidence timestamp.");
  return getAttendanceSettingsReadOnlyCached(branchId, effectiveAt);
}

export const getAttendanceSettingsSnapshot = getAttendanceSettingsReadOnly;

export async function ensureBranchAttendanceQrPoint(
  ctx: AttendanceActionContext
): Promise<AttendanceQrPoint> {
  const admin = asAttendanceDb(createAdminClient());
  const branch = await requireBranch(admin, ctx.branchId);
  const existing = await admin
    .from("qr_points")
    .select("*, branch_resources(name, capacity, type, is_active)")
    .eq("branch_id", branch.id)
    .eq("point_type", "attendance")
    .eq("is_active", true)
    .maybeSingle();

  if (existing.data) {
    return mapQrPoint({ row: existing.data, scanUrl: null, svg: null });
  }

  const publicCode = createPublicCode("att");
  const inserted = await admin
    .from("qr_points")
    .insert({
      branch_id: branch.id,
      point_type: "attendance",
      public_code: publicCode,
      label: `${branch.name ?? ctx.branchName} Attendance`,
      description: "Branch staff attendance clock-in and clock-out",
      requires_registered_device: true,
      scan_behavior: "auto",
      created_by: ctx.actorStaffId,
    })
    .select("*, branch_resources(name, capacity, type, is_active)")
    .single();

  if (inserted.error) {
    const retry = await admin
      .from("qr_points")
      .select("*, branch_resources(name, capacity, type, is_active)")
      .eq("branch_id", branch.id)
      .eq("point_type", "attendance")
      .eq("is_active", true)
      .single();

    if (retry.data) return mapQrPoint({ row: retry.data, scanUrl: null, svg: null });
    throw new Error(inserted.error.message);
  }

  return mapQrPoint({ row: inserted.data, scanUrl: null, svg: null });
}

export async function ensureRoomQrPoints(ctx: AttendanceActionContext): Promise<{
  createdCount: number;
  qrPoints: AttendanceQrPoint[];
}> {
  const admin = asAttendanceDb(createAdminClient());
  const branch = await requireBranch(admin, ctx.branchId);
  const [resourcesResult, pointsResult] = await Promise.all([
    admin
      .from("branch_resources")
      .select("id, name, type, is_active")
      .eq("branch_id", branch.id)
      .eq("is_active", true),
    admin
      .from("qr_points")
      .select("resource_id")
      .eq("branch_id", branch.id)
      .in("point_type", ["room", "resource"])
      .eq("is_active", true),
  ]);

  if (resourcesResult.error) throw new Error(resourcesResult.error.message);
  if (pointsResult.error) throw new Error(pointsResult.error.message);

  const existingResourceIds = new Set(
    (pointsResult.data ?? [])
      .map((row: { resource_id?: string | null }) => row.resource_id)
      .filter((id: string | null | undefined): id is string => Boolean(id))
  );

  const missing = (resourcesResult.data ?? []).filter(
    (resource: { id: string }) => !existingResourceIds.has(resource.id)
  );

  if (missing.length === 0) return { createdCount: 0, qrPoints: [] };

  const rows = missing.map((resource: { id: string; name: string; type?: string | null }) => ({
    branch_id: branch.id,
    point_type: "room",
    resource_id: resource.id,
    public_code: createPublicCode("room"),
    label: resource.name,
    description: "Room or resource service-session start QR",
    requires_registered_device: true,
    scan_behavior: "start_session",
    created_by: ctx.actorStaffId,
  }));

  const { data, error } = await admin
    .from("qr_points")
    .insert(rows)
    .select("*, branch_resources(name, capacity, type, is_active)");
  if (error) throw new Error(error.message);
  return {
    createdCount: rows.length,
    qrPoints: (data ?? []).map((row: unknown) => mapQrPoint({ row, scanUrl: null, svg: null })),
  };
}

export async function replaceBranchAttendanceQrPoint(params: {
  ctx: AttendanceActionContext;
  qrPointId: string;
}): Promise<AttendanceQrPoint> {
  const admin = asAttendanceDb(createAdminClient());
  const current = await admin
    .from("qr_points")
    .select("id")
    .eq("id", params.qrPointId)
    .eq("branch_id", params.ctx.branchId)
    .eq("point_type", "attendance")
    .eq("is_active", true)
    .maybeSingle();
  if (current.error || !current.data)
    throw new Error("The current Attendance QR is no longer active.");

  const deactivated = await admin
    .from("qr_points")
    .update({ is_active: false })
    .eq("id", params.qrPointId);
  if (deactivated.error) throw new Error(deactivated.error.message);
  try {
    return await ensureBranchAttendanceQrPoint(params.ctx);
  } catch (error) {
    await admin.from("qr_points").update({ is_active: true }).eq("id", params.qrPointId);
    throw error;
  }
}

export async function deactivateQrPoint(params: {
  ctx: AttendanceActionContext;
  qrPointId: string;
}): Promise<void> {
  const admin = asAttendanceDb(createAdminClient());
  const point = await admin
    .from("qr_points")
    .select("id, point_type")
    .eq("id", params.qrPointId)
    .eq("branch_id", params.ctx.branchId)
    .maybeSingle();
  if (point.error) throw new Error(point.error.message);
  if (!point.data) throw new Error("The selected QR code is no longer available.");

  const { data, error } = await admin
    .from("qr_points")
    .update({ is_active: false })
    .eq("id", params.qrPointId)
    .eq("branch_id", params.ctx.branchId)
    .select("id");

  if (error) throw new Error(error.message);
  if (!data || data.length === 0) {
    throw new Error("The selected QR code is no longer available.");
  }
}

export async function createDeviceActivationLink(params: {
  ctx: AttendanceActionContext;
  staffId: string;
  origin?: string | null;
}): Promise<{ token: string; activationUrl: string; expiresAt: string }> {
  const admin = asAttendanceDb(createAdminClient());

  const { data: staff, error: staffError } = await admin
    .from("staff")
    .select(
      "id, branch_id, full_name, staff_type, system_role, is_active, archived_at, merged_into_staff_id, metadata"
    )
    .eq("id", params.staffId)
    .maybeSingle();

  if (staffError) throw new Error(staffError.message);
  if (!staff || staff.branch_id !== params.ctx.branchId || !isOperationalStaff(staff)) {
    throw new Error("Staff member is not active in this branch.");
  }

  const token = createActivationToken();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const { error } = await admin.from("device_activation_tokens").insert({
    staff_id: params.staffId,
    branch_id: params.ctx.branchId,
    token_hash: hashSecret(token),
    expires_at: expiresAt,
    requested_by: params.ctx.actorStaffId,
    purpose: "crm_assisted_activation",
  });

  if (error) throw new Error(error.message);

  return {
    token,
    activationUrl: buildActivationUrl(token, params.origin),
    expiresAt,
  };
}

export async function revokeAttendanceDevice(params: {
  ctx: AttendanceActionContext;
  deviceId: string;
}): Promise<void> {
  const admin = asAttendanceDb(createAdminClient());
  const { data: revokedRow, error } = await admin
    .from("staff_devices")
    .update({
      status: "revoked",
      revoked_at: new Date().toISOString(),
      revoked_by: params.ctx.actorStaffId,
    })
    .eq("id", params.deviceId)
    .eq("branch_id", params.ctx.branchId)
    .select("staff_id")
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (revokedRow?.staff_id) {
    void syncStaffReadinessNotificationsForStaff(revokedRow.staff_id);
  }
}

export async function resolveAttendanceException(params: {
  ctx: AttendanceActionContext;
  exceptionId: string;
  resolutionNote?: string | null;
}): Promise<{ message: string; resolved: boolean }> {
  const admin = asAttendanceDb(createAdminClient());
  const settings = await getAttendanceSettingsReadOnly(params.ctx.branchId);
  const issue = await admin
    .from("attendance_exceptions")
    .select("id, staff_id, checkin_id, metadata")
    .eq("id", params.exceptionId)
    .eq("branch_id", params.ctx.branchId)
    .eq("status", "open")
    .eq("is_test", settings.test_mode_enabled)
    .maybeSingle();
  if (issue.error || !issue.data?.staff_id || !params.ctx.actorStaffId)
    throw new Error("This scoped Attendance issue is unavailable or no longer open.");
  const sourceIssue = issue.data;
  const meta = safeJsonRecord(issue.data.metadata);
  const checkinId =
    typeof meta.staleCheckinId === "string" ? meta.staleCheckinId : issue.data.checkin_id;
  if (!checkinId)
    throw new Error(
      "Correct the underlying schedule or preserved scan first. Acknowledgement alone cannot resolve this issue."
    );
  const outcome = await runAttendanceCorrectionRpc<{
    success: boolean;
    resolvedExceptionIds?: string[];
  }>(() =>
    admin.rpc(
      "apply_attendance_evidence_correction" as never,
      {
        p_branch_id: params.ctx.branchId,
        p_actor_staff_id: params.ctx.actorStaffId,
        p_exception_id: sourceIssue.id,
        p_staff_id: sourceIssue.staff_id,
        p_checkin_id: checkinId,
        p_scan_at: null,
        p_action: "sync_and_close",
        p_is_test: settings.test_mode_enabled,
        p_reason:
          params.resolutionNote?.trim() ||
          "Reevaluated the persisted Attendance cause after correction",
      } as never
    )
  );
  if (!outcome.resolvedExceptionIds?.includes(params.exceptionId))
    return {
      resolved: false,
      message:
        "Correction commit confirmed, but the resolution receipt is incomplete. Inspect the saved issue before retrying.",
    };

  // The source exception has committed as resolved. Clear only dependent
  // prompts/review tasks; leave independent prevention follow-ups untouched.
  try {
    const followup = await resolveClosedAttendanceExceptionAlerts({
      branchId: params.ctx.branchId,
      exceptionId: params.exceptionId,
      actorStaffId: params.ctx.actorStaffId,
      isTest: settings.test_mode_enabled,
    });
    if (!followup.complete)
      return {
        resolved: true,
        message:
          "Exception resolution committed. Follow-up alerts could not be refreshed; reload before retrying.",
      };
  } catch {
    return {
      resolved: true,
      message: "Exception resolution committed. Follow-up alerts failed; reload before retrying.",
    };
  }
  return { resolved: true, message: "Exception resolution committed." };
}

export async function reviewAttendanceException(params: {
  ctx: AttendanceActionContext;
  exceptionId: string;
}): Promise<void> {
  const admin = asAttendanceDb(createAdminClient());
  const { error } = await admin
    .from("attendance_exceptions")
    .update({
      reviewed_at: new Date().toISOString(),
      reviewed_by: params.ctx.actorStaffId,
      resolution_status: "reviewed",
    })
    .eq("id", params.exceptionId)
    .eq("branch_id", params.ctx.branchId)
    .eq("status", "open");
  if (error) throw new Error(error.message);
}

export type CompletedDueServiceSessionRow = {
  booking_id: string;
  branch_id: string;
  completed_at: string;
};

export async function completeDueServiceSessionsDetailedNow(): Promise<
  CompletedDueServiceSessionRow[]
> {
  const admin = asAttendanceDb(createAdminClient());
  const { data, error } = await admin.rpc("complete_due_service_sessions", { p_limit: 100 });
  if (error) throw new Error(error.message);
  // The database commits transition notices first. Drain their durable push
  // jobs after the RPC, including work retained from earlier failed sends.
  try {
    await drainServiceTransitionPushOutbox({ limit: 20 });
  } catch (pushError) {
    logError("service_transition.push_retry_failed", { pushError });
  }
  if (!Array.isArray(data)) return [];
  return data.filter(
    (row): row is CompletedDueServiceSessionRow =>
      Boolean(row) &&
      typeof row.booking_id === "string" &&
      typeof row.branch_id === "string" &&
      typeof row.completed_at === "string",
  );
}

export async function completeDueServiceSessionsNow(): Promise<number> {
  const completed = await completeDueServiceSessionsDetailedNow();
  return completed.length;
}

const ATTENDANCE_CHECKIN_SELECT =
  "id, branch_id, staff_id, shift_date, shift_type, scheduled_start_at, scheduled_end_at, checked_in_at, checked_out_at, status, attendance_status, exception_state, worked_minutes, late_minutes, early_leave_minutes, overtime_minutes, clock_in_method, clock_out_method, attendance_expected_end_at, earliest_normal_clock_out_at, latest_normal_clock_out_at, attendance_policy_source, attendance_policy_snapshot, provisional_auto_closed_at, clock_out_confirmation_required, actual_clock_out_reconciled_at, source_qr_point_id, clock_in_scan_event_id, clock_out_scan_event_id, staff:staff!staff_shift_checkins_staff_id_fkey(id, full_name, nickname, staff_type, system_role), qr_points:qr_points!staff_shift_checkins_source_qr_point_id_fkey(label)";

const ATTENDANCE_SCAN_EVENT_SELECT =
  "id, branch_id, checkin_id, metadata, scan_type, action, outcome, reason_code, message, created_at, booking_id, staff_id, staff:staff!qr_scan_events_staff_id_fkey(id, full_name, avatar_url), qr_points:qr_points!qr_scan_events_qr_point_id_fkey(id, label)";

async function loadInChunks(
  ids: string[],
  fetchChunk: (chunk: string[]) => PromiseLike<{ data: unknown[] | null; error: unknown }>
): Promise<unknown[]> {
  if (ids.length === 0) return [];
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += 50) {
    chunks.push(ids.slice(index, index + 50));
  }
  const results = await Promise.all(chunks.map((chunk) => fetchChunk(chunk)));
  return results.flatMap((result) => (result.error ? [] : (result.data ?? [])));
}

export async function getAttendanceWorkspaceData(params: {
  branchId: string;
  branchName: string;
  origin?: string | null;
  canSwitchBranch?: boolean;
  historyDays?: number;
  openExceptionsOnly?: boolean;
}): Promise<AttendanceWorkspaceData> {
  const admin = asAttendanceDb(createAdminClient());
  const serverNowMs = new Date().getTime();
  const settings = await getAttendanceSettings(params.branchId);
  const branchNow = getAttendanceBranchNow(settings, new Date(serverNowMs));
  const today = branchNow.businessDate;
  const historyDays = Math.max(0, Math.min(params.historyDays ?? 90, 366));
  const historyStart = addDaysToYmd(today, -historyDays);
  const historyBusinessDayStart = branchDateTimeToIsoInTimezone({
    date: historyStart,
    time: settings.attendance_day_boundary,
    timezone: branchNow.timezone,
  });
  const currentBusinessDayStart = branchDateTimeToIsoInTimezone({
    date: today,
    time: settings.attendance_day_boundary,
    timezone: branchNow.timezone,
  });
  const currentBusinessDayEnd = branchDateTimeToIsoInTimezone({
    date: addDaysToYmd(today, 1),
    time: settings.attendance_day_boundary,
    timezone: branchNow.timezone,
  });

  const [
    qrPointsResult,
    devicesResult,
    recordsResult,
    testRecordsResult,
    exceptionsResult,
    scanEventsResult,
    sessionsResult,
    correctionsResult,
    staffResult,
    resourcesResult,
    deviceRegistry,
    resolvedTodayResult,
  ] = await Promise.all([
    admin
      .from("qr_points")
      .select("*, branch_resources(name, capacity, type, is_active)")
      .eq("branch_id", params.branchId)
      .order("point_type")
      .order("label"),
    admin
      .from("staff_devices")
      .select(
        "id, staff_id, branch_id, device_label, status, trusted_after, last_seen_at, created_at, staff:staff!staff_devices_staff_id_fkey(full_name)"
      )
      .eq("branch_id", params.branchId)
      .order("created_at", { ascending: false })
      .limit(100),
    loadAllAttendancePages({
      label: "Attendance records",
      fetchPage: (from, to) =>
        admin
          .from("staff_shift_checkins")
          .select(
            "id, branch_id, staff_id, shift_date, shift_type, scheduled_start_at, scheduled_end_at, checked_in_at, checked_out_at, status, attendance_status, exception_state, worked_minutes, late_minutes, early_leave_minutes, overtime_minutes, clock_in_method, clock_out_method, attendance_expected_end_at, earliest_normal_clock_out_at, latest_normal_clock_out_at, attendance_policy_source, attendance_policy_snapshot, provisional_auto_closed_at, clock_out_confirmation_required, actual_clock_out_reconciled_at, source_qr_point_id, clock_in_scan_event_id, clock_out_scan_event_id, staff:staff!staff_shift_checkins_staff_id_fkey(id, full_name, nickname, staff_type, system_role), qr_points:qr_points!staff_shift_checkins_source_qr_point_id_fkey(label)"
          )
          .eq("branch_id", params.branchId)
          .eq("is_test", false)
          .gte("shift_date", historyStart)
          .order("checked_in_at", { ascending: false })
          .range(from, to) as unknown as PromiseLike<AttendancePageResult>,
    }),
    loadAllAttendancePages({
      label: "Attendance Test Mode records",
      fetchPage: (from, to) =>
        admin
          .from("staff_shift_checkins")
          .select(
            "id, branch_id, staff_id, shift_date, shift_type, scheduled_start_at, scheduled_end_at, checked_in_at, checked_out_at, status, attendance_status, exception_state, worked_minutes, late_minutes, early_leave_minutes, overtime_minutes, clock_in_method, clock_out_method, attendance_expected_end_at, earliest_normal_clock_out_at, latest_normal_clock_out_at, attendance_policy_source, attendance_policy_snapshot, provisional_auto_closed_at, clock_out_confirmation_required, actual_clock_out_reconciled_at, source_qr_point_id, clock_in_scan_event_id, clock_out_scan_event_id, staff:staff!staff_shift_checkins_staff_id_fkey(id, full_name, nickname, staff_type, system_role), qr_points:qr_points!staff_shift_checkins_source_qr_point_id_fkey(label)"
          )
          .eq("branch_id", params.branchId)
          .eq("is_test", true)
          .gte("shift_date", historyStart)
          .order("checked_in_at", { ascending: false })
          .range(from, to) as unknown as PromiseLike<AttendancePageResult>,
    }),
    loadAllAttendancePages({
      label: "Attendance exceptions",
      fetchPage: (from, to) => {
        const query = admin
          .from("attendance_exceptions")
          .select(
            "id, branch_id, staff_id, checkin_id, scan_event_id, exception_type, severity, status, message, metadata, detected_at, resolved_at, resolved_by, resolution_note, safe_error_code, category, resolution_owner, resolution_status, resolution_action, recommended_action, occurrence_count, first_detected_at, last_detected_at, latest_scan_event_id, dedupe_key, priority, staff_response_required, technical_context, staff:staff!attendance_exceptions_staff_id_fkey(id, full_name), resolved_by_staff:staff!attendance_exceptions_resolved_by_fkey(id, full_name)"
          )
          .eq("branch_id", params.branchId)
          .eq("is_test", false);
        return (params.openExceptionsOnly ? query.eq("status", "open") : query)
          .order("detected_at", { ascending: false })
          .range(from, to) as unknown as PromiseLike<AttendancePageResult>;
      },
    }),
    admin
      .from("qr_scan_events")
      .select(ATTENDANCE_SCAN_EVENT_SELECT)
      .eq("branch_id", params.branchId)
      .eq("is_test", false)
      .gte("created_at", historyBusinessDayStart)
      .order("created_at", { ascending: false })
      .limit(100),
    admin
      .from("bookings")
      .select(
        "id, booking_date, start_time, status, booking_progress_status, session_started_at, session_due_at, session_completed_at, session_duration_minutes_snapshot, customers:customers!bookings_customer_id_fkey(id, full_name), services:services!bookings_service_id_fkey(id, name, duration_minutes), staff:staff!bookings_staff_id_fkey(id, full_name), branch_resources:branch_resources!bookings_resource_id_fkey(id, name)"
      )
      .eq("branch_id", params.branchId)
      .in("booking_progress_status", ["session_started", "completed"])
      .gte("booking_date", historyStart)
      .order("session_started_at", { ascending: false, nullsFirst: false })
      .limit(100),
    historyDays === 0
      ? Promise.resolve([])
      : loadAllAttendancePages({
          label: "Attendance corrections",
          fetchPage: (from, to) =>
            admin
              .from("attendance_corrections")
              .select(
                "id, branch_id, staff_id, checkin_id, exception_id, attendance_date, action_type, correction_type, previous_values, new_values, reason, status, requested_by, approved_by, corrected_by, corrected_at, applied_at, created_at, staff:staff!attendance_corrections_staff_id_fkey(id, full_name), approved_by_staff:staff!attendance_corrections_approved_by_fkey(id, full_name), corrected_by_staff:staff!attendance_corrections_corrected_by_fkey(id, full_name)"
              )
              .eq("branch_id", params.branchId)
              .gte("created_at", `${historyStart}T00:00:00.000Z`)
              .order("created_at", { ascending: false })
              .range(from, to) as unknown as PromiseLike<AttendancePageResult>,
        }),
    admin
      .from("staff")
      .select(
        "id, full_name, avatar_url, staff_type, system_role, is_active, archived_at, merged_into_staff_id, metadata"
      )
      .eq("branch_id", params.branchId)
      .eq("is_active", true)
      .is("archived_at", null)
      .is("merged_into_staff_id", null)
      .order("full_name"),
    admin
      .from("branch_resources")
      .select("id, name, type, is_active")
      .eq("branch_id", params.branchId)
      .order("sort_order")
      .order("name"),
    getAttendanceDeviceRegistry({
      branchId: params.branchId,
      branchName: params.branchName,
      canSwitchBranch: params.canSwitchBranch ?? false,
    }),
    admin
      .from("attendance_exceptions")
      .select("id", { count: "exact", head: true })
      .eq("branch_id", params.branchId)
      .eq("is_test", false)
      .eq("status", "resolved")
      .gte("resolved_at", currentBusinessDayStart)
      .lt("resolved_at", currentBusinessDayEnd),
  ]);

  if (qrPointsResult.error)
    throw new Error(`QR points could not be loaded: ${qrPointsResult.error.message}`);
  if (devicesResult.error)
    throw new Error(`Attendance devices could not be loaded: ${devicesResult.error.message}`);
  if (scanEventsResult.error)
    throw new Error(
      `Attendance scan events could not be loaded: ${scanEventsResult.error.message}`
    );
  if (sessionsResult.error)
    throw new Error(`Service sessions could not be loaded: ${sessionsResult.error.message}`);
  if (staffResult.error)
    throw new Error(`Staff options could not be loaded: ${staffResult.error.message}`);
  if (resourcesResult.error)
    throw new Error(`Branch resources could not be loaded: ${resourcesResult.error.message}`);

  const qrRows = qrPointsResult.data ?? [];
  const staffRows = (staffResult.data ?? []) as Array<{
    id: string;
    full_name: string;
    avatar_url: string | null;
    staff_type: string | null;
    system_role: string | null;
    is_active: boolean;
    archived_at: string | null;
    merged_into_staff_id: string | null;
    metadata: Record<string, unknown> | null;
  }>;
  const operationalStaffRows = staffRows.filter(isOperationalStaff);

  const [qrWorkspaceData, schedules] = await Promise.all([
    resolveQrWorkspaceData({
      rows: qrRows,
      origin: params.origin,
    }),
    getResolvedStaffSchedulesForDate({
      supabase: admin as never,
      branchId: params.branchId,
      date: today,
      staff: operationalStaffRows.map((staff) => ({
        id: staff.id,
        staff_type: staff.staff_type,
        system_role: staff.system_role,
        operational: isOperationalStaff(staff),
      })),
    }),
  ]);

  const devices = (devicesResult.data ?? []).map(mapDevice);
  const records = recordsResult.map(mapRecord);
  const testRecords = testRecordsResult.map(mapRecord);
  const exceptions = exceptionsResult.map(mapException);
  const scanEvents = (scanEventsResult.data ?? []).map(mapScanEvent);
  const recordIds = new Set(records.map((record) => record.id));
  const missingCheckinIds = Array.from(
    new Set(
      exceptions
        .flatMap((exception) => [exception.checkin_id, staleOpenCheckinTargetId(exception)])
        .filter((id): id is string => typeof id === "string" && id.length > 0)
        .filter((id) => !recordIds.has(id))
    )
  );
  const scanEventIds = new Set(scanEvents.map((event) => event.id));
  const missingScanEventIds = Array.from(
    new Set(
      exceptions
        .flatMap((exception) => [exception.scan_event_id, exception.latest_scan_event_id ?? null])
        .filter((id): id is string => typeof id === "string" && id.length > 0)
        .filter((id) => !scanEventIds.has(id))
    )
  );
  const [extraCheckinRows, extraScanEventRows] = await Promise.all([
    loadInChunks(missingCheckinIds, (chunk) =>
      admin
        .from("staff_shift_checkins")
        .select(ATTENDANCE_CHECKIN_SELECT)
        .eq("branch_id", params.branchId)
        .eq("is_test", false)
        .in("id", chunk)
    ),
    loadInChunks(missingScanEventIds, (chunk) =>
      admin
        .from("qr_scan_events")
        .select(ATTENDANCE_SCAN_EVENT_SELECT)
        .eq("branch_id", params.branchId)
        .eq("is_test", false)
        .in("id", chunk)
    ),
  ]);
  const exceptionRecords = extraCheckinRows.map(mapRecord);
  const exceptionScanEvents = extraScanEventRows.map(mapScanEvent);
  const sessions = (sessionsResult.data ?? []).map(mapSession);
  const corrections = correctionsResult.map(mapCorrection);
  const dailyExceptions = filterAttendanceExceptionsForBusinessDay({
    exceptions,
    records,
    scanEventIds: scanEvents
      .filter((event) => {
        const occurredAt = new Date(event.created_at).getTime();
        return (
          occurredAt >= new Date(currentBusinessDayStart).getTime() &&
          occurredAt < new Date(currentBusinessDayEnd).getTime()
        );
      })
      .map((event) => event.id),
    branchId: params.branchId,
    businessDate: today,
    businessDayStart: currentBusinessDayStart,
    businessDayEnd: currentBusinessDayEnd,
  });
  const dailyStaffStates = resolveAttendanceDayStaffStates({
    branchId: params.branchId,
    businessDate: today,
    timezone: branchNow.timezone,
    now: new Date(serverNowMs),
    settings,
    staff: operationalStaffRows.map((staff) => ({
      id: staff.id,
      fullName: staff.full_name,
      avatarUrl: staff.avatar_url,
      staffType: staff.staff_type,
    })),
    schedules,
    records,
    sessions,
    exceptions: dailyExceptions,
  });
  const activeSessions = dailyStaffStates.filter(
    (state) => state.activeServiceSession !== null
  ).length;

  const exceptionScheduleEvidence: NonNullable<
    AttendanceWorkspaceData["exceptionScheduleEvidence"]
  > = [];
  const scopedIssues = exceptions.filter(
    (e) => e.status === "open" && e.staff_id && e.branch_id === params.branchId
  );
  const datedIssues = scopedIssues.map((e) => ({
    exception: e,
    date:
      attendanceExceptionBusinessDate(e) ??
      findExceptionRecord(e, records, exceptionRecords)?.shift_date ??
      null,
  }));
  const scheduleStaffIds = [...new Set(scopedIssues.map((e) => e.staff_id!))];
  if (scheduleStaffIds.length) {
    const weekly = await admin
      .from("staff_schedules")
      .select("staff_id, day_of_week")
      .in("staff_id", scheduleStaffIds);
    if (weekly.error)
      throw new Error("Attendance diagnostic schedule evidence could not be loaded.");
    const dates = [
      ...new Set(datedIssues.map((e) => e.date).filter((d): d is string => Boolean(d))),
    ];
    const scheduleStaffIdSet = new Set(scheduleStaffIds);
    const members = operationalStaffRows.filter((staff) => scheduleStaffIdSet.has(staff.id));
    const resolvedByDate = await getResolvedStaffSchedulesForDates({
      supabase: admin as never,
      branchId: params.branchId,
      dates,
      staff: members.map((staff) => ({
        id: staff.id,
        staff_type: staff.staff_type,
        system_role: staff.system_role,
        operational: true,
      })),
    });
    for (const date of dates) {
      const resolved = resolvedByDate.get(date);
      if (!resolved) continue;
      const day = new Date(`${date}T00:00:00Z`).getUTCDay();
      for (const { exception: e } of datedIssues.filter((e) => e.date === date)) {
        const schedule = resolved.get(e.staff_id!);
        if (!schedule) continue;
        exceptionScheduleEvidence.push({
          exceptionId: e.id,
          branchId: params.branchId,
          staffId: e.staff_id!,
          businessDate: date,
          source: schedule.source,
          state: schedule.state,
          windows: schedule.windows,
          weeklyConfigured: (weekly.data ?? []).some((w) => w.staff_id === e.staff_id),
          weeklyDateConfigured: (weekly.data ?? []).some(
            (w) => w.staff_id === e.staff_id && w.day_of_week === day
          ),
        });
      }
    }
  }

  return {
    branchId: params.branchId,
    branchName: params.branchName,
    businessDate: today,
    timezone: branchNow.timezone,
    serverNowMs,
    settings,
    summary: {
      checkedInNow: records.filter((record) => record.status === "checked_in").length,
      recordsToday: records.filter((record) => record.shift_date === today).length,
      openExceptions: exceptions.filter((exception) => exception.status === "open").length,
      resolvedToday: resolvedTodayResult.count ?? 0,
      activeSessions,
      activeDevices: devices.filter((device) => device.status === "active").length,
    },
    qrConfiguration: qrWorkspaceData.configuration,
    qrPoints: qrWorkspaceData.qrPoints,
    devices,
    deviceRegistry,
    records,
    testRecords,
    exceptions,
    exceptionRecords,
    exceptionScanEvents,
    exceptionScheduleEvidence,
    corrections,
    scanEvents,
    sessions,
    dailyStaffStates,
    staffOptions: operationalStaffRows.map((row) => ({
      id: row.id,
      full_name: row.full_name,
      staff_type: row.staff_type ?? null,
    })),
    resourceOptions: (resourcesResult.data ?? []).map(
      (row: { id: string; name: string; type?: string | null; is_active: boolean }) => ({
        id: row.id,
        name: row.name,
        type: row.type ?? null,
        is_active: row.is_active,
      })
    ),
  };
}

export type AttendanceHistoryData = {
  fromDate: string;
  toDate: string;
  records: AttendanceRecord[];
  corrections: AttendanceCorrection[];
};

export async function getAttendanceHistoryData(params: {
  branchId: string;
  fromDate: string;
  toDate: string;
}): Promise<AttendanceHistoryData> {
  const admin = asAttendanceDb(createAdminClient());
  const correctionEnd = `${addDaysToYmd(params.toDate, 1)}T00:00:00.000Z`;
  const [recordsResult, correctionsResult] = await Promise.all([
    loadAllAttendancePages({
      label: "Attendance history records",
      fetchPage: (from, to) =>
        admin
          .from("staff_shift_checkins")
          .select(
            "id, branch_id, staff_id, shift_date, shift_type, scheduled_start_at, scheduled_end_at, checked_in_at, checked_out_at, status, attendance_status, exception_state, worked_minutes, late_minutes, early_leave_minutes, overtime_minutes, clock_in_method, clock_out_method, attendance_expected_end_at, earliest_normal_clock_out_at, latest_normal_clock_out_at, attendance_policy_source, attendance_policy_snapshot, provisional_auto_closed_at, clock_out_confirmation_required, actual_clock_out_reconciled_at, source_qr_point_id, clock_in_scan_event_id, clock_out_scan_event_id, staff:staff!staff_shift_checkins_staff_id_fkey(id, full_name, nickname, staff_type, system_role), qr_points:qr_points!staff_shift_checkins_source_qr_point_id_fkey(label)"
          )
          .eq("branch_id", params.branchId)
          .eq("is_test", false)
          .gte("shift_date", params.fromDate)
          .lte("shift_date", params.toDate)
          .order("checked_in_at", { ascending: false })
          .range(from, to) as unknown as PromiseLike<AttendancePageResult>,
    }),
    loadAllAttendancePages({
      label: "Attendance correction history",
      fetchPage: (from, to) =>
        admin
          .from("attendance_corrections")
          .select(
            "id, branch_id, staff_id, checkin_id, exception_id, attendance_date, action_type, correction_type, previous_values, new_values, reason, status, requested_by, approved_by, corrected_by, corrected_at, applied_at, created_at, staff:staff!attendance_corrections_staff_id_fkey(id, full_name), approved_by_staff:staff!attendance_corrections_approved_by_fkey(id, full_name), corrected_by_staff:staff!attendance_corrections_corrected_by_fkey(id, full_name)"
          )
          .eq("branch_id", params.branchId)
          .gte("created_at", `${params.fromDate}T00:00:00.000Z`)
          .lt("created_at", correctionEnd)
          .order("created_at", { ascending: false })
          .range(from, to) as unknown as PromiseLike<AttendancePageResult>,
    }),
  ]);
  return {
    fromDate: params.fromDate,
    toDate: params.toDate,
    records: recordsResult.map(mapRecord),
    corrections: correctionsResult.map(mapCorrection),
  };
}

export function revalidateAttendanceSurfaces(options?: {
  includeOperationalReadiness?: boolean;
}): void {
  revalidatePath("/crm/attendance");
  revalidatePath("/owner/attendance");
  if (!options?.includeOperationalReadiness) return;
  revalidatePath("/crm/today");
  revalidatePath("/crm/bookings");
  revalidatePath("/crm/schedule");
  revalidatePath("/staff-portal");
  revalidatePath("/staff-portal/attendance");
  revalidatePath("/staff-portal/schedule");
  revalidatePath("/staff/attendance");
  revalidatePath("/staff/work");
  revalidatePath("/staff/schedule");
  revalidatePath("/manager/schedule");
  revalidatePath("/owner/schedule");
  revalidatePath("/manager/staff-availability");
}

function createUnavailableQrPoint(row: unknown): AttendanceQrPoint {
  return mapQrPoint({ row, scanUrl: null, svg: null });
}

async function resolveQrWorkspaceData(params: {
  rows: unknown[];
  origin?: string | null;
}): Promise<{
  qrPoints: AttendanceQrPoint[];
  configuration: AttendanceQrConfiguration;
}> {
  try {
    const baseUrl = getAppBaseUrl({ origin: params.origin });
    const qrPoints = await Promise.all(
      params.rows.map(async (row) => {
        const publicCode = (row as { public_code: string }).public_code;
        const scanUrl = `${baseUrl}/scan/${encodeURIComponent(publicCode)}`;
        const svg = await renderQrSvg(scanUrl);
        return mapQrPoint({ row, scanUrl, svg });
      })
    );

    return {
      qrPoints,
      configuration: {
        isConfigured: true,
        baseUrl,
        error: null,
      },
    };
  } catch {
    return {
      qrPoints: params.rows.map(createUnavailableQrPoint),
      configuration: {
        isConfigured: false,
        baseUrl: null,
        error:
          "QR links are unavailable because APP_URL or NEXT_PUBLIC_APP_URL is not configured with a public domain.",
      },
    };
  }
}

function mapQrPoint(params: {
  row: unknown;
  scanUrl: string | null;
  svg: string | null;
}): AttendanceQrPoint {
  const point = params.row as {
    id: string;
    branch_id: string;
    point_type: "attendance" | "room" | "resource";
    resource_id: string | null;
    public_code: string;
    label: string;
    description: string | null;
    is_active: boolean;
    requires_registered_device: boolean;
    scan_behavior: string;
    created_at: string;
    updated_at: string;
    branch_resources?: Relation<{
      name: string | null;
      capacity: number | null;
      type: string | null;
      is_active: boolean | null;
    }>;
  };

  const resource = first(point.branch_resources);

  return {
    id: point.id,
    branch_id: point.branch_id,
    point_type: point.point_type,
    resource_id: point.resource_id,
    public_code: point.public_code,
    label: point.label,
    description: point.description,
    is_active: point.is_active,
    requires_registered_device: point.requires_registered_device,
    scan_behavior: point.scan_behavior,
    created_at: point.created_at,
    updated_at: point.updated_at,
    resource_name: resource?.name ?? null,
    resource_capacity: resource?.capacity ?? null,
    resource_type: resource?.type ?? null,
    resource_is_active: resource?.is_active ?? null,
    scan_url: params.scanUrl,
    svg: params.svg,
  };
}

function mapDevice(row: unknown): AttendanceDevice {
  const device = row as {
    id: string;
    staff_id: string;
    branch_id: string;
    device_label: string | null;
    status: "active" | "revoked" | "expired" | "lost" | "stolen" | "security_blocked";
    trusted_after: string;
    last_seen_at: string | null;
    created_at: string;
    staff?: Relation<{ full_name: string | null }>;
  };
  return {
    id: device.id,
    staff_id: device.staff_id,
    branch_id: device.branch_id,
    device_label: device.device_label,
    status: device.status,
    trusted_after: device.trusted_after,
    last_seen_at: device.last_seen_at,
    created_at: device.created_at,
    staff_name: first(device.staff)?.full_name ?? "Staff member",
  };
}

function mapRecord(row: unknown): AttendanceRecord {
  const record = row as {
    id: string;
    branch_id: string;
    staff_id: string;
    shift_date: string;
    shift_type: string;
    scheduled_start_at?: string | null;
    scheduled_end_at?: string | null;
    checked_in_at: string;
    checked_out_at: string | null;
    status: string;
    attendance_status?: string | null;
    exception_state?: string | null;
    worked_minutes?: number | null;
    late_minutes?: number | null;
    early_leave_minutes?: number | null;
    overtime_minutes?: number | null;
    clock_in_method?: string | null;
    clock_in_scan_event_id?: string | null;
    clock_out_method?: string | null;
    attendance_expected_end_at?: string | null;
    earliest_normal_clock_out_at?: string | null;
    latest_normal_clock_out_at?: string | null;
    attendance_policy_source?: "schedule" | "crm_closing" | null;
    attendance_policy_snapshot?: unknown;
    provisional_auto_closed_at?: string | null;
    clock_out_confirmation_required?: boolean | null;
    actual_clock_out_reconciled_at?: string | null;
    staff?: Relation<{
      id: string;
      full_name: string | null;
      nickname?: string | null;
      staff_type?: string | null;
      system_role?: string | null;
    }>;
    qr_points?: Relation<{ label: string | null }>;
  };

  const staff = first(record.staff);

  return {
    id: record.id,
    branch_id: record.branch_id,
    staff_id: record.staff_id,
    staff_name: staff?.full_name ?? "Staff member",
    staff_nickname: staff?.nickname ?? null,
    staff_type: staff?.staff_type ?? null,
    system_role: staff?.system_role ?? null,
    shift_date: record.shift_date,
    shift_type: record.shift_type,
    scheduled_start_at: record.scheduled_start_at ?? null,
    scheduled_end_at: record.scheduled_end_at ?? null,
    checked_in_at: record.checked_in_at,
    checked_out_at: record.checked_out_at,
    status: record.status,
    attendance_status: record.attendance_status ?? "present",
    exception_state: record.exception_state ?? null,
    worked_minutes: safeNumber(record.worked_minutes),
    late_minutes: safeNumber(record.late_minutes),
    early_leave_minutes: safeNumber(record.early_leave_minutes),
    overtime_minutes: safeNumber(record.overtime_minutes),
    clock_in_method: record.clock_in_method ?? null,
    clock_in_scan_event_id: record.clock_in_scan_event_id ?? null,
    clock_out_method: record.clock_out_method ?? null,
    attendance_expected_end_at: record.attendance_expected_end_at ?? null,
    earliest_normal_clock_out_at: record.earliest_normal_clock_out_at ?? null,
    latest_normal_clock_out_at: record.latest_normal_clock_out_at ?? null,
    attendance_policy_source: record.attendance_policy_source ?? "schedule",
    attendance_policy_snapshot: safeJsonRecord(record.attendance_policy_snapshot),
    provisional_auto_closed_at: record.provisional_auto_closed_at ?? null,
    clock_out_confirmation_required: record.clock_out_confirmation_required ?? false,
    actual_clock_out_reconciled_at: record.actual_clock_out_reconciled_at ?? null,
    source_label: first(record.qr_points)?.label ?? null,
  };
}

function mapException(row: unknown): AttendanceException {
  const exception = row as {
    id: string;
    branch_id: string;
    staff_id: string | null;
    checkin_id?: string | null;
    scan_event_id?: string | null;
    exception_type: string;
    severity: string;
    status: string;
    message: string;
    metadata?: unknown;
    detected_at: string;
    resolved_at: string | null;
    resolved_by?: string | null;
    resolution_note?: string | null;
    safe_error_code?: string | null;
    category?: string | null;
    resolution_owner?: string | null;
    resolution_status?: string | null;
    resolution_action?: string | null;
    recommended_action?: string | null;
    occurrence_count?: number | null;
    first_detected_at?: string | null;
    last_detected_at?: string | null;
    latest_scan_event_id?: string | null;
    dedupe_key?: string | null;
    priority?: string | null;
    staff_response_required?: boolean | null;
    technical_context?: unknown;
    staff?: Relation<{ full_name: string | null }>;
    resolved_by_staff?: Relation<{ full_name: string | null }>;
  };

  return {
    id: exception.id,
    branch_id: exception.branch_id,
    staff_id: exception.staff_id,
    checkin_id: exception.checkin_id ?? null,
    scan_event_id: exception.scan_event_id ?? null,
    staff_name: first(exception.staff)?.full_name ?? null,
    exception_type: exception.exception_type,
    severity: exception.severity,
    status: exception.status,
    message: exception.message,
    metadata: safeJsonRecord(exception.metadata),
    detected_at: exception.detected_at,
    resolved_at: exception.resolved_at,
    resolved_by: exception.resolved_by ?? null,
    resolved_by_name: first(exception.resolved_by_staff)?.full_name ?? null,
    resolution_note: exception.resolution_note ?? null,
    safe_error_code: exception.safe_error_code ?? null,
    category: exception.category ?? null,
    resolution_owner: exception.resolution_owner ?? null,
    resolution_status: exception.resolution_status ?? null,
    resolution_action: exception.resolution_action ?? null,
    recommended_action: exception.recommended_action ?? null,
    occurrence_count: exception.occurrence_count ?? 1,
    first_detected_at: exception.first_detected_at ?? exception.detected_at,
    last_detected_at: exception.last_detected_at ?? exception.detected_at,
    latest_scan_event_id: exception.latest_scan_event_id ?? null,
    dedupe_key: exception.dedupe_key ?? null,
    priority: exception.priority ?? null,
    staff_response_required: exception.staff_response_required ?? false,
    technical_context: safeJsonRecord(exception.technical_context),
  };
}

function mapCorrection(row: unknown): AttendanceCorrection {
  const correction = row as {
    id: string;
    branch_id: string;
    staff_id: string | null;
    checkin_id: string | null;
    exception_id?: string | null;
    attendance_date?: string | null;
    action_type?: string | null;
    correction_type: string;
    previous_values?: unknown;
    new_values?: unknown;
    reason: string;
    status: string;
    requested_by: string | null;
    approved_by: string | null;
    corrected_by?: string | null;
    corrected_at?: string | null;
    applied_at: string | null;
    created_at: string;
    staff?: Relation<{ full_name: string | null }>;
    approved_by_staff?: Relation<{ full_name: string | null }>;
    corrected_by_staff?: Relation<{ full_name: string | null }>;
  };
  const actionType = correction.action_type ?? correction.correction_type;
  const correctedBy = correction.corrected_by ?? correction.approved_by;
  const correctedAt = correction.corrected_at ?? correction.applied_at ?? correction.created_at;

  return {
    id: correction.id,
    branch_id: correction.branch_id,
    staff_id: correction.staff_id,
    staff_name: first(correction.staff)?.full_name ?? null,
    checkin_id: correction.checkin_id,
    exception_id: correction.exception_id ?? null,
    attendance_date: correction.attendance_date ?? null,
    action_type: actionType,
    correction_type: correction.correction_type,
    reason: correction.reason,
    status: correction.status,
    previous_values: safeJsonRecord(correction.previous_values),
    new_values: safeJsonRecord(correction.new_values),
    requested_by: correction.requested_by,
    approved_by: correction.approved_by,
    corrected_by: correctedBy,
    corrected_by_name:
      first(correction.corrected_by_staff)?.full_name ??
      first(correction.approved_by_staff)?.full_name ??
      null,
    applied_at: correction.applied_at,
    corrected_at: correctedAt,
    created_at: correction.created_at,
  };
}

function mapScanEvent(row: unknown): AttendanceScanEvent {
  const event = row as {
    id: string;
    branch_id: string | null;
    checkin_id: string | null;
    metadata?: Record<string, unknown> | null;
    scan_type: AttendanceScanEvent["scan_type"];
    action: string;
    outcome: AttendanceScanEvent["outcome"];
    reason_code: string | null;
    message: string | null;
    created_at: string;
    booking_id: string | null;
    staff_id: string | null;
    staff?: Relation<{ id: string; full_name: string | null; avatar_url: string | null }>;
    qr_points?: Relation<{ id: string; label: string | null }>;
  };

  const original = event.metadata?.scannedAt;
  const delay =
    typeof original === "string" ? Date.parse(event.created_at) - Date.parse(original) : NaN;
  return {
    id: event.id,
    branch_id: event.branch_id,
    checkin_id: event.checkin_id,
    scanned_at:
      Number.isFinite(delay) && delay >= 0 && delay <= 60_000 ? (original as string) : null,
    staff_id: event.staff_id,
    scan_type: event.scan_type,
    action: event.action,
    outcome: event.outcome,
    reason_code: event.reason_code,
    message: event.message,
    created_at: event.created_at,
    staff_name: first(event.staff)?.full_name ?? null,
    staffAvatarUrl: first(event.staff)?.avatar_url ?? null,
    point_label: first(event.qr_points)?.label ?? null,
    booking_id: event.booking_id,
  };
}

function mapSession(row: unknown): AttendanceSession {
  const booking = row as {
    id: string;
    staff_id: string | null;
    booking_date: string;
    start_time: string;
    status: string;
    booking_progress_status: string;
    session_started_at: string | null;
    session_due_at: string | null;
    session_completed_at: string | null;
    session_duration_minutes_snapshot: number | null;
    customers?: Relation<{ full_name: string | null }>;
    services?: Relation<{ name: string | null; duration_minutes: number | null }>;
    staff?: Relation<{ id: string; full_name: string | null }>;
    branch_resources?: Relation<{ name: string | null }>;
  };

  const service = first(booking.services);
  const staff = first(booking.staff);
  return {
    id: booking.id,
    staff_id: staff?.id ?? booking.staff_id ?? "",
    customer_name: first(booking.customers)?.full_name ?? "Customer",
    service_name: service?.name ?? "Service",
    staff_name: staff?.full_name ?? "Staff member",
    resource_name: first(booking.branch_resources)?.name ?? null,
    booking_date: booking.booking_date,
    start_time: booking.start_time,
    status: booking.status,
    booking_progress_status: booking.booking_progress_status,
    session_started_at: booking.session_started_at,
    session_due_at: booking.session_due_at,
    session_completed_at: booking.session_completed_at,
    duration_minutes:
      booking.session_duration_minutes_snapshot ?? service?.duration_minutes ?? null,
  };
}
