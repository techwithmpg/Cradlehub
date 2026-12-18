import type { LiveHandoverOperatorInput } from "@/lib/queries/front-desk-duty-contract";
import { dutyWindowAt } from "@/lib/queries/front-desk-duty-contract";

export type WorkstationRole = "intake" | "cashier";
export type HandoverMode = "opening" | "handover" | "dual_duty" | "unattended_takeover";

export type StationAssignmentState = {
  id: string;
  branchId: string;
  stationRole: WorkstationRole;
  terminalLabel: string;
  activeStaffId: string | null;
  activeStaffName: string | null;
  shiftLabel: string | null;
  businessDate: string | null;
  dutySessionKey: string | null;
  version: number;
  previousStaffId: string | null;
  previousStaffName: string | null;
  cashSessionId: string | null;
  openingReconciledAt: string | null;
  lastHandoverAt: string | null;
  assignedAt: string | null;
  updatedAt: string | null;
};

export type OperationalPriorityItem = {
  id: string;
  priority: "critical" | "high" | "normal";
  category:
    | "cash_discrepancy"
    | "unclosed_drawer"
    | "past_bookings"
    | "in_service"
    | "unpaid"
    | "home_service"
    | "pending_requests"
    | "appointments"
    | "tasks";
  title: string;
  detail: string;
  count?: number;
  href: string;
};

export type FrontDeskOperationalSummary = {
  businessDate: string;
  previousBusinessDate: string;
  previousDayClosingStatus: "closed_clean" | "no_prior_activity" | "unclosed" | "discrepancy";
  previousDayReconciliationStatus: "not_started" | "draft" | "submitted" | "approved";
  previousCashVariance: number;
  previousExpectedCash: number;
  previousActualCash: number;
  historicalOpenCashSessionsCount: number;
  carriedForwardBookingsCount: number;
  todaysAppointmentsCount: number;
  pendingCustomerRequestsCount: number;
  activeServicesCount: number;
  pendingHomeServiceDispatchesCount: number;
  outstandingPaymentsCount: number;
  unresolvedTasksCount: number;
  isConciseOpeningEligible: boolean;
  priorityItems: OperationalPriorityItem[];
};

export type HandoverAdvisoryKind =
  | "incoming_not_clocked_in"
  | "incoming_late"
  | "incoming_absent"
  | "incoming_available"
  | "current_operator_responsible"
  | "workstation_unassigned"
  | "handover_awaiting_acceptance"
  | "financial_reconciliation_incomplete"
  | "handover_completed";

export type HandoverAdvisory = {
  kind: HandoverAdvisoryKind;
  severity: "info" | "warning" | "critical" | "success";
  title: string;
  message: string;
  staffId?: string | null;
  staffName?: string | null;
  blocking: boolean;
};

export type ActiveBranchCashSession = {
  id: string;
  branchId: string;
  businessDate: string | null;
  custodianId: string | null;
  custodianName: string | null;
  openingFloat: number;
  expectedCash: number;
  cashDrawerName: string | null;
};

export type FrontDeskReadinessEvaluation = {
  branchId: string;
  businessDate: string;
  dutySessionKey: string | null;
  currentStaffId: string | null;
  currentStaffName: string | null;
  currentRole: string;
  isCheckedIn: boolean;
  checkinId: string | null;
  checkinShiftDate: string | null;
  shiftLabel: string | null;
  stations: {
    intake: StationAssignmentState;
    cashier: StationAssignmentState;
  };
  activeCashSession: ActiveBranchCashSession | null;
  requiredAction: "none" | "opening_reconciliation" | "shift_handover";
  autoPrompt: boolean;
  recommendedMode: HandoverMode;
  defaultTargetRoles: WorkstationRole[];
  outgoingOperator: {
    staffId: string | null;
    staffName: string | null;
    hasEndedShiftOrLeft: boolean;
    unattendedTakeover: boolean;
  } | null;
  requiresCashCount: boolean;
  canOperateSoleDualDuty: boolean;
  readOnlyRestricted: boolean;
  eligibilityBlockedReason: string | null;
  operationalSummary: FrontDeskOperationalSummary;
  advisories: HandoverAdvisory[];
  primaryAdvisory: HandoverAdvisory | null;
};

