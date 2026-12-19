import "server-only";

import {
  createAttendanceScanFeedFallback,
  getRecentAttendanceScanFeed,
} from "@/lib/attendance/recent-scans";
import {
  getOwnerOverviewDashboardData,
  requireOwnerOverviewAccess,
} from "@/lib/queries/owner-dashboard";
import { getDashboardLocalDate } from "@/lib/owner/dashboard";
import { BRANCH_TIMEZONE } from "@/lib/engine/slot-time";
import type { OwnerOverviewWorkspacePayload } from "@/components/features/owner/dashboard/owner-overview-workspace-data";

async function loadAttendanceFeed(selectedDate: string) {
  return getRecentAttendanceScanFeed({
    workspace: "owner",
    selectedDate,
    maxItems: 5,
  }).catch(() =>
    createAttendanceScanFeedFallback({
      workspace: "owner",
      selectedDate,
      error: "Attendance activity could not be refreshed.",
    })
  );
}

export async function loadOwnerOverviewWorkspaceData(
  now = new Date()
): Promise<OwnerOverviewWorkspacePayload> {
  // The admin-backed feed must not start before Owner authorization succeeds.
  await requireOwnerOverviewAccess();
  const selectedDate = getDashboardLocalDate(now, BRANCH_TIMEZONE);
  const dashboardPromise = getOwnerOverviewDashboardData(now);
  const attendancePromise = loadAttendanceFeed(selectedDate);
  const [data, attendanceScanFeed] = await Promise.all([dashboardPromise, attendancePromise]);

  return {
    data,
    attendanceScanFeed,
  };
}
