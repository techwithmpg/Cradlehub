import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ guarded: vi.fn(), rpc: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/attendance/queries", () => ({
  getAttendanceSettings: vi.fn(),
  getAttendanceSettingsReadOnly: vi.fn(),
}));
vi.mock("@/lib/attendance/quick-fix-service", () => ({
  applyVerifiedQuickAttendanceFix: mocks.guarded,
}));
import { applyAttendanceCorrection } from "@/lib/attendance/attendance-correction-service";
import type { AttendanceActionContext } from "@/lib/attendance/queries";
const ctx = { branchId: "branch", actorStaffId: "actor" } as AttendanceActionContext;
beforeEach(() => {
  vi.clearAllMocks();
});
describe("review acknowledgement evidence boundary", () => {
  it("keeps a genuine issue open when accepting its recorded state cannot clear the cause", async () => {
    mocks.guarded.mockRejectedValue(new Error("Cause remains unresolved"));
    await expect(
      applyAttendanceCorrection({
        ctx,
        input: {
          actionType: "accept_recorded_attendance",
          exceptionId: "issue",
          checkinId: "record",
          reason: "Reviewed original evidence",
        },
      })
    ).rejects.toThrow("Cause remains unresolved");
    expect(mocks.guarded).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ exceptionId: "issue", checkinId: "record", mode: "sync_and_close" })
    );
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("requires persisted invalid-scan evidence rather than using the legacy unconditional closure", async () => {
    mocks.guarded.mockResolvedValue({ message: "Persisted duplicate dismissed" });
    await expect(
      applyAttendanceCorrection({
        ctx,
        input: {
          actionType: "ignore_scan",
          exceptionId: "issue",
          reason: "Verified duplicate scan",
        },
      })
    ).resolves.toEqual({ message: "Persisted duplicate dismissed" });
    expect(mocks.guarded).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ mode: "dismiss_invalid" })
    );
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("refuses unlinked acknowledgement before any privileged call", async () => {
    await expect(
      applyAttendanceCorrection({
        ctx,
        input: { actionType: "accept_recorded_attendance", reason: "Reviewed" },
      })
    ).rejects.toThrow("original issue");
    expect(mocks.guarded).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
