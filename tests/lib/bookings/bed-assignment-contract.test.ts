import { describe, expect, it } from "vitest";
import {
  bookingBedOptionsSchema,
  pickInitialBed,
  type BookingBedOption,
} from "@/lib/bookings/bed-assignment-contract";

const roomId = "00000000-0000-4000-8000-000000000001";

const first: BookingBedOption = {
  resourceId: roomId,
  bedId: "00000000-0000-4000-8000-000000000002",
  bedNumber: 1,
  available: false,
  isCurrent: false,
  reason: "reserved",
};

const second: BookingBedOption = {
  ...first,
  bedId: "00000000-0000-4000-8000-000000000003",
  bedNumber: 2,
  available: true,
  reason: null,
};

describe("Persistent bed selection", () => {
  it("automatically selects the available bed, not the reserved bed", () => {
    expect(pickInitialBed(
      [{ id: roomId, beds: [first, second] }],
      null,
      roomId
    )?.bedId).toBe(second.bedId);
  });

  it("preserves an existing bed identity", () => {
    expect(pickInitialBed(
      [{ id: roomId, beds: [{ ...first, isCurrent: true }, second] }],
      roomId,
      roomId
    )?.bedId).toBe(first.bedId);
  });

  it("does not silently change an existing assigned room", () => {
    expect(pickInitialBed(
      [{ id: roomId, beds: [second] }],
      "another-room",
      roomId
    )).toBeNull();
  });

  it("rejects duplicate bed identities", () => {
    expect(bookingBedOptionsSchema.safeParse(
      [first, first]
    ).success).toBe(false);
  });

  it("rejects conflicting current assignments", () => {
    expect(bookingBedOptionsSchema.safeParse([
      { ...first, isCurrent: true },
      { ...second, isCurrent: true },
    ]).success).toBe(false);
  });
});
