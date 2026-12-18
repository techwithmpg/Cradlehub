import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { groupHomeServiceCommitments } from "@/lib/bookings/dispatch-conflict";
const line = (id: string, start: string, end: string, order = "order-a", place = "same-place") => ({
  id,
  order_id: order,
  start_time: start,
  end_time: end,
  status: "confirmed",
  hold_expires_at: null,
  metadata: { home_service_address: { place_id: place } },
});
describe("Home Service visit capacity", () => {
  it("counts guests and sequential service lines in one verified visit once", () => {
    expect(
      groupHomeServiceCommitments([
        line("1", "10:00", "11:00"),
        line("2", "11:00", "12:00"),
        line("3", "10:00", "11:30"),
      ])
    ).toMatchObject([{ start_time: "10:00", end_time: "12:00" }]);
  });
  it("preserves unrelated visits and conflicting destinations as separate commitments", () => {
    expect(
      groupHomeServiceCommitments([
        line("1", "10:00", "11:00"),
        line("2", "10:00", "11:00", "other-order"),
        line("3", "10:00", "11:00", "order-a", "other-place"),
      ])
    ).toHaveLength(3);
  });
  it("does not infer pooling when destinations are unknown", () => {
    expect(
      groupHomeServiceCommitments([
        { ...line("1", "10:00", "11:00"), metadata: null },
        { ...line("2", "10:00", "11:00"), metadata: null },
      ])
    ).toHaveLength(2);
  });
});
