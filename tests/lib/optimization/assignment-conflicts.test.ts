import { describe, expect, it } from "vitest";
import { findOffShiftAssignments } from "@/lib/optimization/assignment-conflicts";
import type { UnifiedEvaluateRequest } from "@/lib/optimization/types";

function request(therapist: Record<string, unknown> = {}, booking: Record<string, unknown> = {}) {
  return {
    branch_id: "b",
    now_minute: 600,
    source_snapshot_version: "v",
    therapists: [
      {
        staff_id: "ana",
        name: "Ana",
        checked_in: false,
        shift_windows: [{ start_minute: 540, end_minute: 720 }],
        assistance_windows: [],
        blocked_windows: [],
        ...therapist,
      },
    ],
    bookings: [
      {
        booking_id: "1",
        therapist_id: "ana",
        customer_name: "Mia",
        status: "confirmed",
        start_minute: 840,
        end_minute: 900,
        ...booking,
      },
    ],
  } as unknown as UnifiedEvaluateRequest;
}

describe("bookings assigned to a therapist who is not available", () => {
  it("reports a therapist who is off shift", () => {
    const [found] = findOffShiftAssignments(request());
    expect(found).toMatchObject({ affected_booking_ids: ["1"], affected_staff_ids: ["ana"] });
    expect(found!.predicted_impact).toContain("14:00");
  });

  it("reports blocked time even during a shift", () => {
    const found = findOffShiftAssignments(
      request({
        shift_windows: [{ start_minute: 540, end_minute: 1260 }],
        blocked_windows: [{ start_minute: 840, end_minute: 870 }],
      })
    );
    expect(found[0]!.predicted_impact).toContain("blocked");
  });

  it.each([
    ["on shift", { shift_windows: [{ start_minute: 540, end_minute: 1260 }] }, {}],
    ["clocked in", { checked_in: true }, {}],
    ["already finished", {}, { status: "completed" }],
    ["without a therapist", {}, { therapist_id: null }],
  ])("says nothing when the booking is %s", (_name, therapist, booking) => {
    expect(findOffShiftAssignments(request(therapist, booking))).toEqual([]);
  });
});
