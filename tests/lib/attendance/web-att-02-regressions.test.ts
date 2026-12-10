import { describe, expect, it } from "vitest";
import { resolveAttendanceScanIntent } from "@/lib/attendance/attendance-intent-engine";
import { mayOpenScheduledAttendance } from "@/lib/attendance/clock-in-authority";
import { resolveStaleAttendanceRecoveryClockOutAt } from "@/lib/attendance/stale-recovery";
import { evaluateLiveHandoverSignal } from "@/lib/queries/front-desk-duty-contract";
import type { AttendanceSettings } from "@/lib/attendance/types";
import type { ResolvedStaffSchedule } from "@/lib/schedule/resolve-staff-schedule";

const baseSettings: AttendanceSettings = {
  branch_id: "branch-1",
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
  early_clock_in_allowed_minutes: 240,
  late_grace_minutes: 10,
  clock_in_window_before_shift_minutes: 240,
  clock_in_window_after_shift_start_minutes: 60,
  clock_out_window_before_shift_end_minutes: 360,
  clock_out_window_after_shift_end_minutes: 60,
  early_leave_threshold_minutes: 5,
  overtime_threshold_minutes: 15,
  branch_operating_close_time: "22:30:00",
  crm_closing_policy_enabled: true,
  crm_closing_buffer_minutes: 30,
  crm_manager_escalation_delay_minutes: 30,
  crm_hard_cutoff_delay_minutes: 60,
  closing_intervention_last_run_at: null,
  closing_intervention_last_error: null,
  duplicate_scan_debounce_minutes: 2,
  first_scan_closing_behavior: "flag_for_recovery",
  missing_schedule_behavior: "allow_clock_in_with_exception",
  off_day_scan_behavior: "allow_clock_in_with_exception",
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

const afternoonSchedule: ResolvedStaffSchedule = {
  source: "individual",
  status: "resolved",
  state: "VALID_SCHEDULE",
  isWorking: true,
  isDayOff: false,
  windows: [{ id: "win-1", shiftType: "closing", startTime: "14:00:00", endTime: "22:00:00" }],
};

describe("WEB-ATT-02 baseline regression probes", () => {
  it("supports an 8-hour early-arrival window (9:00 AM for 2:00 PM shift) with early_clock_in intent", () => {
    const intent = resolveAttendanceScanIntent({
      attendanceV2: true,
      scanIso: "2026-12-10T01:00:00.000Z", // 09:00 Manila
      scanDate: "2026-12-10",
      scanTime: "09:00:00",
      settings: baseSettings,
      schedule: afternoonSchedule,
    });

    expect(intent.type).toBe("early_clock_in");
    expect(intent.action).toBe("clock_in");
    expect(intent.requiresRecovery).toBe(false);
    expect(
      mayOpenScheduledAttendance({
        attendanceV2: true,
        scanIso: "2026-12-10T01:00:00.000Z",
        schedule: intent.schedule,
        resolvedSchedule: afternoonSchedule,
      })
    ).toBe(true);
  });

  it("does NOT accidentally clock out an employee who re-scans mid-shift 5 minutes after clock-in", () => {
    const intent = resolveAttendanceScanIntent({
      attendanceV2: true,
      scanIso: "2026-12-10T06:05:00.000Z", // 14:05 Manila (5m after 14:00 clock-in)
      scanDate: "2026-12-10",
      scanTime: "14:05:00",
      settings: baseSettings,
      schedule: afternoonSchedule,
      activeCheckin: {
        checkedInAt: "2026-12-10T06:00:00.000Z", // 14:00 Manila
        scheduledStartAt: "2026-12-10T06:00:00.000Z",
        scheduledEndAt: "2026-12-10T14:00:00.000Z", // 22:00 Manila
        shiftDate: "2026-12-10",
        shiftType: "closing",
      },
    });

    expect(intent.action).not.toBe("clock_out");
    expect(intent.shouldWriteAttendance).toBe(false);
  });

  it("does NOT invent 16h fallback hours during stale recovery when no schedule or policy bound exists", () => {
    const recovered = resolveStaleAttendanceRecoveryClockOutAt({
      checkedInAt: "2026-12-09T02:00:00.000Z",
      nowIso: "2026-12-10T02:00:00.000Z",
    });

    expect(recovered).toBeNull();
  });

  it("does NOT fire false handover alerts when two CRM operators work overlapping shifts simultaneously", () => {
    const signal = evaluateLiveHandoverSignal({
      nowMinute: 14 * 60, // 2:00 PM
      currentStaffId: "csr-1",
      viewedBranchId: "branch-1",
      activeCashSession: {
        id: "cash-today",
        branchId: "branch-1",
        custodianId: "csr-1",
        custodianName: "CSR One",
      },
      crmOperators: [
        {
          staffId: "csr-1",
          fullName: "CSR One",
          systemRole: "crm",
          isCheckedIn: true,
          checkedInAt: "2026-12-10T01:00:00.000Z",
          schedule: {
            source: "individual",
            status: "resolved",
            state: "VALID_SCHEDULE",
            isWorking: true,
            isDayOff: false,
            windows: [{ shiftType: "opening", startTime: "09:00:00", endTime: "18:00:00" }],
          },
        },
        {
          staffId: "csr-2",
          fullName: "CSR Two",
          systemRole: "crm",
          isCheckedIn: true,
          checkedInAt: "2026-12-10T04:00:00.000Z",
          schedule: {
            source: "individual",
            status: "resolved",
            state: "VALID_SCHEDULE",
            isWorking: true,
            isDayOff: false,
            windows: [{ shiftType: "closing", startTime: "12:00:00", endTime: "21:00:00" }],
          },
        },
      ],
    });

    expect(signal.recommendedAlert).toBeNull();
  });
});