export function createEmptyStationAssignment(
  branchId: string,
  stationRole: WorkstationRole
): StationAssignmentState {
  return {
    id: `virtual-${branchId}-${stationRole}`,
    branchId,
    stationRole,
    terminalLabel: stationRole === "intake" ? "PC-1 (Cradle Intake)" : "PC-2 (Cashier POS)",
    activeStaffId: null,
    activeStaffName: null,
    shiftLabel: null,
    businessDate: null,
    dutySessionKey: null,
    version: 1,
    previousStaffId: null,
    previousStaffName: null,
    cashSessionId: null,
    openingReconciledAt: null,
    lastHandoverAt: null,
    assignedAt: null,
    updatedAt: null,
  };
}

export function computeDutySessionKey(input: {
  staffId: string | null;
  branchId: string;
  checkinId?: string | null;
  checkinShiftDate?: string | null;
  businessDate: string;
  shiftLabel?: string | null;
}): string | null {
  if (!input.staffId) return null;
  const effectiveDate = input.checkinShiftDate || input.businessDate;
  if (input.checkinId) {
    return `checkin:${input.checkinId}:${input.staffId}:${effectiveDate}`;
  }
  const normalizedShift = (input.shiftLabel ?? "duty").toLowerCase().replace(/[^a-z0-9]+/g, "_");
  return `staff:${input.staffId}:${input.branchId}:${effectiveDate}:${normalizedShift}`;
}

export function isStationOwnedBySession(
  station: StationAssignmentState,
  input: {
    staffId: string | null;
    businessDate: string;
    dutySessionKey: string | null;
    checkinShiftDate?: string | null;
  }
): boolean {
  if (!input.staffId || !station.activeStaffId) return false;
  if (station.activeStaffId !== input.staffId) return false;
  const stationDate = station.businessDate;
  const matchesBusinessDate =
    stationDate === input.businessDate ||
    Boolean(input.checkinShiftDate && stationDate === input.checkinShiftDate);
  if (!matchesBusinessDate) return false;
  if (input.dutySessionKey && station.dutySessionKey) {
    return station.dutySessionKey === input.dutySessionKey;
  }
  return true;
}

export function isStationActiveToday(
  station: StationAssignmentState,
  input: {
    businessDate: string;
    crmOperators: readonly LiveHandoverOperatorInput[];
    nowMinute: number;
  }
): boolean {
  if (!station.activeStaffId) return false;
  if (station.businessDate === input.businessDate) return true;
  // Overnight shift policy: a previous-day station remains valid while the overnight window is still active and checked in
  if (station.businessDate) {
    const operator = input.crmOperators.find((op) => op.staffId === station.activeStaffId);
    if (
      operator &&
      operator.isCheckedIn &&
      dutyWindowAt(operator.previousDaySchedule, input.nowMinute, 0, true)
    ) {
      return true;
    }
  }
  return false;
}

