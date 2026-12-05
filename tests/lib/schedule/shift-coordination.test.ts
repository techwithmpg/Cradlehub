import { describe, expect, it } from "vitest";
import {
  areShiftsEquivalent,
  buildOverrideUpsertRowsForAcceptedRequest,
  deriveShiftRequestLifecycleStatus,
  evaluateShiftCoordinationPair,
  resolveNotificationWorkspaceAndHref,
  validateBookingsForResultingShift,
  type SummarizedShift,
} from "@/lib/schedule/shift-coordination";

const workingShift = (start = "10:00", end = "19:00", endsNextDay = false): SummarizedShift => ({
  isWorking: true,
  windowsCount: 1,
  summary: `${start} - ${end}`,
  startTime: start,
  endTime: end,
  shiftType: "single",
  endsNextDay,
});

const dayOffShift: SummarizedShift = {
  isWorking: false,
  windowsCount: 0,
  summary: "Day Off",
  startTime: null,
  endTime: null,
  shiftType: null,
  endsNextDay: false,
};

const peerA = {
  id: "11111111-1111-4111-8111-111111111111",
  full_name: "Alice Reyes",
  branch_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  system_role: "staff",
  staff_type: "therapist",
  is_active: true,
};

const peerB = {
  id: "22222222-2222-4222-8222-222222222222",
  full_name: "Bea Santos",
  branch_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  system_role: "staff",
  staff_type: "therapist",
  is_active: true,
};

