/**
 * @vitest-environment jsdom
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CrmOperationalAlertBar } from "@/components/features/notifications/crm-operational-alert-bar";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const channel = {
      on: () => channel,
      subscribe: () => channel,
    };
    return {
      channel: () => channel,
      removeChannel: vi.fn().mockResolvedValue(undefined),
    };
  },
}));

import { BOOKINGS_CHANGED_EVENT } from "@/lib/bookings/bookings-client-events";

const alertTitle = "Unresolved Previous-Day Bookings";

function alertResponse(branchId: string, active = true): Response {
  return new Response(JSON.stringify({
    ok: true,
    branchId,
    businessDate: "2026-12-10",
    events: active ? [{
      id: "past-bookings",
      category: "bookings",
      sourceModule: "bookings",
      branchId,
      occurredAt: "2026-12-10T01:00:00.000Z",
      severity: "warning",
      title: alertTitle,
      explanation: "Previous-day bookings await review.",
      systemResponse: "Isolated from today's active capacity.",
      interventionRequired: true,
      resolutionOwner: "crm",
      audience: ["crm"],
      entityType: "booking",
      entityId: "b1",
      actionHref: "/crm/bookings?tab=needs-action&dateScope=past",
      status: "active",
      dedupeKey: `past-day-unresolved-bookings:${branchId}`,
      resolutionCondition: "Resolved",
    }] : [],
  }), { status: 200 });
}

function signalRefresh() {
  window.dispatchEvent(new Event(BOOKINGS_CHANGED_EVENT));
}
describe("CrmOperationalAlertBar (WP-06 / WP-07)", () => {
  it("keeps informational operational updates out of the Island", async () => {
    const payload = await alertResponse("branch-1").json();

    payload.events = payload.events.map((event: Record<string, unknown>) => ({
      ...event,
      interventionRequired: false,
      severity: "info",
    }));

    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify(payload), {
        status: 200,
      }));

    render(<CrmOperationalAlertBar branchId="branch-1" role="crm" />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(screen.queryByText(alertTitle)).toBeNull();
  });

  it("does not resurrect a resolved alert from an older response", async () => {
    let resolveOlder!: (response: Response) => void;

    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected request"))
      .mockResolvedValueOnce(alertResponse("branch-1"))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => {
        resolveOlder = resolve;
      }))
      .mockResolvedValueOnce(alertResponse("branch-1", false));

    render(<CrmOperationalAlertBar branchId="branch-1" role="crm" />);

    expect(await screen.findByText(alertTitle)).toBeTruthy();

    signalRefresh();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    signalRefresh();
    signalRefresh();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveOlder(alertResponse("branch-1"));
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByText(alertTitle)).toBeNull());
  });

  it("isolates notifications across branch changes", async () => {
    let resolveOlder!: (response: Response) => void;

    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected request"))
      .mockResolvedValueOnce(alertResponse("branch-1"))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => {
        resolveOlder = resolve;
      }))
      .mockResolvedValueOnce(alertResponse("branch-2", false));

    const view = render(
      <CrmOperationalAlertBar branchId="branch-1" role="crm" />
    );

    expect(await screen.findByText(alertTitle)).toBeTruthy();

    signalRefresh();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    view.rerender(
      <CrmOperationalAlertBar branchId="branch-2" role="crm" />
    );

    expect(screen.queryByText(alertTitle)).toBeNull();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/crm/operational-alerts?branchId=branch-2",
      { cache: "no-store" }
    );

    await act(async () => {
      resolveOlder(alertResponse("branch-1"));
    });

    expect(screen.queryByText(alertTitle)).toBeNull();
  });

  it("preserves validated alerts when a refresh fails", async () => {
    let resolveFailure!: (response: Response) => void;

    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected request"))
      .mockResolvedValueOnce(alertResponse("branch-1"))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => {
        resolveFailure = resolve;
      }));

    render(<CrmOperationalAlertBar branchId="branch-1" role="crm" />);

    expect(await screen.findByText(alertTitle)).toBeTruthy();

    signalRefresh();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveFailure(new Response(null, { status: 503 }));
    });

    expect(screen.getByText(alertTitle)).toBeTruthy();
  });

  beforeEach(() => {
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders record-level deep links and keeps local dismissals from calling server mutations", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          branchId: "branch-1",
          businessDate: "2026-12-10",
          events: [
            {
              id: "past-bookings",
              category: "bookings",
              sourceModule: "bookings",
              branchId: "branch-1",
              occurredAt: "2026-12-10T01:00:00.000Z",
              severity: "warning",
              title: "Unresolved Previous-Day Bookings",
              explanation: "5 previous-day bookings await review.",
              systemResponse: "Isolated from today's active capacity.",
              interventionRequired: true,
              resolutionOwner: "crm",
              audience: ["crm"],
              entityType: "booking",
              entityId: "b1",
              actionHref: "/crm/bookings?tab=needs-action&dateScope=past",
              status: "active",
              dedupeKey: "past-day-unresolved-bookings:branch-1",
              resolutionCondition: "Resolved",
            },
          ],
        }),
        { status: 200 }
      )
    );

    render(<CrmOperationalAlertBar branchId="branch-1" role="crm" />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await waitFor(() => {
      expect(screen.getByText("Unresolved Previous-Day Bookings")).toBeTruthy();
    });

    const link = screen.getByRole("link", { name: "Confirm booking" });
    expect(link.getAttribute("href")).toBe("/crm/bookings?tab=needs-action&dateScope=past");

    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss Unresolved Previous-Day Bookings" })
    );
    expect(screen.queryByText("Unresolved Previous-Day Bookings")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
vi.mock("server-only", () => ({}));
