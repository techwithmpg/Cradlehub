import { cache } from "react";
import "server-only";

import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { addDaysToYmd } from "@/lib/attendance/time";
import { filterAttendanceExceptionsForBusinessDay } from "@/lib/attendance/attendance-exception-actionability";
import type { AttendanceException, AttendanceRecord } from "@/lib/attendance/types";
import {
  attendanceV2Status,
  readAttendanceCredit,
  type AttendanceCredit,
} from "@/lib/attendance/v2-policy";
import { getAttendanceSettingsReadOnly } from "@/lib/attendance/queries";
import {
  branchDateTimeToIsoInTimezone,
  getAttendanceBranchNow,
} from "@/lib/attendance/shift-instance";
import {
  resolveAttendanceDayStaffStates,
  type AttendanceDayStaffState,
} from "@/lib/attendance/day-model";
import { getResolvedStaffSchedulesForDate } from "@/lib/queries/resolved-staff-schedules";
import { DEVICE_COOKIE_NAME, LEGACY_DEVICE_COOKIE_NAME, hashSecret } from "@/lib/attendance/tokens";
import {
  buildStaffAttendanceIssueGuide,
  type StaffAttendanceIssueGuide,
} from "@/lib/attendance/staff-self-service";

export type StaffAttendanceHistoryRecord = {
  credit?: AttendanceCredit | null;
  id: string;
  shiftDate: string;
  shiftType: string;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  checkedInAt: string;
  checkedOutAt: string | null;
  status: string;
  attendanceStatus: string;
  workedMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeMinutes: number;
  reviewState: "clear" | "review" | "open";
  reviewLabel: string;
};

export type StaffAttendanceData = {
  staffId: string;
  staffName: string;
  today: string;
  scheduleLabel: string;
  scheduleState: "scheduled" | "day_off" | "not_scheduled";
  currentClockState: "clocked_in" | "clocked_out" | "not_clocked_in";
  currentRecord: StaffAttendanceHistoryRecord | null;
  todayState: AttendanceDayStaffState;
  history: StaffAttendanceHistoryRecord[];
  issues: StaffAttendanceIssueGuide[];
  priorShiftIssues?: StaffAttendanceIssueGuide[];
  portalClockOut?: StaffPortalClockOutAvailability;
};

export function partitionStaffPortalExceptions<
  TRow extends {
    id: string;
    branch_id: string;
    staff_id: string | null;
    checkin_id: string | null;
    scan_event_id: string | null;
    exception_type: string;
    severity: string;
    status: string;
    message: string;
    metadata: unknown;
    detected_at: string;
    resolved_at: string | null;
    safe_error_code?: string | null;
    resolution_owner?: string | null;
    resolution_status?: string | null;
    occurrence_count?: number | null;
    staff_response_required?: boolean | null;
  },
>(params: {
  exceptions: TRow[];
  staffName: string;
  records: AttendanceRecord[];
  scanEventIds: Iterable<string>;
  branchId: string;
  businessDate: string;
  businessDayStart: string;
  businessDayEnd: string;
}): {
  dailyExceptions: AttendanceException[];
  issues: StaffAttendanceIssueGuide[];
  priorShiftIssues: StaffAttendanceIssueGuide[];
} {
  const mappedExceptions: AttendanceException[] = params.exceptions.map((row) => ({
    ...row,
    occurrence_count: row.occurrence_count ?? undefined,
    staff_response_required: row.staff_response_required ?? undefined,
    staff_name: params.staffName,
    metadata: (row.metadata as Record<string, unknown> | null) ?? {},
  }));
  const dailyExceptions = filterAttendanceExceptionsForBusinessDay({
    exceptions: mappedExceptions,
    records: params.records,
    scanEventIds: params.scanEventIds,
    branchId: params.branchId,
    businessDate: params.businessDate,
    businessDayStart: params.businessDayStart,
    businessDayEnd: params.businessDayEnd,
  });
  const dailyIds = new Set(dailyExceptions.map((exception) => exception.id));
  const toGuide = (row: TRow): StaffAttendanceIssueGuide =>
    buildStaffAttendanceIssueGuide({
      id: row.id,
      exception_type: row.exception_type,
      message: row.message,
      metadata: (row.metadata as Record<string, unknown> | null) ?? {},
      safe_error_code: row.safe_error_code ?? null,
      resolution_owner: row.resolution_owner ?? null,
      resolution_status: row.resolution_status ?? null,
      occurrence_count: row.occurrence_count ?? 1,
      staff_response_required: row.staff_response_required ?? null,
    });

  return {
    dailyExceptions,
    issues: params.exceptions.filter((row) => dailyIds.has(row.id)).map(toGuide),
    priorShiftIssues: params.exceptions.filter((row) => !dailyIds.has(row.id)).map(toGuide),
  };
}

