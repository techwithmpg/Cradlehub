"use client";

export const GOOGLE_SCRIPT_ID = "google-identity-services";
export const GOOGLE_SCRIPT_SRC = "https://accounts.google.com/gsi/client";
export const LAST_AUTH_METHOD_KEY = "cradlehub:last-auth-method";
export const ONE_TAP_SUPPRESSED_UNTIL_KEY = "cradlehub:google-one-tap-suppressed-until";
export const ONE_TAP_DISMISSAL_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes
export const ONE_TAP_LOGOUT_COOLDOWN_MS = 12 * 60 * 60 * 1000; // 12 hours

export const GOOGLE_SIGN_IN_GENERIC_ERROR =
  "Google sign-in could not be completed. Try again or use your email and password.";

export type AuthPortalErrorCode =
  | "staff_inactive"
  | "staff_unlinked"
  | "google_unverified"
  | "google_disabled"
  | "google_failed"
  | "oauth_failed";

export const AUTH_PORTAL_ERROR_MESSAGES: Record<AuthPortalErrorCode, string> = {
  staff_inactive:
    "This staff account is inactive or archived and cannot access CradleHub workspaces. Contact your branch manager or owner.",
  staff_unlinked:
    "This Google account is not connected to an active CradleHub staff profile.\n\nIf you already have a staff account under a different email, sign in below with your CradleHub email and password (or reset your password) and link Google from your profile.",
  google_unverified:
    "Your Google account email must be verified before signing in to CradleHub.",
  google_disabled:
    "Google sign-in is disabled. Please sign in with your email and password.",
  google_failed: GOOGLE_SIGN_IN_GENERIC_ERROR,
  oauth_failed:
    "Google sign-in could not be verified on the server. Please try again or sign in with your email and password.",
};

export function resolveAuthPortalErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  if (code in AUTH_PORTAL_ERROR_MESSAGES) {
    return AUTH_PORTAL_ERROR_MESSAGES[code as AuthPortalErrorCode];
  }
  return AUTH_PORTAL_ERROR_MESSAGES.google_failed;
}

export type GoogleCredentialResponse = {
  credential?: string;
  select_by?: string;
};

export type GooglePromptMomentNotification = {
  isDisplayMoment?: () => boolean;
  isDisplayed?: () => boolean;
  isNotDisplayed?: () => boolean;
  getNotDisplayedReason?: () => string;
  isSkippedMoment?: () => boolean;
  getSkippedReason?: () => string;
  isDismissedMoment?: () => boolean;
  getDismissedReason?: () => string;
  getMomentType?: () => string;
};

export type GoogleButtonConfiguration = {
  type: "standard";
  theme: "outline" | "filled_blue" | "filled_black";
  size: "large" | "medium" | "small";
  text: "continue_with" | "signin_with" | "signup_with" | "signin";
  shape: "rectangular" | "pill" | "circle" | "square";
  logo_alignment: "left" | "center";
  width: number;
};

export type GoogleIdInitializeConfiguration = {
  client_id: string;
  callback: (response: GoogleCredentialResponse) => void;
  nonce?: string;
  ux_mode: "popup";
  context: "signin" | "signup" | "use";
  auto_select: false;
  cancel_on_tap_outside?: boolean;
  itp_support?: boolean;
  use_fedcm_for_prompt?: boolean;
  use_fedcm_for_button?: boolean;
};

export type GoogleIdApi = {
  initialize: (configuration: GoogleIdInitializeConfiguration) => void;
  renderButton: (parent: HTMLElement, options: GoogleButtonConfiguration) => void;
  prompt: (momentListener?: (notification: GooglePromptMomentNotification) => void) => void;
  cancel?: () => void;
  disableAutoSelect?: () => void;
};

export type GoogleIdentityWindow = Window &
  typeof globalThis & {
    google?: {
      accounts?: {
        id?: GoogleIdApi;
      };
    };
    __cradleGoogleIdentityPromise?: Promise<void>;
  };

declare global {
  interface Window {
    __cradleGoogleIdentityPromise?: Promise<void>;
  }
}

export function getGoogleIdentityWindow(): GoogleIdentityWindow {
  return window as GoogleIdentityWindow;
}