function resolveIncomingOperatorSignal(input: {
  nowMinute: number;
  crmOperators: readonly LiveHandoverOperatorInput[];
  activeStaffIds: Set<string>;
  custodianId: string | null;
  stationsOccupiedToday: boolean;
}): {
  clockedInCandidate: { staffId: string; fullName: string } | null;
  notYetClockedIn: { staffId: string; fullName: string; startTime: string } | null;
  lateCandidate: { staffId: string; fullName: string; startTime: string; minutesLate: number; isAbsent: boolean } | null;
} {
  if (!input.stationsOccupiedToday && !input.custodianId) {
    return { clockedInCandidate: null, notYetClockedIn: null, lateCandidate: null };
  }

  let clockedInCandidate: { staffId: string; fullName: string } | null = null;
  let notYetClockedIn: { staffId: string; fullName: string; startTime: string } | null = null;
  let lateCandidate: {
    staffId: string;
    fullName: string;
    startTime: string;
    minutesLate: number;
    isAbsent: boolean;
  } | null = null;

  for (const op of input.crmOperators) {
    if (op.systemRole !== "crm") continue;
    if (input.activeStaffIds.has(op.staffId) || op.staffId === input.custodianId) continue;

    const todayWin = dutyWindowAt(op.schedule, input.nowMinute, 20);
    const prevWin = dutyWindowAt(op.previousDaySchedule, input.nowMinute, 0, true);
    const activeWin = todayWin ?? prevWin;
    if (!activeWin) continue;

    if (op.isCheckedIn) {
      if (!clockedInCandidate) {
        clockedInCandidate = { staffId: op.staffId, fullName: op.fullName };
      }
      continue;
    }

    const startMin = Number(activeWin.startTime.slice(0, 2)) * 60 + Number(activeWin.startTime.slice(3, 5));
    const elapsed = Math.floor(todayWin ? input.nowMinute - startMin : input.nowMinute + 1440 - startMin);

    if (elapsed < 10) {
      if (!notYetClockedIn) {
        notYetClockedIn = { staffId: op.staffId, fullName: op.fullName, startTime: activeWin.startTime };
      }
    } else if (!clockedInCandidate && !lateCandidate) {
      // Only report late/absent if no alternative checked-in incoming CSR is already available
      lateCandidate = {
        staffId: op.staffId,
        fullName: op.fullName,
        startTime: activeWin.startTime,
        minutesLate: elapsed,
        isAbsent: elapsed >= 30,
      };
    }
  }

  return { clockedInCandidate, notYetClockedIn, lateCandidate };
}

