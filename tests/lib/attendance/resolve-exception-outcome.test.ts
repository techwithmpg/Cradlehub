import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  source: vi.fn(),
  alerts: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.refresh }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: mocks.rpc,
    from: () => {
      const q = {
        select: vi.fn(),
        eq: vi.fn(),
        lte: vi.fn(),
        order: vi.fn(),
        limit: vi.fn(),
        maybeSingle: mocks.source,
      };
      for (const method of [q.select, q.eq, q.lte, q.order, q.limit]) method.mockReturnValue(q);
      return q;
    },
  }),
}));
vi.mock("@/lib/notifications/shared-resolution", () => ({
  resolveClosedAttendanceExceptionAlerts: mocks.alerts,
}));
import { resolveAttendanceException } from "@/lib/attendance/queries";
import type { AttendanceActionContext } from "@/lib/attendance/queries";
const ctx = { branchId: "branch", actorStaffId: "actor" } as AttendanceActionContext;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.source.mockImplementation(async () => ({
    data: {
      id: "issue",
      staff_id: "staff",
      checkin_id: "record",
      metadata: {},
      test_mode_enabled: false,
    },
    error: null,
  }));
  mocks.rpc.mockResolvedValue({
    data: { success: true, resolvedExceptionIds: ["issue"] },
    error: null,
  });
  mocks.alerts.mockResolvedValue({ complete: true });
});
describe("direct exception resolution commit boundary", () => {
  it.each(["throws", "incomplete"])("retains confirmed commit when follow-up %s", async (mode) => {
    if (mode === "throws") mocks.alerts.mockRejectedValue(new Error("notification down"));
    else mocks.alerts.mockResolvedValue({ complete: false });
    await expect(resolveAttendanceException({ ctx, exceptionId: "issue" })).resolves.toMatchObject({
      resolved: true,
      message: expect.stringMatching(/committed.*follow-up/i),
    });
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });
  it("does not claim rollback on lost transport response", async () => {
    mocks.rpc.mockRejectedValue(new Error("socket reset"));
    await expect(resolveAttendanceException({ ctx, exceptionId: "issue" })).rejects.toMatchObject({
      commitState: "unknown",
    });
    expect(mocks.alerts).not.toHaveBeenCalled();
  });
  it("reports server transaction rollback without resolving alerts", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "P0001" } });
    await expect(resolveAttendanceException({ ctx, exceptionId: "issue" })).rejects.toMatchObject({
      commitState: "rolled_back",
    });
    expect(mocks.alerts).not.toHaveBeenCalled();
  });
  it("keeps a committed but incomplete receipt distinct from verified source resolution", async () => {
    mocks.rpc.mockResolvedValue({ data: { success: true, resolvedExceptionIds: [] }, error: null });
    await expect(resolveAttendanceException({ ctx, exceptionId: "issue" })).resolves.toMatchObject({
      resolved: false,
      message: expect.stringMatching(/commit confirmed/i),
    });
    expect(mocks.alerts).not.toHaveBeenCalled();
  });
});
