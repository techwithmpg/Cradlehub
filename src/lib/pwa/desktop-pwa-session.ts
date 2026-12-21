export const DESKTOP_PWA_SESSION_KEY = "cradlehub:desktop_pwa_window_session";
export const DESKTOP_PWA_SESSION_COOKIE = "cradlehub-desktop-session";

export type PwaSessionCookieOptions = {
  maxAge?: number;
  expires?: Date;
  path?: string;
  domain?: string;
  sameSite?: "lax" | "strict" | "none" | boolean;
  secure?: boolean;
  httpOnly?: boolean;
};

/**
 * Strips persistent Max-Age / Expires attributes when a desktop PWA session
 * is active, converting Supabase auth cookies into browser-session cookies
 * without breaking `maxAge: 0` logout deletions.
 */
export function sanitizeDesktopPwaCookieOptions<T extends Record<string, unknown>>(
  options: T | undefined,
  sessionOnly: boolean
): T | undefined {
  if (!sessionOnly || !options) return options;
  if (options.maxAge === 0) return options;
  const copy: Record<string, unknown> = { ...options };
  delete copy.maxAge;
  delete copy.expires;
  return copy as T;
}

export function isStandaloneDesktopPwa(): boolean {
  if (typeof window === "undefined") return false;
  const standaloneMedia =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  const navigatorStandalone =
    "standalone" in window.navigator &&
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  return Boolean(standaloneMedia || navigatorStandalone);
}

export function hasDesktopPwaWindowSession(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(DESKTOP_PWA_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

export function markDesktopPwaWindowSessionActive(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(DESKTOP_PWA_SESSION_KEY, "1");
  } catch {
    // Ignore storage access errors.
  }
}

export function clearDesktopPwaWindowSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(DESKTOP_PWA_SESSION_KEY);
  } catch {
    // Ignore storage access errors.
  }
}

export function isColdPwaLogoutPending(): boolean {
  return isStandaloneDesktopPwa() && !hasDesktopPwaWindowSession();
}