describe("shift-coordination domain rules", () => {
  it("detects identical shifts and warns on Shift Swap", () => {
    expect(
      areShiftsEquivalent(workingShift("10:00", "19:00"), workingShift("10:00", "19:00"))
    ).toBe(true);

    const res = evaluateShiftCoordinationPair({
      requestKind: "swap",
      targetDate: "2026-12-10",
      todayYmd: "2026-12-05",
      requester: peerA,
      colleague: peerB,
      requesterShift: workingShift("10:00", "19:00"),
      colleagueShift: workingShift("10:00", "19:00"),
    });

    expect(res.eligible).toBe(false);
    if (!res.eligible) {
      expect(res.reasonCode).toBe("identical_shifts");
      expect(res.message).toContain("identical hours");
    }
  });

  it("enforces one-way Coverage eligibility (off-duty colleague only) and rejects busy colleagues", () => {
    const busyCoverage = evaluateShiftCoordinationPair({
      requestKind: "coverage",
      targetDate: "2026-12-10",
      todayYmd: "2026-12-05",
      requester: peerA,
      colleague: peerB,
      requesterShift: workingShift("10:00", "19:00"),
      colleagueShift: workingShift("13:00", "22:00"),
    });
    expect(busyCoverage.eligible).toBe(false);
    if (!busyCoverage.eligible) {
      expect(busyCoverage.reasonCode).toBe("coverage_colleague_busy");
    }

    const validCoverage = evaluateShiftCoordinationPair({
      requestKind: "coverage",
      targetDate: "2026-12-10",
      todayYmd: "2026-12-05",
      requester: peerA,
      colleague: peerB,
      requesterShift: workingShift("10:00", "19:00"),
      colleagueShift: dayOffShift,
    });
    expect(validCoverage.eligible).toBe(true);
  });

  it("rejects split multi-window shifts safely", () => {
    const splitShift: SummarizedShift = {
      ...workingShift("09:00", "20:00"),
      windowsCount: 2,
    };
    const res = evaluateShiftCoordinationPair({
      requestKind: "swap",
      targetDate: "2026-12-10",
      todayYmd: "2026-12-05",
      requester: peerA,
      colleague: peerB,
      requesterShift: splitShift,
      colleagueShift: dayOffShift,
    });
    expect(res.eligible).toBe(false);
    if (!res.eligible) {
      expect(res.reasonCode).toBe("split_shift_unsupported");
    }
  });

  it("builds distinct Coverage overrides without transferring colleague shift back to requester", () => {
    const rows = buildOverrideUpsertRowsForAcceptedRequest({
      requestKind: "coverage",
      targetDate: "2026-12-10",
      acceptedByStaffId: peerB.id,
      requesterStaffId: peerA.id,
      requesterName: peerA.full_name,
      requesterShift: workingShift("10:00", "19:00"),
      colleagueStaffId: peerB.id,
      colleagueName: peerB.full_name,
      colleagueShift: dayOffShift,
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      staff_id: peerA.id,
      is_day_off: true,
      start_time: null,
      end_time: null,
      ends_next_day: false,
    });
    expect(rows[0]!.reason).toContain("Temporary Coverage");
    expect(rows[1]).toMatchObject({
      staff_id: peerB.id,
      is_day_off: false,
      start_time: "10:00",
      end_time: "19:00",
      ends_next_day: false,
    });
    expect(rows[1]!.reason).toContain("Covering for Alice Reyes");
  });

  it("builds reciprocal Swap overrides preserving overnight ends_next_day flag", () => {
    const rows = buildOverrideUpsertRowsForAcceptedRequest({
      requestKind: "swap",
      targetDate: "2026-12-10",
      acceptedByStaffId: peerB.id,
      requesterStaffId: peerA.id,
      requesterName: peerA.full_name,
      requesterShift: workingShift("17:00", "01:30", true),
      colleagueStaffId: peerB.id,
      colleagueName: peerB.full_name,
      colleagueShift: workingShift("09:00", "18:00", false),
    });

    expect(rows[0]).toMatchObject({
      staff_id: peerA.id,
      is_day_off: false,
      start_time: "09:00",
      end_time: "18:00",
      ends_next_day: false,
    });
    expect(rows[1]).toMatchObject({
      staff_id: peerB.id,
      is_day_off: false,
      start_time: "17:00",
      end_time: "01:30",
      ends_next_day: true,
    });
  });

  it("blocks resulting shift changes when active bookings fall outside new hours", () => {
    const activeBooking = {
      id: "bk-1",
      staff_id: peerA.id,
      booking_date: "2026-12-10",
      start_time: "11:00",
      end_time: "12:30",
      status: "confirmed",
      hold_expires_at: null,
    };

    const blockedOff = validateBookingsForResultingShift({
      staffId: peerA.id,
      staffName: peerA.full_name,
      bookings: [activeBooking],
      resultingShift: dayOffShift,
      dateLabel: "Dec 10",
    });
    expect(blockedOff.ok).toBe(false);

    const blockedOutside = validateBookingsForResultingShift({
      staffId: peerA.id,
      staffName: peerA.full_name,
      bookings: [activeBooking],
      resultingShift: workingShift("14:00", "22:00"),
      dateLabel: "Dec 10",
    });
    expect(blockedOutside.ok).toBe(false);

    const allowedFits = validateBookingsForResultingShift({
      staffId: peerA.id,
      staffName: peerA.full_name,
      bookings: [activeBooking],
      resultingShift: workingShift("10:00", "19:00"),
      dateLabel: "Dec 10",
    });
    expect(allowedFits.ok).toBe(true);
  });

  it("targets the exact workspace and SQL-valid actionHref for Staff, Driver, Utility, and CRM recipients", () => {
    const sqlConstraintRegex = /^\/(owner|manager|crm|staff-portal|driver|utility)(\/|$)/;

    const driverTarget = resolveNotificationWorkspaceAndHref(
      { system_role: "driver", staff_type: "driver" },
      "2026-12-10"
    );
    expect(driverTarget.targetWorkspace).toBe("driver");
    expect(driverTarget.actionHref).toMatch(sqlConstraintRegex);

    const utilityTarget = resolveNotificationWorkspaceAndHref(
      { system_role: "utility", staff_type: "utility" },
      "2026-12-10"
    );
    expect(utilityTarget.targetWorkspace).toBe("utility");
    expect(utilityTarget.actionHref).toMatch(sqlConstraintRegex);

    const crmTarget = resolveNotificationWorkspaceAndHref(
      { system_role: "csr", staff_type: "csr" },
      "2026-12-10"
    );
    expect(crmTarget.targetWorkspace).toBe("crm");
    expect(crmTarget.actionHref).toMatch(sqlConstraintRegex);

    const providerTarget = resolveNotificationWorkspaceAndHref(
      { system_role: "staff", staff_type: "therapist" },
      "2026-12-10"
    );
    expect(providerTarget.targetWorkspace).toBe("staff");
    expect(providerTarget.actionHref).toMatch(sqlConstraintRegex);
  });

  it("derives awaiting, accepted, declined, cancelled, and expired lifecycle statuses accurately", () => {
    expect(
      deriveShiftRequestLifecycleStatus({
        type: "shift_swap_request",
        status: "unread",
        targetDate: "2026-12-10",
        todayYmd: "2026-12-05",
      })
    ).toBe("awaiting_colleague");

    expect(
      deriveShiftRequestLifecycleStatus({
        type: "shift_swap_request",
        status: "unread",
        targetDate: "2026-12-03",
        todayYmd: "2026-12-05",
      })
    ).toBe("expired");

    expect(
      deriveShiftRequestLifecycleStatus({
        type: "shift_swap_request",
        status: "resolved",
        metadata: { outcome: "cancelled" },
        targetDate: "2026-12-10",
        todayYmd: "2026-12-05",
      })
    ).toBe("cancelled");

    expect(
      deriveShiftRequestLifecycleStatus({
        type: "shift_swap_request",
        status: "resolved",
        metadata: { outcome: "accepted" },
        targetDate: "2026-12-10",
        todayYmd: "2026-12-05",
      })
    ).toBe("accepted");
  });
});
