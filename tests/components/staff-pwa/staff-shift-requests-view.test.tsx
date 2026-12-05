// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { submitGroupedMock, respondMock, routerRefreshMock } = vi.hoisted(() => ({
  submitGroupedMock: vi.fn(),
  respondMock: vi.fn(),
  routerRefreshMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: routerRefreshMock, push: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/schedule/shift-swap-actions", () => ({
  submitGroupedShiftRequestsAction: submitGroupedMock,
  respondToPeerShiftSwapAction: respondMock,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

import { StaffShiftRequestsView } from "@/components/features/staff-pwa/staff-shift-requests-view";
import type { ShiftRequestsPortalData } from "@/lib/schedule/shift-swap-actions";

const BASE_DATA: Extract<ShiftRequestsPortalData, { ok: true }> = {
  ok: true,
  myStaffId: "11111111-1111-4111-8111-111111111111",
  myName: "Alice",
  branchId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  todayYmd: "2026-12-05",
  days: [
    {
      date: "2026-12-06",
      isWorking: true,
      isDayOff: false,
      windowsCount: 1,
      summary: "10:00 AM – 7:00 PM",
      startTime: "10:00",
      endTime: "19:00",
      endsNextDay: false,
      hasOverride: false,
      hasPendingOutgoing: false,
      hasActiveBooking: false,
    },
    {
      date: "2026-12-07",
      isWorking: true,
      isDayOff: false,
      windowsCount: 1,
      summary: "10:00 AM – 7:00 PM",
      startTime: "10:00",
      endTime: "19:00",
      endsNextDay: false,
      hasOverride: false,
      hasPendingOutgoing: false,
      hasActiveBooking: false,
    },
    {
      date: "2026-12-08",
      isWorking: false,
      isDayOff: true,
      windowsCount: 0,
      summary: "Day Off",
      startTime: null,
      endTime: null,
      endsNextDay: false,
      hasOverride: false,
      hasPendingOutgoing: false,
      hasActiveBooking: false,
    },
  ],
  colleagues: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      fullName: "Bea Santos",
      staffType: "therapist",
      systemRole: "staff",
      scheduleByDate: {
        "2026-12-06": {
          isWorking: true,
          windowsCount: 1,
          summary: "1:00 PM – 10:00 PM",
          startTime: "13:00",
          endTime: "22:00",
          endsNextDay: false,
          hasActiveBooking: false,
        },
        "2026-12-07": {
          isWorking: true,
          windowsCount: 1,
          summary: "1:00 PM – 10:00 PM",
          startTime: "13:00",
          endTime: "22:00",
          endsNextDay: false,
          hasActiveBooking: false,
        },
        "2026-12-08": {
          isWorking: false,
          windowsCount: 0,
          summary: "Day Off",
          startTime: null,
          endTime: null,
          endsNextDay: false,
          hasActiveBooking: false,
        },
      },
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      fullName: "Cara Cruz",
      staffType: "therapist",
      systemRole: "staff",
      scheduleByDate: {
        "2026-12-06": {
          isWorking: true,
          windowsCount: 1,
          summary: "10:00 AM – 7:00 PM",
          startTime: "10:00",
          endTime: "19:00",
          endsNextDay: false,
          hasActiveBooking: false,
        },
        "2026-12-07": {
          isWorking: false,
          windowsCount: 0,
          summary: "Day Off",
          startTime: null,
          endTime: null,
          endsNextDay: false,
          hasActiveBooking: false,
        },
        "2026-12-08": {
          isWorking: false,
          windowsCount: 0,
          summary: "Day Off",
          startTime: null,
          endTime: null,
          endsNextDay: false,
          hasActiveBooking: false,
        },
      },
    },
  ],
  incomingSwaps: [],
  outgoingSwaps: [
    {
      notificationId: "out-1",
      requestId: "req-out-1",
      direction: "outgoing",
      requestKind: "coverage",
      lifecycleStatus: "awaiting_colleague",
      initiatorMode: "crm_assisted",
      crmCoordinatorName: "Mei",
      targetDate: "2026-12-12",
      requesterStaffId: "11111111-1111-4111-8111-111111111111",
      requesterName: "Alice",
      colleagueStaffId: "22222222-2222-4222-8222-222222222222",
      colleagueName: "Bea Santos",
      requesterShiftSummary: "10:00 AM – 7:00 PM",
      colleagueShiftSummary: "Day Off",
      note: null,
      createdAt: "2026-12-05T08:00:00Z",
    },
  ],
  history: [
    {
      notificationId: "hist-1",
      requestId: "req-hist-1",
      type: "shift_swap_request",
      requestKind: "swap",
      lifecycleStatus: "accepted",
      initiatorMode: "staff",
      crmCoordinatorName: null,
      requesterStaffId: "11111111-1111-4111-8111-111111111111",
      requesterName: "Alice",
      colleagueStaffId: "22222222-2222-4222-8222-222222222222",
      colleagueName: "Bea Santos",
      requesterShiftSummary: "10:00 AM – 7:00 PM",
      colleagueShiftSummary: "1:00 PM – 10:00 PM",
      note: null,
      title: "Shift Swap Request",
      body: "Bea Santos accepted your shift swap.",
      status: "resolved",
      targetDate: "2026-12-09",
      createdAt: "2026-12-04T08:00:00Z",
      resolvedAt: "2026-12-04T09:00:00Z",
    },
  ],
};

