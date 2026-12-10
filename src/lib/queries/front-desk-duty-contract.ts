import type { ResolvedStaffSchedule } from "@/lib/schedule/resolve-staff-schedule";

function minute(value: string): number {
  const match = /^(\d{1,2}):(\d{2})/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : -1;
}

export function isFreshStationCheckin(checkedInAt: string | null, nowMs: number): boolean {
  const checkedInMs = Date.parse(checkedInAt ?? "");
  return Number.isFinite(checkedInMs) && checkedInMs <= nowMs &&
    checkedInMs >= nowMs - 18 * 60 * 60_000;
}

export function dutyWindowAt(
  schedule: ResolvedStaffSchedule | undefined,
  nowMinute: number,
  preWindowMinutes = 15,
  fromPreviousDay = false
) {
  if (schedule?.status !== "resolved") return null;
  return (
    schedule.windows.find((window) => {
      const start = minute(window.startTime);
      const end = minute(window.endTime);
      if (start < 0 || end < 0) return false;
      const effectiveStart = Math.max(0, start - preWindowMinutes);
      return end <= start
        ? fromPreviousDay ? nowMinute < end : nowMinute >= effectiveStart
        : !fromPreviousDay && nowMinute >= effectiveStart && nowMinute < end;
    }) ?? null
  );
}

export function shouldRemindHandover(input: {
  role: string;
  staffId: string;
  staffBranchId: string;
  viewedBranchId: string;
  scheduledNow: boolean;
  sessionBranchId: string;
  custodianId: string;
}): boolean {
  return (
    input.role === "crm" &&
    input.scheduledNow &&
    input.staffBranchId === input.viewedBranchId &&
    input.sessionBranchId === input.viewedBranchId &&
    Boolean(input.custodianId) &&
    input.custodianId !== input.staffId
  );
}

export type LiveHandoverOperatorInput = {
  staffId: string;
  fullName: string;
  systemRole: string;
  schedule?: ResolvedStaffSchedule;
  previousDaySchedule?: ResolvedStaffSchedule;
  isCheckedIn: boolean;
  checkedInAt?: string | null;
  hasOverride?: boolean;
  hasPreviousDayOverride?: boolean;
};

export type LiveHandoverSignal = {
  incomingClockedInCandidate: {
    staffId: string;
    fullName: string;
    checkedInAt: string | null;
  } | null;
  scheduledIncomingCandidate: {
    staffId: string;
    fullName: string;
    shiftType: string;
    startTime: string;
    isLate: boolean;
    isAbsent: boolean;
    minutesLate: number;
    hasOverride: boolean;
  } | null;
  outgoingShiftEndedWithDrawer: boolean;
  historicalUnresolvedCashSession?: boolean;
  recommendedAlert:
    | {
        kind:
          | "incoming_clocked_in"
          | "incoming_late"
          | "shift_ended_open_drawer";
        staffId?: string;
        fullName?: string;
        checkedInAt?: string | null;
        message: string;
        severity: "info" | "warning";
        requiresManualHandover: true;
      }
    | null;
};

function hasShiftEndedAt(
  schedule: ResolvedStaffSchedule | undefined,
  nowMinute: number,
  previousDaySchedule?: ResolvedStaffSchedule
): boolean {
  if (dutyWindowAt(previousDaySchedule, nowMinute, 0, true)) return false;
  if (nowMinute < 12 * 60 && previousDaySchedule?.status === "resolved" &&
      previousDaySchedule.windows.some((w) => {
        const start = minute(w.startTime);
        const end = minute(w.endTime);
        return start >= 0 && end >= 0 && end <= start && nowMinute >= end;
      })) return true;
  if (schedule?.status !== "resolved" || schedule.windows.length === 0) {
    return false;
  }
  if (dutyWindowAt(schedule, nowMinute, 15)) {
    return false;
  }
  // If every same-day window has already ended before nowMinute, the operator's duty ended.
  let sawClosedSameDay = false;
  for (const w of schedule.windows) {
    const start = minute(w.startTime);
    const end = minute(w.endTime);
    if (start < 0 || end < 0) continue;
    if (end <= start) {
      // Today's overnight duty cannot have ended before tomorrow.
      return false;
    } else if (nowMinute >= end) {
      sawClosedSameDay = true;
    } else {
      return false;
    }
  }
  return sawClosedSameDay;
}

