import { describe, expect, it } from "vitest";
import { planScheduleScanRecovery } from "@/lib/attendance/schedule-recovery-policy";
import type { AttendanceSettings } from "@/lib/attendance/types";
import type { ResolvedStaffSchedule } from "@/lib/schedule/resolve-staff-schedule";

const settings = {
  timezone: "Asia/Manila",
  attendance_day_boundary: "06:00:00",
  late_grace_minutes: 20,
  clock_in_window_after_shift_start_minutes: 120,
  clock_out_window_before_shift_end_minutes: 120,
  clock_out_window_after_shift_end_minutes: 120,
  clock_in_window_before_shift_minutes: 60,
  early_clock_in_allowed_minutes: 60,
  early_leave_threshold_minutes: 5,
  overtime_threshold_minutes: 15,
} as AttendanceSettings;

const schedule: ResolvedStaffSchedule = {
  source: "individual",
  status: "resolved",
  state: "VALID_SCHEDULE",
  isWorking: true,
  isDayOff: false,
  windows: [
    {
      id: "weekly-window",
      shiftType: "single",
      startTime: "10:00:00",
      endTime: "19:00:00",
      endsNextDay: false,
    },
  ],
};

const base = {
  branchId: "branch",
  staffId: "staff",
  scanAt: "2026-12-11T02:05:00.000Z",
  now: new Date("2026-12-11T03:00:00.000Z"),
  settings,
  schedule,
  attendanceV2: false,
  savedScheduleId: "weekly-window",
};

describe("Schedule Setup attendance recovery policy", () => {
  it("selects an unambiguous split-shift window without relaxing conflict checks", () => {
    const split = {
      ...schedule,
      state: "VALID_SPLIT_SHIFT" as const,
      windows: [
        { ...schedule.windows[0]!, endTime: "12:00:00" },
        {
          id: "second-window",
          shiftType: "single" as const,
          startTime: "14:00:00",
          endTime: "19:00:00",
        },
      ],
    };
    const input = {
      ...base,
      schedule: split,
      reconciliation: { businessDate: "2026-12-11", allowHistorical: false, existingClosed: false },
    };
    expect(planScheduleScanRecovery(input)?.scheduledEndAt).toBe("2026-12-11T04:00:00.000Z");
    expect(
      planScheduleScanRecovery({
        ...input,
        schedule: { ...split, status: "conflict", state: "OVERLAPPING_WINDOWS" },
      })
    ).toBeNull();
  });

  it("attributes an explicitly authorized closed overnight shift to its original date", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        scanAt: "2026-12-11T14:05:00Z",
        now: new Date("2026-12-12T02:00:00Z"),
        attendanceV2: true,
        existingSession: true,
        schedule: {
          ...schedule,
          state: "VALID_OVERNIGHT_SHIFT",
          windows: [
            {
              ...schedule.windows[0]!,
              startTime: "22:00:00",
              endTime: "06:00:00",
              endsNextDay: true,
            },
          ],
        },
        reconciliation: { businessDate: "2026-12-11", allowHistorical: true, existingClosed: true },
      })
    ).toMatchObject({ businessDate: "2026-12-11", scheduledEndAt: "2026-12-11T22:00:00.000Z" });
  });
  it("supports a verified one-day override through the shared reconciliation plan", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        schedule: { ...schedule, source: "override" },
        reconciliation: {
          businessDate: "2026-12-11",
          allowHistorical: false,
          existingClosed: false,
        },
      })
    ).not.toBeNull();
  });

  it("permits explicit historical reconciliation only for an already-closed verified session", () => {
    const input = {
      ...base,
      now: new Date("2026-12-13T03:00:00Z"),
      existingSession: true,
      reconciliation: { businessDate: "2026-12-11", allowHistorical: true, existingClosed: true },
    };
    expect(planScheduleScanRecovery(input)).not.toBeNull();
    expect(
      planScheduleScanRecovery({
        ...input,
        reconciliation: { ...input.reconciliation, existingClosed: false },
      })
    ).toBeNull();
  });
  it("accepts a valid original clock-in", () => {
    expect(planScheduleScanRecovery(base)).toMatchObject({
      businessDate: "2026-12-11",
      scheduledStartAt: "2026-12-11T02:00:00.000Z",
      scheduledEndAt: "2026-12-11T11:00:00.000Z",
    });
  });

  it("does not recover yesterday's scan", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        scanAt: "2026-12-10T02:05:00.000Z",
      })
    ).toBeNull();
  });

  it("rejects an unsaved or replaced schedule identity", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        savedScheduleId: "different-window",
      })
    ).toBeNull();
  });

  it("retains genuine late arrival for review", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        scanAt: "2026-12-11T02:45:00.000Z",
      })
    ).toBeNull();
  });

  it("does not reopen an ended shift", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        now: new Date("2026-12-11T12:00:00.000Z"),
      })
    ).toBeNull();
  });

  it("preserves the V1 early arrival review policy", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        scanAt: "2026-12-11T01:03:00.000Z",
      })
    ).toBeNull();
  });

  it("accepts a valid early arrival when V2 is enabled", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        attendanceV2: true,
        scanAt: "2026-12-11T01:03:00.000Z",
      })
    ).not.toBeNull();
  });

  it("rejects a future scan timestamp", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        scanAt: "2026-12-11T04:00:00.000Z",
      })
    ).toBeNull();
  });

  it("does not override a one-day schedule", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        schedule: { ...schedule, source: "override" },
      })
    ).toBeNull();
  });

  it("rejects split or multiple windows in this recovery scope", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        schedule: {
          ...schedule,
          windows: [
            ...schedule.windows,
            {
              id: "second-window",
              shiftType: "single",
              startTime: "20:00:00",
              endTime: "22:00:00",
              endsNextDay: false,
            },
          ],
        },
      })
    ).toBeNull();
  });
});

describe("Corrected active weekly shifts", () => {
  const livePolicySettings = {
    ...settings,
    late_grace_minutes: 30,
    clock_in_window_after_shift_start_minutes: 60,
  };

  it("recovers the original early QR arrival", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        settings: livePolicySettings,
        attendanceV2: true,
        scanAt: "2026-12-11T01:03:38.907Z",
        now: new Date("2026-12-11T04:22:00Z"),
      })
    ).not.toBeNull();
  });

  it("reconciles an existing late session without treating it as a schedule conflict", () => {
    expect(
      planScheduleScanRecovery({
        ...base,
        settings: livePolicySettings,
        attendanceV2: true,
        existingSession: true,
        scanAt: "2026-12-11T03:45:00.116Z",
        now: new Date("2026-12-11T04:22:00Z"),
      })
    ).not.toBeNull();
  });
});
