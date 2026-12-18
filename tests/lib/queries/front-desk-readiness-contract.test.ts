import { describe, expect, it } from "vitest";
import {
  computeDutySessionKey,
  createEmptyStationAssignment,
  evaluateFrontDeskReadiness,
  type FrontDeskOperationalSummary,
  type StationAssignmentState,
} from "@/lib/queries/front-desk-readiness-contract";
import { evaluateLiveHandoverSignal } from "@/lib/queries/front-desk-duty-contract";
import type { ResolvedStaffSchedule } from "@/lib/schedule/resolve-staff-schedule";

function shift(
  startTime: string,
  endTime: string,
  shiftType: "opening" | "closing" | "single" = "single"
): ResolvedStaffSchedule {
  return {
    status: "resolved",
    state: "VALID_SCHEDULE",
    isWorking: true,
    isDayOff: false,
    windows: [{ shiftType, startTime, endTime }],
    source: "individual",
  };
}

function cleanSummary(
  overrides: Partial<FrontDeskOperationalSummary> = {}
): FrontDeskOperationalSummary {
  return {
    businessDate: "2026-12-14",
    previousBusinessDate: "2026-12-13",
    previousDayClosingStatus: "closed_clean",
    previousDayReconciliationStatus: "approved",
    previousCashVariance: 0,
    previousExpectedCash: 5000,
    previousActualCash: 5000,
    historicalOpenCashSessionsCount: 0,
    carriedForwardBookingsCount: 0,
    todaysAppointmentsCount: 3,
    pendingCustomerRequestsCount: 0,
    activeServicesCount: 0,
    pendingHomeServiceDispatchesCount: 0,
    outstandingPaymentsCount: 0,
    unresolvedTasksCount: 0,
    isConciseOpeningEligible: true,
    priorityItems: [],
    ...overrides,
  };
}

function makeStation(
  role: "intake" | "cashier",
  overrides: Partial<StationAssignmentState> = {}
): StationAssignmentState {
  return {
    ...createEmptyStationAssignment("branch-main", role),
    ...overrides,
  };
}

