"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { completeGoogleLoginAction } from "@/app/(auth)/login/actions";
import {
  clearGoogleOneTapSuppression,
  generateGoogleNoncePair,
  getGoogleIdApi,
  GOOGLE_SIGN_IN_GENERIC_ERROR,
  isGoogleLastAuthMethod,
  isGoogleOneTapSuppressed,
  loadGoogleIdentityScript,
  markGoogleOneTapSuppressed,
  recordLastAuthMethod,
  revokeGoogleAutoSelect,
  shouldSuppressMomentNotification,
  type GoogleCredentialResponse,
} from "@/lib/auth/google-identity";
import { markDesktopPwaWindowSessionActive } from "@/lib/pwa/desktop-pwa-session";

function getButtonWidth(container: HTMLElement): number {
  const availableWidth = container.clientWidth;
  return Math.max(200, Math.min(availableWidth, 400));
}

export type GoogleSignInPortal = "staff" | "staff_pwa" | "public";

export type GoogleSignInPanelProps = {
  clientId: string;
  onError: (message: string | null) => void;
  staffPwa?: boolean;
  returnTo?: string | null;
  loggedOut?: boolean;
  portal?: GoogleSignInPortal;
  enableOneTap?: boolean;
  onSignedIn?: () => void | Promise<void>;
  renderButton?: boolean;
  variant?: "light" | "dark";
  publicNextPath?: string;
};