export type StaffPortalClockOutAvailability = {
  enabled: boolean;
  code: string;
  label: string;
  message: string;
  expectedClockOutAt: string | null;
  nextAssignmentAt: string | null;
};

type CheckinRow = {
  id: string;
  branch_id: string;
  shift_date: string;
  attendance_business_date: string | null;
  shift_type: string;
  scheduled_start_at: string | null;
  scheduled_end_at: string | null;
  checked_in_at: string;
  checked_out_at: string | null;
  status: string;
  attendance_status: string | null;
  exception_state: string | null;
  worked_minutes: number | null;
  late_minutes: number | null;
  early_leave_minutes: number | null;
  overtime_minutes: number | null;
  attendance_expected_end_at: string | null;
  earliest_normal_clock_out_at: string | null;
  latest_normal_clock_out_at: string | null;
  attendance_policy_source:
    | "schedule"
    | "crm_closing"
    | "service_completion"
    | "home_service"
    | "driver_trip";
  attendance_policy_snapshot: Record<string, unknown> | null;
  provisional_auto_closed_at: string | null;
  clock_out_confirmation_required: boolean;
  actual_clock_out_reconciled_at: string | null;
};

export function portalAvailabilityCopy(input: {
  code: string;
  eligible: boolean;
  expectedClockOutAt: string | null;
  nextAssignmentAt: string | null;
}): StaffPortalClockOutAvailability {
  const copy: Record<string, { label: string; message: string }> = {
    final_home_service_complete: {
      label: "Clock out",
      message: "Your final home-service assignment is complete.",
    },
    final_trip_complete: {
      label: "Clock out",
      message: "Your final assigned trip is complete.",
    },
    eligible_closing_shift: {
      label: "Clock out",
      message: "Your closing shift is eligible for portal clock-out.",
    },
    active_assignment: {
      label: "Complete assignment first",
      message: "Complete the active service or dispatch before clocking out.",
    },
    upcoming_assignment: {
      label: "Available after final service",
      message: "Another assignment is still scheduled.",
    },
    closing_duties_remain: {
      label: "Closing duties remain",
      message: "Clock-out becomes available after the closing completion window.",
    },
    open_cash_session: {
      label: "Close cash session first",
      message: "Close or hand over your open cash session before clocking out.",
    },
    stale_attendance_recovery_required: {
      label: "Previous shift requires recovery",
      message:
        "This open attendance record is from a previous business day. Ask CRM to recover it before clocking out.",
    },
    unregistered_device: {
      label: "Registered device required",
      message: "Register this device from your profile before using portal clock-out.",
    },
    already_clocked_out: {
      label: "Already clocked out",
      message: "This Attendance shift is already complete.",
    },
    no_open_attendance: {
      label: "No open shift",
      message: "Clock in with the branch QR before using Attendance actions.",
    },
    use_branch_qr: {
      label: "Use branch QR",
      message: "Branch QR remains the normal clock-out method for this shift.",
    },
  };
  const selected = copy[input.code] ?? copy.use_branch_qr!;
  return {
    enabled: input.eligible,
    code: input.code,
    label: selected.label,
    message: selected.message,
    expectedClockOutAt: input.expectedClockOutAt,
    nextAssignmentAt: input.nextAssignmentAt,
  };
}

