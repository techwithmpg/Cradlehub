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
import { resolveAttendanceScanIntent } from "@/lib/attendance/attendance-intent-engine";
import type { Json } from "@/types/supabase";
import { resolveClosedAttendanceExceptionAlerts } from "@/lib/notifications/shared-resolution";
import {
  AttendanceCorrectionError,
  runAttendanceCorrectionRpc,
} from "@/lib/attendance/correction-outcome";

type ScheduleRecoveryInput = {
  branchId: string;
  actorStaffId: string | null;
  savedRows: SavedStaffScheduleRow[];
  staffId?: string;
  businessDates?: string[];
  correctionReason?: string;
};

export async function recoverAttendanceAfterScheduleSave(
  input: ScheduleRecoveryInput
): Promise<ScheduleAttendanceRecoveryResult> {
  const issues: NonNullable<ScheduleAttendanceRecoveryResult["issues"]> = [];
  let alertRefreshFailed = false;
  const confirmedRecords = new Set<string>();
  const review = (exceptionId: string, message: string) =>
    issues.push({ exceptionId, status: "review", message });
  try {
    const staffId = input.staffId ?? input.savedRows[0]?.staff_id;
    if (!staffId)
      return { status: "none", message: "Schedule saved. No Attendance scope was changed." };
    const ctx = await getAttendanceActionContext({ branchId: input.branchId });
    if (
      !ctx?.actorStaffId ||
      ctx.actorStaffId !== input.actorStaffId ||
      ctx.branchId !== input.branchId ||
      !canAdjustStaffSchedule(ctx.role) ||
      input.savedRows.some((row) => row.staff_id !== staffId)
    ) {
      return {
        status: "unavailable",
        message: "Schedule saved. Attendance reconciliation authority could not be verified.",
      };
    }
    const db = asAttendanceDb(createAdminClient());
    const settings = await getAttendanceSettingsReadOnly(input.branchId);
    const now = new Date();
    const today = getAttendanceBranchNow(settings, now);
    const dates = new Set(input.businessDates ?? [today.businessDate]);
    const member = await db
      .from("staff")
      .select("id, staff_type, system_role")
      .eq("id", staffId)
      .eq("branch_id", input.branchId)
      .eq("is_active", true)
      .is("archived_at", null)
      .is("merged_into_staff_id", null)
      .maybeSingle();
    if (member.error || !member.data)
      return {
        status: "unavailable",
        message: "Schedule saved. Staff branch authority requires review.",
      };
    const v2 = await attendanceV2Enabled(db);
    const pendingIssues: Array<{
      id: string;
      staff_id: string | null;
      checkin_id: string | null;
      scan_event_id: string | null;
      latest_scan_event_id: string | null;
      metadata: Json;
      exception_type: string;
    }> = [];
    // Read the complete scope before mutations remove rows from the open-issue query.
    for (let offset = 0; ; offset += 200) {
      const result = await db
        .from("attendance_exceptions")
        .select(
          "id, staff_id, checkin_id, scan_event_id, latest_scan_event_id, metadata, exception_type"
        )
        .eq("branch_id", input.branchId)
        .eq("staff_id", staffId)
        .eq("is_test", settings.test_mode_enabled)
        .eq("status", "open")
        .order("id")
        .range(offset, offset + 199);
      if (result.error) throw new Error("Attendance issues could not be loaded.");
      pendingIssues.push(...(result.data ?? []));
      if ((result.data?.length ?? 0) < 200) break;
    }
    for (const issue of pendingIssues) {
      const meta =
        issue.metadata && typeof issue.metadata === "object" && !Array.isArray(issue.metadata)
          ? issue.metadata
          : {};
      const target =
        typeof meta.staleCheckinId === "string" ? meta.staleCheckinId : issue.checkin_id;
      const record = target
        ? await db
            .from("staff_shift_checkins")
            .select(
              "id, branch_id, staff_id, shift_date, shift_type, checked_out_at, clock_in_scan_event_id, attendance_policy_snapshot"
            )
            .eq("id", target)
            .eq("branch_id", input.branchId)
            .eq("staff_id", staffId)
            .eq("is_test", settings.test_mode_enabled)
            .maybeSingle()
        : null;
      if (record?.error || (target && !record?.data)) {
        review(issue.id, "Linked Attendance record could not be verified.");
        continue;
      }
      const date =
        typeof meta.staleBusinessDate === "string"
          ? meta.staleBusinessDate
          : typeof meta.attendanceBusinessDate === "string"
            ? meta.attendanceBusinessDate
            : record?.data?.shift_date;
      if (!date || !dates.has(date)) continue;
      if (record?.data && record.data.shift_date !== date) {
        review(issue.id, "Business date conflicts with the linked shift.");
        continue;
      }
      const scanId = issue.scan_event_id ?? record?.data?.clock_in_scan_event_id;
      if (
        !scanId ||
        (issue.latest_scan_event_id &&
          issue.scan_event_id &&
          issue.latest_scan_event_id !== issue.scan_event_id)
      ) {
        review(
          issue.id,
          "Original scan evidence is missing or ambiguous. No arrival or departure was invented."
        );
        continue;
      }
      const scan = await db
        .from("qr_scan_events")
        .select("id, created_at, metadata, checkin_id, action, reason_code, scan_type")
        .eq("id", scanId)
        .eq("branch_id", input.branchId)
        .eq("staff_id", staffId)
        .eq("is_test", settings.test_mode_enabled)
        .maybeSingle();
      const m = scan.data?.metadata;
      const scanAt = m && typeof m === "object" && !Array.isArray(m) ? m.scannedAt : null;
      const delay =
        typeof scanAt === "string" ? Date.parse(scan.data!.created_at) - Date.parse(scanAt) : NaN;
      if (
        scan.error ||
        scan.data?.scan_type !== "attendance" ||
        !Number.isFinite(delay) ||
        delay < 0 ||
        delay > 60_000 ||
        (scan.data.checkin_id && scan.data.checkin_id !== target)
      ) {
        review(issue.id, "Original scan attribution could not be verified.");
        continue;
      }
      const historical = date !== today.businessDate;
      if (historical && !input.correctionReason?.trim()) {
        review(issue.id, "Historical repair requires an explicit dated correction reason.");
        continue;
      }
      if (historical && !record?.data) {
        review(
          issue.id,
          "Historical arrival is preserved; verified departure and historical policy evidence are required before creating a closed session."
        );
        continue;
      }
      const effectiveSettings = historical
        ? await getAttendanceSettingsReadOnly(input.branchId, scanAt as string)
        : settings;
      const schedules = await getResolvedStaffSchedulesForDate({
        supabase: db as never,
        branchId: input.branchId,
        date,
        staff: [member.data],
      });
      const schedule = schedules.get(staffId);
      if (!schedule) {
        review(issue.id, "Effective schedule evidence is missing for this date.");
        continue;
      }
      const original = getAttendanceBranchNow(effectiveSettings, new Date(scanAt as string));
      const intent = resolveAttendanceScanIntent({
        attendanceV2: v2,
        scanIso: scanAt as string,
        scanDate: original.localDate,
        scanTime: original.time,
        timezone: original.timezone,
        settings: effectiveSettings,
        schedule,
      });
      const scheduleId = intent.schedule.selectedWindow?.id;
      const plan = scheduleId
        ? planScheduleScanRecovery({
            branchId: input.branchId,
            staffId,
            scanAt: scanAt as string,
            now,
            settings: effectiveSettings,
            schedule,
            attendanceV2: v2,
            savedScheduleId: scheduleId,
            existingSession: Boolean(record?.data),
            reconciliation: {
              businessDate: date,
              allowHistorical: historical,
              existingClosed: Boolean(record?.data?.checked_out_at),
            },
          })
        : null;
      if (!plan) {
        review(
          issue.id,
          "The effective shift or original scan still requires review; ended shifts need verified departure evidence."
        );
        continue;
      }
      const request = db.rpc(
        "reconcile_attendance_schedule_issue" as never,
        {
          p_branch_id: input.branchId,
          p_staff_id: staffId,
          p_actor_staff_id: ctx.actorStaffId,
          p_exception_id: issue.id,
          p_scan_id: scanId,
          p_checkin_id: target,
          p_is_test: settings.test_mode_enabled,
          p_plan: {
            ...plan,
            scanAt,
            correctionReason: input.correctionReason ?? "Schedule correction reconciliation",
            historical,
          },
        } as never
      );
      let committed;
      try {
        committed = await request;
      } catch {
        return {
          status: confirmedRecords.size ? "recovered" : "unavailable",
          commitState: "unknown",
          issues,
          message:
            "Schedule saved. Attendance commit outcome is unknown; inspect the saved record and audit before retrying. No further issues were attempted.",
        };
      }
      if (committed.error && ["PGRST202", "42883"].includes(committed.error.code)) {
        if (!input.businessDates && !issues.some((x) => x.status === "recovered"))
          return recoverLegacyAttendanceAfterScheduleSave(input);
        review(
          issue.id,
          "Schedule saved; extended reconciliation requires separate approval of the guarded database migration."
        );
        continue;
      }
      type Receipt = {
        success?: boolean;
        message?: string;
        resolvedExceptionIds?: string[];
        remainingReview?: boolean;
        checkinId?: string;
      };
      let value: Receipt;
      try {
        value = await runAttendanceCorrectionRpc<Receipt>(() => Promise.resolve(committed));
      } catch (error) {
        review(
          issue.id,
          error instanceof Error
            ? error.message
            : "Reconciliation needs inspection before retrying."
        );
        if (error instanceof AttendanceCorrectionError && error.commitState === "unknown")
          return {
            status: confirmedRecords.size ? "recovered" : "unavailable",
            commitState: "unknown",
            issues,
            message:
              "Schedule saved. Attendance commit outcome is unknown; inspect the record and audit before retrying. No further issues were attempted.",
          };
        continue;
      }
      confirmedRecords.add(value.checkinId ?? target ?? issue.id);
      issues.push({
        exceptionId: issue.id,
        status: value.remainingReview ? "review" : "recovered",
        message: value.message ?? "Attendance reconciled; independent issues retained.",
      });
      try {
        for (const exceptionId of value.resolvedExceptionIds ?? [])
          if (
            (
              await resolveClosedAttendanceExceptionAlerts({
                branchId: input.branchId,
                actorStaffId: ctx.actorStaffId,
                exceptionId,
                isTest: settings.test_mode_enabled,
              })
            ).complete === false
          )
            alertRefreshFailed = true;
      } catch {
        alertRefreshFailed = true;
      }
    }
    if (confirmedRecords.size) {
      try {
        revalidateAttendanceSurfaces({ includeOperationalReadiness: true });
        invalidateCrmWorkspace(input.branchId);
        scheduleBranchOptimizationReevaluation({
          branchId: input.branchId,
          actorStaffId: ctx.actorStaffId,
          reason: "attendance_schedule_reconciliation",
        });
      } catch {
        return {
          status: "recovered",
          message: "Schedule and Attendance committed, but refresh failed. Reload before retrying.",
          issues,
        };
      }
    }
    const count = issues.filter((x) => x.status === "recovered").length;
    return {
      status: confirmedRecords.size ? "recovered" : issues.length ? "review" : "none",
      issues,
      message: `Schedule saved. Attendance reconciliation confirmed for ${confirmedRecords.size} record(s); ${issues.length - count} issue(s) still require review.${alertRefreshFailed ? " Follow-up alert refresh failed; reload before retrying." : ""}`,
    };
  } catch {
    return {
      status: issues.some((x) => x.status === "recovered") ? "recovered" : "unavailable",
      message:
        "Schedule saved. Attendance reconciliation could not finish; verify the committed state before retrying.",
      issues,
    };
  }
}

