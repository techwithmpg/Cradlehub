// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { pathnameMock, pushMock, refreshMock, prefetchMock, stopNavigationMock } = vi.hoisted(() => ({
  pathnameMock: { value: "/staff/" },
  pushMock: vi.fn(),
  refreshMock: vi.fn(),
  prefetchMock: vi.fn(),
  stopNavigationMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => pathnameMock.value,
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: pushMock, refresh: refreshMock, prefetch: prefetchMock }),
}));

vi.mock("@/components/features/mobile-shell/mobile-navigation-progress-provider", () => ({
  useMobileNavigationProgress: () => ({
    isNavigating: false,
    phase: "idle",
    startNavigation: vi.fn(),
    stopNavigation: stopNavigationMock,
  }),
}));

vi.mock("@/components/features/dashboard/workspace-entity-delta-bridge", () => ({
  WorkspaceEntityDeltaBridge: () => null,
}));
vi.mock("@/components/features/notifications/auto-push-subscription-manager", () => ({
  AutoPushSubscriptionManager: () => null,
}));
vi.mock("@/lib/workspace/entity-delta-bus", () => ({
  useWorkspaceEntityDelta: () => undefined,
}));
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    prefetch: _prefetch,
    onPointerDown,
    onClick,
    ...rest
  }: {
    children: React.ReactNode;
    href: string;
    prefetch?: boolean;
    onPointerDown?: () => void;
    onClick?: () => void;
  }) => {
    void _prefetch;
    return (
      <a href={href} onPointerDown={onPointerDown} onClick={onClick} {...rest}>
        {children}
      </a>
    );
  },
}));

import {
  emitMobileInstantNav,
  MobileRetainedTabHost,
  normalizeMobileRouteKey,
} from "@/components/features/mobile-shell/mobile-retained-tab-host";
import { StaffBottomNav } from "@/components/features/staff-pwa/bottom-nav";
import { PROVIDER_NAV_ITEMS } from "@/components/features/staff-pwa/role-navigation";

describe("Staff PWA navigation non-blank guarantees", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    pathnameMock.value = "/staff";
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("normalizes /staff/ and /staff so retained tabs never hide on trailing slash mismatch", () => {
    expect(normalizeMobileRouteKey("/staff/")).toBe("/staff");
    expect(normalizeMobileRouteKey("/staff/?weekStart=2026-12-07")).toBe(
      "/staff?weekStart=2026-12-07"
    );
    expect(normalizeMobileRouteKey("/staff/", "?weekStart=2026-12-07")).toBe(
      "/staff?weekStart=2026-12-07"
    );

    pathnameMock.value = "/staff";
    render(
      <MobileRetainedTabHost branchId="branch-1" identity="u1:s1:staff::branch-1">
        <div>Provider Today Screen</div>
      </MobileRetainedTabHost>
    );

    // Emit navigation to /staff/ (trailing slash): stays visible immediately, no skeleton blank-out
    act(() => {
      emitMobileInstantNav("/staff/");
    });
    expect(screen.getByText("Provider Today Screen")).toBeVisible();
    expect(screen.queryByRole("status", { name: /Loading mobile view/i })).not.toBeInTheDocument();
  });

  it("recovers automatically via watchdog if an uncached navigation event never commits", () => {
    render(
      <MobileRetainedTabHost branchId="branch-1" identity="u1:s1:staff::branch-1">
        <div>Provider Today Screen</div>
      </MobileRetainedTabHost>
    );

    act(() => {
      emitMobileInstantNav("/staff/uncached-route");
    });
    expect(screen.getByRole("status", { name: /Loading mobile view/i })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3600);
    });

    expect(screen.queryByRole("status", { name: /Loading mobile view/i })).not.toBeInTheDocument();
    expect(screen.getByText("Provider Today Screen")).toBeVisible();
  });

  it("resets retained entries cleanly when account identity changes to prevent stale user leakage", () => {
    const { rerender } = render(
      <MobileRetainedTabHost branchId="branch-1" identity="user-1:staff-1">
        <div>Staff One Data</div>
      </MobileRetainedTabHost>
    );
    expect(screen.getByText("Staff One Data")).toBeInTheDocument();

    pathnameMock.value = "/staff/schedule";
    rerender(
      <MobileRetainedTabHost branchId="branch-2" identity="user-2:staff-2">
        <div>Staff Two Data</div>
      </MobileRetainedTabHost>
    );

    expect(screen.queryByText("Staff One Data")).not.toBeInTheDocument();
    expect(screen.getByText("Staff Two Data")).toBeVisible();
  });

  it("does not emit instant nav transition on abortable pointerDown in BottomNav", () => {
    pathnameMock.value = "/staff";
    render(<StaffBottomNav items={PROVIDER_NAV_ITEMS} />);

    const eventSpy = vi.fn();
    window.addEventListener("cradlehub:mobile-instant-nav", eventSpy);

    const scheduleLink = screen.getByRole("link", { name: "Schedule" });
    fireEvent.pointerDown(scheduleLink);
    expect(prefetchMock).toHaveBeenCalledWith("/staff/schedule");
    expect(eventSpy).not.toHaveBeenCalled();

    fireEvent.click(scheduleLink);
    expect(eventSpy).toHaveBeenCalledTimes(1);

    window.removeEventListener("cradlehub:mobile-instant-nav", eventSpy);
  });

  it("clears pendingNav on route commit so returning to A via Back never shows stale screen B", () => {
    pathnameMock.value = "/staff";
    const { rerender } = render(
      <MobileRetainedTabHost branchId="branch-1" identity="u1:s1:staff::branch-1">
        <div>Screen A</div>
      </MobileRetainedTabHost>
    );

    // Trigger instant nav from A -> B
    act(() => {
      emitMobileInstantNav("/staff/schedule");
    });

    // Commit B
    pathnameMock.value = "/staff/schedule";
    rerender(
      <MobileRetainedTabHost branchId="branch-1" identity="u1:s1:staff::branch-1">
        <div>Screen B</div>
      </MobileRetainedTabHost>
    );
    expect(screen.getByText("Screen B")).toBeVisible();

    // Navigate back to A via browser Back (without MOBILE_INSTANT_NAV_EVENT)
    pathnameMock.value = "/staff";
    rerender(
      <MobileRetainedTabHost branchId="branch-1" identity="u1:s1:staff::branch-1">
        <div>Screen A</div>
      </MobileRetainedTabHost>
    );
    expect(screen.getByText("Screen A")).toBeVisible();
    expect(screen.getByText("Screen B")).not.toBeVisible();
  });
});