function formatTime(value: string): string {
  const [hourRaw, minute = "00"] = value.slice(0, 5).split(":");
  const hour = Number(hourRaw);
  const suffix = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 || 12;
  return `${displayHour}:${minute} ${suffix}`;
}

export function deriveStaffAttendanceReviewState(
  row: Pick<CheckinRow, "status" | "attendance_status" | "exception_state">
): {
  state: StaffAttendanceHistoryRecord["reviewState"];
  label: string;
} {
  const exception = row.exception_state?.trim().toLowerCase();
  if (exception && !["none", "clear", "resolved"].includes(exception)) {
    return { state: "review", label: "Needs CRM review" };
  }
  if (row.status === "checked_in") return { state: "open", label: "Shift in progress" };
  if (
    ["incomplete", "exception", "needs_review"].includes(
      (row.attendance_status ?? "").toLowerCase()
    )
  ) {
    return { state: "review", label: "Needs CRM review" };
  }
  return { state: "clear", label: "Attendance recorded" };
}

function mapCheckin(row: CheckinRow): StaffAttendanceHistoryRecord {
  const review = deriveStaffAttendanceReviewState(row);
  const credit = readAttendanceCredit(row.attendance_policy_snapshot);
  const status = attendanceV2Status({
    checkedInAt: row.checked_in_at,
    checkedOutAt: row.checked_out_at,
    scheduledStartAt: row.scheduled_start_at,
    scheduledEndAt: row.scheduled_end_at,
    snapshot: row.attendance_policy_snapshot,
    provisionalAutoClosedAt: row.provisional_auto_closed_at,
    now: new Date().toISOString(),
  });
  return {
    credit,
    id: row.id,
    shiftDate: row.shift_date,
    shiftType: row.shift_type,
    scheduledStartAt: row.scheduled_start_at,
    scheduledEndAt: row.scheduled_end_at,
    checkedInAt: row.checked_in_at,
    checkedOutAt: row.checked_out_at,
    status: row.status,
    attendanceStatus: row.attendance_status ?? "recorded",
    workedMinutes: row.worked_minutes ?? 0,
    lateMinutes: row.late_minutes ?? 0,
    earlyLeaveMinutes: row.early_leave_minutes ?? 0,
    overtimeMinutes: row.overtime_minutes ?? 0,
    reviewState: review.state,
    reviewLabel: status ?? review.label,
  };
}

/**
 * Pure Staff Attendance reader for PWA and portal display.
 * Derives staff identity strictly from the authenticated server session.
 * Performs ZERO writes, ZERO RPC mutations, and does not invoke dynamic recalculation.
 */
