/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prefetch: vi.fn(),
  linkPrefetch: {} as Record<string, boolean | null | undefined>,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/crm/today",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ prefetch: mocks.prefetch }),
}));

vi.mock("next/link", () => ({
  default: function MockLink({
    children,
    href,
    prefetch,
    ...props
  }: React.ComponentProps<"a"> & { prefetch?: boolean | null }) {
    mocks.linkPrefetch[String(href)] = prefetch;
    return (
      <a href={String(href)} {...props}>
        {children}
      </a>
    );
  },
  useLinkStatus: () => ({ pending: false }),
}));

vi.mock("@/components/shared/brand-logo", () => ({ BrandLogo: () => null }));
vi.mock("@/components/shared/user-avatar", () => ({ UserAvatar: () => null }));

import { Sidebar } from "@/components/features/dashboard/sidebar";

describe("CRM sidebar intent prefetch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.prefetch.mockClear();
    mocks.linkPrefetch = {};
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("keeps viewport prefetch off and warms only after sustained hover intent", () => {
    render(
      <Sidebar
        role="owner"
        fullName="Synthetic Owner"
        nickname="Owner"
        branchName="LOCAL Synthetic Branch"
      />
    );

    const bookings = screen.getByRole("link", { name: "Bookings" });
    expect(mocks.linkPrefetch["/crm/bookings"]).toBe(false);
    expect(mocks.prefetch).not.toHaveBeenCalled();

    fireEvent.mouseEnter(bookings);
    expect(mocks.prefetch).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(179));
    expect(mocks.prefetch).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(mocks.prefetch).toHaveBeenCalledWith("/crm/bookings", { kind: "full" });

    fireEvent.pointerDown(screen.getByRole("link", { name: "Schedule" }));
    expect(mocks.prefetch).toHaveBeenCalledWith("/crm/schedule", { kind: "full" });
  });

  it("cancels hover warmup when the pointer leaves before the dwell", () => {
    render(
      <Sidebar
        role="owner"
        fullName="Synthetic Owner"
        nickname="Owner"
        branchName="LOCAL Synthetic Branch"
      />
    );

    const bookings = screen.getByRole("link", { name: "Bookings" });
    fireEvent.mouseEnter(bookings);
    act(() => vi.advanceTimersByTime(179));
    fireEvent.mouseLeave(bookings);
    act(() => vi.advanceTimersByTime(1_000));
    expect(mocks.prefetch).not.toHaveBeenCalled();
  });

  it("does not warm the active route", () => {
    render(
      <Sidebar
        role="owner"
        fullName="Synthetic Owner"
        nickname="Owner"
        branchName="LOCAL Synthetic Branch"
      />
    );

    fireEvent.mouseEnter(screen.getByRole("link", { name: "Cradle Intake" }));
    expect(mocks.prefetch).not.toHaveBeenCalled();
  });
});
