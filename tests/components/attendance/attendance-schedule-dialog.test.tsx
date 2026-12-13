// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/actions/crm-schedule-availability", () => ({
  upsertCrmScheduleOverrideAction: mocks.save,
}));
vi.mock("@/components/features/attendance/review/attendance-issue-summary", () => ({
  AttendanceIssueSummary: () => null,
}));
import { AttendanceScheduleDialog } from "@/components/features/attendance/review/attendance-schedule-dialog";
import { buildAttendanceReviewItems } from "@/lib/attendance/crm-review";
import type { AttendanceException, AttendanceWorkspaceData } from "@/lib/attendance/types";
const workspace = {
  branchId: "branch",
  branchName: "TEST",
  businessDate: "2026-12-13",
  dailyStaffStates: [],
  timezone: "Asia/Manila",
} as unknown as AttendanceWorkspaceData;
function item(date?: string) {
  return buildAttendanceReviewItems([
    {
      id: "issue",
      branch_id: "branch",
      staff_id: "staff",
      staff_name: "TEST staff",
      checkin_id: null,
      scan_event_id: "scan",
      exception_type: "unscheduled",
      metadata: date ? { attendanceBusinessDate: date } : {},
      status: "open",
      severity: "high",
      message: "Missing schedule",
      detected_at: "2026-12-13T01:00:00Z",
      resolved_at: null,
    } as AttendanceException,
  ])[0]!;
}
beforeEach(() => {
  mocks.save
    .mockReset()
    .mockResolvedValue({
      ok: true,
      message: "Schedule saved; missing departure remains in Review.",
    });
});
afterEach(cleanup);
describe("Affected-date schedule correction", () => {
  it("writes the historical affected date, not the current workspace date", async () => {
    render(
      <AttendanceScheduleDialog
        open
        onOpenChange={vi.fn()}
        data={workspace}
        item={item("2026-12-12")}
        scanEvent={null}
        onSaved={vi.fn()}
      />
    );
    fireEvent.change(screen.getByLabelText("Shift starts"), { target: { value: "09:00" } });
    fireEvent.change(screen.getByLabelText("Shift ends"), { target: { value: "18:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save one-day schedule" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ overrideDate: "2026-12-12", staffId: "staff", branchId: "branch" })
    );
  });
  it("blocks consequential correction when the affected date is not verified", () => {
    render(
      <AttendanceScheduleDialog
        open
        onOpenChange={vi.fn()}
        data={workspace}
        item={item()}
        scanEvent={null}
        onSaved={vi.fn()}
      />
    );
    const save = screen.getByRole("button", { name: "Save one-day schedule" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