export const getPureAttendanceSnapshot = cache(
  async (days = 90): Promise<StaffAttendanceData | null> => {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;
    const staffResult = await supabase
      .from("staff")
      .select("id, full_name, nickname, branch_id, staff_type, system_role")
      .eq("auth_user_id", user.id)
      .eq("is_active", true)
      .is("archived_at", null)
      .is("merged_into_staff_id", null)
      .maybeSingle();
    if (staffResult.error || !staffResult.data || !staffResult.data.branch_id) return null;
    const staff = staffResult.data;

    const settings = await getAttendanceSettingsReadOnly(staff.branch_id);
    const branchNow = getAttendanceBranchNow(settings);
    const today = branchNow.businessDate;
    const currentBusinessDayStart = branchDateTimeToIsoInTimezone({
      date: today,
      time: branchNow.dayBoundary,
      timezone: branchNow.timezone,
    });
    const currentBusinessDayEnd = branchDateTimeToIsoInTimezone({
      date: addDaysToYmd(today, 1),
      time: branchNow.dayBoundary,
      timezone: branchNow.timezone,
    });
    const historyStart = addDaysToYmd(today, -Math.max(1, Math.min(days, 90)));
    const [checkinsResult, exceptionsResult, sessionsResult, schedules] = await Promise.all([
      supabase
        .from("staff_shift_checkins")
        .select(
          "id, branch_id, shift_date, attendance_business_date, shift_type, scheduled_start_at, scheduled_end_at, checked_in_at, checked_out_at, status, attendance_status, exception_state, worked_minutes, late_minutes, early_leave_minutes, overtime_minutes, attendance_expected_end_at, earliest_normal_clock_out_at, latest_normal_clock_out_at, attendance_policy_source, attendance_policy_snapshot, provisional_auto_closed_at, clock_out_confirmation_required, actual_clock_out_reconciled_at"
        )
        .eq("staff_id", staff.id)
        .eq("is_test", false)
        .gte("shift_date", historyStart)
        .order("checked_in_at", { ascending: false })
        .limit(200),
      supabase
        .from("attendance_exceptions")
        .select(
          "id, branch_id, staff_id, checkin_id, scan_event_id, exception_type, severity, status, message, metadata, detected_at, resolved_at, safe_error_code, resolution_owner, resolution_status, occurrence_count, staff_response_required"
        )
        .eq("staff_id", staff.id)
        .eq("is_test", false)
        .eq("status", "open"),
      supabase
        .from("bookings")
        .select(
          "id, staff_id, booking_date, start_time, status, booking_progress_status, session_started_at, session_due_at, session_completed_at, session_duration_minutes_snapshot"
        )
        .eq("staff_id", staff.id)
        .eq("branch_id", staff.branch_id)
        .eq("booking_progress_status", "session_started")
        .is("session_completed_at", null)
        .gte("booking_date", addDaysToYmd(today, -1))
        .lte("booking_date", branchNow.localDate > today ? branchNow.localDate : today),
      getResolvedStaffSchedulesForDate({
        supabase,
        branchId: staff.branch_id,
        date: today,
        staff: [
          {
            id: staff.id,
            staff_type: staff.staff_type,
            system_role: staff.system_role,
          },
        ],
      }),
    ]);
    if (checkinsResult.error) throw new Error(checkinsResult.error.message);
    if (exceptionsResult.error) throw new Error(exceptionsResult.error.message);
    if (sessionsResult.error) throw new Error(sessionsResult.error.message);

    const openExceptions = exceptionsResult.data ?? [];
    const needsTodayScanEvents = openExceptions.some(
      (row) => Boolean(row.scan_event_id) && !row.checkin_id
    );
    let todayScanEventIds: string[] = [];
    if (needsTodayScanEvents) {
      const scanEventsResult = await supabase
        .from("qr_scan_events")
        .select("id, created_at")
        .eq("staff_id", staff.id)
        .eq("is_test", false)
        .gte("created_at", currentBusinessDayStart)
        .limit(50);
      const startMs = Date.parse(currentBusinessDayStart);
      const endMs = Date.parse(currentBusinessDayEnd);
      todayScanEventIds = ((scanEventsResult.error ? [] : scanEventsResult.data) ?? [])
        .filter((row: { id: string; created_at: string }) => {
          const createdMs = Date.parse(row.created_at);
          return Number.isFinite(createdMs) ? createdMs >= startMs && createdMs < endMs : false;
        })
        .map((row: { id: string }) => row.id);
    }

    const history = ((checkinsResult.data ?? []) as CheckinRow[]).map(mapCheckin);
    const rawCheckins = (checkinsResult.data ?? []) as CheckinRow[];
    const currentBusinessDateRows = rawCheckins.filter(
      (row) => (row.attendance_business_date ?? row.shift_date) === today
    );
    const currentBusinessDateRow = currentBusinessDateRows[0] ?? null;
    const previousBusinessDate = addDaysToYmd(today, -1);
    const nowMs = Date.now();
    const localMidnightMs = Date.parse(
      branchDateTimeToIsoInTimezone({
        date: today,
        time: "00:00:00",
        timezone: branchNow.timezone,
      })
    );
    const maximumOvernightAgeMs = 36 * 60 * 60 * 1000;
    // An overdue overnight shift can still need a real clock-out. Bound the
    // fallback by business date, a recorded end crossing midnight, and shift age.
    const overnightOpenRow =
      currentBusinessDateRow === null && branchNow.localDate === today
        ? (rawCheckins.find(
            (row) =>
              (row.attendance_business_date ?? row.shift_date) === previousBusinessDate &&
              row.status === "checked_in" &&
              !row.checked_out_at &&
              Date.parse(row.checked_in_at) <= nowMs &&
              Date.parse(row.checked_in_at) >= nowMs - maximumOvernightAgeMs &&
              [
                row.scheduled_end_at,
                row.attendance_expected_end_at,
                row.latest_normal_clock_out_at,
              ].some((endAt) => endAt !== null && Date.parse(endAt) >= localMidnightMs)
          ) ?? null)
        : null;
    const currentOpenRow =
      currentBusinessDateRow?.status === "checked_in" && !currentBusinessDateRow.checked_out_at
        ? currentBusinessDateRow
        : overnightOpenRow;
    const currentRecord =
      (currentOpenRow ? history.find((record) => record.id === currentOpenRow.id) : null) ??
      (currentBusinessDateRow
        ? history.find((record) => record.id === currentBusinessDateRow.id)
        : null) ??
      null;
    const currentClockState =
      currentRecord?.status === "checked_in"
        ? "clocked_in"
        : currentRecord?.checkedOutAt
          ? "clocked_out"
          : "not_clocked_in";
    const attendanceRecords = ((checkinsResult.data ?? []) as CheckinRow[]).map((row) => ({
      id: row.id,
      branch_id: staff.branch_id,
      staff_id: staff.id,
      staff_name: staff.full_name,
      staff_nickname: null,
      staff_type: staff.staff_type,
      system_role: staff.system_role,
      shift_date: row.shift_date,
      shift_type: row.shift_type,
      scheduled_start_at: row.scheduled_start_at,
      scheduled_end_at: row.scheduled_end_at,
      checked_in_at: row.checked_in_at,
      checked_out_at: row.checked_out_at,
      status: row.status,
      attendance_status: row.attendance_status ?? "recorded",
      exception_state: row.exception_state,
      worked_minutes: row.worked_minutes ?? 0,
      late_minutes: row.late_minutes ?? 0,
      early_leave_minutes: row.early_leave_minutes ?? 0,
      overtime_minutes: row.overtime_minutes ?? 0,
      clock_in_method: null,
      clock_out_method: null,
      attendance_expected_end_at: row.attendance_expected_end_at,
      earliest_normal_clock_out_at: row.earliest_normal_clock_out_at,
      latest_normal_clock_out_at: row.latest_normal_clock_out_at,
      attendance_policy_source: row.attendance_policy_source,
      attendance_policy_snapshot: row.attendance_policy_snapshot ?? {},
      provisional_auto_closed_at: row.provisional_auto_closed_at,
      clock_out_confirmation_required: row.clock_out_confirmation_required,
      actual_clock_out_reconciled_at: row.actual_clock_out_reconciled_at,
      source_label: null,
    }));
    const { dailyExceptions, issues, priorShiftIssues } = partitionStaffPortalExceptions({
      exceptions: openExceptions,
      staffName: staff.full_name,
      records: attendanceRecords,
      scanEventIds: todayScanEventIds,
      branchId: staff.branch_id,
      businessDate: today,
      businessDayStart: currentBusinessDayStart,
      businessDayEnd: currentBusinessDayEnd,
    });
    const todayState = resolveAttendanceDayStaffStates({
      branchId: staff.branch_id,
      businessDate: today,
      timezone: branchNow.timezone,
      now: new Date(),
      settings,
      staff: [{ id: staff.id, fullName: staff.full_name, staffType: staff.staff_type }],
      schedules,
      records: attendanceRecords,
      exceptions: dailyExceptions,
      sessions: (sessionsResult.data ?? []).map((row) => ({
        id: row.id,
        staff_id: row.staff_id ?? staff.id,
        customer_name: "Customer",
        service_name: "Service",
        staff_name: staff.full_name,
        resource_name: null,
        booking_date: row.booking_date,
        start_time: row.start_time,
        status: row.status,
        booking_progress_status: row.booking_progress_status,
        session_started_at: row.session_started_at,
        session_due_at: row.session_due_at,
        session_completed_at: row.session_completed_at,
        duration_minutes: row.session_duration_minutes_snapshot,
      })),
    })[0]!;
    const scheduleState: StaffAttendanceData["scheduleState"] =
      todayState.scheduleState === "day_off"
        ? "day_off"
        : todayState.shiftWindows.length > 0
          ? "scheduled"
          : "not_scheduled";
    const scheduleLabel =
      todayState.shiftWindows.length > 0
        ? todayState.shiftWindows
            .map((window) => `${formatTime(window.startTime)}–${formatTime(window.endTime)}`)
            .join(" · ")
        : todayState.displayLabel;

    let portalClockOut = portalAvailabilityCopy({
      code: currentClockState === "clocked_out" ? "already_clocked_out" : "no_open_attendance",
      eligible: false,
      expectedClockOutAt: currentOpenRow?.attendance_expected_end_at ?? null,
      nextAssignmentAt: null,
    });
    if (currentOpenRow) {
      try {
        const snapshot = (currentOpenRow.attendance_policy_snapshot ?? {}) as Record<
          string,
          unknown
        >;
        const cookieStore = await cookies();
        const rawCredential =
          cookieStore.get(DEVICE_COOKIE_NAME)?.value ??
          cookieStore.get(LEGACY_DEVICE_COOKIE_NAME)?.value ??
          null;
        let registeredDevice = false;
        if (rawCredential) {
          const admin = createAdminClient();
          const device = await admin
            .from("staff_devices")
            .select("id")
            .eq("staff_id", staff.id)
            .eq("branch_id", currentOpenRow.branch_id)
            .eq("device_fingerprint_hash", hashSecret(rawCredential))
            .eq("status", "active")
            .lte("trusted_after", new Date().toISOString())
            .is("revoked_at", null)
            .maybeSingle();
          registeredDevice = Boolean(device.data && !device.error);
        }
        const rawEligible = Boolean(snapshot.portalClockOutEligible);
        const rawReason =
          typeof snapshot.portalEligibilityReason === "string"
            ? snapshot.portalEligibilityReason
            : "use_branch_qr";
        const code = !registeredDevice ? "unregistered_device" : rawReason;
        const expectedClockOutAt =
          typeof snapshot.expectedEndAt === "string"
            ? snapshot.expectedEndAt
            : currentOpenRow.attendance_expected_end_at;
        const nextAssignmentAt =
          typeof snapshot.nextAssignmentAt === "string" ? snapshot.nextAssignmentAt : null;

        portalClockOut = portalAvailabilityCopy({
          code,
          eligible: registeredDevice && rawEligible,
          expectedClockOutAt,
          nextAssignmentAt,
        });
      } catch {
        // A schema rollout mismatch must leave the safe default (branch QR), not
        // expose or enable a client-decided portal action.
        portalClockOut = portalAvailabilityCopy({
          code: "use_branch_qr",
          eligible: false,
          expectedClockOutAt: currentOpenRow.attendance_expected_end_at,
          nextAssignmentAt: null,
        });
      }
    }

    // Attendance clock state must come from attendance records, never unfinished service sessions.
    const displayedClockState = currentClockState;

    return {
      staffId: staff.id,
      staffName: staff.full_name,
      today,
      scheduleLabel,
      scheduleState,
      currentClockState: displayedClockState,
      currentRecord,
      todayState,
      history,
      issues,
      priorShiftIssues,
      portalClockOut,
    };
  }
);

/**
 * Backward-compatible alias for existing callers.
 * Canonical Staff PWA surfaces should call getPureAttendanceSnapshot directly.
 */
export const getMyAttendanceData = getPureAttendanceSnapshot;