export function getGoogleIdApi(): GoogleIdApi | null {
  return getGoogleIdentityWindow().google?.accounts?.id ?? null;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function hashGoogleNonce(rawNonce: string): Promise<string> {
  const encoded = new TextEncoder().encode(rawNonce);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
  return bytesToHex(new Uint8Array(digest));
}

export async function generateGoogleNoncePair(): Promise<{
  rawNonce: string;
  hashedNonce: string;
}> {
  const randomBytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(randomBytes);
  const rawNonce = bytesToBase64Url(randomBytes);
  const hashedNonce = await hashGoogleNonce(rawNonce);
  return { rawNonce, hashedNonce };
}

export function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Google Identity Services requires a browser window."));
  }
  if (getGoogleIdApi()) return Promise.resolve();

  const googleWindow = getGoogleIdentityWindow();
  if (googleWindow.__cradleGoogleIdentityPromise) {
    return googleWindow.__cradleGoogleIdentityPromise;
  }

  googleWindow.__cradleGoogleIdentityPromise = new Promise<void>((resolve, reject) => {
    const existing = document.getElementById(GOOGLE_SCRIPT_ID) as HTMLScriptElement | null;

    if (existing) {
      if (getGoogleIdApi()) {
        resolve();
        return;
      }
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => {
          googleWindow.__cradleGoogleIdentityPromise = undefined;
          reject(new Error("Google Identity Services failed to load."));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement("script");
    script.id = GOOGLE_SCRIPT_ID;
    script.src = GOOGLE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener(
      "error",
      () => {
        googleWindow.__cradleGoogleIdentityPromise = undefined;
        reject(new Error("Google Identity Services failed to load."));
      },
      { once: true }
    );
    document.head.appendChild(script);
  });

  return googleWindow.__cradleGoogleIdentityPromise;
}

function readStorageNumber(storage: Storage | undefined, key: string): number {
  if (!storage) return 0;
  try {
    const raw = storage.getItem(key);
    if (!raw) return 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeStorageItem(storage: Storage | undefined, key: string, value: string): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode access errors.
  }
}

function removeStorageItem(storage: Storage | undefined, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage access errors.
  }
}

export function isGoogleOneTapSuppressed(now = Date.now()): boolean {
  if (typeof window === "undefined") return true;
  const sessionUntil = readStorageNumber(window.sessionStorage, ONE_TAP_SUPPRESSED_UNTIL_KEY);
  const localUntil = readStorageNumber(window.localStorage, ONE_TAP_SUPPRESSED_UNTIL_KEY);
  return Math.max(sessionUntil, localUntil) > now;
}

export function markGoogleOneTapSuppressed(
  reason: "dismissed" | "logout",
  now = Date.now()
): void {
  if (typeof window === "undefined") return;
  const duration =
    reason === "logout" ? ONE_TAP_LOGOUT_COOLDOWN_MS : ONE_TAP_DISMISSAL_COOLDOWN_MS;
  const nextUntil = now + duration;
  const existing = Math.max(
    readStorageNumber(window.sessionStorage, ONE_TAP_SUPPRESSED_UNTIL_KEY),
    readStorageNumber(window.localStorage, ONE_TAP_SUPPRESSED_UNTIL_KEY)
  );
  const finalUntil = String(Math.max(existing, nextUntil));
  writeStorageItem(window.sessionStorage, ONE_TAP_SUPPRESSED_UNTIL_KEY, finalUntil);
  writeStorageItem(window.localStorage, ONE_TAP_SUPPRESSED_UNTIL_KEY, finalUntil);
}

export function clearGoogleOneTapSuppression(): void {
  if (typeof window === "undefined") return;
  removeStorageItem(window.sessionStorage, ONE_TAP_SUPPRESSED_UNTIL_KEY);
  removeStorageItem(window.localStorage, ONE_TAP_SUPPRESSED_UNTIL_KEY);
}

export function revokeGoogleAutoSelect(): void {
  if (typeof window === "undefined") return;
  const googleId = getGoogleIdApi();
  try {
    googleId?.cancel?.();
    googleId?.disableAutoSelect?.();
  } catch {
    // Ignore GIS teardown errors when not initialized.
  }
}

export function recordLastAuthMethod(method: "google" | "password"): void {
  if (typeof window === "undefined") return;
  writeStorageItem(window.localStorage, LAST_AUTH_METHOD_KEY, method);
}

export function isGoogleLastAuthMethod(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(LAST_AUTH_METHOD_KEY) === "google";
  } catch {
    return false;
  }
}

export function shouldSuppressMomentNotification(
  notification: GooglePromptMomentNotification
): boolean {
  const skipped = notification.isSkippedMoment?.() ?? false;
  const dismissed = notification.isDismissedMoment?.() ?? false;
  if (dismissed) {
    const reason = notification.getDismissedReason?.();
    return reason !== "credential_returned";
  }
  if (skipped) {
    const reason = notification.getSkippedReason?.();
    return reason === "user_cancel" || reason === "tap_outside";
  }
  return false;
}

export function isEligiblePublicOneTapPath(pathname: string): boolean {
  if (!pathname) return false;
  if (
    pathname.startsWith("/reset-password") ||
    pathname.startsWith("/auth") ||
    pathname.startsWith("/forgot-password") ||
    pathname.startsWith("/staff-onboarding") ||
    pathname.startsWith("/account") ||
    pathname.startsWith("/scan") ||
    pathname.startsWith("/crm") ||
    pathname.startsWith("/owner") ||
    pathname.startsWith("/manager") ||
    pathname.startsWith("/staff") ||
    pathname.startsWith("/driver") ||
    pathname.startsWith("/select-workspace")
  ) {
    return false;
  }
  return true;
}
