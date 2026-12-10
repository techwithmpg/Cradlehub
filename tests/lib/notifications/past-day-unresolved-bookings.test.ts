import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  classifyPastDayBookingState,
  readPastDayUnresolvedBookings,
} from "@/lib/notifications/pending-booking-queue";

describe("Past-day December unresolved booking lifecycle (WP-09)", () => {
  it("classifies unresolved booking states without fabricating settlement or completion", () => {
    expect(
      classifyPastDayBookingState({
        status: "pending_crm_confirmation",
        payment_status: "unpaid",
        booking_progress_status: "not_started",
      })
    ).toBe("pending_unpaid");

    expect(
      classifyPastDayBookingState({
        status: "confirmed",
        payment_status: "unpaid",
        booking_progress_status: "in_progress",
      })
    ).toBe("started_uncompleted");

    expect(
      classifyPastDayBookingState({
        status: "in_progress",
        payment_status: "unpaid",
        booking_progress_status: "completed",
      })
    ).toBe("completed_unpaid");
  });

  it("queries only December onward past dates and excludes completed+paid or no_show records", async () => {
    const queryCalls: Array<{ op: string; col?: string; val?: unknown }> = [];
    const rows = [
      {
        id: "b1",
        booking_date: "2026-12-07",
        order_id: "ord-1",
        status: "pending_crm_confirmation",
        payment_status: "unpaid",
        booking_progress_status: "not_started",
        session_started_at: null,
        session_completed_at: null,
      },
      {
        id: "b2",
        booking_date: "2026-12-07",
        order_id: "ord-1",
        status: "pending_crm_confirmation",
        payment_status: "unpaid",
        booking_progress_status: "not_started",
        session_started_at: null,
        session_completed_at: null,
      },
      {
        id: "b3",
        booking_date: "2026-12-08",
        order_id: "ord-2",
        status: "confirmed",
        payment_status: "paid",
        booking_progress_status: "completed",
        session_started_at: null,
        session_completed_at: "2026-12-08T10:00:00Z",
      },
    ];

    const builder = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        queryCalls.push({ op: "eq", col, val });
        return builder;
      },
      gte: (col: string, val: unknown) => {
        queryCalls.push({ op: "gte", col, val });
        return builder;
      },
      lt: (col: string, val: unknown) => {
        queryCalls.push({ op: "lt", col, val });
        return builder;
      },
      in: (col: string, val: unknown) => {
        queryCalls.push({ op: "in", col, val });
        return builder;
      },
      order: () => builder,
      limit: () => Promise.resolve({ data: rows, error: null }),
    };

    const result = await readPastDayUnresolvedBookings({
      branchId: "branch-1",
      currentBusinessDate: "2026-12-10",
      admin: { from: () => builder } as never,
    });

    expect(queryCalls).toContainEqual({ op: "gte", col: "booking_date", val: "2026-12-01" });
    expect(queryCalls).toContainEqual({ op: "lt", col: "booking_date", val: "2026-12-10" });
    expect(result.count).toBe(2);
    expect(result.orderCount).toBe(1);
    expect(result.oldestDate).toBe("2026-12-07");
  });
});
