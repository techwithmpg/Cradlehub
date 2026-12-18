import { describe, expect, it } from "vitest";
import { assignResourceWindows } from "@/lib/bookings/resource-window-allocation";
const windows = [
  { start: 600, end: 660 },
  { start: 600, end: 660 },
];
describe("group room arrangement", () => {
  it("preserves the only compatible room for a guest rather than making a greedy dead end", () => {
    expect(
      assignResourceWindows({
        candidates: [["a", "b"], ["a"]],
        windows,
        capacities: new Map([
          ["a", 1],
          ["b", 1],
        ]),
        existing: [],
      })
    ).toEqual(["b", "a"]);
  });
  it("allows a shared capacity-two room", () => {
    expect(
      assignResourceWindows({
        candidates: [["a"], ["a"]],
        windows,
        capacities: new Map([["a", 2]]),
        existing: [],
      })
    ).toEqual(["a", "a"]);
  });
  it("counts peak occupancy rather than summing non-concurrent historical reservations", () => {
    expect(
      assignResourceWindows({
        candidates: [["a"]],
        windows: [{ start: 600, end: 720 }],
        capacities: new Map([["a", 2]]),
        existing: [
          { resourceId: "a", start: 600, end: 660 },
          { resourceId: "a", start: 660, end: 720 },
        ],
      })
    ).toEqual(["a"]);
  });
  it("blocks capacity overflow and respects turnover buffers carried in the windows", () => {
    expect(
      assignResourceWindows({
        candidates: [["a"], ["a"]],
        windows: [
          { start: 600, end: 670 },
          { start: 660, end: 720 },
        ],
        capacities: new Map([["a", 1]]),
        existing: [],
      })
    ).toBeNull();
  });
});
