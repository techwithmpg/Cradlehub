import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getFrontDeskContext: vi.fn(async () => ({ branchId: "branch-1" })),
  completeDueServiceSessionsDetailedNow: vi.fn(
    async (): Promise<Array<{ booking_id: string; branch_id: string; completed_at: string }>> => [
      {
        booking_id: "due-booking-1",
        branch_id: "branch-1",
        completed_at: "2026-12-22T06:00:00Z",
      },
    ]
  ),
  dueRows: [] as Array<{ id: string; session_due_at: string }>,
  alertRows: [] as Array<Record<string, unknown>>,
  bookingRows: [] as Array<Record<string, unknown>>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/queries/crm-context", () => ({
  getFrontDeskContext: mocks.getFrontDeskContext,
}));
vi.mock("@/lib/attendance/queries", () => ({
  completeDueServiceSessionsDetailedNow: mocks.completeDueServiceSessionsDetailedNow,
}));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      if (table === "bookings") {
        const selectChain = {
          eq: () => selectChain,
          is: () => selectChain,
          not: () => selectChain,
          order: () => ({
            limit: async () => ({ data: mocks.dueRows, error: null }),
          }),
          in: async () => ({ data: mocks.bookingRows, error: null }),
        };
        return { select: () => selectChain };
      }
      if (table === "workspace_notifications") {
        const notifChain = {
          eq: () => notifChain,
          in: () => notifChain,
          gte: () => notifChain,
          order: () => ({
            limit: async () => ({ data: mocks.alertRows, error: null }),
          }),
        };
        return { select: () => notifChain };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

import { getCrmPaymentReadySnapshotAction } from "@/app/(dashboard)/crm/service-completion-actions";

describe("getCrmPaymentReadySnapshotAction auto-completion on due sessions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dueRows = [];
    mocks.alertRows = [];
    mocks.bookingRows = [];
  });

  it("triggers completeDueServiceSessionsDetailedNow when an active session has reached session_due_at", async () => {
    mocks.dueRows = [{ id: "due-booking-1", session_due_at: new Date(Date.now() - 1_000).toISOString() }];
    const result = await getCrmPaymentReadySnapshotAction();
    expect(result.ok).toBe(true);
    expect(mocks.completeDueServiceSessionsDetailedNow).toHaveBeenCalledOnce();
    expect(result.autoCompleted).toEqual([
      { bookingId: "due-booking-1", completedAt: "2026-12-22T06:00:00Z" },
    ]);
  });

  it("says when the next running service ends, without completing it early", async () => {
    mocks.dueRows = [
      { id: "running-1", session_due_at: new Date(Date.now() + 10 * 60_000).toISOString() },
    ];
    const result = await getCrmPaymentReadySnapshotAction();
    expect(mocks.completeDueServiceSessionsDetailedNow).not.toHaveBeenCalled();
    expect(result.nextCheckInMs).toBeGreaterThan(9 * 60_000);
    expect(result.nextCheckInMs).toBeLessThanOrEqual(10 * 60_000);
  });

  it("skips completeDueServiceSessionsDetailedNow when no active session is due", async () => {
    mocks.dueRows = [];
    const result = await getCrmPaymentReadySnapshotAction();
    expect(result.ok).toBe(true);
    expect(mocks.completeDueServiceSessionsDetailedNow).not.toHaveBeenCalled();
  });
});