function isOperatorTransitioningOrOffShift(
  op: LiveHandoverOperatorInput | undefined,
  nowMinute: number
): boolean {
  if (!op) return true;
  if (hasShiftEndedAt(op.schedule, nowMinute, op.previousDaySchedule)) return true;
  const activeToday = dutyWindowAt(op.schedule, nowMinute, 15);
  const activePrev = dutyWindowAt(op.previousDaySchedule, nowMinute, 0, true);
  const activeWindow = activeToday ?? activePrev;
  if (!activeWindow) return true;
  const endMin = minute(activeWindow.endTime);
  const startMin = minute(activeWindow.startTime);
  if (endMin < 0 || startMin < 0) return false;
  const effectiveEnd = endMin <= startMin && activeToday ? endMin + 1440 : endMin;
  return effectiveEnd - nowMinute <= 30;
}

/**
 * Pure evaluator for proactive CRM handover detection while CRM stays open without manual refresh.
 * Never transfers cash custody or workstation responsibility automatically.
 */
export function evaluateLiveHandoverSignal(input: {
  nowMinute: number;
  currentStaffId: string | null;
  viewedBranchId: string;
  currentBusinessDate?: string | null;
  historicalOpenSessionsCount?: number;
  activeCashSession: {
    id: string;
    branchId: string;
    businessDate?: string | null;
    custodianId: string | null;
    custodianName: string | null;
  } | null;
  crmOperators: readonly LiveHandoverOperatorInput[];
}): LiveHandoverSignal {
  const { nowMinute, currentStaffId, viewedBranchId, activeCashSession, crmOperators } = input;

  const isHistoricalSession = Boolean(
    activeCashSession?.businessDate &&
      input.currentBusinessDate &&
      activeCashSession.businessDate < input.currentBusinessDate
  );
  const effectiveSession = isHistoricalSession ? null : activeCashSession;
  const historicalUnresolvedCashSession =
    isHistoricalSession || (input.historicalOpenSessionsCount ?? 0) > 0;

  const isSameBranchDrawer =
    Boolean(effectiveSession) && effectiveSession?.branchId === viewedBranchId;
  const custodianId = isSameBranchDrawer ? effectiveSession?.custodianId ?? null : null;

  const otherOperators = crmOperators.filter((op) =>
    currentStaffId ? op.staffId !== currentStaffId : true
  );
  const currentOp = currentStaffId
    ? crmOperators.find((op) => op.staffId === currentStaffId)
    : undefined;
  const outgoingShiftEndedWithDrawer = Boolean(
    isSameBranchDrawer &&
      currentStaffId &&
      custodianId === currentStaffId &&
      hasShiftEndedAt(currentOp?.schedule, nowMinute, currentOp?.previousDaySchedule)
  );
  const custodianOp = custodianId
    ? crmOperators.find((op) => op.staffId === custodianId)
    : undefined;
  const custodianTransitioning =
    isSameBranchDrawer &&
    isOperatorTransitioningOrOffShift(custodianOp, nowMinute);

  // 1. Incoming checked-in CRM operator (only when a current-day drawer exists and custodian is transitioning/off-shift)
  const clockedInIncoming =
    isSameBranchDrawer && custodianTransitioning
      ? otherOperators
          .filter((op) => op.isCheckedIn && op.staffId !== custodianId)
          .sort((a, b) =>
            String(b.checkedInAt ?? "").localeCompare(String(a.checkedInAt ?? ""))
          )[0]
      : undefined;

  const incomingClockedInCandidate = clockedInIncoming
    ? {
        staffId: clockedInIncoming.staffId,
        fullName: clockedInIncoming.fullName,
        checkedInAt: clockedInIncoming.checkedInAt ?? null,
      }
    : null;

  // 2. Scheduled incoming CRM operator whose window is currently active or due (including approved swaps)
  let scheduledIncomingCandidate: LiveHandoverSignal["scheduledIncomingCandidate"] = null;
  for (const op of otherOperators) {
    if (op.staffId === custodianId) continue;
    const todayWindow = dutyWindowAt(op.schedule, nowMinute, 15);
    const win = todayWindow ?? dutyWindowAt(op.previousDaySchedule, nowMinute, 0, true);
    if (!win) continue;
    const startMin = minute(win.startTime);
    const elapsedMinutes = todayWindow ? nowMinute - startMin : nowMinute + 1440 - startMin;
    const minutesAfterStart = Math.floor(elapsedMinutes);
    const isLate = !op.isCheckedIn && minutesAfterStart >= 10;
    const isAbsent = !op.isCheckedIn && minutesAfterStart >= 30;
    scheduledIncomingCandidate = {
      staffId: op.staffId,
      fullName: op.fullName,
      shiftType: win.shiftType,
      startTime: win.startTime,
      isLate,
      isAbsent,
      minutesLate: isLate ? minutesAfterStart : 0,
      hasOverride: Boolean(todayWindow ? op.hasOverride : op.hasPreviousDayOverride),
    };
    break;
  }

  if (incomingClockedInCandidate) {
    return {
      incomingClockedInCandidate,
      scheduledIncomingCandidate,
      outgoingShiftEndedWithDrawer,
      historicalUnresolvedCashSession,
      recommendedAlert: {
        kind: "incoming_clocked_in",
        staffId: incomingClockedInCandidate.staffId,
        fullName: incomingClockedInCandidate.fullName,
        checkedInAt: incomingClockedInCandidate.checkedInAt,
        message: outgoingShiftEndedWithDrawer
          ? `${incomingClockedInCandidate.fullName} is clocked in at Front Desk and your shift has ended with open cash drawer custody. Review and initiate Station Handover now.`
          : `${incomingClockedInCandidate.fullName} is clocked in at Front Desk. Review and initiate Station Handover when ready.`,
        severity: outgoingShiftEndedWithDrawer ? "warning" : "info",
        requiresManualHandover: true,
      },
    };
  }

  if (scheduledIncomingCandidate?.isLate) {
    const absencePrefix = scheduledIncomingCandidate.isAbsent
      ? `Scheduled incoming CRM (${scheduledIncomingCandidate.fullName}, ${scheduledIncomingCandidate.startTime}) appears absent (${scheduledIncomingCandidate.minutesLate}m past shift start with no clock-in).`
      : `Scheduled incoming CRM (${scheduledIncomingCandidate.fullName}, ${scheduledIncomingCandidate.startTime}) is ${scheduledIncomingCandidate.minutesLate}m past shift start and has not clocked in yet.`;
    return {
      incomingClockedInCandidate: null,
      scheduledIncomingCandidate,
      outgoingShiftEndedWithDrawer,
      historicalUnresolvedCashSession,
      recommendedAlert: {
        kind: "incoming_late",
        staffId: scheduledIncomingCandidate.staffId,
        fullName: scheduledIncomingCandidate.fullName,
        message: outgoingShiftEndedWithDrawer
          ? `${absencePrefix} Your scheduled shift has ended while the cash drawer remains open under your custody.`
          : absencePrefix,
        severity: "warning",
        requiresManualHandover: true,
      },
    };
  }

  if (outgoingShiftEndedWithDrawer) {
    return {
      incomingClockedInCandidate: null,
      scheduledIncomingCandidate,
      outgoingShiftEndedWithDrawer: true,
      historicalUnresolvedCashSession,
      recommendedAlert: {
        kind: "shift_ended_open_drawer",
        staffId: scheduledIncomingCandidate?.staffId,
        fullName: scheduledIncomingCandidate?.fullName,
        message: scheduledIncomingCandidate
          ? `Your scheduled shift ended while the cash drawer is open under your custody. Prepare handover for ${scheduledIncomingCandidate.fullName} or complete Day Close.`
          : "Your scheduled shift ended while an open cash drawer remains under your custody. Initiate Handover or complete Day Close.",
        severity: "warning",
        requiresManualHandover: true,
      },
    };
  }

  return {
    incomingClockedInCandidate: null,
    scheduledIncomingCandidate,
    outgoingShiftEndedWithDrawer,
    historicalUnresolvedCashSession,
    recommendedAlert: null,
  };
}
