import { describe, expect, it } from "vitest";
import { evaluateLiveHandoverSignal } from "@/lib/queries/front-desk-duty-contract";
import type { ResolvedStaffSchedule } from "@/lib/schedule/resolve-staff-schedule";

function shift(startTime: string, endTime: string): ResolvedStaffSchedule {
  return {
    status: "resolved",
    state: "VALID_SCHEDULE",
    isWorking: true,
    isDayOff: false,
    windows: [{ shiftType: "single", startTime, endTime }],
    source: "individual",
  };
}

describe("CRM opening & historical cash session isolation (WP-05)", () => {
  it("does NOT trigger morning incoming relief alert solely from historical Sep/Nov open cash sessions", () => {
    const signal = evaluateLiveHandoverSignal({
      nowMinute: 9 * 60,
      currentStaffId: "csr-morning",
      viewedBranchId: "branch-1",
      currentBusinessDate: "2026-12-10",
      activeCashSession: null,
      historicalOpenSessionsCount: 2,
      crmOperators: [
        {
          staffId: "csr-morning",
          fullName: "Morning CSR",
          systemRole: "crm",
          isCheckedIn: true,
          checkedInAt: "2026-12-10T01:00:00Z",
          schedule: shift("09:00", "18:00"),
        },
      ],
    });

    expect(signal.recommendedAlert).toBeNull();
    expect(signal.historicalUnresolvedCashSession).toBe(true);
  });

  it("does NOT fire false handover toast when two CSR operators work simultaneously mid-shift", () => {
    const signal = evaluateLiveHandoverSignal({
      nowMinute: 13 * 60,
      currentStaffId: "csr-second",
      viewedBranchId: "branch-1",
      currentBusinessDate: "2026-12-10",
      activeCashSession: {
        id: "cs-today",
        branchId: "branch-1",
        businessDate: "2026-12-10",
        custodianId: "csr-first",
        custodianName: "First CSR",
      },
      historicalOpenSessionsCount: 0,
      crmOperators: [
        {
          staffId: "csr-first",
          fullName: "First CSR",
          systemRole: "crm",
          isCheckedIn: true,
          checkedInAt: "2026-12-10T01:00:00Z",
          schedule: shift("09:00", "17:00"),
        },
        {
          staffId: "csr-second",
          fullName: "Second CSR",
          systemRole: "crm",
          isCheckedIn: true,
          checkedInAt: "2026-12-10T04:55:00Z",
          schedule: shift("13:00", "21:00"),
        },
      ],
    });

    expect(signal.recommendedAlert).toBeNull();
  });

  it("triggers incoming_clocked_in when current custodian is clocked out or within 30m of shift end", () => {
    const signal = evaluateLiveHandoverSignal({
      nowMinute: 16 * 60 + 45,
      currentStaffId: "csr-outgoing",
      viewedBranchId: "branch-1",
      currentBusinessDate: "2026-12-10",
      activeCashSession: {
        id: "cs-today",
        branchId: "branch-1",
        businessDate: "2026-12-10",
        custodianId: "csr-outgoing",
        custodianName: "Outgoing CSR",
      },
      historicalOpenSessionsCount: 0,
      crmOperators: [
        {
          staffId: "csr-outgoing",
          fullName: "Outgoing CSR",
          systemRole: "crm",
          isCheckedIn: true,
          checkedInAt: "2026-12-10T01:00:00Z",
          schedule: shift("09:00", "17:00"),
        },
        {
          staffId: "csr-relief",
          fullName: "Relief CSR",
          systemRole: "crm",
          isCheckedIn: true,
          checkedInAt: "2026-12-10T08:44:00Z",
          schedule: shift("17:00", "23:00"),
        },
      ],
    });

    expect(signal.recommendedAlert?.kind).toBe("incoming_clocked_in");
  });
});