export type ScheduleAttendanceRecoveryResult = {
  commitState?: "committed" | "rolled_back" | "not_applied" | "unknown";
  status: "none" | "recovered" | "review" | "unavailable";
  message: string;
  issues?: Array<{ exceptionId: string; status: "recovered" | "review"; message: string }>;
};

async function recoverLegacyAttendanceAfterScheduleSave(input: {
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
    message:
      "Schedule saved. Attendance recovery could not be confirmed; inspect the saved record and audit before retrying.",
  } as const;

  if (!input.savedRows.length) return none;

  try {
    const staffId = input.savedRows[0]?.staff_id;

    if (!staffId || !input.actorStaffId || input.savedRows.some((row) => row.staff_id !== staffId))
      return unavailable;

    const context = await getAttendanceActionContext({
      branchId: input.branchId,
    });

    if (
      !context ||
      context.actorStaffId !== input.actorStaffId ||
      context.branchId !== input.branchId ||
      !canAdjustStaffSchedule(context.role)
    )
      return unavailable;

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
      (exception.latest_scan_event_id && exception.latest_scan_event_id !== exception.scan_event_id)
    )
      return review;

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

    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return review;

    const originalScanAt = metadata.scannedAt;

    if (typeof originalScanAt !== "string" || !Number.isFinite(Date.parse(originalScanAt)))
      return review;

    const delay = Date.parse(scan.data.created_at) - Date.parse(originalScanAt);

    if (!Number.isFinite(delay) || delay < 0 || delay > 60_000) return review;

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

    if (!schedule || !window?.id || !input.savedRows.some((row) => row.id === window.id))
      return review;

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
        arrival_outside_recoverable_window:
          "The original arrival is outside the safe recovery window.",
        effective_schedule_requires_review: "The effective shift still requires review.",
        existing_session_requires_review: "The existing attendance session requires review.",
        other_scan_or_attendance_issue: "Another scan or attendance issue requires review.",
        issue_missing_changed_or_already_handled:
          "The attendance issue changed. Refresh to verify its current state.",
      };

      return {
        status: "review",
        message:
          "Schedule saved. " +
          (reasons[recovered?.reason ?? ""] ?? "Attendance still requires review."),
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
