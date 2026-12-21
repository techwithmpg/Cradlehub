import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const routeMocks = vi.hoisted(() => ({
  resolveExactCrmBookingTime: vi.fn(),
  getAvailableSlotsMulti: vi.fn(),
  getCrmRoomSummaryAndAlternatives: vi.fn(),
  validateBranchServiceEligibility: vi.fn(),
  resolveBookingLineQuotes: vi.fn(),
  staffMaybeSingle: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock("@/lib/dev-bypass", () => ({
  isDevAuthBypassEnabled: () => false,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: routeMocks.getUser },
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            is: () => ({
              is: () => ({
                maybeSingle: routeMocks.staffMaybeSingle,
              }),
            }),
          }),
        }),
      }),
    }),
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        in: () => ({
          eq: async () => ({ data: [], error: null }),
        }),
      }),
    }),
  }),
}));

vi.mock("@/lib/services/service-catalog", () => ({
  validateBranchServiceEligibility: routeMocks.validateBranchServiceEligibility,
}));

vi.mock("@/lib/services/resolve-booking-line-quotes", () => ({
  resolveBookingLineQuotes: routeMocks.resolveBookingLineQuotes,
}));

vi.mock("@/lib/engine/exact-crm-booking-time", () => ({
  resolveExactCrmBookingTime: routeMocks.resolveExactCrmBookingTime,
}));

vi.mock("@/lib/engine/availability", () => ({
  getAvailableSlotsMulti: routeMocks.getAvailableSlotsMulti,
}));

vi.mock("@/lib/optimization/onsite-availability-adapter", () => ({
  getCrmRoomSummaryAndAlternatives: routeMocks.getCrmRoomSummaryAndAlternatives,
}));

import {
  computeManilaSessionTimestamps,
  getBranchRecentPastStartTime,
  getCrmReservationClockPolicy,
} from "@/lib/bookings/booking-clock-time";
import { getSessionTimerDisplay } from "@/lib/bookings/animated-session-timer";
import {
  createInhouseBookingMultiSchema,
  createOnlineBookingMultiSchema,
  createOnlineBookingSchema,
} from "@/lib/validations/booking";
import { POST as crmAvailabilityPost } from "@/app/api/booking/crm-availability/route";

const branchId = "11111111-1111-4111-8111-111111111111";
const serviceId = "22222222-2222-4222-8222-222222222222";

describe("CRM retroactive / already-started booking policy & timer integration", () => {
  it("blocks same-day past times by default but allows them when allowPastStartTime is opted in", () => {
    // 17:20 Manila = 09:20 UTC
    const now = new Date("2026-12-21T09:20:00.000Z");

    const normalPast = getCrmReservationClockPolicy({
      date: "2026-12-21",
      startTime: "17:00:00",
      bookingMode: "walkin",
      openingTime: "10:00:00",
      now,
    });
    expect(normalPast.pastTime).toBe(true);
    expect(normalPast.requireCurrentCheckIn).toBe(false);

    // 3-minute walk-in modal typing delay stays valid without tripping pastTime
    const withinTypingGrace = getCrmReservationClockPolicy({
      date: "2026-12-21",
      startTime: "17:17:00",
      bookingMode: "walkin",
      openingTime: "10:00:00",
      now,
    });
    expect(withinTypingGrace.pastTime).toBe(false);

    const retroactiveSameDay = getCrmReservationClockPolicy({
      date: "2026-12-21",
      startTime: "17:00:00",
      bookingMode: "walkin",
      openingTime: "10:00:00",
      allowPastStartTime: true,
      now,
    });
    expect(retroactiveSameDay.pastTime).toBe(false);
    expect(retroactiveSameDay.requireCurrentCheckIn).toBe(false);

    // Past calendar days stay blocked even when allowPastStartTime is enabled.
    const retroactivePriorDay = getCrmReservationClockPolicy({
      date: "2026-12-20",
      startTime: "17:00:00",
      bookingMode: "walkin",
      openingTime: "10:00:00",
      allowPastStartTime: true,
      now,
    });
    expect(retroactivePriorDay.pastTime).toBe(true);
  });

  it("computes default Asia/Manila recent past start time cleanly for Already started input", () => {
    const now = new Date("2026-12-21T09:20:00.000Z"); // 17:20 Manila
    expect(getBranchRecentPastStartTime(15, now)).toBe("17:05");
    expect(getBranchRecentPastStartTime(45, now)).toBe("16:35");
  });

  it("computes catch-up elapsed/remaining time and feeds AnimatedSessionTimer accurately", () => {
    // Now is 5:20 PM Asia/Manila
    const now = new Date("2026-12-21T09:20:00.000Z");

    // 5:00 PM 60m service -> 20m elapsed, 40m left
    const ongoing = computeManilaSessionTimestamps({
      date: "2026-12-21",
      startTime: "17:00:00",
      durationMinutes: 60,
      now,
    });
    expect(ongoing).not.toBeNull();
    expect(ongoing?.effectiveState).toBe("in_service");
    expect(ongoing?.elapsedMinutes).toBe(20);
    expect(ongoing?.remainingMinutes).toBe(40);
    expect(ongoing?.shouldMarkCompleted).toBe(false);

    const timer = getSessionTimerDisplay(
      {
        status: "in_progress",
        booking_progress_status: "session_started",
        session_started_at: ongoing!.startedAtIso,
        session_due_at: ongoing!.dueAtIso,
        durationMinutes: 60,
      },
      now.getTime()
    );
    expect(timer.active).toBe(true);
    expect(timer.phase).toBe("running");
    expect(timer.minutes).toBe(40);
    expect(timer.displayTime).toBe("00:40:00");
    expect(Math.round(timer.progress)).toBe(33);

    // 4:10 PM 60m service (ended 5:10 PM, 10m overtime inside 15m grace) -> stays active/overtime
    const overtime = computeManilaSessionTimestamps({
      date: "2026-12-21",
      startTime: "16:10:00",
      durationMinutes: 60,
      now,
    });
    expect(overtime?.effectiveState).toBe("overtime");
    expect(overtime?.overdueMinutes).toBe(10);
    expect(overtime?.shouldMarkCompleted).toBe(false);

    // 3:00 PM 60m service (ended 4:00 PM, grace ended 4:15 PM) -> marks completed automatically
    const completed = computeManilaSessionTimestamps({
      date: "2026-12-21",
      startTime: "15:00:00",
      durationMinutes: 60,
      now,
    });
    expect(completed?.effectiveState).toBe("completed");
    expect(completed?.shouldMarkCompleted).toBe(true);
    expect(completed?.overdueMinutes).toBe(80);
  });

  it("allows allowPastStartTime on CRM in-house schema while rejecting it on strict public booking schemas", () => {
    const crmParsed = createInhouseBookingMultiSchema.safeParse({
      serviceIds: [serviceId],
      date: "2026-12-21",
      startTime: "17:00",
      type: "walkin",
      allowPastStartTime: true,
      fullName: "Walk In Client",
      phone: "09171234567",
    });
    expect(crmParsed.success).toBe(true);

    const futureDate = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const onlineSingle = createOnlineBookingSchema.safeParse({
      branchId,
      serviceId,
      date: futureDate,
      startTime: "17:00",
      allowPastStartTime: true,
      fullName: "Online Client",
      phone: "09171234567",
    });
    expect(onlineSingle.success).toBe(false);

    const onlineMulti = createOnlineBookingMultiSchema.safeParse({
      branchId,
      serviceIds: [serviceId],
      date: futureDate,
      startTime: "17:00",
      allowPastStartTime: true,
      fullName: "Online Client",
      phone: "09171234567",
    });
    expect(onlineMulti.success).toBe(false);
  });
});

