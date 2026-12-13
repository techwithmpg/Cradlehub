/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearGoogleOneTapSuppression,
  generateGoogleNoncePair,
  hashGoogleNonce,
  isEligiblePublicOneTapPath,
  isGoogleOneTapSuppressed,
  markGoogleOneTapSuppressed,
  ONE_TAP_DISMISSAL_COOLDOWN_MS,
  ONE_TAP_LOGOUT_COOLDOWN_MS,
  resolveAuthPortalErrorMessage,
  revokeGoogleAutoSelect,
  shouldSuppressMomentNotification,
} from "@/lib/auth/google-identity";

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
  delete (window as { google?: unknown }).google;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("google-identity helpers", () => {
  it("generates a cryptographic raw nonce and matching SHA-256 hex digest", async () => {
    const first = await generateGoogleNoncePair();
    const second = await generateGoogleNoncePair();

    expect(first.rawNonce.length).toBeGreaterThanOrEqual(32);
    expect(first.hashedNonce).toMatch(/^[a-f0-9]{64}$/);
    expect(await hashGoogleNonce(first.rawNonce)).toBe(first.hashedNonce);
    expect(second.rawNonce).not.toBe(first.rawNonce);
    expect(second.hashedNonce).not.toBe(first.hashedNonce);
  });

  it("enforces dismissal and explicit logout One Tap suppression cooldowns", () => {
    const t0 = 1_700_000_000_000;
    expect(isGoogleOneTapSuppressed(t0)).toBe(false);

    markGoogleOneTapSuppressed("dismissed", t0);
    expect(isGoogleOneTapSuppressed(t0 + ONE_TAP_DISMISSAL_COOLDOWN_MS - 1000)).toBe(true);
    expect(isGoogleOneTapSuppressed(t0 + ONE_TAP_DISMISSAL_COOLDOWN_MS + 1000)).toBe(false);

    markGoogleOneTapSuppressed("logout", t0);
    expect(isGoogleOneTapSuppressed(t0 + ONE_TAP_LOGOUT_COOLDOWN_MS - 1000)).toBe(true);
    expect(isGoogleOneTapSuppressed(t0 + ONE_TAP_LOGOUT_COOLDOWN_MS + 1000)).toBe(false);

    clearGoogleOneTapSuppression();
    expect(isGoogleOneTapSuppressed(t0)).toBe(false);
  });

  it("calls GIS cancel and disableAutoSelect when revoking auto-select", () => {
    const cancel = vi.fn();
    const disableAutoSelect = vi.fn();
    (window as { google?: unknown }).google = {
      accounts: {
        id: { cancel, disableAutoSelect },
      },
    };

    revokeGoogleAutoSelect();

    expect(cancel).toHaveBeenCalledOnce();
    expect(disableAutoSelect).toHaveBeenCalledOnce();
  });

  it("suppresses One Tap on user dismissal or tap outside, but not credential return", () => {
    expect(
      shouldSuppressMomentNotification({
        isDismissedMoment: () => true,
        getDismissedReason: () => "credential_returned",
      })
    ).toBe(false);

    expect(
      shouldSuppressMomentNotification({
        isDismissedMoment: () => true,
        getDismissedReason: () => "cancel_called",
      })
    ).toBe(true);

    expect(
      shouldSuppressMomentNotification({
        isSkippedMoment: () => true,
        getSkippedReason: () => "user_cancel",
      })
    ).toBe(true);
  });

  it("restricts background public One Tap to eligible customer routes", () => {
    expect(isEligiblePublicOneTapPath("/")).toBe(true);
    expect(isEligiblePublicOneTapPath("/services")).toBe(true);
    expect(isEligiblePublicOneTapPath("/book")).toBe(true);
    expect(isEligiblePublicOneTapPath("/reset-password")).toBe(false);
    expect(isEligiblePublicOneTapPath("/auth/callback")).toBe(false);
    expect(isEligiblePublicOneTapPath("/crm/today")).toBe(false);
    expect(isEligiblePublicOneTapPath("/staff/today")).toBe(false);
    expect(isEligiblePublicOneTapPath("/scan/abc")).toBe(false);
  });

  it("maps known portal error codes to safe recovery messages", () => {
    expect(resolveAuthPortalErrorMessage("staff_inactive")).toContain("inactive or archived");
    expect(resolveAuthPortalErrorMessage("staff_unlinked")).toContain("sign in below");
    expect(resolveAuthPortalErrorMessage(null)).toBeNull();
  });
});
