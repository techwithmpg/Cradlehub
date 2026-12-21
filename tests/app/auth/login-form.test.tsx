/**
 * @vitest-environment jsdom
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoginForm } from "@/app/(auth)/login/login-form";

const prefetchMock = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    prefetch: prefetchMock,
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock("@/components/shared/brand-logo", () => ({
  BrandLogo: () => <div aria-label="Cradle Wellness Living" role="img" />,
}));

afterEach(() => {
  cleanup();
  prefetchMock.mockReset();
});

describe("LoginForm", () => {
  it("displays the password-updated success message", () => {
    render(<LoginForm passwordUpdated />);

    expect(screen.getByText(/Your password has been updated/i)).toBeTruthy();
    expect(screen.getByText(/You can now sign in with your new password/i)).toBeTruthy();
  });

  it("renders CRM workspace identity and prefetches returnTo on /crm/login", () => {
    render(<LoginForm passwordUpdated={false} workspace="crm" returnTo="/crm/today" />);

    expect(screen.getByText(/Front Desk CRM/i)).toBeTruthy();
    expect(prefetchMock).toHaveBeenCalledWith("/crm/today");
  });

  it("displays the cold-start notice and marks desktop PWA sessions as session-only", () => {
    const { container } = render(
      <LoginForm passwordUpdated={false} workspace="crm" coldStart returnTo="/crm/today" />
    );

    expect(screen.getByText(/Fresh app session started/i)).toBeTruthy();
    const hidden = container.querySelector('input[name="pwaSessionOnly"]') as HTMLInputElement | null;
    expect(hidden?.value).toBe("1");
  });

  it("renders email/password sign-in without Google One Tap even when NEXT_PUBLIC_GOOGLE_CLIENT_ID is configured", () => {
    vi.stubEnv("NEXT_PUBLIC_GOOGLE_CLIENT_ID", "test-client-id.apps.googleusercontent.com");
    try {
      render(<LoginForm passwordUpdated={false} workspace="crm" returnTo="/crm/today" />);

      expect(screen.getByLabelText(/Email address/i)).toBeTruthy();
      expect(screen.getByLabelText(/^Password$/i)).toBeTruthy();
      expect(screen.getByRole("button", { name: /^Sign in$/i })).toBeTruthy();
      expect(screen.queryByText(/or continue with email/i)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
