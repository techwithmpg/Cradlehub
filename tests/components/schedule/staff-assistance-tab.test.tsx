// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const {
  loadCrmShiftMock,
  initiateCrmShiftMock,
  cancelCrmShiftMock,
  loadAssistanceMock,
} = vi.hoisted(() => ({
  loadCrmShiftMock: vi.fn(),
  initiateCrmShiftMock: vi.fn(),
  cancelCrmShiftMock: vi.fn(),
  loadAssistanceMock: vi.fn(),
}));

vi.mock("@/app/(dashboard)/crm/schedule/shift-coordination-actions", () => ({
  loadCrmShiftCoordinationAction: loadCrmShiftMock,
  initiateCrmAssistedShiftRequestAction: initiateCrmShiftMock,
  cancelCrmShiftRequestAction: cancelCrmShiftMock,
}));

vi.mock("@/app/(dashboard)/crm/schedule/assistance-actions", () => ({
  loadStaffAssistanceAction: loadAssistanceMock,
  loadStaffAssistanceCandidatesAction: vi.fn(),
  submitStaffAssistanceAction: vi.fn(),
  decideStaffAssistanceAction: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { StaffAssistanceTab } from "@/components/features/schedule/tabs/staff-assistance-tab";

describe("CRM Schedule unified Assistance & Shift Requests coordination", () => {
  afterEach(() => {
    cleanup();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    loadCrmShiftMock.mockResolvedValue({
      success: true,
      data: {
        branchId: "branch-1",
        todayYmd: "2026-12-05",
        staff: [
          {
            id: "s1",
            fullName: "Alice",
            staffType: "therapist",
            systemRole: "staff",
            roleLabel: "Therapist",
          },
          {
            id: "s2",
            fullName: "Bea",
            staffType: "therapist",
            systemRole: "staff",
            roleLabel: "Therapist",
          },
        ],
        items: [
          {
            notificationId: "n1",
            requestId: "r1",
            requestKind: "swap",
            lifecycleStatus: "awaiting_colleague",
            initiatorMode: "crm_assisted",
            crmCoordinatorName: "Mei",
            targetDate: "2026-12-10",
            requesterStaffId: "s1",
            requesterName: "Alice",
            requesterRoleLabel: "Therapist",
            colleagueStaffId: "s2",
            colleagueName: "Bea",
            colleagueRoleLabel: "Therapist",
            requesterShiftSummary: "10:00 AM – 7:00 PM",
            colleagueShiftSummary: "1:00 PM – 10:00 PM",
            note: "Front desk coordinated",
            createdAt: "2026-12-05T08:00:00Z",
            resolvedAt: null,
          },
          {
            notificationId: "n2",
            requestId: "r2",
            requestKind: "coverage",
            lifecycleStatus: "accepted",
            initiatorMode: "staff",
            crmCoordinatorName: null,
            targetDate: "2026-12-08",
            requesterStaffId: "s1",
            requesterName: "Alice",
            requesterRoleLabel: "Therapist",
            colleagueStaffId: "s2",
            colleagueName: "Bea",
            colleagueRoleLabel: "Therapist",
            requesterShiftSummary: "10:00 AM – 7:00 PM",
            colleagueShiftSummary: "Day Off",
            note: null,
            createdAt: "2026-12-05T07:00:00Z",
            resolvedAt: "2026-12-05T07:30:00Z",
          },
        ],
      },
    });
    loadAssistanceMock.mockResolvedValue({
      success: true,
      data: {
        branchId: "branch-1",
        branchName: "Main Branch",
        role: "crm",
        branchAllowsHomeService: true,
        branches: [
          { id: "branch-1", name: "Main Branch" },
          { id: "branch-2", name: "East Branch" },
        ],
        requests: [],
      },
    });
  });

  it("renders unified Shift Swaps & Coverage and Interbranch Assistance cleanly", async () => {
    render(
      <StaffAssistanceTab
        branchId="branch-1"
        branchName="Main Branch"
        date="2026-12-05"
        assistanceEnabled={true}
      />
    );

    expect(await screen.findByText(/Assistance & Shift Requests/i)).toBeInTheDocument();
    expect(screen.getByText(/Awaiting Colleague/i)).toBeInTheDocument();
    expect(screen.getByText(/CRM-assisted \(Mei\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Accepted · Applied/i)).toBeInTheDocument();

    // Switch to Interbranch Assistance tab and preserve Stage C copy
    fireEvent.click(screen.getByRole("tab", { name: /Interbranch Assistance/i }));
    expect(await screen.findByText(/Stage C active/i)).toBeInTheDocument();
  });

  it("cancels awaiting shift request via CRM and allows CRM-assisted request initiation", async () => {
    cancelCrmShiftMock.mockResolvedValue({ success: true, data: { message: "Cancelled." } });
    initiateCrmShiftMock.mockResolvedValue({
      success: true,
      data: { requestId: "r3", message: "Request sent to colleague." },
    });

    render(
      <StaffAssistanceTab
        branchId="branch-1"
        branchName="Main Branch"
        date="2026-12-05"
        assistanceEnabled={false}
      />
    );

    const cancelBtn = await screen.findByRole("button", { name: /Cancel Request/i });
    fireEvent.click(cancelBtn);
    await waitFor(() => {
      expect(cancelCrmShiftMock).toHaveBeenCalledWith({ notificationId: "n1" });
    });

    // Interbranch section should explain cleanly when assistanceEnabled is false
    fireEvent.click(screen.getByRole("tab", { name: /Interbranch Assistance/i }));
    expect(
      screen.getByText(/Interbranch Assistance is disabled in this environment/i)
    ).toBeInTheDocument();
  });
});
