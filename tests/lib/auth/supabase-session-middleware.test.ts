import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESKTOP_PWA_SESSION_COOKIE } from "@/lib/pwa/desktop-pwa-session";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  createServerClient: vi.fn(),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: mocks.createServerClient,
}));

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("updateSession concurrent refresh coalescing", () => {
  it("coalesces concurrent getUser() refreshes for the same cookie and propagates Set-Cookie to every caller", async () => {
    mocks.createServerClient.mockImplementation((_url, _key, options) => {
      const instanceCookies = options.cookies;
      return {
        auth: {
          getUser: async () => mocks.getUser(instanceCookies),
        },
      };
    });

    mocks.getUser.mockImplementation(
      async (cookieHandlers?: {
        setAll: (
          cookies: Array<{ name: string; value: string; options?: Record<string, unknown> }>
        ) => void;
      }) => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        cookieHandlers?.setAll([
          {
            name: "sb-example-auth-token",
            value: "rotated-session-value",
            options: {
              path: "/",
              httpOnly: true,
              sameSite: "lax",
              maxAge: 3600,
            },
          },
        ]);
        return { data: { user: { id: "user-123", email: "staff@example.com" } }, error: null };
      }
    );

    const { updateSession } = await import("@/lib/supabase/middleware");

    const req1 = new NextRequest("https://local.example.invalid/crm/today", {
      headers: {
        cookie: `sb-example-auth-token=stale-token-1; ${DESKTOP_PWA_SESSION_COOKIE}=1`,
      },
    });
    const req2 = new NextRequest("https://local.example.invalid/crm/bookings", {
      headers: {
        cookie: `sb-example-auth-token=stale-token-1; ${DESKTOP_PWA_SESSION_COOKIE}=1`,
      },
    });

    const [res1, res2] = await Promise.all([updateSession(req1), updateSession(req2)]);

    expect(mocks.getUser).toHaveBeenCalledTimes(1);
    expect(res1.user?.id).toBe("user-123");
    expect(res2.user?.id).toBe("user-123");

    const cookie1 = res1.supabaseResponse.cookies.get("sb-example-auth-token");
    const cookie2 = res2.supabaseResponse.cookies.get("sb-example-auth-token");
    expect(cookie1?.value).toBe("rotated-session-value");
    expect(cookie2?.value).toBe("rotated-session-value");
    expect(cookie1?.maxAge).toBeUndefined();
    expect(cookie2?.maxAge).toBeUndefined();

    // Immediate follow-up request arriving before Set-Cookie is committed uses the grace cache
    const req3 = new NextRequest("https://local.example.invalid/crm/schedule", {
      headers: {
        cookie: `sb-example-auth-token=stale-token-1; ${DESKTOP_PWA_SESSION_COOKIE}=1`,
      },
    });
    const res3 = await updateSession(req3);
    expect(mocks.getUser).toHaveBeenCalledTimes(1);
    expect(res3.user?.id).toBe("user-123");
    expect(res3.supabaseResponse.cookies.get("sb-example-auth-token")?.value).toBe(
      "rotated-session-value"
    );
  });
});
