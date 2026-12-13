// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/app/(dashboard)/crm/attendance/actions", () => ({
  loadAttendanceHistoryAction: mocks.load,
}));
vi.mock("@/components/features/attendance/attendance-correction-modal", () => ({
  AttendanceCorrectionModal: () => null,
}));
import { AttendanceHistoryView } from "@/components/features/attendance/history/attendance-history-view";
import type { AttendanceWorkspaceData } from "@/lib/attendance/types";
const workspace = {
  branchId: "branch",
  businessDate: "2026-12-13",
  timezone: "Asia/Manila",
} as AttendanceWorkspaceData;
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function result(name: string, fromDate: string, toDate: string) {
  return {
    ok: true,
    data: {
      fromDate,
      toDate,
      corrections: [],
      records: [
        {
          id: name,
          staff_id: name,
          branch_id: "branch",
          staff_name: name,
          staff_type: "therapist",
          shift_date: toDate,
          checked_in_at: toDate + "T01:00:00Z",
          checked_out_at: toDate + "T02:00:00Z",
          status: "checked_out",
          attendance_status: "present",
          late_minutes: 0,
          worked_minutes: 60,
          attendance_policy_snapshot: {},
          clock_out_method: "qr",
          clock_out_confirmation_required: false,
        },
      ],
    },
  };
}
beforeEach(() => {
  mocks.load.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
describe("CRM History response ordering and loaded CSV range", () => {
  it("does not let an older request overwrite the newer applied range", async () => {
    const first = deferred(),
      second = deferred();
    mocks.load.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(<AttendanceHistoryView workspace={workspace} onRefresh={vi.fn()} />);
    await waitFor(() => expect(mocks.load).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: /Nov 30.*Dec 13|30 Nov.*13 Dec/ }));
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2));
    await act(async () => {
      second.resolve(result("Newer result", "2026-12-13", "2026-12-13"));
    });
    await act(async () => {
      first.resolve(result("Older result", "2026-11-30", "2026-12-13"));
    });
    expect(screen.getAllByText("Newer result").length).toBeGreaterThan(0);
    expect(screen.queryAllByText("Older result")).toHaveLength(0);
  });
  it("exports the validated loaded range when draft filters have changed", async () => {
    mocks.load.mockResolvedValue(result("Loaded staff", "2026-12-13", "2026-12-13"));
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      downloads.push(this.download);
    });
    URL.createObjectURL = vi.fn(() => "blob:attendance-test");
    URL.revokeObjectURL = vi.fn();
    render(<AttendanceHistoryView workspace={workspace} onRefresh={vi.fn()} />);
    await screen.findAllByText("Loaded staff");
    fireEvent.click(screen.getByRole("button", { name: /Nov 30.*Dec 13|30 Nov.*13 Dec/ }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-02" } });
    fireEvent.click(screen.getByRole("button", { name: /Export/ }));
    expect(downloads).toEqual(["attendance-2026-12-13-2026-12-13.csv"]);
    expect(mocks.load).toHaveBeenCalledOnce();
  });
});
