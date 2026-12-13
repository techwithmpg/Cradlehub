import { resolveAttendanceScanIntent } from "@/lib/attendance/attendance-intent-engine";
import { mayOpenScheduledAttendance } from "@/lib/attendance/clock-in-authority";
import {
  getAttendanceBranchNow,
  buildAttendanceShiftInstance,
} from "@/lib/attendance/shift-instance";
import type { AttendanceSettings } from "@/lib/attendance/types";
import type { ResolvedStaffSchedule } from "@/lib/schedule/resolve-staff-schedule";

export function planScheduleScanRecovery(input: {
  branchId: string;
  staffId: string;
  scanAt: string;
  now: Date;
  settings: AttendanceSettings;
  schedule: ResolvedStaffSchedule;
  attendanceV2: boolean;
  savedScheduleId: string;
  existingSession?: boolean;
  reconciliation?: { businessDate: string; allowHistorical: boolean; existingClosed: boolean };
}) {
  const scanAt = new Date(input.scanAt);

  if (!Number.isFinite(scanAt.getTime()) || scanAt.getTime() > input.now.getTime()) {
    return null;
  }

  const today = getAttendanceBranchNow(input.settings, input.now);

  const original = getAttendanceBranchNow(input.settings, scanAt);

  if (
    !input.reconciliation &&
    (today.businessDate !== original.businessDate ||
      today.localDate !== original.localDate ||
      today.localDate !== today.businessDate)
  ) {
    return null;
  }

  // First recovery scope: one ordinary weekly shift.
  // Overrides and complex split/overnight shifts stay in review.
  if (
    !input.reconciliation &&
    (input.schedule.source !== "individual" || input.schedule.windows.length !== 1)
  ) {
    return null;
  }

  const window = input.reconciliation
    ? input.schedule.windows.find((candidate) => candidate.id === input.savedScheduleId)
    : input.schedule.windows[0];
  if (
    input.reconciliation &&
    (input.schedule.status !== "resolved" ||
      !input.schedule.isWorking ||
      input.schedule.isDayOff ||
      input.schedule.source === "none" ||
      (input.reconciliation.businessDate !== today.businessDate &&
        !input.reconciliation.allowHistorical))
  )
    return null;

  if (
    !window ||
    window.id !== input.savedScheduleId ||
    (!input.reconciliation &&
      (window.shiftType !== "single" || window.endsNextDay || window.endTime <= window.startTime))
  ) {
    return null;
  }

  const intent = resolveAttendanceScanIntent({
    attendanceV2: input.attendanceV2,
    scanIso: input.scanAt,
    scanDate: original.localDate,
    scanTime: original.time,
    timezone: original.timezone,
    settings: input.settings,
    schedule: input.schedule,
  });

  const normalArrival =
    !intent.requiresRecovery &&
    (intent.type === "clock_in" ||
      (input.attendanceV2 && ["early_clock_in", "late_clock_in"].includes(intent.type)));

  const linkedLateArrival =
    input.attendanceV2 &&
    input.existingSession === true &&
    intent.type === "ambiguous_scan" &&
    Boolean(intent.schedule.scheduledStartAt) &&
    scanAt.getTime() >
      Date.parse(intent.schedule.scheduledStartAt!) + input.settings.late_grace_minutes * 60_000;

  if (
    intent.action !== "clock_in" ||
    !intent.shouldWriteAttendance ||
    (!normalArrival && !linkedLateArrival)
  ) {
    return null;
  }

  if (
    !mayOpenScheduledAttendance({
      attendanceV2: input.attendanceV2,
      scanIso: input.scanAt,
      schedule: intent.schedule,
      resolvedSchedule: input.schedule,
    })
  ) {
    return null;
  }

  const start = intent.schedule.scheduledStartAt;
  const end = intent.schedule.scheduledEndAt;

  if (
    !start ||
    !end ||
    intent.schedule.shiftDate !== (input.reconciliation?.businessDate ?? today.businessDate) ||
    intent.schedule.selectedWindow?.id !== input.savedScheduleId ||
    (input.now.getTime() >= Date.parse(end) && !input.reconciliation?.existingClosed)
  ) {
    return null;
  }

  const shift = buildAttendanceShiftInstance({
    staffId: input.staffId,
    branchId: input.branchId,
    schedule: intent.schedule,
    businessDate: input.reconciliation?.businessDate ?? today.businessDate,
    branchTimezone: today.timezone,
  });

  return {
    businessDate: input.reconciliation?.businessDate ?? today.businessDate,
    timezone: today.timezone,
    dayBoundary: today.dayBoundary,
    scheduledStartAt: start,
    scheduledEndAt: end,
    shiftKey: shift.key,
    source: input.schedule.source,
    scheduleId: window.id,
    shiftType: window.shiftType,
    startTime: window.startTime,
    endTime: window.endTime,
    endsNextDay: Boolean(window.endsNextDay || window.endTime <= window.startTime),
  };
}
