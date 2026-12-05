import type { ResolvedStaffSchedule } from "@/lib/schedule/resolve-staff-schedule";

function minute(value: string): number {
  const match = /^(\d{1,2}):(\d{2})/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : -1;
}

export function dutyWindowAt(
  schedule: ResolvedStaffSchedule | undefined,
  nowMinute: number,
  preWindowMinutes = 15
) {
  if (schedule?.status !== "resolved") return null;
  return (
    schedule.windows.find((window) => {
      const start = minute(window.startTime);
      const end = minute(window.endTime);
      if (start < 0 || end < 0) return false;
      const effectiveStart = Math.max(0, start - preWindowMinutes);
      return end <= start
        ? nowMinute >= effectiveStart || nowMinute < end
        : nowMinute >= effectiveStart && nowMinute < end;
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
  isCheckedIn: boolean;
  checkedInAt?: string | null;
  hasOverride?: boolean;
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
  nowMinute: number
): boolean {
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
      // Overnight window only counts ended after end <= nowMinute < start - 15
      if (nowMinute >= end && nowMinute < Math.max(0, start - 15)) {
        sawClosedSameDay = true;
      } else {
        return false;
      }
    } else if (nowMinute >= end) {
      sawClosedSameDay = true;
    } else {
      return false;
    }
  }
  return sawClosedSameDay;
}

/**
 * Pure evaluator for proactive CRM handover detection while CRM stays open without manual refresh.
 * Never transfers cash custody or workstation responsibility automatically.
 */
export function evaluateLiveHandoverSignal(input: {
  nowMinute: number;
  currentStaffId: string | null;
  viewedBranchId: string;
  activeCashSession: {
    id: string;
    branchId: string;
    custodianId: string | null;
    custodianName: string | null;
  } | null;
  crmOperators: readonly LiveHandoverOperatorInput[];
}): LiveHandoverSignal {
  const { nowMinute, currentStaffId, viewedBranchId, activeCashSession, crmOperators } = input;

  const isSameBranchDrawer =
    Boolean(activeCashSession) && activeCashSession?.branchId === viewedBranchId;
  const custodianId = isSameBranchDrawer ? activeCashSession?.custodianId ?? null : null;

  const otherOperators = crmOperators.filter((op) =>
    currentStaffId ? op.staffId !== currentStaffId : true
  );

  // 1. Incoming checked-in CRM operator (not current operator, and not already the drawer custodian)
  const clockedInIncoming = otherOperators
    .filter((op) => op.isCheckedIn && op.staffId !== custodianId)
    .sort((a, b) =>
      String(b.checkedInAt ?? "").localeCompare(String(a.checkedInAt ?? ""))
    )[0];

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
    const win = dutyWindowAt(op.schedule, nowMinute, 15);
    if (!win) continue;
    const startMin = minute(win.startTime);
    const endMin = minute(win.endTime);
    const minutesAfterStart =
      endMin <= startMin && nowMinute < startMin
        ? nowMinute + 1440 - startMin
        : nowMinute - startMin;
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
      hasOverride: Boolean(op.hasOverride),
    };
    break;
  }

  // 3. Outgoing operator shift ended while still holding open cash drawer
  const currentOp = currentStaffId
    ? crmOperators.find((op) => op.staffId === currentStaffId)
    : undefined;
  const outgoingShiftEndedWithDrawer = Boolean(
    isSameBranchDrawer &&
      currentStaffId &&
      custodianId === currentStaffId &&
      hasShiftEndedAt(currentOp?.schedule, nowMinute)
  );

  if (incomingClockedInCandidate) {
    return {
      incomingClockedInCandidate,
      scheduledIncomingCandidate,
      outgoingShiftEndedWithDrawer,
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
    recommendedAlert: null,
  };
}
