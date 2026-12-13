import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  refresh: vi.fn(),
  invalidate: vi.fn(),
  manual: vi.fn(),
  quick: vi.fn(),
}));
vi.mock("@/lib/attendance/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/attendance/queries")>()),
  getAttendanceActionContext: async () => ({
    branchId: "branch",
    branchName: "LOCAL",
    actorStaffId: "actor",
    role: "owner",
    canSwitchBranch: true,
  }),
  resolveAttendanceException: mocks.resolve,
  revalidateAttendanceSurfaces: mocks.refresh,
}));
vi.mock("@/lib/cache/cache-tags", () => ({ invalidateCrmWorkspace: mocks.invalidate }));
vi.mock("@/lib/optimization/auto-reevaluate", () => ({
  scheduleBranchOptimizationReevaluation: vi.fn(),
}));
vi.mock("@/lib/attendance/attendance-correction-service", () => ({
  applyAttendanceCorrection: mocks.manual,
  updateAttendanceRules: vi.fn(),
}));
vi.mock("@/lib/attendance/quick-fix-service", () => ({
  applyVerifiedQuickAttendanceFix: mocks.quick,
}));
import {
  resolveAttendanceExceptionAction,
  applyAttendanceCorrectionAction,
  quickFixAttendanceExceptionAction,
} from "@/app/(dashboard)/crm/attendance/actions";
import { AttendanceCorrectionError } from "@/lib/attendance/correction-outcome";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolve.mockResolvedValue({ resolved: true, message: "Resolution committed." });
  mocks.manual.mockResolvedValue({ message: "Correction committed." });
  mocks.quick.mockResolvedValue({ message: "Correction committed." });
});
describe("Attendance action follow-up boundary", () => {
  it.each(["refresh", "invalidation"])(
    "direct resolution reports commit when %s fails",
    async (path) => {
      (path === "refresh" ? mocks.refresh : mocks.invalidate).mockImplementationOnce(() => {
        throw new Error("follow-up down");
      });
      const form = new FormData();
      form.set("exceptionId", "issue");
      await expect(resolveAttendanceExceptionAction(form)).resolves.toMatchObject({
        ok: true,
        commitState: "committed",
        message: expect.stringMatching(/refresh failed after commit/i),
      });
      expect(mocks.resolve).toHaveBeenCalledOnce();
    }
  );
  it("keeps an unknown resolution transport outcome explicit and does not refresh or retry", async () => {
    mocks.resolve.mockRejectedValue(
      new AttendanceCorrectionError("unknown", "Inspect the saved record before retrying.")
    );
    const form = new FormData();
    form.set("exceptionId", "issue");
    await expect(resolveAttendanceExceptionAction(form)).resolves.toMatchObject({
      ok: false,
      commitState: "unknown",
    });
    expect(mocks.resolve).toHaveBeenCalledOnce();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it("manual correction and Quick Fix keep success after refresh failure", async () => {
    mocks.refresh.mockImplementation(() => {
      throw new Error("refresh down");
    });
    await expect(
      applyAttendanceCorrectionAction({ actionType: "correct_attendance_times" })
    ).resolves.toMatchObject({
      ok: true,
      message: expect.stringMatching(/committed.*refresh failed/i),
    });
    await expect(
      quickFixAttendanceExceptionAction({ exceptionId: "issue", mode: "sync_and_close" })
    ).resolves.toMatchObject({ ok: true, commitState: "committed" });
    expect(mocks.manual).toHaveBeenCalledOnce();
    expect(mocks.quick).toHaveBeenCalledOnce();
  });
});
