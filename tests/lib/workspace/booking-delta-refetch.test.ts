import { describe, expect, it } from "vitest";
import { bookingDeltaNeedsRefetch } from "@/lib/workspace/booking-delta-refetch";

const shown = { booking_date: "2027-01-02", staff_id: "ana", driver_id: null, resource_id: "r1" };
const delta = { id: "1", branchId: "b" };

describe("booking changes made on another computer", () => {
  it.each([
    ["another therapist", { staffId: "bea" }, true],
    ["another room", { resourceId: "r2" }, true],
    ["another day", { bookingDate: "2027-01-03" }, true],
    ["a named therapist", { staffId: "bea", staffName: "Bea" }, false],
    ["only a new status", { staffId: "ana", status: "in_progress" }, false],
    ["a removed room", { resourceId: null }, false],
  ])("%s", (_name, change, expected) => {
    expect(bookingDeltaNeedsRefetch(shown, { ...delta, ...change }, "2027-01-02")).toBe(expected);
  });

  it("loads a booking that moved onto the shown day, and ignores other days", () => {
    const moved = { ...delta, bookingDate: "2027-01-02", status: "confirmed" };
    expect(bookingDeltaNeedsRefetch(undefined, moved, "2027-01-02")).toBe(true);
    expect(bookingDeltaNeedsRefetch(undefined, moved, "2027-01-05")).toBe(false);
    expect(bookingDeltaNeedsRefetch(undefined, { ...moved, status: "cancelled" }, "2027-01-02")).toBe(false);
  });
});
