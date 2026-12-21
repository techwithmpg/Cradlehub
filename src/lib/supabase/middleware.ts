import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { User } from "@supabase/supabase-js";
import {
  DESKTOP_PWA_SESSION_COOKIE,
  sanitizeDesktopPwaCookieOptions,
} from "@/lib/pwa/desktop-pwa-session";

export function isSupabaseConfigured(): boolean {
  return !!(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  );
}

type CookieWrite = {
  name: string;
  value: string;
  options?: Record<string, unknown>;
};

type CachedAuthSession = {
  user: User;
  expiresAt: number;
  refreshedCookies?: CookieWrite[];
};

type SessionCheckResult = {
  user: User | null;
  refreshedCookies: CookieWrite[];
};

const verifiedSessionCache = new Map<string, CachedAuthSession>();
const inFlightSessionChecks = new Map<string, Promise<SessionCheckResult>>();
const SESSION_CACHE_TTL_MS = 30_000;
const REFRESHED_SESSION_GRACE_MS = 5_000;

function getSessionCacheKey(request: NextRequest): string | null {
  const authCookies = request.cookies
    .getAll()
    .filter((c) => c.name.includes("-auth-token") && !c.name.includes("code-verifier"))
    .map((c) => `${c.name}=${c.value}`)
    .join(";");
  return authCookies.length > 0 ? authCookies : null;
}

function applyRefreshedCookies(
  request: NextRequest,
  headersToForward: Headers,
  refreshedCookies: CookieWrite[],
  isDesktopSession: boolean
): NextResponse {
  refreshedCookies.forEach(({ name, value }) => {
    request.cookies.set(name, value);
  });
  const response = NextResponse.next({
    request: { headers: headersToForward },
  });
  refreshedCookies.forEach(({ name, value, options }) => {
    response.cookies.set(
      name,
      value,
      sanitizeDesktopPwaCookieOptions(options, isDesktopSession)
    );
  });
  return response;
}

export async function updateSession(
  request: NextRequest,
  requestHeaders?: Headers
) {
  const headersToForward = requestHeaders ?? new Headers(request.headers);
  let supabaseResponse = NextResponse.next({
    request: { headers: headersToForward },
  });

  if (!isSupabaseConfigured()) {
    return { supabaseResponse, supabase: null, user: null as User | null };
  }

  let refreshedCookies: CookieWrite[] = [];
  const isDesktopSession = request.cookies.get(DESKTOP_PWA_SESSION_COOKIE)?.value === "1";
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          refreshedCookies = cookiesToSet.map(({ name, value, options }) => ({
            name,
            value,
            options: options as Record<string, unknown> | undefined,
          }));
          supabaseResponse = applyRefreshedCookies(
            request,
            headersToForward,
            refreshedCookies,
            isDesktopSession
          );
        },
      },
    }
  );

  const cacheKey = getSessionCacheKey(request);
  const fullKey = cacheKey
    ? `${isDesktopSession ? "desktop" : "standard"}:${cacheKey}`
    : null;
  const now = Date.now();
  if (fullKey) {
    const cached = verifiedSessionCache.get(fullKey);
    if (cached && cached.expiresAt > now) {
      if (cached.refreshedCookies && cached.refreshedCookies.length > 0) {
        supabaseResponse = applyRefreshedCookies(
          request,
          headersToForward,
          cached.refreshedCookies,
          isDesktopSession
        );
      }
      return { supabaseResponse, supabase, user: cached.user };
    }
    if (cached) {
      verifiedSessionCache.delete(fullKey);
    }

    const existingFlight = inFlightSessionChecks.get(fullKey);
    if (existingFlight) {
      const result = await existingFlight;
      if (result.refreshedCookies.length > 0) {
        supabaseResponse = applyRefreshedCookies(
          request,
          headersToForward,
          result.refreshedCookies,
          isDesktopSession
        );
      }
      return { supabaseResponse, supabase, user: result.user };
    }
  }

  const runCheck = async (): Promise<SessionCheckResult> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (user && fullKey) {
      if (verifiedSessionCache.size > 200) {
        verifiedSessionCache.clear();
      }
      if (refreshedCookies.length === 0) {
        verifiedSessionCache.set(fullKey, {
          user,
          expiresAt: Date.now() + SESSION_CACHE_TTL_MS,
        });
      } else {
        // Brief grace window prevents parallel pre-cookie requests from triggering
        // 409 concurrent refresh-token collisions while Set-Cookie propagates.
        verifiedSessionCache.set(fullKey, {
          user,
          expiresAt: Date.now() + REFRESHED_SESSION_GRACE_MS,
          refreshedCookies,
        });
        const updatedCacheKey = getSessionCacheKey(request);
        if (updatedCacheKey) {
          verifiedSessionCache.set(
            `${isDesktopSession ? "desktop" : "standard"}:${updatedCacheKey}`,
            {
              user,
              expiresAt: Date.now() + SESSION_CACHE_TTL_MS,
            }
          );
        }
      }
    }

    return { user, refreshedCookies };
  };

  if (fullKey) {
    const promise = runCheck().finally(() => {
      inFlightSessionChecks.delete(fullKey);
    });
    inFlightSessionChecks.set(fullKey, promise);
    const result = await promise;
    if (result.refreshedCookies.length > 0 && refreshedCookies.length === 0) {
      supabaseResponse = applyRefreshedCookies(
        request,
        headersToForward,
        result.refreshedCookies,
        isDesktopSession
      );
    }
    return { supabaseResponse, supabase, user: result.user };
  }

  const result = await runCheck();
  return { supabaseResponse, supabase, user: result.user };
}
