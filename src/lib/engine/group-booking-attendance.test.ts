import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { filterGroupBookingCandidatesByAttendance } from "./availability";

describe("group booking attendance policy", () => {
  const candidates = [{ staff_id: "present" }, { staff_id: "absent" }];
  const checkinQueue = new Map([["present", 1]]);

  it("excludes unclocked therapists from immediate group walk-ins", () => {
    expect(filterGroupBookingCandidatesByAttendance(candidates, checkinQueue, true))
      .toEqual([{ staff_id: "present" }]);
  });

  it("preserves future booking candidates regardless of current check-in", () => {
    expect(filterGroupBookingCandidatesByAttendance(candidates, checkinQueue, false))
      .toEqual(candidates);
  });
});
