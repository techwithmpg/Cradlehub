// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  status: "error",
  rows: [] as Array<{ id: string; name: string }>,
  handover: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/crm/today",
  useRouter: () => ({ push: vi.fn(), refresh: mocks.refresh }),
}));
vi.mock("@/lib/cash-flow/use-handover-candidates", () => ({
  useHandoverCandidates: () => ({
    status: mocks.status,
    rows: mocks.rows,
    message: "Cashier eligibility could not be verified.",
    refresh: vi.fn(),
  }),
}));
vi.mock("@/lib/cash-flow/cash-flow-actions", () => ({
  closeCashSessionAction: vi.fn(),
  handoverCashSessionAction: mocks.handover,
}));
vi.mock("@supabase/ssr", () => ({
  createBrowserClient: () => ({
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        limit: () => query,
        then: (resolve: (value: unknown) => void) =>
          Promise.resolve({ data: [], error: null }).then(resolve),
      };
      return query;
    },
    channel: () => {
      const channel = { on: () => channel, subscribe: vi.fn() };
      return channel;
    },
    removeChannel: vi.fn(),
  }),
}));
import { CrmStationControlBar } from "@/components/features/crm/station/crm-station-control-bar";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.status = "error";
  mocks.rows = [];
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});
describe("station handover eligibility feedback", () => {
  it.each(["loading", "error"])(
    "blocks station confirmation when eligibility is %s",
    async (status) => {
      mocks.status = status;
      render(
        <CrmStationControlBar
          branchId="branch-a"
          branchName="Branch"
          currentStaffId="outgoing"
          currentStaffName="Outgoing"
          role="crm"
        />
      );
      expect(screen.getByTestId("station-intake-operator").textContent).toBe("Unassigned");
      expect(screen.getByTestId("station-cashier-operator").textContent).toBe("Unassigned");
      fireEvent.click(screen.getByRole("button", { name: "Handover" }));
      fireEvent.click(screen.getByRole("button", { name: "Next Step" }));
      fireEvent.click(screen.getByRole("button", { name: "Next Step" }));
      const confirm = screen.getByRole("button", {
        name: "Accept handover & begin operations",
      }) as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);
      expect((screen.getByLabelText("Incoming CRM Operator") as HTMLSelectElement).disabled).toBe(
        true
      );
      if (status === "error")
        expect(screen.getByRole("alert").textContent).toContain("could not be verified");
      else expect(screen.getByRole("status").textContent).toContain("Checking");
      expect(screen.queryByText(/No eligible incoming cashier/)).toBeNull();
      fireEvent.click(confirm);
      expect(mocks.handover).not.toHaveBeenCalled();
    }
  );
});
