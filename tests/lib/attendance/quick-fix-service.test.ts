import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  filters: [] as unknown[][],
  issue: {} as Record<string, unknown>,
  scan: {} as Record<string, unknown>,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: mocks.from, rpc: mocks.rpc }),
}));
vi.mock("@/lib/attendance/queries", () => ({
  getAttendanceSettingsReadOnly: async () => ({ test_mode_enabled: false }),
}));
import { applyVerifiedQuickAttendanceFix } from "@/lib/attendance/quick-fix-service";
const ctx = {
  branchId: "branch",
  branchName: "TEST",
  actorStaffId: "actor",
  role: "crm",
  canSwitchBranch: false,
};
beforeEach(() => {
  mocks.filters.length = 0;
  mocks.rpc
    .mockReset()
    .mockResolvedValue({ data: { success: true, message: "committed" }, error: null });
  mocks.issue = {
    id: "issue",
    staff_id: "staff",
    checkin_id: "record",
    scan_event_id: "scan",
    latest_scan_event_id: "scan",
    metadata: {},
    status: "open",
  };
  mocks.scan = {
    id: "scan",
    created_at: "2026-12-13T01:00:01Z",
    metadata: { scannedAt: "2026-12-13T01:00:00Z" },
    checkin_id: "record",
    scan_type: "attendance",
  };
  mocks.from.mockImplementation((table: string) => {
    const q = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: async () => ({
        data: table === "attendance_exceptions" ? mocks.issue : mocks.scan,
        error: null,
      }),
    };
    q.select.mockReturnValue(q);
    q.eq.mockImplementation((...args: unknown[]) => {
      mocks.filters.push([table, ...args]);
      return q;
    });
    return q;
  });
});
describe("Evidence-validated Quick Fix P0 regressions", () => {
  it("uses authoritative scope and original scan rather than the current time", async () => {
    await expect(
      applyVerifiedQuickAttendanceFix(ctx, { exceptionId: "issue", mode: "confirm_clock_in" })
    ).resolves.toEqual({ message: "committed" });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "apply_attendance_evidence_correction",
      expect.objectContaining({
        p_branch_id: "branch",
        p_staff_id: "staff",
        p_checkin_id: "record",
        p_actor_staff_id: "actor",
        p_scan_at: "2026-12-13T01:00:00Z",
        p_is_test: false,
      })
    );
    expect(mocks.filters).toContainEqual(["qr_scan_events", "branch_id", "branch"]);
    expect(mocks.filters).toContainEqual(["qr_scan_events", "staff_id", "staff"]);
    expect(mocks.filters).toContainEqual(["attendance_exceptions", "is_test", false]);
  });
  it.each([{ staffId: "other" }, { checkinId: "other" }])(
    "rejects mismatched supplied identifiers %o",
    async (ids) => {
      await expect(
        applyVerifiedQuickAttendanceFix(ctx, {
          exceptionId: "issue",
          mode: "sync_and_close",
          ...ids,
        })
      ).rejects.toThrow(/identifiers/);
      expect(mocks.rpc).not.toHaveBeenCalled();
    }
  );
  it("never invents a clock-out time when original evidence is absent", async () => {
    mocks.scan.metadata = {};
    await expect(
      applyVerifiedQuickAttendanceFix(ctx, { exceptionId: "issue", mode: "confirm_clock_out" })
    ).rejects.toThrow(/original/);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("rejects ambiguous repeated scans", async () => {
    mocks.issue.latest_scan_event_id = "other";
    await expect(
      applyVerifiedQuickAttendanceFix(ctx, { exceptionId: "issue", mode: "confirm_clock_in" })
    ).rejects.toThrow(/ambiguous/);
  });
  it("rejects a client timestamp that disagrees with the original scan", async () => {
    await expect(
      applyVerifiedQuickAttendanceFix(ctx, {
        exceptionId: "issue",
        mode: "confirm_clock_in",
        scanTimeIso: "2026-12-13T02:00:00Z",
      })
    ).rejects.toThrow(/timestamp/);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("does not suppress a failed correction or report that its exception was resolved", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "XX000" } });
    await expect(
      applyVerifiedQuickAttendanceFix(ctx, { exceptionId: "issue", mode: "sync_and_close" })
    ).rejects.toMatchObject({ commitState: "rolled_back" });
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });
  it("reports the missing guarded database migration without an unsafe legacy fallback", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    await expect(
      applyVerifiedQuickAttendanceFix(ctx, { exceptionId: "issue", mode: "sync_and_close" })
    ).rejects.toThrow(/separate database approval/);
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });
  it("does not claim rollback after a lost RPC transport response", async () => {
    mocks.rpc.mockRejectedValue(new Error("connection reset"));
    await expect(
      applyVerifiedQuickAttendanceFix(ctx, { exceptionId: "issue", mode: "sync_and_close" })
    ).rejects.toMatchObject({
      commitState: "unknown",
      message: expect.stringMatching(/inspect.*before retrying/i),
    });
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });
});
