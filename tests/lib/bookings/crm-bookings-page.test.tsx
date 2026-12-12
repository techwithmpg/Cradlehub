import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  admin: vi.fn(),
  schedule: vi.fn(),
  upcoming: vi.fn(),
  orderLines: vi.fn(),
  cash: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/queries/crm-context", () => ({ getFrontDeskContext: mocks.context }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/queries/bookings", () => ({
  getCrmBookingsCommandCenterRows: mocks.schedule,
  getCrmUpcomingBookings: mocks.upcoming,
  getCrmOrderServiceLines: mocks.orderLines,
  getDailyPaymentSummary: mocks.cash,
}));
vi.mock("@/lib/engine/slot-time", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/engine/slot-time")>()),
  getBranchBusinessDate: () => "2026-10-13",

}));
vi.mock("@/app/(dashboard)/crm/waitlist/actions", () => ({
  getWaitlistAction: vi.fn(async () => ({ ok: true, data: [] })),
}));
vi.mock("@/app/(dashboard)/manager/bookings/actions", () => ({
  updateBookingPaymentAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/crm/bookings/actions", () => ({ confirmBookingPaymentAction: vi.fn() }));
vi.mock("@/components/features/bookings/crm-bookings-view", () => ({
  CrmBookingsView: () => null,
}));
vi.mock("@/components/features/dashboard/retained-workspace-provider", () => ({
  RetainedWorkspaceModule: () => null,
}));

import CrmBookingsPage from "@/app/(dashboard)/crm/bookings/page";

function waitlistQuery() {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({
      data: [],
      error: null,
    }),
  };
}
function adminLookup(row: { booking_date: string; branch_id: string } | null) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn(async () => ({ data: row, error: null })),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  mocks.admin.mockReturnValue({
    from: vi.fn((table: string) =>
      table === "waitlist_requests"
        ? waitlistQuery()
        : query
    ),
  });
  return query;
}

describe("CRM Bookings date context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.context.mockResolvedValue({ branchId: "branch-a", branchName: "Main", role: "crm" });
    mocks.schedule.mockResolvedValue([]);
    mocks.upcoming.mockResolvedValue([]);
    mocks.orderLines.mockResolvedValue([]);
    mocks.cash.mockResolvedValue(null);
    adminLookup(null);
  });

  it("resolves a notification booking ID to its actual same-branch date", async () => {
    const query = adminLookup({ booking_date: "2026-10-16", branch_id: "branch-a" });
    const page = await CrmBookingsPage({
      searchParams: Promise.resolve({ bookingId: "future-1" }),
    });
    expect(query.eq).toHaveBeenCalledWith("branch_id", "branch-a");
    expect(mocks.schedule).toHaveBeenCalledWith("branch-a", "2026-10-16");
    expect(page.props.children.props.initialData.date).toBe("2026-10-16");
  });

  it("does not resolve a cross-branch booking date", async () => {
    adminLookup({ booking_date: "2026-10-16", branch_id: "branch-b" });
    await expect(
      CrmBookingsPage({ searchParams: Promise.resolve({ bookingId: "outside" }) })
    ).rejects.toThrow("unavailable for this branch");
    expect(mocks.schedule).not.toHaveBeenCalled();
  });

  it("loads multi-date Upcoming from the branch business date", async () => {
    await CrmBookingsPage({
      searchParams: Promise.resolve({ tab: "upcoming", date: "2026-10-11" }),
    });
    expect(mocks.upcoming).toHaveBeenCalledWith("branch-a", "2026-10-13");
    expect(mocks.schedule).not.toHaveBeenCalled();
  });

  it("loads every sibling for an upcoming order and uses parent financial values", async () => {
    mocks.upcoming.mockResolvedValue([
      { id: "line-1", order_id: "order-1", booking_date: "2026-10-16", status: "confirmed" },
    ]);
    mocks.orderLines.mockResolvedValue([
      { id: "line-1", order_id: "order-1", booking_date: "2026-10-16", status: "confirmed" },
      { id: "line-2", order_id: "order-1", booking_date: "2026-10-16", status: "completed" },
    ]);
    mocks.admin.mockReturnValue({
      from: vi.fn((table: string) => {
        if (table === "waitlist_requests") {
          return waitlistQuery();
        }

        const query = {
          select: vi.fn(),
          in: vi.fn(async () =>
            table === "booking_orders"
              ? { data: [{ id: "order-1", metadata: { total_amount: 2400 } }], error: null }
              : {
                  data: [
                    {
                      order_id: "order-1",
                      total_payable: 2400,
                      net_allocated: 800,
                      payment_state: "partial",
                    },
                  ],
                  error: null,
                }
          ),
        };
        query.select.mockReturnValue(query);
        return query;
      }),
    });
    const page = await CrmBookingsPage({ searchParams: Promise.resolve({ tab: "upcoming" }) });
    expect(mocks.orderLines).toHaveBeenCalledWith("branch-a", ["order-1"]);
    expect(page.props.children.props.initialData.bookings).toEqual([
      expect.objectContaining({ id: "line-1", order_total_amount: 2400, order_amount_paid: 800 }),
      expect.objectContaining({ id: "line-2", order_total_amount: 2400, order_amount_paid: 800 }),
    ]);
  });

  it("keeps an exact future deep link visible beyond the Upcoming window", async () => {
    adminLookup({ booking_date: "2026-10-30", branch_id: "branch-a" });
    mocks.schedule.mockResolvedValue([
      {
        id: "far-future",
        booking_date: "2026-10-30",
        status: "confirmed",
        booking_progress_status: "not_started",
      },
    ]);
    const page = await CrmBookingsPage({
      searchParams: Promise.resolve({ tab: "upcoming", bookingId: "far-future" }),
    });
    expect(mocks.upcoming).toHaveBeenCalledWith("branch-a", "2026-10-13");
    expect(mocks.schedule).toHaveBeenCalledWith("branch-a", "2026-10-30");
    expect(page.props.children.props.initialData.bookings).toContainEqual(
      expect.objectContaining({ id: "far-future" })
    );
    expect(page.props.children.props.initialData.selectedOutsideWindow).toBe(true);
  });
});