describe("POST /api/booking/crm-availability allowPastStartTime forwarding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeMocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    routeMocks.staffMaybeSingle.mockResolvedValue({
      data: { branch_id: branchId, system_role: "crm" },
    });
    routeMocks.validateBranchServiceEligibility.mockResolvedValue({
      ok: true,
    });
    routeMocks.resolveBookingLineQuotes.mockResolvedValue([
      {
        serviceId,
        selectedDurationMinutes: 60,
        quoteVersion: "a".repeat(64),
      },
    ]);
    routeMocks.resolveExactCrmBookingTime.mockResolvedValue({
      available: true,
      availableStaffIds: ["33333333-3333-4333-8333-333333333333"],
      providers: [],
      warning: null,
      reasonCode: null,
      message: null,
      totalBlockMinutes: 60,
      travelBufferMinutes: 0,
      serviceEndTime: "18:00:00",
      operationalStartTime: "17:00:00",
      operationalEndTime: "18:00:00",
    });
    routeMocks.getAvailableSlotsMulti.mockResolvedValue([]);
    routeMocks.getCrmRoomSummaryAndAlternatives.mockResolvedValue({
      roomSummary: null,
      nextBestAlternatives: [],
    });
  });

  it("forwards allowPastStartTime=true and defaults to false when omitted", async () => {
    const reqWithFlag = new NextRequest("http://localhost/api/booking/crm-availability", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        branchId,
        serviceIds: [serviceId],
        date: "2026-12-21",
        time: "17:00",
        bookingMode: "walkin",
        deliveryType: "in_spa",
        allowPastStartTime: true,
      }),
    });

    const resWithFlag = await crmAvailabilityPost(reqWithFlag);
    expect(resWithFlag.status).toBe(200);
    expect(routeMocks.resolveExactCrmBookingTime).toHaveBeenCalledWith(
      expect.objectContaining({ allowPastStartTime: true })
    );

    const reqWithoutFlag = new NextRequest("http://localhost/api/booking/crm-availability", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        branchId,
        serviceIds: [serviceId],
        date: "2026-12-21",
        time: "17:00",
        bookingMode: "walkin",
        deliveryType: "in_spa",
      }),
    });

    const resWithoutFlag = await crmAvailabilityPost(reqWithoutFlag);
    expect(resWithoutFlag.status).toBe(200);
    expect(routeMocks.resolveExactCrmBookingTime).toHaveBeenLastCalledWith(
      expect.objectContaining({ allowPastStartTime: false })
    );
  });
});
