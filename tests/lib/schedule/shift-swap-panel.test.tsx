/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SWRConfig } from "swr";
import { StaffShiftSwapBar } from "@/components/features/staff-portal/shift-swap-panel";
import {
  getShiftSwapContextAction,
  requestPeerShiftSwapAction,
} from "@/lib/schedule/shift-swap-actions";
import type { ShiftSwapContextResult } from "@/lib/schedule/shift-coordination";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/schedule/shift-swap-actions", () => ({
  getShiftSwapContextAction: vi.fn(),
  requestPeerShiftSwapAction: vi.fn(),
  respondToPeerShiftSwapAction: vi.fn(),
}));

function context(date: string, ids = ["colleague-a", "colleague-b"]): ShiftSwapContextResult {
  return {
    ok: true,
    myStaffId: "staff",
    myName: "Staff",
    branchId: "branch",
    targetDate: date,
    myShift: {
      isWorking: true,
      windowsCount: 1,
      summary: "Shift " + date,
      startTime: "09:00",
      endTime: "17:00",
      shiftType: "regular",
      endsNextDay: false,
    },
    colleagues: ids.map((id) => ({
      id,
      fullName: id,
      staffType: null,
      systemRole: "staff",
      isWorkingThatDay: true,
      windowsCount: 1,
      shiftSummary: "09:00–17:00",
      startTime: "09:00",
      endTime: "17:00",
      shiftType: "regular",
      endsNextDay: false,
      hasActiveBooking: false,
    })),
    pendingSwaps: [],
  };
}

function mount(date = "2026-12-14") {
  const cache = new Map();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <SWRConfig value={{ provider: () => cache, dedupingInterval: 0, shouldRetryOnError: false }}>
      {children}
    </SWRConfig>
  );
  return render(<StaffShiftSwapBar selectedDate={date} />, { wrapper });
}

beforeEach(() => vi.resetAllMocks());
afterEach(() => cleanup());

describe("shift swap context lifecycle", () => {
  it("loads once and changes colleague without fetching the same context again", async () => {
    vi.mocked(getShiftSwapContextAction).mockResolvedValue(context("2026-12-14"));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Swap Shift" }));
    const select = await screen.findByRole("combobox");
    expect((select as HTMLSelectElement).value).toBe("colleague-a");
    fireEvent.change(select, { target: { value: "colleague-b" } });
    expect((select as HTMLSelectElement).value).toBe("colleague-b");
    expect(getShiftSwapContextAction).toHaveBeenCalledTimes(1);
  });

  it("ignores an older date response that completes after the selected date", async () => {
    let resolveOld!: (value: ShiftSwapContextResult) => void;
    vi.mocked(getShiftSwapContextAction)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          })
      )
      .mockResolvedValue(context("2026-12-15", ["new-colleague"]));
    const view = mount();
    await waitFor(() => expect(getShiftSwapContextAction).toHaveBeenCalledWith("2026-12-14"));
    view.rerender(<StaffShiftSwapBar selectedDate="2026-12-15" />);
    fireEvent.click(screen.getByRole("button", { name: "Swap Shift" }));
    await screen.findByRole("option", { name: /new-colleague/ });
    await act(async () => resolveOld(context("2026-12-14")));
    expect(screen.queryByRole("option", { name: /colleague-a/ })).toBeNull();
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("new-colleague");
  });

  it("refreshes after submitting the selected colleague and note", async () => {
    vi.mocked(getShiftSwapContextAction).mockResolvedValue(context("2026-12-14"));
    vi.mocked(requestPeerShiftSwapAction).mockResolvedValue({ ok: true, message: "Requested" });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Swap Shift" }));
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "colleague-b" } });
    fireEvent.change(screen.getByPlaceholderText(/Can we trade Friday/), {
      target: { value: "Please swap" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send Swap Request" }));
    await waitFor(() =>
      expect(requestPeerShiftSwapAction).toHaveBeenCalledWith({
        targetDate: "2026-12-14",
        colleagueStaffId: "colleague-b",
        note: "Please swap",
      })
    );
    await waitFor(() => expect(getShiftSwapContextAction).toHaveBeenCalledTimes(2));
  });

  it("shows a denied context and prevents submission", async () => {
    vi.mocked(getShiftSwapContextAction).mockResolvedValue({ ok: false, error: "Forbidden" });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Swap Shift" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Forbidden");
    expect(
      (screen.getByRole("button", { name: "Send Swap Request" }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(requestPeerShiftSwapAction).not.toHaveBeenCalled();
  });
});
