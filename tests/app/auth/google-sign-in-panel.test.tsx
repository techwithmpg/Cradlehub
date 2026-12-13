/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashGoogleNonce } from "@/lib/auth/google-identity";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  refresh: vi.fn(),
  signInWithIdToken: vi.fn(),
  signInWithOAuth: vi.fn(),
  completeGoogleLoginAction: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: mocks.replace,
    refresh: mocks.refresh,
  }),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      signInWithIdToken: mocks.signInWithIdToken,
      signInWithOAuth: mocks.signInWithOAuth,
    },
  }),
}));

vi.mock("@/app/(auth)/login/actions", () => ({
  completeGoogleLoginAction: mocks.completeGoogleLoginAction,
}));

import { GoogleSignInPanel } from "@/components/auth/google-sign-in-panel";

class MockResizeObserver {
  observe() {}
  disconnect() {}
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key) => store.get(key) ?? null,
    key: (index) => Array.from(store.keys())[index] ?? null,
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, String(value));
    },
  };
}

beforeEach(() => {
  Object.defineProperty(window, "sessionStorage", {
    value: createMemoryStorage(),
    configurable: true,
  });
  Object.defineProperty(window, "localStorage", {
    value: createMemoryStorage(),
    configurable: true,
  });
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
  mocks.signInWithIdToken.mockResolvedValue({ error: null });
  mocks.signInWithOAuth.mockResolvedValue({ error: null });
  mocks.completeGoogleLoginAction.mockResolvedValue({
    ok: true,
    redirectTo: "/crm",
  });
});

afterEach(() => {
  cleanup();
  delete (window as { google?: unknown }).google;
  delete window.__cradleGoogleIdentityPromise;
  document.getElementById("google-identity-services")?.remove();
  vi.clearAllMocks();
});

describe("GoogleSignInPanel", () => {
  it("initializes GIS with SHA-256 nonce, auto_select=false, prompts One Tap, and passes rawNonce to Supabase", async () => {
    type CapturedConfig = {
      nonce?: string;
      auto_select?: boolean;
      use_fedcm_for_prompt?: boolean;
      use_fedcm_for_button?: boolean;
      callback?: (res: { credential?: string }) => void;
    };
    const captured: { value: CapturedConfig | null } = { value: null };

    const initialize = vi.fn((cfg: CapturedConfig) => {
      captured.value = cfg;
    });
    const renderButton = vi.fn((el: HTMLElement) => {
      const btn = document.createElement("button");
      btn.textContent = "Google Official Button";
      el.appendChild(btn);
    });
    const prompt = vi.fn();

    (window as { google?: unknown }).google = {
      accounts: { id: { initialize, renderButton, prompt } },
    };

    const onError = vi.fn();
    render(
      <GoogleSignInPanel
        clientId="test-client-id.apps.googleusercontent.com"
        onError={onError}
        returnTo="/crm/bookings"
      />
    );

    await waitFor(() => {
      expect(initialize).toHaveBeenCalledOnce();
      expect(renderButton).toHaveBeenCalledOnce();
      expect(prompt).toHaveBeenCalledOnce();
    });

    expect(captured.value?.auto_select).toBe(false);
    expect(captured.value?.use_fedcm_for_prompt).toBe(true);
    expect(captured.value?.use_fedcm_for_button).toBe(true);
    expect(captured.value?.nonce).toMatch(/^[a-f0-9]{64}$/);

    await captured.value!.callback!({ credential: "jwt-id-token" });

    await waitFor(() => {
      expect(mocks.signInWithIdToken).toHaveBeenCalledOnce();
      expect(mocks.completeGoogleLoginAction).toHaveBeenCalledWith({
        staffPwa: false,
        returnTo: "/crm/bookings",
      });
      expect(mocks.replace).toHaveBeenCalledWith("/crm");
    });

    const idTokenCall = mocks.signInWithIdToken.mock.calls[0]?.[0] as {
      token: string;
      nonce: string;
    };
    expect(idTokenCall.token).toBe("jwt-id-token");
    expect(await hashGoogleNonce(idTokenCall.nonce)).toBe(captured.value!.nonce);
  });

  it("suppresses One Tap and disables auto-select immediately after explicit logout", async () => {
    const initialize = vi.fn();
    const renderButton = vi.fn();
    const prompt = vi.fn();
    const disableAutoSelect = vi.fn();
    const cancel = vi.fn();

    (window as { google?: unknown }).google = {
      accounts: { id: { initialize, renderButton, prompt, disableAutoSelect, cancel } },
    };

    render(
      <GoogleSignInPanel
        clientId="test-client-id"
        onError={vi.fn()}
        loggedOut={true}
        enableOneTap={false}
      />
    );

    await waitFor(() => {
      expect(initialize).toHaveBeenCalledOnce();
      expect(disableAutoSelect).toHaveBeenCalledOnce();
    });

    expect(prompt).not.toHaveBeenCalled();
  });

  it("surfaces specific server access denial messages instead of swallowing them", async () => {
    let capturedCallback: ((res: { credential?: string }) => void) | null = null;
    (window as { google?: unknown }).google = {
      accounts: {
        id: {
          initialize: vi.fn((cfg) => {
            capturedCallback = cfg.callback;
          }),
          renderButton: vi.fn(),
          prompt: vi.fn(),
        },
      },
    };

    mocks.completeGoogleLoginAction.mockResolvedValue({
      ok: false,
      code: "staff_inactive",
      error: "This staff account is inactive or archived.",
    });

    const onError = vi.fn();
    render(<GoogleSignInPanel clientId="test-client-id" onError={onError} />);

    await waitFor(() => expect(capturedCallback).not.toBeNull());
    await capturedCallback!({ credential: "jwt-id-token" });

    await waitFor(() => {
      expect(onError).toHaveBeenCalledWith("This staff account is inactive or archived.");
    });
  });

  it("falls back cleanly to Google OAuth redirect when GIS script cannot load", async () => {
    render(<GoogleSignInPanel clientId="test-client-id" onError={vi.fn()} staffPwa={true} />);

    const script = document.getElementById("google-identity-services");
    expect(script).not.toBeNull();
    fireEvent.error(script!);

    const fallbackButton = await screen.findByRole("button", { name: /Continue with Google/i });
    fireEvent.click(fallbackButton);

    await waitFor(() => {
      expect(mocks.signInWithOAuth).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "google",
          options: expect.objectContaining({
            redirectTo: expect.stringContaining("/auth/callback?portal=staff_pwa"),
            queryParams: { prompt: "select_account" },
          }),
        })
      );
    });
  });
});
