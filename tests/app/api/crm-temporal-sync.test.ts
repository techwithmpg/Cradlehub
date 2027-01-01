import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCrmApiContext: vi.fn(),
  createClient: vi.fn(),
  getBranchBusinessDate: vi.fn(() => "2026-12-20"),
  getCrmBookingsOperationalData: vi.fn(),
  getDailySchedule: vi.fn(),
  getManagerDashboardStats: vi.fn(),
  getCrmReadiness: vi.fn(),
  getSchedulingRules: vi.fn(),
  getDispatchData: vi.fn(),
  getAttendanceWorkspaceData: vi.fn(),
  loadCrmCashFlowWorkspaceData: vi.fn(),
  loadCrmCustomersWorkspaceData: vi.fn(),
  getCrmTodayOperationalData: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/get-api-context", () => ({
  getCrmApiContext: mocks.getCrmApiContext,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));
vi.mock("@/lib/engine/slot-time", () => ({
  getBranchBusinessDate: mocks.getBranchBusinessDate,
}));
vi.mock("@/lib/logger", () => ({
  logError: mocks.logError,
}));
vi.mock("@/lib/queries/crm-bookings-operational", () => ({
  getCrmBookingsOperationalData: mocks.getCrmBookingsOperationalData,
}));
vi.mock("@/lib/queries/schedule", () => ({
  getDailySchedule: mocks.getDailySchedule,
}));
vi.mock("@/lib/queries/bookings", () => ({
  getManagerDashboardStats: mocks.getManagerDashboardStats,
}));
vi.mock("@/lib/queries/crm-readiness", () => ({
  getCrmReadiness: mocks.getCrmReadiness,
}));
vi.mock("@/lib/scheduling/rules/get-scheduling-rules", () => ({
  getSchedulingRules: mocks.getSchedulingRules,
}));
vi.mock("@/lib/queries/dispatch-queries", () => ({
  getDispatchData: mocks.getDispatchData,
}));
vi.mock("@/lib/attendance/queries", () => ({
  getAttendanceWorkspaceData: mocks.getAttendanceWorkspaceData,
}));
vi.mock("@/lib/queries/crm-cash-flow-workspace", () => ({
  loadCrmCashFlowWorkspaceData: mocks.loadCrmCashFlowWorkspaceData,
}));
vi.mock("@/lib/queries/crm-customers-workspace", () => ({
  loadCrmCustomersWorkspaceData: mocks.loadCrmCustomersWorkspaceData,
}));
vi.mock("@/lib/queries/crm-today-operational", () => ({
  getCrmTodayOperationalData: mocks.getCrmTodayOperationalData,
}));

import { GET } from "@/app/api/crm/temporal-sync/route";

function createQueryChain(rows: unknown[]) {
  const chain = {
    select: vi.fn(),
    eq: vi.fn(),
    gte: vi.fn(),
    order: vi.fn(),
    limit: vi.fn().mockResolvedValue({ data: rows, error: null }),
  };
  chain.select.mockReturnValue(chain);
  chain.eq.mockReturnValue(chain);
  chain.gte.mockReturnValue(chain);
  chain.order.mockReturnValue(chain);
  return chain;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCrmApiContext.mockResolvedValue({
    ok: true,
    context: {
      userId: "user-1",
      staffId: "staff-1",
      branchId: "branch-1",
      branchName: "Bacolod Main",
      role: "crm",
    },
  });
});

describe("GET /api/crm/temporal-sync", () => {
  it("fails closed with 401 when unauthenticated", async () => {
    mocks.getCrmApiContext.mockResolvedValue({
      ok: false,
      status: 401,
      error: "Unauthorized",
    });

    const res = await GET(new NextRequest("http://localhost:3000/api/crm/temporal-sync"));
    expect(res.status).toBe(401);
  });

  it("returns only incremental delta changes since watermark and flags affected modules", async () => {
    const bookingsRows = [
      {
        id: "booking-1",
        branch_id: "branch-1",
        booking_date: "2026-12-20",
        order_id: null,
        status: "confirmed",
        booking_progress_status: "checked_in",
        payment_status: "paid",
        payment_method: "gcash",
        amount_paid: 1500,
        staff_id: "staff-2",
        driver_id: null,
        resource_id: "room-1",
        start_time: "10:00",
        end_time: "11:00",
        delivery_type: "in_spa",
        updated_at: "2026-12-20T04:10:00.000Z",
      },
    ];
    const fromMap: Record<string, ReturnType<typeof createQueryChain>> = {
      bookings: createQueryChain(bookingsRows),
      workflow_tasks: createQueryChain([]),
      staff_shift_checkins: createQueryChain([]),
      financial_transactions: createQueryChain([]),
      booking_orders: createQueryChain([]),
    };
    mocks.createClient.mockResolvedValue({
      from: vi.fn((table: string) => fromMap[table] ?? createQueryChain([])),
    });

    const since = new Date(Date.now() - 60_000).toISOString();
    const res = await GET(
      new NextRequest(
        `http://localhost:3000/api/crm/temporal-sync?date=2026-12-20&since=${encodeURIComponent(since)}`
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mode).toBe("delta");
    expect(body.changes.bookings).toHaveLength(1);
    expect(body.staleModules).toEqual(["crm-work-queue", "crm-bookings", "crm-schedule", "crm-customers"]);
  });

  it("bootstraps requested CRM modules concurrently when ?bootstrap=1", async () => {
    mocks.createClient.mockResolvedValue({ from: vi.fn() });
    mocks.getCrmBookingsOperationalData.mockResolvedValue({
      branchId: "branch-1",
      bookings: [{ id: "b-1" }],
    });
    mocks.loadCrmCashFlowWorkspaceData.mockResolvedValue({
      payload: {
        request: { date: "2026-12-20" },
        data: { branchId: "branch-1" },
      },
    });

    const res = await GET(
      new NextRequest(
        "http://localhost:3000/api/crm/temporal-sync?bootstrap=1&date=2026-12-20&modules=bookings,cash-flow"
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mode).toBe("bootstrap");
    expect(body.modules).toEqual([
      {
        moduleId: "crm-bookings",
        requestKey: "2026-12-20:daily",
        payload: { branchId: "branch-1", bookings: [{ id: "b-1" }] },
      },
      {
        moduleId: "crm-cash-flow",
        requestKey: "/crm/cash-flow?date=2026-12-20",
        payload: {
          request: { date: "2026-12-20" },
          data: { branchId: "branch-1" },
        },
      },
    ]);
  });
});
