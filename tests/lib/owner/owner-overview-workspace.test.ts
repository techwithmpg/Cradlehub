import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  getDashboard: vi.fn(),
  requireAccess: vi.fn(),
  getAttendance: vi.fn(),
  fallbackAttendance: vi.fn(),
}));

vi.mock("@/lib/queries/owner-dashboard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/queries/owner-dashboard")>();
  return {
    ...actual,
    getOwnerOverviewDashboardData: mocks.getDashboard,
    requireOwnerOverviewAccess: mocks.requireAccess,
  };
});

vi.mock("@/lib/attendance/recent-scans", () => ({
  getRecentAttendanceScanFeed: mocks.getAttendance,
  createAttendanceScanFeedFallback: mocks.fallbackAttendance,
}));

import { loadOwnerOverviewWorkspaceData } from "@/lib/queries/owner-overview-workspace";
import { OwnerDashboardAccessError } from "@/lib/queries/owner-dashboard";

const dashboard = {
  ownerName: "Owner",
  today: "2026-10-18",
};

const feed = {
  selectedDate: "2026-10-18",
  timezone: "Asia/Manila",
  items: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getDashboard.mockResolvedValue(dashboard);
  mocks.requireAccess.mockResolvedValue(undefined);
  mocks.getAttendance.mockResolvedValue(feed);
  mocks.fallbackAttendance.mockReturnValue({
    ...feed,
    error: "Attendance activity could not be refreshed.",
  });
});

describe("PERF-9A Owner Overview authoritative loader", () => {
  it("starts the dashboard and attendance feed together after Owner access and accepts no branch input", async () => {
    let finishDashboard: ((value: typeof dashboard) => void) | undefined;
    mocks.getDashboard.mockImplementation(
      () => new Promise<typeof dashboard>((resolve) => { finishDashboard = resolve; })
    );

    const resultPromise = loadOwnerOverviewWorkspaceData(new Date("2026-10-18T04:00:00Z"));

    await vi.waitFor(() => {
      expect(mocks.requireAccess).toHaveBeenCalledTimes(1);
      expect(mocks.getDashboard).toHaveBeenCalledTimes(1);
      expect(mocks.getAttendance).toHaveBeenCalledTimes(1);
    });
    expect(mocks.getAttendance).toHaveBeenCalledWith({
      workspace: "owner",
      selectedDate: "2026-10-18",
      maxItems: 5,
    });

    finishDashboard?.(dashboard);
    await expect(resultPromise).resolves.toEqual({
      data: dashboard,
      attendanceScanFeed: feed,
    });
  });

  it("preserves the existing attendance fallback instead of failing the whole dashboard", async () => {
    mocks.getAttendance.mockRejectedValue(new Error("attendance unavailable"));

    const result = await loadOwnerOverviewWorkspaceData(new Date("2026-10-18T04:00:00Z"));

    expect(mocks.fallbackAttendance).toHaveBeenCalledWith({
      workspace: "owner",
      selectedDate: "2026-10-18",
      error: "Attendance activity could not be refreshed.",
    });
    expect(result.attendanceScanFeed.error).toBe(
      "Attendance activity could not be refreshed."
    );
  });

  it("propagates Owner access failures before dashboard or attendance data is requested", async () => {
    mocks.requireAccess.mockRejectedValue(
      new OwnerDashboardAccessError("/login", "Owner access required")
    );

    await expect(loadOwnerOverviewWorkspaceData()).rejects.toBeInstanceOf(
      OwnerDashboardAccessError
    );
    expect(mocks.getDashboard).not.toHaveBeenCalled();
    expect(mocks.getAttendance).not.toHaveBeenCalled();
  });
});
