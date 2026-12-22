// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { patchCrmBookingsDataFromDelta } from "@/components/features/bookings/crm-bookings-view";
import { patchCrmTodayDataFromDelta } from "@/components/features/crm/today/crm-today-shell";
import type { CrmBookingsOperationalData } from "@/lib/queries/crm-bookings-operational";

type CrmTodayOperationalData = Parameters<typeof patchCrmTodayDataFromDelta>[0];

describe("in-place booking lifecycle delta patching", () => {
  it("updates booking progress, session timestamps, and not-arrived followup metadata without full reload", () => {
    const initialBookingsData = {
      branchId: "branch-1",
      date: "2026-12-22",
      bookings: [
        {
          id: "booking-1",
          branch_id: "branch-1",
          booking_date: "2026-12-22",
          start_time: "14:00:00",
          end_time: "15:00:00",
          status: "confirmed",
          booking_progress_status: "checked_in",
          checked_in_at: "2026-12-22T05:55:00Z",
          session_started_at: null,
          session_due_at: null,
          session_completed_at: null,
          staff_id: "staff-1",
          driver_id: null,
          resource_id: "room-1",
          metadata: { existingKey: true },
        },
      ],
    } as unknown as CrmBookingsOperationalData;

    const afterNotArrived = patchCrmBookingsDataFromDelta(initialBookingsData, {
      id: "booking-1",
      bookingProgressStatus: "not_started",
      checkedInAt: null,
      notArrivedMarkedAt: "2026-12-22T06:10:00Z",
    });

    expect(afterNotArrived.bookings[0]?.booking_progress_status).toBe("not_started");
    expect(afterNotArrived.bookings[0]?.checked_in_at).toBeNull();
    expect(afterNotArrived.bookings[0]?.metadata).toEqual({
      existingKey: true,
      crm_followup: {
        result: "not_arrived",
        updated_at: "2026-12-22T06:10:00Z",
      },
    });

    const afterStart = patchCrmBookingsDataFromDelta(afterNotArrived, {
      id: "booking-1",
      status: "in_progress",
      bookingProgressStatus: "session_started",
      sessionStartedAt: "2026-12-22T06:15:00Z",
      sessionDueAt: "2026-12-22T07:15:00Z",
    });

    expect(afterStart.bookings[0]?.status).toBe("in_progress");
    expect(afterStart.bookings[0]?.booking_progress_status).toBe("session_started");
    expect(afterStart.bookings[0]?.session_started_at).toBe("2026-12-22T06:15:00Z");
    expect(afterStart.bookings[0]?.session_due_at).toBe("2026-12-22T07:15:00Z");

    const afterComplete = patchCrmBookingsDataFromDelta(afterStart, {
      id: "booking-1",
      status: "completed",
      bookingProgressStatus: "completed",
      sessionCompletedAt: "2026-12-22T07:15:01Z",
    });

    expect(afterComplete.bookings[0]?.status).toBe("completed");
    expect(afterComplete.bookings[0]?.booking_progress_status).toBe("completed");
    expect(afterComplete.bookings[0]?.session_completed_at).toBe("2026-12-22T07:15:01Z");
  });

  it("updates Today shell queue rows and bookingSummary counts across start and completion deltas", () => {
    const initialTodayData = {
      queueData: [
        {
          id: "booking-1",
          branch_id: "branch-1",
          booking_date: "2026-12-22",
          start_time: "14:00:00",
          end_time: "15:00:00",
          status: "confirmed",
          booking_progress_status: "confirmed",
          staff_id: "staff-1",
          driver_id: null,
          resource_id: "room-1",
          checked_in_at: null,
          session_started_at: null,
          session_due_at: null,
          session_completed_at: null,
          metadata: null,
        },
      ],
      snapshot: {
        date: "2026-12-22",
        bookingSummary: {
          pending: 0,
          confirmed: 1,
          in_progress: 0,
          completed: 0,
          cancelled: 0,
          no_show: 0,
        },
      },
    } as unknown as CrmTodayOperationalData;

    const afterStart = patchCrmTodayDataFromDelta(initialTodayData, {
      kind: "booking.status_patched",
      branchId: "branch-1",
      timestamp: 1000,
      booking: {
        id: "booking-1",
        branchId: "branch-1",
        status: "in_progress",
        bookingProgressStatus: "session_started",
        sessionStartedAt: "2026-12-22T06:00:00Z",
        sessionDueAt: "2026-12-22T07:00:00Z",
      },
    });

    expect(afterStart.queueData[0]?.status).toBe("in_progress");
    expect(afterStart.queueData[0]?.session_started_at).toBe("2026-12-22T06:00:00Z");
    expect(afterStart.queueData[0]?.session_due_at).toBe("2026-12-22T07:00:00Z");
    expect(afterStart.snapshot.bookingSummary).toMatchObject({
      confirmed: 0,
      in_progress: 1,
      completed: 0,
    });

    const afterComplete = patchCrmTodayDataFromDelta(afterStart, {
      kind: "booking.status_patched",
      branchId: "branch-1",
      timestamp: 2000,
      booking: {
        id: "booking-1",
        branchId: "branch-1",
        status: "completed",
        bookingProgressStatus: "completed",
        sessionCompletedAt: "2026-12-22T07:00:01Z",
      },
    });

    expect(afterComplete.queueData[0]?.status).toBe("completed");
    expect(afterComplete.queueData[0]?.booking_progress_status).toBe("completed");
    expect(afterComplete.queueData[0]?.session_completed_at).toBe("2026-12-22T07:00:01Z");
    expect(afterComplete.snapshot.bookingSummary).toMatchObject({
      confirmed: 0,
      in_progress: 0,
      completed: 1,
    });
  });
});