export function evaluateFrontDeskReadiness(input: {
  branchId: string;
  businessDate: string;
  nowMinute: number;
  currentStaffId: string | null;
  currentStaffName: string | null;
  currentRole: string;
  isCheckedIn: boolean;
  checkinId: string | null;
  checkinShiftDate: string | null;
  shiftLabel: string | null;
  preferredStationRole: WorkstationRole;
  stations: {
    intake: StationAssignmentState;
    cashier: StationAssignmentState;
  };
  activeCashSession: ActiveBranchCashSession | null;
  operationalSummary: FrontDeskOperationalSummary;
  crmOperators: readonly LiveHandoverOperatorInput[];
  recentHandoverCompletedForStaff?: boolean;
}): FrontDeskReadinessEvaluation {
  const dutySessionKey = computeDutySessionKey({
    staffId: input.currentStaffId,
    branchId: input.branchId,
    checkinId: input.checkinId,
    checkinShiftDate: input.checkinShiftDate,
    businessDate: input.businessDate,
    shiftLabel: input.shiftLabel,
  });

  const intakeActive = isStationActiveToday(input.stations.intake, {
    businessDate: input.businessDate,
    crmOperators: input.crmOperators,
    nowMinute: input.nowMinute,
  });
  const cashierActive = isStationActiveToday(input.stations.cashier, {
    businessDate: input.businessDate,
    crmOperators: input.crmOperators,
    nowMinute: input.nowMinute,
  });

  const normalizedIntake: StationAssignmentState = intakeActive
    ? input.stations.intake
    : { ...input.stations.intake, activeStaffId: null, activeStaffName: null, shiftLabel: null };
  const normalizedCashier: StationAssignmentState = cashierActive
    ? input.stations.cashier
    : { ...input.stations.cashier, activeStaffId: null, activeStaffName: null, shiftLabel: null };

  const currentOwnsIntake = isStationOwnedBySession(normalizedIntake, {
    staffId: input.currentStaffId,
    businessDate: input.businessDate,
    dutySessionKey,
    checkinShiftDate: input.checkinShiftDate,
  });
  const currentOwnsCashier = isStationOwnedBySession(normalizedCashier, {
    staffId: input.currentStaffId,
    businessDate: input.businessDate,
    dutySessionKey,
    checkinShiftDate: input.checkinShiftDate,
  });

  const activeCheckedInCsrs = input.crmOperators.filter(
    (op) => op.systemRole === "crm" && op.isCheckedIn
  );
  const canOperateSoleDualDuty =
    activeCheckedInCsrs.length <= 1 ||
    (input.currentRole !== "crm" && activeCheckedInCsrs.length === 0);

  const isRoutineCsr = input.currentRole === "crm";
  const hasAnyActiveStationToday = Boolean(normalizedIntake.activeStaffId || normalizedCashier.activeStaffId);
  const activeStaffIds = new Set<string>(
    [normalizedIntake.activeStaffId, normalizedCashier.activeStaffId].filter(
      (id): id is string => Boolean(id)
    )
  );

  // Determine if cashier drawer custody belongs to someone else
  const cashCustodianId = input.activeCashSession?.custodianId ?? null;
  const cashCustodyDiffersFromCurrent = Boolean(
    input.activeCashSession &&
      input.currentStaffId &&
      cashCustodianId &&
      cashCustodianId !== input.currentStaffId
  );

  // Check if preferred station or peer station requires opening or handover
  const preferredStation =
    input.preferredStationRole === "cashier" ? normalizedCashier : normalizedIntake;
  const preferredOwnedByMe =
    input.preferredStationRole === "cashier" ? currentOwnsCashier : currentOwnsIntake;
  const ownAnyStation = currentOwnsIntake || currentOwnsCashier;

  let requiredAction: FrontDeskReadinessEvaluation["requiredAction"] = "none";
  let recommendedMode: HandoverMode = "handover";
  let defaultTargetRoles: WorkstationRole[] = [input.preferredStationRole];
  let outgoingOperator: FrontDeskReadinessEvaluation["outgoingOperator"] = null;
  let readOnlyRestricted = false;
  let eligibilityBlockedReason: string | null = null;

  if (isRoutineCsr && !input.isCheckedIn) {
    readOnlyRestricted = true;
    eligibilityBlockedReason =
      "You are not clocked in at this branch yet. Scan your branch Attendance QR code before assuming workstation duty or cash drawer custody.";
  }

  if (isRoutineCsr && input.currentStaffId) {
    if (!hasAnyActiveStationToday) {
      // Beginning of business day: first CSR entering opens reconciliation
      requiredAction = "opening_reconciliation";
      recommendedMode = "opening";
      defaultTargetRoles = canOperateSoleDualDuty ? ["intake", "cashier"] : [input.preferredStationRole];
    } else if (preferredOwnedByMe) {
      // Already accepted this workstation for this exact business date and duty session
      if (
        input.preferredStationRole === "cashier" &&
        cashCustodyDiffersFromCurrent &&
        input.activeCashSession
      ) {
        requiredAction = "shift_handover";
        recommendedMode = "handover";
        defaultTargetRoles = ["cashier"];
        outgoingOperator = {
          staffId: cashCustodianId,
          staffName: input.activeCashSession.custodianName ?? "Previous Cashier",
          hasEndedShiftOrLeft: !activeCheckedInCsrs.some((c) => c.staffId === cashCustodianId),
          unattendedTakeover: !activeCheckedInCsrs.some((c) => c.staffId === cashCustodianId),
        };
      } else {
        requiredAction = "none";
      }
    } else if (preferredStation.activeStaffId && preferredStation.activeStaffId !== input.currentStaffId) {
      // Preferred workstation is occupied by another CSR -> Shift Handover Wizard
      const prevOp = input.crmOperators.find((op) => op.staffId === preferredStation.activeStaffId);
      const prevStillCheckedIn = Boolean(prevOp?.isCheckedIn);
      requiredAction = "shift_handover";
      recommendedMode = prevStillCheckedIn ? "handover" : "unattended_takeover";
      defaultTargetRoles = [input.preferredStationRole];
      outgoingOperator = {
        staffId: preferredStation.activeStaffId,
        staffName: preferredStation.activeStaffName ?? "Previous CSR",
        hasEndedShiftOrLeft: !prevStillCheckedIn,
        unattendedTakeover: !prevStillCheckedIn,
      };
    } else if (!ownAnyStation) {
      // Current CSR does not own any station yet and preferred station is free (e.g., PC-1 occupied by CSR 1 while PC-2 Cashier is Unassigned)
      requiredAction = "shift_handover";
      recommendedMode = "handover";
      defaultTargetRoles = [input.preferredStationRole];
      if (input.preferredStationRole === "cashier" && cashCustodyDiffersFromCurrent && input.activeCashSession) {
        outgoingOperator = {
          staffId: cashCustodianId,
          staffName: input.activeCashSession.custodianName ?? "Previous Cashier",
          hasEndedShiftOrLeft: !activeCheckedInCsrs.some((c) => c.staffId === cashCustodianId),
          unattendedTakeover: !activeCheckedInCsrs.some((c) => c.staffId === cashCustodianId),
        };
      }
    }
  }

  const requiresCashCount = Boolean(
    input.activeCashSession &&
      defaultTargetRoles.includes("cashier") &&
      cashCustodianId &&
      cashCustodianId !== input.currentStaffId
  );

  // If unclocked CSR arrives on login and needs handover/opening, keep prompt visible cleanly but blocked on accept
  const autoPrompt = isRoutineCsr && requiredAction !== "none";

  // Build accurate, non-stale advisories covering Section 12
  const advisories: HandoverAdvisory[] = [];

  if (
    input.operationalSummary.previousDayClosingStatus === "unclosed" ||
    input.operationalSummary.previousDayClosingStatus === "discrepancy" ||
    input.operationalSummary.historicalOpenCashSessionsCount > 0
  ) {
    advisories.push({
      kind: "financial_reconciliation_incomplete",
      severity: input.operationalSummary.previousDayClosingStatus === "discrepancy" ? "critical" : "warning",
      title: "Financial reconciliation incomplete",
      message:
        input.operationalSummary.historicalOpenCashSessionsCount > 0
          ? `${input.operationalSummary.historicalOpenCashSessionsCount} prior-day cash drawer session(s) remain unclosed.`
          : input.operationalSummary.previousDayClosingStatus === "discrepancy"
            ? `Previous business day (${input.operationalSummary.previousBusinessDate}) closed with a ₱${Math.abs(input.operationalSummary.previousCashVariance).toFixed(2)} variance.`
            : `Previous business day (${input.operationalSummary.previousBusinessDate}) reconciliation is ${input.operationalSummary.previousDayReconciliationStatus.replace(/_/g, " ")}.`,
      blocking: requiredAction === "opening_reconciliation",
    });
  }

  if (readOnlyRestricted && eligibilityBlockedReason) {
    advisories.push({
      kind: "incoming_not_clocked_in",
      severity: "warning",
      title: "Clock-in required to accept workstation",
      message: eligibilityBlockedReason,
      staffId: input.currentStaffId,
      staffName: input.currentStaffName,
      blocking: true,
    });
  } else if (requiredAction === "shift_handover") {
    advisories.push({
      kind: "handover_awaiting_acceptance",
      severity: outgoingOperator?.unattendedTakeover ? "warning" : "info",
      title: outgoingOperator
        ? `Handover awaiting acceptance from ${outgoingOperator.staffName}`
        : "Workstation handover awaiting acceptance",
      message: outgoingOperator?.unattendedTakeover
        ? `${outgoingOperator.staffName} is no longer clocked in on ${input.preferredStationRole === "cashier" ? "Cashier" : "Intake"}. Complete unattended handover review to take ownership.`
        : `Review open responsibilities and accept ${input.preferredStationRole === "cashier" ? "Cashier" : "Intake"} duty to synchronize CRM ownership.`,
      staffId: outgoingOperator?.staffId ?? null,
      staffName: outgoingOperator?.staffName ?? null,
      blocking: true,
    });
  }

  if (!normalizedIntake.activeStaffId || !normalizedCashier.activeStaffId) {
    const missingLabel =
      !normalizedIntake.activeStaffId && !normalizedCashier.activeStaffId
        ? "Intake & Cashier workstations are unassigned"
        : !normalizedIntake.activeStaffId
          ? "Intake workstation is unassigned"
          : "Cashier workstation is unassigned";
    advisories.push({
      kind: "workstation_unassigned",
      severity: hasAnyActiveStationToday ? "info" : "warning",
      title: missingLabel,
      message: hasAnyActiveStationToday
        ? "One workstation still awaits an assigned operator."
        : `No operator has accepted Front Desk stations for ${input.businessDate}.`,
      blocking: requiredAction === "opening_reconciliation",
    });
  }

  const incomingSignals = resolveIncomingOperatorSignal({
    nowMinute: input.nowMinute,
    crmOperators: input.crmOperators,
    activeStaffIds,
    custodianId: cashCustodianId,
    stationsOccupiedToday: hasAnyActiveStationToday,
  });

  if (incomingSignals.clockedInCandidate) {
    advisories.push({
      kind: "incoming_available",
      severity: "info",
      title: "Incoming CSR available for handover",
      message: `${incomingSignals.clockedInCandidate.fullName} is clocked in and ready to accept station handover.`,
      staffId: incomingSignals.clockedInCandidate.staffId,
      staffName: incomingSignals.clockedInCandidate.fullName,
      blocking: false,
    });
  } else if (incomingSignals.lateCandidate) {
    advisories.push({
      kind: incomingSignals.lateCandidate.isAbsent ? "incoming_absent" : "incoming_late",
      severity: "warning",
      title: incomingSignals.lateCandidate.isAbsent
        ? `Scheduled incoming CSR absent (${incomingSignals.lateCandidate.fullName})`
        : `Scheduled incoming CSR late (${incomingSignals.lateCandidate.fullName})`,
      message: `${incomingSignals.lateCandidate.fullName} (${incomingSignals.lateCandidate.startTime}) is ${incomingSignals.lateCandidate.minutesLate}m past shift start with no clock-in. Current operator remains responsible or an alternative eligible CSR may accept duty.`,
      staffId: incomingSignals.lateCandidate.staffId,
      staffName: incomingSignals.lateCandidate.fullName,
      blocking: false,
    });
  } else if (incomingSignals.notYetClockedIn && cashCustodianId) {
    advisories.push({
      kind: "incoming_not_clocked_in",
      severity: "info",
      title: "Incoming CSR not yet clocked in",
      message: `${incomingSignals.notYetClockedIn.fullName} is scheduled at ${incomingSignals.notYetClockedIn.startTime} and has not clocked in yet.`,
      staffId: incomingSignals.notYetClockedIn.staffId,
      staffName: incomingSignals.notYetClockedIn.fullName,
      blocking: false,
    });
  }

  // If current operator's shift ended while still holding active station/cash custody
  if (input.currentStaffId && (currentOwnsIntake || currentOwnsCashier || cashCustodianId === input.currentStaffId)) {
    const meOp = input.crmOperators.find((op) => op.staffId === input.currentStaffId);
    const activeWin =
      dutyWindowAt(meOp?.schedule, input.nowMinute, 15) ??
      dutyWindowAt(meOp?.previousDaySchedule, input.nowMinute, 0, true);
    if (!activeWin && meOp?.schedule?.status === "resolved") {
      advisories.push({
        kind: "current_operator_responsible",
        severity: "warning",
        title: "Current operator still responsible",
        message: "Your scheduled shift has ended while station/drawer responsibility remains assigned to you until handed over or Day Closed.",
        staffId: input.currentStaffId,
        staffName: input.currentStaffName,
        blocking: false,
      });
    }
  }

  if (
    input.recentHandoverCompletedForStaff &&
    requiredAction === "none" &&
    !advisories.some((a) => a.blocking)
  ) {
    advisories.push({
      kind: "handover_completed",
      severity: "success",
      title: "Workstation handover completed",
      message: `${input.currentStaffName ?? "Operator"} is confirmed on duty for ${input.businessDate}.`,
      staffId: input.currentStaffId,
      staffName: input.currentStaffName,
      blocking: false,
    });
  }

  return {
    branchId: input.branchId,
    businessDate: input.businessDate,
    dutySessionKey,
    currentStaffId: input.currentStaffId,
    currentStaffName: input.currentStaffName,
    currentRole: input.currentRole,
    isCheckedIn: input.isCheckedIn,
    checkinId: input.checkinId,
    checkinShiftDate: input.checkinShiftDate,
    shiftLabel: input.shiftLabel,
    stations: {
      intake: normalizedIntake,
      cashier: normalizedCashier,
    },
    activeCashSession: input.activeCashSession,
    requiredAction,
    autoPrompt,
    recommendedMode,
    defaultTargetRoles,
    outgoingOperator,
    requiresCashCount,
    canOperateSoleDualDuty,
    readOnlyRestricted,
    eligibilityBlockedReason,
    operationalSummary: input.operationalSummary,
    advisories,
    primaryAdvisory: advisories[0] ?? null,
  };
}
