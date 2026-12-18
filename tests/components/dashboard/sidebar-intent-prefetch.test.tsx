/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
    mocks.prefetch.mockClear();
    mocks.linkPrefetch = {};
  });

  afterEach(() => cleanup());

  it("keeps viewport prefetch off but fully warms cold CRM routes on intent", () => {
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
    expect(mocks.prefetch).toHaveBeenCalledWith("/crm/bookings", { kind: "full" });

    fireEvent.pointerDown(screen.getByRole("link", { name: "Schedule" }));
    expect(mocks.prefetch).toHaveBeenCalledWith("/crm/schedule", { kind: "full" });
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
