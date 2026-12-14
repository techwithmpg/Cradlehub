// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CrmStationControlBar } from "@/components/features/crm/station/crm-station-control-bar";
import { createEmptyStationAssignment } from "@/lib/queries/front-desk-readiness-contract";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/crm/today",
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));

vi.mock("@supabase/ssr", () => ({
  createBrowserClient: () => {
    const query = {
      select: () => query,
      eq: () => query,
      order: () => query,
      limit: () => query,
      then: (resolve: (value: unknown) => void) =>
        Promise.resolve({ data: [], error: null }).then(resolve),
    };
    const channel = { on: () => channel, subscribe: vi.fn() };
    return {
      from: () => query,
      channel: () => channel,
      removeChannel: vi.fn(),
    };
  },
}));

describe("CRM Station Control Bar operational lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.setItem(
      "cradlehub:branch_station_assignments:branch-main",
      JSON.stringify({ intake: "Nikki Jumiller", cashier: "Nikki Jumiller" })
    );
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("purges legacy Nikki Jumiller localStorage cache on mount and renders Unassigned until server responds", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));

    render(
      <CrmStationControlBar
        branchId="branch-main"
        branchName="Main Spa"
        currentStaffId="staff-diana"
        currentStaffName="Diana Ann Pagadora"
        role="crm"
      />
    );

    expect(screen.getByTestId("station-intake-operator").textContent).toBe("Unassigned");
    expect(screen.getByTestId("station-cashier-operator").textContent).toBe("Unassigned");
    await waitFor(() => {
      expect(
        window.localStorage.getItem("cradlehub:branch_station_assignments:branch-main")
      ).toBeNull();
    });
  });

  it("auto-prompts concise Opening Reconciliation, submits accept, and updates operator across CRM", async () => {
    const baseReadiness = {
      branchId: "branch-main",
      businessDate: "2026-12-14",
      dutySessionKey: "checkin:chk-1:staff-diana:2026-12-14",
      currentStaffId: "staff-diana",
      currentStaffName: "Diana",
      currentRole: "crm",
      isCheckedIn: true,
      checkinId: "chk-1",
      checkinShiftDate: "2026-12-14",
      shiftLabel: "Opening CSR duty",
      stations: {
        intake: createEmptyStationAssignment("branch-main", "intake"),
        cashier: createEmptyStationAssignment("branch-main", "cashier"),
      },
      activeCashSession: null,
      requiredAction: "opening_reconciliation" as const,
      autoPrompt: true,
      recommendedMode: "opening" as const,
      defaultTargetRoles: ["intake", "cashier"] as const,
      outgoingOperator: null,
      requiresCashCount: false,
      canOperateSoleDualDuty: true,
      readOnlyRestricted: false,
      eligibilityBlockedReason: null,
      operationalSummary: {
        businessDate: "2026-12-14",
        previousBusinessDate: "2026-12-13",
        previousDayClosingStatus: "closed_clean" as const,
        previousDayReconciliationStatus: "approved" as const,
        previousCashVariance: 0,
        previousExpectedCash: 0,
        previousActualCash: 0,
        historicalOpenCashSessionsCount: 0,
        carriedForwardBookingsCount: 0,
        todaysAppointmentsCount: 1,
        pendingCustomerRequestsCount: 0,
        activeServicesCount: 0,
        pendingHomeServiceDispatchesCount: 0,
        outstandingPaymentsCount: 0,
        unresolvedTasksCount: 0,
        isConciseOpeningEligible: true,
        priorityItems: [],
      },
      advisories: [],
      primaryAdvisory: null,
    };

    const acceptedReadiness = {
      ...baseReadiness,
      requiredAction: "none" as const,
      autoPrompt: false,
      stations: {
        intake: {
          ...baseReadiness.stations.intake,
          activeStaffId: "staff-diana",
          activeStaffName: "Diana",
          businessDate: "2026-12-14",
          version: 2,
        },
        cashier: {
          ...baseReadiness.stations.cashier,
          activeStaffId: "staff-diana",
          activeStaffName: "Diana",
          businessDate: "2026-12-14",
          version: 2,
        },
      },
    };

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith("/api/crm/station-duty")) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            branchId: "branch-main",
            businessDate: "2026-12-14",
            activeCashSession: null,
            historicalOpenSessionsCount: 0,
            signal: {
              incomingClockedInCandidate: null,
              scheduledIncomingCandidate: null,
              outgoingShiftEndedWithDrawer: false,
              recommendedAlert: null,
            },
            readiness: baseReadiness,
          }),
        };
      }
      if (url === "/api/crm/station-handover") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            readiness: acceptedReadiness,
          }),
        };
      }
      return { ok: false };
    });
    vi.stubGlobal("fetch", fetchMock);

    const onStationEvent = vi.fn();
    window.addEventListener("cradlehub:station-assignment-changed", onStationEvent);

    render(
      <CrmStationControlBar
        branchId="branch-main"
        branchName="Main Spa"
        currentStaffId="staff-diana"
        currentStaffName="Diana"
        role="crm"
      />
    );

    const acceptBtn = await screen.findByRole("button", {
      name: "Accept handover & begin operations",
    });
    expect(screen.getByText(/Previous business day closed cleanly/)).toBeDefined();

    fireEvent.click(acceptBtn);

    await waitFor(() => {
      expect(screen.getByTestId("station-intake-operator").textContent).toBe("Diana");
      expect(screen.getByTestId("station-cashier-operator").textContent).toBe("Diana");
    });

    expect(onStationEvent).toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalled();
    window.removeEventListener("cradlehub:station-assignment-changed", onStationEvent);
  });

  it("keeps station Unassigned if network fails during handover acceptance", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith("/api/crm/station-duty")) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            branchId: "branch-main",
            businessDate: "2026-12-14",
            activeCashSession: null,
            historicalOpenSessionsCount: 0,
            signal: {
              incomingClockedInCandidate: null,
              scheduledIncomingCandidate: null,
              outgoingShiftEndedWithDrawer: false,
              recommendedAlert: null,
            },
            readiness: {
              branchId: "branch-main",
              businessDate: "2026-12-14",
              dutySessionKey: "checkin:chk-1:staff-diana:2026-12-14",
              currentStaffId: "staff-diana",
              currentStaffName: "Diana",
              currentRole: "crm",
              isCheckedIn: true,
              checkinId: "chk-1",
              checkinShiftDate: "2026-12-14",
              shiftLabel: "Opening CSR duty",
              stations: {
                intake: createEmptyStationAssignment("branch-main", "intake"),
                cashier: createEmptyStationAssignment("branch-main", "cashier"),
              },
              activeCashSession: null,
              requiredAction: "opening_reconciliation",
              autoPrompt: true,
              recommendedMode: "opening",
              defaultTargetRoles: ["intake", "cashier"],
              outgoingOperator: null,
              requiresCashCount: false,
              canOperateSoleDualDuty: true,
              readOnlyRestricted: false,
              eligibilityBlockedReason: null,
              operationalSummary: {
                businessDate: "2026-12-14",
                previousBusinessDate: "2026-12-13",
                previousDayClosingStatus: "closed_clean",
                previousDayReconciliationStatus: "approved",
                previousCashVariance: 0,
                previousExpectedCash: 0,
                previousActualCash: 0,
                historicalOpenCashSessionsCount: 0,
                carriedForwardBookingsCount: 0,
                todaysAppointmentsCount: 0,
                pendingCustomerRequestsCount: 0,
                activeServicesCount: 0,
                pendingHomeServiceDispatchesCount: 0,
                outstandingPaymentsCount: 0,
                unresolvedTasksCount: 0,
                isConciseOpeningEligible: true,
                priorityItems: [],
              },
              advisories: [],
              primaryAdvisory: null,
            },
          }),
        };
      }
      throw new Error("Network failure");
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <CrmStationControlBar
        branchId="branch-main"
        branchName="Main Spa"
        currentStaffId="staff-diana"
        currentStaffName="Diana"
        role="crm"
      />
    );

    const acceptBtn = await screen.findByRole("button", {
      name: "Accept handover & begin operations",
    });
    fireEvent.click(acceptBtn);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Network interruption");
    });
    expect(screen.getByTestId("station-intake-operator").textContent).toBe("Unassigned");
    expect(screen.getByTestId("station-cashier-operator").textContent).toBe("Unassigned");
  });
});
