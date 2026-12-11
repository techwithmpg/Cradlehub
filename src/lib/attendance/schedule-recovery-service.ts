import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { asAttendanceDb } from "@/lib/attendance/db";
import {
  getAttendanceActionContext,
  getAttendanceSettingsReadOnly,
  revalidateAttendanceSurfaces,
} from "@/lib/attendance/queries";
import { getAttendanceBranchNow } from "@/lib/attendance/shift-instance";
import { attendanceV2Enabled } from "@/lib/attendance/v2-server";
import { planScheduleScanRecovery } from "@/lib/attendance/schedule-recovery-policy";
import { getResolvedStaffSchedulesForDate } from "@/lib/queries/resolved-staff-schedules";
import { invalidateCrmWorkspace } from "@/lib/cache/cache-tags";
import { scheduleBranchOptimizationReevaluation } from "@/lib/optimization/auto-reevaluate";
import { canAdjustStaffSchedule } from "@/lib/permissions";
import type { SavedStaffScheduleRow } from "@/lib/schedule/staff-schedule-write";

export type ScheduleAttendanceRecoveryResult = {
  status: "none" | "recovered" | "review" | "unavailable";
  message: string;
};

export async function recoverAttendanceAfterScheduleSave(input: {
  branchId: string;
  actorStaffId: string | null;
  savedRows: SavedStaffScheduleRow[];
}): Promise<ScheduleAttendanceRecoveryResult> {
  const none = {
    status: "none",
    message: "Schedule updated successfully.",
  } as const;

  const review = {
    status: "review",
    message: "Schedule saved. The original attendance scan still requires review.",
  } as const;

  const unavailable = {
    status: "unavailable",
    message: "Schedule saved. Attendance recovery could not be confirmed.",
  } as const;

  if (!input.savedRows.length) return none;

  try {
    const staffId = input.savedRows[0]?.staff_id;

    if (
      !staffId ||
      !input.actorStaffId ||
      input.savedRows.some(row => row.staff_id !== staffId)
    ) return unavailable;

    const context = await getAttendanceActionContext({
      branchId: input.branchId,
    });

    if (
      !context ||
      context.actorStaffId !== input.actorStaffId ||
      context.branchId !== input.branchId ||
      !canAdjustStaffSchedule(context.role)
    ) return unavailable;

    const admin = asAttendanceDb(createAdminClient());
    const settings = await getAttendanceSettingsReadOnly(input.branchId);
    const now = new Date();
    const today = getAttendanceBranchNow(settings, now);

    const exceptions = await admin
      .from("attendance_exceptions")
      .select("id, scan_event_id, latest_scan_event_id, checkin_id, occurrence_count")
      .eq("branch_id", input.branchId)
      .eq("staff_id", staffId)
      .eq("is_test", settings.test_mode_enabled)
      .eq("status", "open")
      .in("exception_type", ["unscheduled", "manual"])
      .in("metadata->>internalExceptionType", ["missing_schedule", "ambiguous_scan"])
      .eq("metadata->>attendanceBusinessDate", today.businessDate)
      .limit(2);

    if (exceptions.error) return unavailable;
    if (!exceptions.data?.length) return none;
    if (exceptions.data.length !== 1) return review;

    const exception = exceptions.data[0];

    if (
      !exception ||
      !exception.scan_event_id ||
      exception.occurrence_count !== 1 ||
      (
        exception.latest_scan_event_id &&
        exception.latest_scan_event_id !== exception.scan_event_id
      )
    ) return review;

    const scan = await admin
      .from("qr_scan_events")
      .select("id, created_at, reason_code, outcome, metadata, action, checkin_id")
      .eq("id", exception.scan_event_id)
      .eq("branch_id", input.branchId)
      .eq("staff_id", staffId)
      .eq("is_test", settings.test_mode_enabled)
      .eq("scan_type", "attendance")
      .maybeSingle();

    if (scan.error) return unavailable;
    if (!scan.data) return review;

    const linked = Boolean(exception.checkin_id);

    const missingSession =
      !linked &&
      scan.data.reason_code === "missing_schedule" &&
      scan.data.action === "recovery_required" &&
      scan.data.outcome === "exception" &&
      !scan.data.checkin_id;

    const existingSession =
      linked &&
      scan.data.reason_code === "ambiguous_scan" &&
      scan.data.action === "clock_in" &&
      scan.data.outcome === "success" &&
      scan.data.checkin_id === exception.checkin_id;

    if (!missingSession && !existingSession) return review;

    const metadata = scan.data.metadata;

    if (
      !metadata ||
      typeof metadata !== "object" ||
      Array.isArray(metadata)
    ) return review;

    const originalScanAt = metadata.scannedAt;

    if (
      typeof originalScanAt !== "string" ||
      !Number.isFinite(Date.parse(originalScanAt))
    ) return review;

    const delay =
      Date.parse(scan.data.created_at) -
      Date.parse(originalScanAt);

    if (
      !Number.isFinite(delay) ||
      delay < 0 ||
      delay > 60_000
    ) return review;

    const member = await admin
      .from("staff")
      .select("id, staff_type, system_role")
      .eq("id", staffId)
      .eq("branch_id", input.branchId)
      .eq("is_active", true)
      .is("archived_at", null)
      .is("merged_into_staff_id", null)
      .maybeSingle();

    if (member.error || !member.data) return unavailable;

    const schedules = await getResolvedStaffSchedulesForDate({
      supabase: admin as never,
      branchId: input.branchId,
      date: today.businessDate,
      staff: [member.data],
    });

    const schedule = schedules.get(staffId);
    const window = schedule?.windows[0];

    if (
      !schedule ||
      !window?.id ||
      !input.savedRows.some(row => row.id === window.id)
    ) return review;

    const v2 = await attendanceV2Enabled(admin);
    if (!v2) return review;

    const plan = planScheduleScanRecovery({
      branchId: input.branchId,
      staffId,
      scanAt: originalScanAt,
      now,
      settings,
      schedule,
      attendanceV2: v2,
      savedScheduleId: window.id,
      existingSession,
    });

    if (!plan) return review;

    const result = await admin.rpc(
      "recover_attendance_after_weekly_schedule" as never,
      {
        p_branch_id: input.branchId,
        p_staff_id: staffId,
        p_actor_staff_id: context.actorStaffId,
        p_exception_id: exception.id,
        p_scan_id: scan.data.id,
        p_schedule_id: window.id,
        p_business_date: plan.businessDate,
        p_scan_at: originalScanAt,
        p_start_at: plan.scheduledStartAt,
        p_end_at: plan.scheduledEndAt,
        p_timezone: plan.timezone,
        p_day_boundary: plan.dayBoundary,
        p_shift_key: plan.shiftKey,
        p_is_test: settings.test_mode_enabled,
        p_v2: v2,
      } as never
    );

    if (result.error) {
      console.error("[schedule-recovery-rpc]", {
        code: result.error.code,
        exceptionId: exception.id,
      });

      return unavailable;
    }

    const recovered = result.data as unknown as {
      recovered?: boolean;
      checkinId?: string;
      lateMinutes?: number;
      timingReviewRetained?: boolean;
      reason?: string;
    } | null;

    if (!recovered?.recovered || !recovered.checkinId) {
      const reasons: Record<string, string> = {
        device_not_eligible: "The registered device still requires review.",
        qr_not_eligible: "The original branch QR is no longer eligible.",
        branch_authority_requires_review: "The branch assignment requires review.",
        arrival_outside_recoverable_window: "The original arrival is outside the safe recovery window.",
        effective_schedule_requires_review: "The effective shift still requires review.",
        existing_session_requires_review: "The existing attendance session requires review.",
        other_scan_or_attendance_issue: "Another scan or attendance issue requires review.",
        issue_missing_changed_or_already_handled: "The attendance issue changed. Refresh to verify its current state.",
      };

      return {
        status: "review",
        message:
          "Schedule saved. " +
          (reasons[recovered?.reason ?? ""] ??
            "Attendance still requires review."),
      };
    }

    try {
      revalidateAttendanceSurfaces({
        includeOperationalReadiness: true,
      });

      invalidateCrmWorkspace(input.branchId);

      scheduleBranchOptimizationReevaluation({
        branchId: input.branchId,
        actorStaffId: context.actorStaffId,
        reason: "attendance_recovered_after_schedule_save",
      });
    } catch {
      return {
        status: "recovered",
        message: "Attendance recovered. Refresh to confirm the latest dashboard state.",
      };
    }

    return {
      status: "recovered",
      message: recovered.timingReviewRetained
        ? "Schedule saved. Attendance reconciled; genuine lateness retained."
        : "Schedule saved. Attendance automatically recovered.",
    };
  } catch (error) {
    console.error("[schedule-attendance-recovery]", {
      error: error instanceof Error ? error.name : "UnknownError",
    });
    return unavailable;
  }
}
