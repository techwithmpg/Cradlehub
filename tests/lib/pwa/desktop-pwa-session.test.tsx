/** @vitest-environment jsdom */

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DESKTOP_PWA_SESSION_COOKIE,
  DESKTOP_PWA_SESSION_KEY,
  sanitizeDesktopPwaCookieOptions,
} from "@/lib/pwa/desktop-pwa-session";

const mocks = vi.hoisted(() => ({
  pathname: "/crm/today",
  search: "",
  signOut: vi.fn(),
  clearTemporalDb: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(mocks.search),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      signOut: mocks.signOut,
    },
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      signOut: mocks.signOut,
    },
  }),
}));

vi.mock("@/lib/workspace/crm-temporal-db", () => ({
  clearCrmTemporalDb: mocks.clearTemporalDb,
}));

import { POST as coldLogoutPost } from "@/app/api/auth/pwa-cold-logout/route";
import { DesktopPwaSessionGuard } from "@/components/features/pwa/desktop-pwa-session-guard";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  };
}

let replaceSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pathname = "/crm/today";
  mocks.search = "";
  mocks.signOut.mockResolvedValue({ error: null });
  mocks.clearTemporalDb.mockResolvedValue(undefined);
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    value: createMemoryStorage(),
  });
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: createMemoryStorage(),
  });
  replaceSpy = vi.fn();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      replace: replaceSpy,
      href: "http://localhost:3000/crm/today",
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Desktop PWA Cold-Launch Session Lifecycle", () => {
  it("strips maxAge and expires on desktop PWA session cookies while preserving maxAge:0 deletions", () => {
    const expires = new Date("2027-01-01T00:00:00.000Z");
    const stripped = sanitizeDesktopPwaCookieOptions(
      { path: "/", httpOnly: true, sameSite: "lax", maxAge: 34560000, expires },
      true
    );
    expect(stripped).toEqual({ path: "/", httpOnly: true, sameSite: "lax" });

    const deletion = sanitizeDesktopPwaCookieOptions({ path: "/", maxAge: 0 }, true);
    expect(deletion).toEqual({ path: "/", maxAge: 0 });

    const persistentStaff = sanitizeDesktopPwaCookieOptions({ path: "/", maxAge: 34560000 }, false);
    expect(persistentStaff).toEqual({ path: "/", maxAge: 34560000 });
  });

  it("clears Supabase session and auth cookies via POST /api/auth/pwa-cold-logout", async () => {
    const req = new NextRequest("http://localhost:3000/api/auth/pwa-cold-logout", {
      method: "POST",
      headers: {
        cookie: `sb-demo-auth-token=abc; ${DESKTOP_PWA_SESSION_COOKIE}=1; unrelated=keep`,
      },
    });
    const res = await coldLogoutPost(req);
    expect(res.status).toBe(200);
    expect(mocks.signOut).toHaveBeenCalledOnce();
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith("sb-demo-auth-token=;"))).toBe(true);
    expect(setCookies.some((c) => c.startsWith(`${DESKTOP_PWA_SESSION_COOKIE}=;`))).toBe(true);
  });

  it("keeps active standalone PWA windows signed in across reloads while sessionStorage flag is present", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: true }),
    });
    window.sessionStorage.setItem(DESKTOP_PWA_SESSION_KEY, "1");

    render(<DesktopPwaSessionGuard workspace="crm" />);

    expect(screen.queryByTestId("pwa-cold-launch-logout-veil")).toBeNull();
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it("logs out and redirects to /crm/login?coldStart=1 on cold standalone PWA start", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: true }),
    });

    render(<DesktopPwaSessionGuard workspace="crm" />);

    expect(screen.getByTestId("pwa-cold-launch-logout-veil")).toBeTruthy();
    await waitFor(() => {
      expect(mocks.clearTemporalDb).toHaveBeenCalled();
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/auth/pwa-cold-logout",
        expect.objectContaining({ method: "POST" })
      );
      expect(replaceSpy).toHaveBeenCalledWith(
        "/crm/login?coldStart=1&returnTo=%2Fcrm%2Ftoday"
      );
    });
  });

  it("does not trigger cold logout in regular non-standalone browser tabs", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });

    render(<DesktopPwaSessionGuard workspace="owner" />);

    expect(screen.queryByTestId("pwa-cold-launch-logout-veil")).toBeNull();
    expect(replaceSpy).not.toHaveBeenCalled();
  });
});
