/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

describe("CrmOperationalAlertBar (WP-06 / WP-07)", () => {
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
