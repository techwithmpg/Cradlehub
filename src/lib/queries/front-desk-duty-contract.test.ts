import { describe, expect, it } from "vitest";
import {
  dutyWindowAt,
  evaluateLiveHandoverSignal,
  isFreshStationCheckin,
  shouldRemindHandover,
} from "./front-desk-duty-contract";
import type { ResolvedStaffSchedule } from "@/lib/schedule/resolve-staff-schedule";

const opening = {
  status: "resolved",
  windows: [{ shiftType: "opening", startTime: "09:00", endTime: "15:00" }],
} as ResolvedStaffSchedule;

const closing = {
  status: "resolved",
  windows: [{ shiftType: "closing", startTime: "14:00", endTime: "22:00" }],
} as ResolvedStaffSchedule;

describe("Front Desk handover evidence", () => {
  it("ignores obsolete or future-dated open scans for custody alerts", () => {
    const now = Date.parse("2026-12-06T01:00:00+08:00");
    expect(isFreshStationCheckin(new Date(now - 17 * 60 * 60_000).toISOString(), now)).toBe(true);
    expect(isFreshStationCheckin(new Date(now - 19 * 60 * 60_000).toISOString(), now)).toBe(false);
    expect(isFreshStationCheckin(new Date(now + 60_000).toISOString(), now)).toBe(false);
  });
  it("requires a resolved duty window at the branch time", () => {
    expect(dutyWindowAt(closing, 15 * 60)?.shiftType).toBe("closing");
    expect(dutyWindowAt(closing, 9 * 60)).toBeNull();
    expect(dutyWindowAt(undefined, 15 * 60)).toBeNull();
  });

  it("reminds only incoming CRM staff in the same branch with another custodian", () => {
    const input = {
      role: "crm",
      staffId: "incoming",
      staffBranchId: "main",
      viewedBranchId: "main",
      scheduledNow: true,
      sessionBranchId: "main",
      custodianId: "outgoing",
    };
    expect(shouldRemindHandover(input)).toBe(true);
    expect(shouldRemindHandover({ ...input, role: "owner" })).toBe(false);
    expect(shouldRemindHandover({ ...input, scheduledNow: false })).toBe(false);
    expect(shouldRemindHandover({ ...input, sessionBranchId: "other" })).toBe(false);
    expect(shouldRemindHandover({ ...input, staffBranchId: "other" })).toBe(false);
    expect(shouldRemindHandover({ ...input, custodianId: "incoming" })).toBe(false);
  });

  it("detects incoming clock-in, overlapping shifts, late incoming CSR, approved swap, and shift-end open drawer without auto-transferring custody", () => {
    const session = {
      id: "sess-1",
      branchId: "branch-1",
      custodianId: "csr-open",
      custodianName: "Open CSR",
    };

    // 1. Overlapping / closing CRM clocked in via QR while opening stays open
    const incomingClocked = evaluateLiveHandoverSignal({
      nowMinute: 13 * 60 + 50,
      currentStaffId: "csr-open",
      viewedBranchId: "branch-1",
      activeCashSession: session,
      crmOperators: [
        { staffId: "csr-open", fullName: "Open CSR", systemRole: "crm", schedule: opening, isCheckedIn: true },
        {
          staffId: "csr-close",
          fullName: "Close CSR",
          systemRole: "crm",
          schedule: closing,
          isCheckedIn: true,
          checkedInAt: "2026-12-05T05:50:00Z",
          hasOverride: true, // approved shift swap replacement
        },
      ],
    });
    expect(incomingClocked.recommendedAlert?.kind).toBe("incoming_clocked_in");
    expect(incomingClocked.recommendedAlert?.requiresManualHandover).toBe(true);
    expect(incomingClocked.scheduledIncomingCandidate?.hasOverride).toBe(true);

    // 2. Incoming CRM is late (>10m past scheduled start and not clocked in)
    const lateIncoming = evaluateLiveHandoverSignal({
      nowMinute: 14 * 60 + 12.65,
      currentStaffId: "csr-open",
      viewedBranchId: "branch-1",
      activeCashSession: session,
      crmOperators: [
        { staffId: "csr-open", fullName: "Open CSR", systemRole: "crm", schedule: opening, isCheckedIn: true },
        { staffId: "csr-close", fullName: "Close CSR", systemRole: "crm", schedule: closing, isCheckedIn: false },
      ],
    });
    expect(lateIncoming.recommendedAlert?.kind).toBe("incoming_late");
    expect(lateIncoming.scheduledIncomingCandidate?.minutesLate).toBe(12);
    expect(lateIncoming.recommendedAlert?.message).toContain("12m past shift start");
    expect(lateIncoming.recommendedAlert?.requiresManualHandover).toBe(true);

    // 3. Outgoing shift ended while cash drawer custody is still under outgoing CSR
    const shiftEndedDrawerOpen = evaluateLiveHandoverSignal({
      nowMinute: 15 * 60 + 20,
      currentStaffId: "csr-open",
      viewedBranchId: "branch-1",
      activeCashSession: session,
      crmOperators: [
        { staffId: "csr-open", fullName: "Open CSR", systemRole: "crm", schedule: opening, isCheckedIn: true },
      ],
    });
    expect(shiftEndedDrawerOpen.outgoingShiftEndedWithDrawer).toBe(true);
    expect(shiftEndedDrawerOpen.recommendedAlert?.kind).toBe("shift_ended_open_drawer");

    // 4. Dual-workstation sync: once cashier custody transfers to Close CSR, alert clears for Close CSR
    const custodyTransferred = evaluateLiveHandoverSignal({
      nowMinute: 15 * 60 + 25,
      currentStaffId: "csr-open",
      viewedBranchId: "branch-1",
      activeCashSession: { ...session, custodianId: "csr-close", custodianName: "Close CSR" },
      crmOperators: [
        { staffId: "csr-open", fullName: "Open CSR", systemRole: "crm", schedule: opening, isCheckedIn: true },
        { staffId: "csr-close", fullName: "Close CSR", systemRole: "crm", schedule: closing, isCheckedIn: true },
      ],
    });
    expect(custodyTransferred.recommendedAlert).toBeNull();
  });

  it("does not mark an overnight operator absent before shift start, then counts elapsed minutes after midnight", () => {
    const overnight = {
      status: "resolved",
      windows: [{ shiftType: "closing", startTime: "22:00", endTime: "06:00" }],
    } as ResolvedStaffSchedule;
    const base = {
      currentStaffId: "outgoing",
      viewedBranchId: "branch-1",
      activeCashSession: {
        id: "sess-1",
        branchId: "branch-1",
        custodianId: "outgoing",
        custodianName: "Outgoing CSR",
      },
      crmOperators: [
        { staffId: "outgoing", fullName: "Outgoing CSR", systemRole: "crm", isCheckedIn: true },
        { staffId: "incoming", fullName: "Incoming CSR", systemRole: "crm", schedule: overnight, isCheckedIn: false },
      ],
    };

    const beforeStart = evaluateLiveHandoverSignal({ ...base, nowMinute: 21 * 60 + 50 });
    expect(beforeStart.scheduledIncomingCandidate?.minutesLate).toBe(0);
    expect(beforeStart.recommendedAlert).toBeNull();

    const tonightNotStarted = evaluateLiveHandoverSignal({ ...base, nowMinute: 40.5 });
    expect(tonightNotStarted.scheduledIncomingCandidate).toBeNull();

    const afterMidnight = evaluateLiveHandoverSignal({
      ...base,
      nowMinute: 40.5,
      crmOperators: [
        base.crmOperators[0]!,
        { ...base.crmOperators[1]!, schedule: undefined, previousDaySchedule: overnight },
      ],
    });
    expect(afterMidnight.scheduledIncomingCandidate?.minutesLate).toBe(160);
    expect(afterMidnight.recommendedAlert?.message).toContain("160m past shift start");

    const afterShiftEnd = evaluateLiveHandoverSignal({
      ...base,
      nowMinute: 7 * 60,
      crmOperators: [
        { ...base.crmOperators[0]!, previousDaySchedule: overnight },
      ],
    });
    expect(afterShiftEnd.outgoingShiftEndedWithDrawer).toBe(true);
  });
});