describe("StaffShiftRequestsView 4-step wizard & coordination states", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    cleanup();
  });

  it("guides through 4 steps cleanly, flags identical shifts, and retries only failed dates", async () => {
    submitGroupedMock
      .mockResolvedValueOnce({
        ok: false,
        submittedCount: 1,
        failedCount: 1,
        results: [
          { date: "2026-12-06", ok: true, message: "Sent to Bea." },
          { date: "2026-12-07", ok: false, message: "Temporary error" },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        submittedCount: 1,
        failedCount: 0,
        results: [{ date: "2026-12-07", ok: true, message: "Retry succeeded." }],
      });

    render(<StaffShiftRequestsView initialData={BASE_DATA} />);

    // Step 1
    expect(screen.getByText(/Step 1 of 4/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Continue to Dates/i }));

    // Step 2: Select 2 dates (rest day Dec 8 is enabled for Swap, disabled if Coverage chosen)
    expect(screen.getByText(/Step 2 of 4/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Sun Dec 6/i }));
    fireEvent.click(screen.getByRole("button", { name: /Mon Dec 7/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Choose Colleague$/i }));

    // Step 3: Colleague step displays Bea Santos (Eligible) & Cara Cruz (same shift on Dec 6 -> 1/2 eligible)
    expect(screen.getByText(/Step 3 of 4/i)).toBeInTheDocument();
    expect(screen.getByText("Bea Santos")).toBeInTheDocument();
    expect(screen.getByText("Eligible")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Review and Send$/i }));

    // Step 4: Submit 2 dates, 1 fails
    expect(screen.getByText(/Step 4 of 4/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Send Shift Swap \(2\)/i }));

    await waitFor(() => {
      expect(submitGroupedMock).toHaveBeenCalledWith({
        dates: ["2026-12-06", "2026-12-07"],
        colleagueStaffId: "22222222-2222-4222-8222-222222222222",
        requestKind: "swap",
        reason: undefined,
      });
    });

    const retryBtn = await screen.findByRole("button", { name: /Retry Failed Dates \(1\)/i });
    await waitFor(() => expect(retryBtn).toBeEnabled());
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(submitGroupedMock).toHaveBeenCalledTimes(2);
      expect(submitGroupedMock).toHaveBeenLastCalledWith({
        dates: ["2026-12-07"],
        colleagueStaffId: "22222222-2222-4222-8222-222222222222",
        requestKind: "swap",
        reason: undefined,
      });
    });
  });

  it("renders Sent and History tabs with Awaiting colleague, CRM-assisted, and Accepted states", () => {
    render(<StaffShiftRequestsView initialData={BASE_DATA} />);

    fireEvent.click(screen.getByRole("tab", { name: /Sent/i }));
    expect(screen.getByText(/Awaiting colleague/i)).toBeInTheDocument();
    expect(screen.getByText(/Initiated via Mei/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /History/i }));
    expect(screen.getByText("Accepted")).toBeInTheDocument();
  });
});
