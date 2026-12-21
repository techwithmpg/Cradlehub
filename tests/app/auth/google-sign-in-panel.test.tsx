/**
 * @vitest-environment jsdom
 */

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signInWithIdToken: vi.fn(),
  signInWithOAuth: vi.fn(),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      signInWithIdToken: mocks.signInWithIdToken,
      signInWithOAuth: mocks.signInWithOAuth,
    },
  }),
}));

import { GoogleSignInPanel } from "@/components/auth/google-sign-in-panel";

afterEach(() => {
  cleanup();
  delete (window as { google?: unknown }).google;
  document.getElementById("google-identity-services")?.remove();
  vi.clearAllMocks();
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GoogleSignInPanel (disabled)", () => {
  it("renders nothing, does not inject GIS script, and never calls One Tap or OAuth", () => {
    const initialize = vi.fn();
    const renderButton = vi.fn();
    const prompt = vi.fn();
    (window as { google?: unknown }).google = {
      accounts: { id: { initialize, renderButton, prompt } },
    };

    const { container } = render(
      <GoogleSignInPanel
        clientId="test-client-id.apps.googleusercontent.com"
        onError={vi.fn()}
        returnTo="/crm/bookings"
      />
    );

    expect(container.innerHTML).toBe("");
    expect(document.getElementById("google-identity-services")).toBeNull();
    expect(initialize).not.toHaveBeenCalled();
    expect(renderButton).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(mocks.signInWithIdToken).not.toHaveBeenCalled();
    expect(mocks.signInWithOAuth).not.toHaveBeenCalled();
  });
});