export function GoogleSignInPanel({
  clientId,
  onError,
  staffPwa = false,
  returnTo = null,
  loggedOut = false,
  portal,
  enableOneTap = true,
  onSignedIn,
  renderButton = true,
  variant = "light",
  publicNextPath = "/",
}: GoogleSignInPanelProps) {
  const router = useRouter();
  const resolvedPortal: GoogleSignInPortal = portal ?? (staffPwa ? "staff_pwa" : "staff");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLDivElement | null>(null);
  const lastRenderedWidthRef = useRef(0);
  const authInFlightRef = useRef(false);
  const transitionStartedRef = useRef(false);
  const mountedRef = useRef(false);
  const rawNonceRef = useRef<string | null>(null);
  const oneTapPromptedRef = useRef(false);
  const handleCredentialRef = useRef<(response: GoogleCredentialResponse) => Promise<void>>(
    async () => {}
  );

  const [isReady, setIsReady] = useState(false);
  const [isUnavailable, setIsUnavailable] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isRedirectingOAuth, setIsRedirectingOAuth] = useState(false);
  const [showLastUsed, setShowLastUsed] = useState(false);
  const [usableWidth, setUsableWidth] = useState(0);
  const [offerRedirectFallback, setOfferRedirectFallback] = useState(false);

  const initializeWithFreshNonce = useCallback(async () => {
    const googleId = getGoogleIdApi();
    if (!googleId) return false;

    const { rawNonce, hashedNonce } = await generateGoogleNoncePair();
    rawNonceRef.current = rawNonce;

    googleId.initialize({
      client_id: clientId,
      callback: (response) => {
        void handleCredentialRef.current(response);
      },
      nonce: hashedNonce,
      ux_mode: "popup",
      context: "signin",
      auto_select: false,
      cancel_on_tap_outside: true,
      itp_support: true,
      use_fedcm_for_prompt: true,
      use_fedcm_for_button: true,
    });
    return true;
  }, [clientId]);

  const handleCredential = useCallback(
    async (response: GoogleCredentialResponse) => {
      if (authInFlightRef.current || transitionStartedRef.current) return;

      onError(null);

      if (!response.credential) {
        setOfferRedirectFallback(true);
        onError("Google sign-in was cancelled before completing. Try again or continue with email.");
        void initializeWithFreshNonce().catch(() => undefined);
        return;
      }

      authInFlightRef.current = true;
      setIsProcessing(true);

      try {
        const supabase = createClient();
        const rawNonce = rawNonceRef.current ?? undefined;
        rawNonceRef.current = null;

        const { error } = await supabase.auth.signInWithIdToken({
          provider: "google",
          token: response.credential,
          ...(rawNonce ? { nonce: rawNonce } : {}),
        });

        if (error) {
          throw new Error(GOOGLE_SIGN_IN_GENERIC_ERROR);
        }

        recordLastAuthMethod("google");
        clearGoogleOneTapSuppression();

        if (resolvedPortal === "public") {
          transitionStartedRef.current = true;
          if (onSignedIn) {
            await onSignedIn();
          } else {
            router.refresh();
          }
          return;
        }

        const result = await completeGoogleLoginAction({
          staffPwa: resolvedPortal === "staff_pwa" || staffPwa,
          returnTo,
        });

        if (!result.ok) {
          throw new Error(result.error || GOOGLE_SIGN_IN_GENERIC_ERROR);
        }

        if (resolvedPortal === "staff" && !staffPwa) {
          markDesktopPwaWindowSessionActive();
          if (result.redirectTo.startsWith("/crm") && typeof window !== "undefined") {
            try {
              window.sessionStorage.setItem("cradlehub:crm_just_signed_in", String(Date.now()));
            } catch {
              // Ignore storage access errors.
            }
          }
        }

        transitionStartedRef.current = true;
        router.replace(result.redirectTo);
        router.refresh();
      } catch (err) {
        if (!transitionStartedRef.current && mountedRef.current) {
          authInFlightRef.current = false;
          setIsProcessing(false);
          setOfferRedirectFallback(true);
          const message =
            err instanceof Error && err.message ? err.message : GOOGLE_SIGN_IN_GENERIC_ERROR;
          onError(message);
          void initializeWithFreshNonce().catch(() => undefined);
        }
      }
    },
    [
      initializeWithFreshNonce,
      onError,
      onSignedIn,
      resolvedPortal,
      returnTo,
      router,
      staffPwa,
    ]
  );

  useEffect(() => {
    handleCredentialRef.current = handleCredential;
  }, [handleCredential]);

  const handleOAuthRedirectFallback = useCallback(async () => {
    if (isProcessing || isRedirectingOAuth) return;
    onError(null);
    setIsRedirectingOAuth(true);

    try {
      if (resolvedPortal === "staff" && !staffPwa) {
        markDesktopPwaWindowSessionActive();
        if (returnTo?.startsWith("/crm") && typeof window !== "undefined") {
          try {
            window.sessionStorage.setItem("cradlehub:crm_just_signed_in", String(Date.now()));
          } catch {
            // Ignore storage access errors.
          }
        }
      }
      const supabase = createClient();
      const callbackUrl = new URL("/auth/callback", window.location.origin);
      callbackUrl.searchParams.set("portal", resolvedPortal);

      if (resolvedPortal === "public") {
        callbackUrl.searchParams.set("next", publicNextPath || window.location.pathname || "/");
      } else if (returnTo) {
        callbackUrl.searchParams.set("next", returnTo);
      }

      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: callbackUrl.toString(),
          queryParams: {
            prompt: "select_account",
          },
        },
      });

      if (error) {
        throw error;
      }
    } catch {
      if (mountedRef.current) {
        setIsRedirectingOAuth(false);
        onError(GOOGLE_SIGN_IN_GENERIC_ERROR);
      }
    }
  }, [
    isProcessing,
    isRedirectingOAuth,
    onError,
    publicNextPath,
    resolvedPortal,
    returnTo,
    staffPwa,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    if (loggedOut) {
      markGoogleOneTapSuppressed("logout");
      revokeGoogleAutoSelect();
      const url = new URL(window.location.href);
      if (url.searchParams.has("loggedOut")) {
        url.searchParams.delete("loggedOut");
        window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
      }
    }

    const frame = window.requestAnimationFrame(() => {
      if (mountedRef.current) {
        setShowLastUsed(isGoogleLastAuthMethod());
      }
    });

    return () => {
      window.cancelAnimationFrame(frame);
      mountedRef.current = false;
    };
  }, [loggedOut]);

  useEffect(() => {
    let cancelled = false;
    let observer: ResizeObserver | null = null;

    async function initialize() {
      try {
        await loadGoogleIdentityScript();
        if (cancelled) return;

        const googleId = getGoogleIdApi();
        if (!googleId) {
          throw new Error("Google Identity Services is unavailable.");
        }

        const initialized = await initializeWithFreshNonce();
        if (cancelled || !initialized) return;

        if (renderButton) {
          const container = containerRef.current;
          const button = buttonRef.current;
          if (!container || !button) {
            throw new Error("Google sign-in container is unavailable.");
          }

          const renderOfficialButton = () => {
            if (cancelled || !buttonRef.current || !containerRef.current) return;

            const nextWidth = getButtonWidth(containerRef.current);
            setUsableWidth(containerRef.current.clientWidth);

            if (
              lastRenderedWidthRef.current > 0 &&
              Math.abs(nextWidth - lastRenderedWidthRef.current) < 8
            ) {
              return;
            }

            lastRenderedWidthRef.current = nextWidth;
            buttonRef.current.replaceChildren();
            googleId.renderButton(buttonRef.current, {
              type: "standard",
              theme: "outline",
              size: "large",
              text: "continue_with",
              shape: "rectangular",
              logo_alignment: "left",
              width: nextWidth,
            });

            setIsReady(true);
          };

          renderOfficialButton();
          observer = new ResizeObserver(renderOfficialButton);
          observer.observe(container);
        } else {
          setIsReady(true);
        }

        if (enableOneTap && !loggedOut && !isGoogleOneTapSuppressed() && !oneTapPromptedRef.current) {
          oneTapPromptedRef.current = true;
          googleId.prompt((notification) => {
            if (shouldSuppressMomentNotification(notification)) {
              markGoogleOneTapSuppressed("dismissed");
            }
          });
        }
      } catch {
        if (!cancelled) {
          setIsUnavailable(true);
          setIsReady(false);
          setOfferRedirectFallback(true);
        }
      }
    }

    void initialize();

    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [enableOneTap, initializeWithFreshNonce, loggedOut, renderButton]);

  if (!renderButton) {
    return null;
  }

  const fallbackButtonClasses =
    variant === "dark"
      ? "flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-[#355044] bg-[#0E2B20] px-3 text-[13px] font-medium text-[#FAF5E9] transition hover:border-[#C8A96B] disabled:opacity-60"
      : "flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-[#DADCE0] bg-white px-3 text-[13px] font-medium text-[#3C4043] transition hover:bg-[#F8F9FA] disabled:opacity-60";

  if (isUnavailable) {
    return (
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={() => void handleOAuthRedirectFallback()}
          disabled={isRedirectingOAuth}
          className={fallbackButtonClasses}
        >
          {isRedirectingOAuth ? (
            <>
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              <span>Redirecting to Google…</span>
            </>
          ) : (
            <span>Continue with Google</span>
          )}
        </button>
        <p
          className={
            variant === "dark"
              ? "text-center text-[10.5px] text-[#9AAFA1]"
              : "text-center text-[10.5px] text-[#8F8074]"
          }
        >
          Uses secure Google redirect because One Tap is blocked in this browser.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div
        ref={containerRef}
        className="relative flex min-h-11 w-full items-center justify-center"
        aria-busy={!isReady || isProcessing || isRedirectingOAuth}
        aria-live="polite"
      >
        {!isReady ? (
          <div
            className={
              variant === "dark"
                ? "absolute inset-0 flex h-11 items-center justify-center rounded-lg border border-[#355044] bg-[#0E2B20]"
                : "absolute inset-0 flex h-11 items-center justify-center rounded-lg border border-[#EFE8E0] bg-[#FAF8F5]"
            }
          >
            <span
              className={
                variant === "dark"
                  ? "h-3 w-36 animate-pulse rounded-full bg-[#244D3C]"
                  : "h-3 w-36 animate-pulse rounded-full bg-[#E7DDD2]"
              }
            />
          </div>
        ) : null}

        <div
          ref={buttonRef}
          className={isProcessing || isRedirectingOAuth ? "pointer-events-none opacity-60" : undefined}
        />

        {showLastUsed && usableWidth >= 360 ? (
          <span className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-full bg-white/95 px-2 py-0.5 text-[10px] font-semibold text-[#8A6F48] shadow-sm min-[380px]:inline-flex">
            Last used
          </span>
        ) : null}

        {isProcessing ? (
          <span className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center justify-center rounded-full bg-white/95 p-1 shadow-sm">
            <Loader2 className="size-3.5 animate-spin text-[#8A6F48]" aria-hidden="true" />
            <span className="sr-only">Completing Google sign-in</span>
          </span>
        ) : null}
      </div>

      {offerRedirectFallback ? (
        <button
          type="button"
          onClick={() => void handleOAuthRedirectFallback()}
          disabled={isProcessing || isRedirectingOAuth}
          className={
            variant === "dark"
              ? "self-center text-[11px] font-medium text-[#C8A96B] underline-offset-2 hover:underline disabled:opacity-50"
              : "self-center text-[11px] font-medium text-[#846B49] underline-offset-2 hover:underline disabled:opacity-50"
          }
        >
          {isRedirectingOAuth ? "Redirecting to Google…" : "Try redirect sign-in with Google"}
        </button>
      ) : null}
    </div>
  );
}
