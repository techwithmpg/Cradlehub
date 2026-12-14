import { describe, expect, it } from "vitest";
import { assignStaffToWindows } from "@/lib/bookings/group-arrangement";

describe("group arrangements", () => {
  it("assigns simultaneous guests without a greedy dead end", () => {
    expect(
      assignStaffToWindows(
        [["a", "b"], ["a"]],
        [
          { start: 600, end: 660 },
          { start: 600, end: 660 },
        ]
      )
    ).toEqual(["b", "a"]);
  });
  it("allows sequential work using one qualified provider", () => {
    expect(
      assignStaffToWindows(
        [["a"], ["a"]],
        [
          { start: 600, end: 660 },
          { start: 660, end: 720 },
        ]
      )
    ).toEqual(["a", "a"]);
  });
  it("rejects overlapping staggered assignments and insufficient simultaneous capacity", () => {
    expect(
      assignStaffToWindows(
        [["a"], ["a"]],
        [
          { start: 600, end: 660 },
          { start: 659, end: 719 },
        ]
      )
    ).toBeNull();
  });
  it("does not replace an unavailable manual preference or confirm a partial group silently", () => {
    expect(
      assignStaffToWindows(
        [["a"], []],
        [
          { start: 600, end: 660 },
          { start: 660, end: 720 },
        ]
      )
    ).toBeNull();
  });
  it("rejects invalid windows", () => {
    expect(assignStaffToWindows([["a"]], [{ start: 600, end: 600 }])).toBeNull();
  });
});