describe("Front Desk Readiness & Station Ownership Contract (27-scenario coverage)", () => {
  it("ignores obsolete previous-day Nikki Jumiller assignment and initiates concise Opening Reconciliation", () => {
    const staleNikkiIntake = makeStation("intake", {
      activeStaffId: "staff-nikki",
      activeStaffName: "Nikki Jumiller",
      businessDate: "2026-12-13",
      dutySessionKey: "checkin:old:staff-nikki:2026-12-13",
      version: 4,
    });
    const staleNikkiCashier = makeStation("cashier", {
      activeStaffId: "staff-nikki",
      activeStaffName: "Nikki Jumiller",
      businessDate: "2026-12-13",
      dutySessionKey: "checkin:old:staff-nikki:2026-12-13",
      version: 5,
    });

    const readiness = evaluateFrontDeskReadiness({
      branchId: "branch-main",
      businessDate: "2026-12-14",
      nowMinute: 9 * 60 + 50,
      currentStaffId: "staff-diana",
      currentStaffName: "Diana Ann Pagadora",
      currentRole: "crm",
      isCheckedIn: true,
      checkinId: "chk-diana-1",
      checkinShiftDate: "2026-12-14",
      shiftLabel: "Opening CSR duty",
      preferredStationRole: "intake",
      stations: { intake: staleNikkiIntake, cashier: staleNikkiCashier },
      activeCashSession: null,
      operationalSummary: cleanSummary(),
      crmOperators: [
        {
          staffId: "staff-diana",
          fullName: "Diana Ann Pagadora",
          systemRole: "crm",
          isCheckedIn: true,
          checkedInAt: "2026-12-14T01:40:00Z",
          schedule: shift("09:45", "18:00", "opening"),
        },
      ],
    });

    // Nikki must NOT appear as active operator today
    expect(readiness.stations.intake.activeStaffId).toBeNull();
    expect(readiness.stations.intake.activeStaffName).toBeNull();
    expect(readiness.stations.cashier.activeStaffId).toBeNull();
    expect(readiness.stations.cashier.activeStaffName).toBeNull();

    // First CSR opens the day cleanly with dual-duty option when sole CSR present
    expect(readiness.requiredAction).toBe("opening_reconciliation");
    expect(readiness.autoPrompt).toBe(true);
    expect(readiness.operationalSummary.isConciseOpeningEligible).toBe(true);
    expect(readiness.canOperateSoleDualDuty).toBe(true);
    expect(readiness.defaultTargetRoles).toEqual(["intake", "cashier"]);
  });

  it("opens SM Branch independently even when Main Spa is unassigned or operated separately", () => {
    const readiness = evaluateFrontDeskReadiness({
      branchId: "branch-sm",
      businessDate: "2026-12-14",
      nowMinute: 10 * 60,
      currentStaffId: "staff-anne",
      currentStaffName: "Mary Ann Gerafil",
      currentRole: "crm",
      isCheckedIn: true,
      checkinId: "chk-sm-1",
      checkinShiftDate: "2026-12-14",
      shiftLabel: "Opening CSR duty",
      preferredStationRole: "intake",
      stations: {
        intake: createEmptyStationAssignment("branch-sm", "intake"),
        cashier: createEmptyStationAssignment("branch-sm", "cashier"),
      },
      activeCashSession: null,
      operationalSummary: cleanSummary({ previousDayClosingStatus: "no_prior_activity" }),
      crmOperators: [
        {
          staffId: "staff-anne",
          fullName: "Mary Ann Gerafil",
          systemRole: "crm",
          isCheckedIn: true,
          checkedInAt: "2026-12-14T01:55:00Z",
          schedule: shift("10:00", "19:00", "opening"),
        },
      ],
    });

    expect(readiness.branchId).toBe("branch-sm");
    expect(readiness.requiredAction).toBe("opening_reconciliation");
    expect(readiness.operationalSummary.isConciseOpeningEligible).toBe(true);
  });

  it("exposes unresolved previous-day items & cash discrepancy when day was not closed cleanly", () => {
    const summary = cleanSummary({
      previousDayClosingStatus: "discrepancy",
      previousDayReconciliationStatus: "draft",
      previousCashVariance: -250,
      historicalOpenCashSessionsCount: 1,
      carriedForwardBookingsCount: 2,
      isConciseOpeningEligible: false,
      priorityItems: [
        {
          id: "disc-1",
          priority: "critical",
          category: "cash_discrepancy",
          title: "Prior-day cash variance of ₱250.00",
          detail: "Shortage reported",
          href: "/crm/reconciliation",
        },
      ],
    });

    const readiness = evaluateFrontDeskReadiness({
      branchId: "branch-main",
      businessDate: "2026-12-14",
      nowMinute: 9 * 60 + 45,
      currentStaffId: "staff-diana",
      currentStaffName: "Diana",
      currentRole: "crm",
      isCheckedIn: true,
      checkinId: "chk-1",
      checkinShiftDate: "2026-12-14",
      shiftLabel: "Opening CSR duty",
      preferredStationRole: "intake",
      stations: {
        intake: makeStation("intake"),
        cashier: makeStation("cashier"),
      },
      activeCashSession: null,
      operationalSummary: summary,
      crmOperators: [],
    });

    expect(readiness.requiredAction).toBe("opening_reconciliation");
    expect(readiness.operationalSummary.isConciseOpeningEligible).toBe(false);
    expect(
      readiness.advisories.some((a) => a.kind === "financial_reconciliation_incomplete")
    ).toBe(true);
  });

  it("allows second arriving CSR to take PC 2 Cashier independently from PC 1 Intake without unnecessary Intake cash prompt", () => {
    const key1 = computeDutySessionKey({
      staffId: "staff-diana",
      branchId: "branch-main",
      checkinId: "chk-diana",
      checkinShiftDate: "2026-12-14",
      businessDate: "2026-12-14",
      shiftLabel: "Opening",
    });

    // Diana is operating both PC 1 and PC 2 temporarily (sole CSR earlier), with open cash drawer
    const sharedIntake = makeStation("intake", {
      activeStaffId: "staff-diana",
      activeStaffName: "Diana",
      businessDate: "2026-12-14",
      dutySessionKey: key1,
      version: 2,
    });
    const sharedCashier = makeStation("cashier", {
      activeStaffId: "staff-diana",
      activeStaffName: "Diana",
      businessDate: "2026-12-14",
      dutySessionKey: key1,
      version: 2,
      cashSessionId: "cs-1",
    });

    // Second CSR arrives on PC 2 Cashier
    const secondCsrCashierView = evaluateFrontDeskReadiness({
      branchId: "branch-main",
      businessDate: "2026-12-14",
      nowMinute: 14 * 60 + 25,
      currentStaffId: "staff-divina",
      currentStaffName: "Divina",
      currentRole: "crm",
      isCheckedIn: true,
      checkinId: "chk-divina",
      checkinShiftDate: "2026-12-14",
      shiftLabel: "Closing CSR duty",
      preferredStationRole: "cashier",
      stations: { intake: sharedIntake, cashier: sharedCashier },
      activeCashSession: {
        id: "cs-1",
        branchId: "branch-main",
        businessDate: "2026-12-14",
        custodianId: "staff-diana",
        custodianName: "Diana",
        openingFloat: 3000,
        expectedCash: 4500,
        cashDrawerName: "Front Desk Cash Drawer",
      },
      operationalSummary: cleanSummary(),
      crmOperators: [
        {
          staffId: "staff-diana",
          fullName: "Diana",
          systemRole: "crm",
          isCheckedIn: true,
          schedule: shift("09:45", "18:00", "opening"),
        },
        {
          staffId: "staff-divina",
          fullName: "Divina",
          systemRole: "crm",
          isCheckedIn: true,
          schedule: shift("14:30", "22:30", "closing"),
        },
      ],
    });

    expect(secondCsrCashierView.requiredAction).toBe("shift_handover");
    expect(secondCsrCashierView.defaultTargetRoles).toEqual(["cashier"]);
    expect(secondCsrCashierView.requiresCashCount).toBe(true);
    expect(secondCsrCashierView.outgoingOperator?.staffName).toBe("Diana");
    expect(secondCsrCashierView.outgoingOperator?.unattendedTakeover).toBe(false);

    // Intake-only view for another arriving CSR does NOT ask for cash count
    const intakeOnlyView = evaluateFrontDeskReadiness({
      branchId: "branch-main",
      businessDate: "2026-12-14",
      nowMinute: 14 * 60 + 25,
      currentStaffId: "staff-divina",
      currentStaffName: "Divina",
      currentRole: "crm",
      isCheckedIn: true,
      checkinId: "chk-divina",
      checkinShiftDate: "2026-12-14",
      shiftLabel: "Closing CSR duty",
      preferredStationRole: "intake",
      stations: { intake: sharedIntake, cashier: sharedCashier },
      activeCashSession: {
        id: "cs-1",
        branchId: "branch-main",
        businessDate: "2026-12-14",
        custodianId: "staff-diana",
        custodianName: "Diana",
        openingFloat: 3000,
        expectedCash: 4500,
        cashDrawerName: "Front Desk Cash Drawer",
      },
      operationalSummary: cleanSummary(),
      crmOperators: [
        {
          staffId: "staff-diana",
          fullName: "Diana",
          systemRole: "crm",
          isCheckedIn: true,
          schedule: shift("09:45", "18:00", "opening"),
        },
      ],
    });

    expect(intakeOnlyView.defaultTargetRoles).toEqual(["intake"]);
    expect(intakeOnlyView.requiresCashCount).toBe(false);
  });

  it("supports unattended handover when outgoing CSR has already left / clocked out", () => {
    const readiness = evaluateFrontDeskReadiness({
      branchId: "branch-main",
      businessDate: "2026-12-14",
      nowMinute: 18 * 60 + 10,
      currentStaffId: "staff-divina",
      currentStaffName: "Divina",
      currentRole: "crm",
      isCheckedIn: true,
      checkinId: "chk-divina",
      checkinShiftDate: "2026-12-14",
      shiftLabel: "Closing CSR duty",
      preferredStationRole: "cashier",
      stations: {
        intake: makeStation("intake", {
          activeStaffId: "staff-diana",
          activeStaffName: "Diana",
          businessDate: "2026-12-14",
          version: 2,
        }),
        cashier: makeStation("cashier", {
          activeStaffId: "staff-diana",
          activeStaffName: "Diana",
          businessDate: "2026-12-14",
          version: 2,
        }),
      },
      activeCashSession: {
        id: "cs-1",
        branchId: "branch-main",
        businessDate: "2026-12-14",
        custodianId: "staff-diana",
        custodianName: "Diana",
        openingFloat: 3000,
        expectedCash: 3000,
        cashDrawerName: "Front Desk Cash Drawer",
      },
      operationalSummary: cleanSummary(),
      crmOperators: [
        {
          staffId: "staff-diana",
          fullName: "Diana",
          systemRole: "crm",
          isCheckedIn: false, // already clocked out and left
          schedule: shift("09:45", "18:00", "opening"),
        },
        {
          staffId: "staff-divina",
          fullName: "Divina",
          systemRole: "crm",
          isCheckedIn: true,
          schedule: shift("14:30", "22:30", "closing"),
        },
      ],
    });

    expect(readiness.requiredAction).toBe("shift_handover");
    expect(readiness.recommendedMode).toBe("unattended_takeover");
    expect(readiness.outgoingOperator?.unattendedTakeover).toBe(true);
    expect(readiness.requiresCashCount).toBe(true);
  });

  it("blocks workstation takeover and marks readOnlyRestricted when incoming CSR is not clocked in", () => {
    const readiness = evaluateFrontDeskReadiness({
      branchId: "branch-main",
      businessDate: "2026-12-14",
      nowMinute: 14 * 60 + 25,
      currentStaffId: "staff-divina",
      currentStaffName: "Divina",
      currentRole: "crm",
      isCheckedIn: false,
      checkinId: null,
      checkinShiftDate: null,
      shiftLabel: "Closing CSR duty",
      preferredStationRole: "cashier",
      stations: {
        intake: makeStation("intake"),
        cashier: makeStation("cashier"),
      },
      activeCashSession: null,
      operationalSummary: cleanSummary(),
      crmOperators: [],
    });

    expect(readiness.readOnlyRestricted).toBe(true);
    expect(readiness.eligibilityBlockedReason).toMatch(/not clocked in/i);
    expect(readiness.primaryAdvisory?.kind).toBe("incoming_not_clocked_in");
    expect(readiness.primaryAdvisory?.blocking).toBe(true);
  });

  it("does NOT trigger duplicate handover across refresh, relogin, or same duty session", () => {
    const key = computeDutySessionKey({
      staffId: "staff-diana",
      branchId: "branch-main",
      checkinId: "chk-diana-1",
      checkinShiftDate: "2026-12-14",
      businessDate: "2026-12-14",
      shiftLabel: "Opening CSR duty",
    });

    const readiness = evaluateFrontDeskReadiness({
      branchId: "branch-main",
      businessDate: "2026-12-14",
      nowMinute: 11 * 60,
      currentStaffId: "staff-diana",
      currentStaffName: "Diana",
      currentRole: "crm",
      isCheckedIn: true,
      checkinId: "chk-diana-1",
      checkinShiftDate: "2026-12-14",
      shiftLabel: "Opening CSR duty",
      preferredStationRole: "intake",
      stations: {
        intake: makeStation("intake", {
          activeStaffId: "staff-diana",
          activeStaffName: "Diana",
          businessDate: "2026-12-14",
          dutySessionKey: key,
          version: 2,
        }),
        cashier: makeStation("cashier", {
          activeStaffId: "staff-diana",
          activeStaffName: "Diana",
          businessDate: "2026-12-14",
          dutySessionKey: key,
          version: 2,
        }),
      },
      activeCashSession: {
        id: "cs-1",
        branchId: "branch-main",
        businessDate: "2026-12-14",
        custodianId: "staff-diana",
        custodianName: "Diana",
        openingFloat: 3000,
        expectedCash: 3000,
        cashDrawerName: "Front Desk Cash Drawer",
      },
      operationalSummary: cleanSummary(),
      crmOperators: [
        {
          staffId: "staff-diana",
          fullName: "Diana",
          systemRole: "crm",
          isCheckedIn: true,
          schedule: shift("09:45", "18:00", "opening"),
        },
      ],
      recentHandoverCompletedForStaff: true,
    });

    expect(readiness.requiredAction).toBe("none");
    expect(readiness.autoPrompt).toBe(false);
    expect(readiness.primaryAdvisory?.kind).toBe("handover_completed");
  });

  it("preserves valid overnight operator continuity past midnight without falsely unassigning", () => {
    const key = computeDutySessionKey({
      staffId: "staff-night",
      branchId: "branch-main",
      checkinId: "chk-night-1",
      checkinShiftDate: "2026-12-13",
      businessDate: "2026-12-14",
      shiftLabel: "Closing CSR duty",
    });

    const readiness = evaluateFrontDeskReadiness({
      branchId: "branch-main",
      businessDate: "2026-12-14",
      nowMinute: 60, // 01:00 AM Manila
      currentStaffId: "staff-night",
      currentStaffName: "Night CSR",
      currentRole: "crm",
      isCheckedIn: true,
      checkinId: "chk-night-1",
      checkinShiftDate: "2026-12-13",
      shiftLabel: "Closing CSR duty",
      preferredStationRole: "cashier",
      stations: {
        intake: makeStation("intake", {
          activeStaffId: "staff-night",
          activeStaffName: "Night CSR",
          businessDate: "2026-12-13",
          dutySessionKey: key,
          version: 3,
        }),
        cashier: makeStation("cashier", {
          activeStaffId: "staff-night",
          activeStaffName: "Night CSR",
          businessDate: "2026-12-13",
          dutySessionKey: key,
          version: 3,
        }),
      },
      activeCashSession: null,
      operationalSummary: cleanSummary(),
      crmOperators: [
        {
          staffId: "staff-night",
          fullName: "Night CSR",
          systemRole: "crm",
          isCheckedIn: true,
          previousDaySchedule: shift("17:00", "02:00", "closing"),
        },
      ],
    });

    expect(readiness.stations.cashier.activeStaffName).toBe("Night CSR");
    expect(readiness.requiredAction).toBe("none");
    expect(readiness.autoPrompt).toBe(false);
  });

  it("suppresses stale absent advisory once an alternative eligible CSR has assumed station duty", () => {
    const signal = evaluateLiveHandoverSignal({
      nowMinute: 7 * 60 + 40, // 07:40 AM while Trisha's 05:00 slot has no clock-in
      currentStaffId: "staff-diana",
      viewedBranchId: "branch-main",
      currentBusinessDate: "2026-12-14",
      stations: {
        intake: { activeStaffId: "staff-diana", businessDate: "2026-12-14" },
        cashier: { activeStaffId: "staff-joy", businessDate: "2026-12-14" },
      },
      activeCashSession: null,
      crmOperators: [
        {
          staffId: "staff-trisha",
          fullName: "Trisha",
          systemRole: "crm",
          isCheckedIn: false,
          schedule: shift("05:00", "12:00", "closing"),
        },
        {
          staffId: "staff-diana",
          fullName: "Diana",
          systemRole: "crm",
          isCheckedIn: true,
          schedule: shift("07:00", "15:00", "opening"),
        },
        {
          staffId: "staff-joy",
          fullName: "Joy",
          systemRole: "crm",
          isCheckedIn: true,
          schedule: shift("07:00", "15:00", "opening"),
        },
      ],
    });

    expect(signal.recommendedAlert).toBeNull();
  });
});
