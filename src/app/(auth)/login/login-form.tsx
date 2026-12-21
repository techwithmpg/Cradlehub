"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { AlertCircle, CheckCircle2, Loader2, Lock, Mail, MonitorUp, ShieldCheck } from "lucide-react";
import { PasswordInput } from "@/components/shared/password-input";
import { GooglePersonalizedSignIn } from "./google-personalized-sign-in";
import { loginAction, type LoginState } from "./actions";
import {
  markGoogleOneTapSuppressed,
  recordLastAuthMethod,
  resolveAuthPortalErrorMessage,
} from "@/lib/auth/google-identity";
import {
  clearDesktopPwaWindowSession,
  markDesktopPwaWindowSessionActive,
} from "@/lib/pwa/desktop-pwa-session";
import { PASSWORD_UPDATED_LOGIN_MESSAGE } from "./messages";
import styles from "./login-branding.module.css";

const initialState: LoginState = {};

function CompactDivider() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="h-px flex-1 bg-[#ECE7E0]" />

      <span className="shrink-0 text-[10.5px] font-medium text-[#97887B]">
        or continue with email
      </span>

      <span className="h-px flex-1 bg-[#ECE7E0]" />
    </div>
  );
}

function subscribeNoop() {
  return () => {};
}

function getIsExtendedScreenClient(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean((window.screen as Screen & { isExtended?: boolean }).isExtended);
}

function getIsStandaloneClient(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(display-mode: standalone)").matches;
}

export function LoginForm({
  passwordUpdated,
  staffPwa = false,
  workspace = null,
  returnTo = null,
  loggedOut = false,
  coldStart = false,
  authError = null,
}: {
  passwordUpdated: boolean;
  staffPwa?: boolean;
  workspace?: "crm" | "owner" | null;
  returnTo?: string | null;
  loggedOut?: boolean;
  coldStart?: boolean;
  authError?: string | null;
}) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState(loginAction, initialState);
  const isCrmWorkspace = workspace === "crm";
  const isDesktopPwaWorkspace = workspace === "crm" || workspace === "owner";
  const isExtendedScreen = useSyncExternalStore(subscribeNoop, getIsExtendedScreenClient, () => false);
  const isStandalone = useSyncExternalStore(subscribeNoop, getIsStandaloneClient, () => false);

  const [googleError, setGoogleError] = useState<string | null>(() =>
    resolveAuthPortalErrorMessage(authError)
  );

  const googleClientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID?.trim();

  const visibleError = googleError ?? state.error;

  useEffect(() => {
    if (coldStart || loggedOut || visibleError) {
      clearDesktopPwaWindowSession();
    }
  }, [coldStart, loggedOut, visibleError]);

  useEffect(() => {
    if (!isCrmWorkspace) return;
    const warmDestination = returnTo && returnTo.startsWith("/crm") ? returnTo : "/crm/today";
    try {
      router.prefetch(warmDestination);
    } catch {
      // Best-effort route warm-up while signing in.
    }
  }, [isCrmWorkspace, returnTo, router]);

  const clearGoogleError = useCallback(() => setGoogleError(null), []);
  const handlePasswordFormSubmit = useCallback(() => {
    clearGoogleError();
    recordLastAuthMethod("password");
    if (!staffPwa) {
      markDesktopPwaWindowSessionActive();
    }
    if (isCrmWorkspace && typeof window !== "undefined") {
      try {
        window.sessionStorage.setItem("cradlehub:crm_just_signed_in", String(Date.now()));
      } catch {
        // Ignore storage access errors.
      }
    }
    if (loggedOut) {
      markGoogleOneTapSuppressed("logout");
    }
  }, [clearGoogleError, isCrmWorkspace, loggedOut, staffPwa]);

  if (staffPwa) {
    return (
      <main className="min-h-dvh w-full overflow-x-hidden bg-[#0E2B20] text-[#F7F3EB] sm:bg-[#091C14]">
        <div
          className="mx-auto flex min-h-dvh w-full min-w-0 max-w-[460px] flex-col justify-between bg-[#0E2B20] px-5 py-8 sm:px-6 sm:shadow-[0_0_70px_rgba(0,0,0,0.35)]"
          style={{
            paddingTop: "calc(32px + env(safe-area-inset-top, 0px))",
            paddingBottom: "calc(24px + env(safe-area-inset-bottom, 0px))",
          }}
        >
          <div className="text-center">
            <div className="mx-auto mb-4 grid h-[54px] w-[54px] place-items-center overflow-hidden rounded-full border border-[#C8A96B] bg-[#163A2B] shadow-[0_8px_22px_rgba(0,0,0,0.22)]">
              <Image
                src="/staff-pwa-icon-48-gold.png"
                alt=""
                width={40}
                height={40}
                priority
                className="size-9 object-contain"
              />
            </div>
            <h1
              className="text-[36px] font-medium leading-none tracking-[-0.04em] text-[#F7F3EB]"
              style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
            >
              CradleHub
            </h1>
            <p className="mt-2.5 text-xs text-[#BFCAC1]">
              Staff operations, thoughtfully in hand.
            </p>
          </div>

          <section className="my-6 rounded-[24px] border border-[#355044] bg-[#163A2B]/85 p-5 shadow-[0_18px_40px_rgba(5,16,12,0.35)]">
            <div className="mb-4">
              <div className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#C8A96B]">
                Staff Workspace Sign-In
              </div>
              <h2
                className="mt-1 text-[24px] font-medium leading-tight text-[#FFFDF8]"
                style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
              >
                Welcome back
              </h2>
            </div>

            <div className="flex flex-col gap-3">
              {passwordUpdated ? (
                <div className="flex items-start gap-2 rounded-xl border border-[#C8A96B]/40 bg-[#0E2B20] px-3 py-2.5 text-xs text-[#EEE3CA]">
                  <CheckCircle2 className="mt-px size-4 shrink-0 text-[#C8A96B]" />
                  <span>{PASSWORD_UPDATED_LOGIN_MESSAGE}</span>
                </div>
              ) : null}

              {coldStart && !visibleError ? (
              <div className="flex items-start gap-2 rounded-xl border border-[#D9E2DA] bg-[#F4F8F5] px-3 py-2.5 text-[11px] text-[#28503D]">
                <ShieldCheck className="mt-px size-3.5 shrink-0" />

                <span>
                  Fresh app session started. Sign in to prepare and sync your workspace.
                </span>
              </div>
            ) : null}

            {visibleError ? (
                <div
                  className="flex items-start gap-2 whitespace-pre-line rounded-xl border border-[#D9B5AE]/45 bg-[#3B1915] px-3 py-2.5 text-xs text-[#F9E3DF]"
                  role={googleError ? "alert" : undefined}
                >
                  <AlertCircle className="mt-px size-4 shrink-0 text-[#E5988E]" />
                  <span>{visibleError}</span>
                </div>
              ) : null}

              {googleClientId ? (
                <>
                  <GooglePersonalizedSignIn
                    clientId={googleClientId}
                    onError={setGoogleError}
                    staffPwa={true}
                    returnTo={returnTo}
                    loggedOut={loggedOut}
                  />
                  <div className="flex items-center gap-2.5">
                    <span className="h-px flex-1 bg-[#355044]" />
                    <span className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#9AAFA1]">
                      or continue with email
                    </span>
                    <span className="h-px flex-1 bg-[#355044]" />
                  </div>
                </>
              ) : null}

              <form
                action={formAction}
                className="flex flex-col gap-3"
                onFocusCapture={clearGoogleError}
                onSubmit={handlePasswordFormSubmit}
              >
                <input type="hidden" name="staffPwa" value="1" />
                {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="email"
                    className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#BFCAC1]"
                  >
                    Email address
                  </label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[#9AAFA1]" />
                    <input
                      id="email"
                      name="email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      placeholder="you@cradlespa.com"
                      className={`h-[49px] w-full rounded-[13px] border border-[#355044] bg-[#0E2B20] pl-10 pr-3.5 text-sm text-[#FFFDF8] placeholder:text-[#7E9286] focus:border-[#C8A96B] focus:outline-none focus:ring-2 focus:ring-[#C8A96B]/25${
                        state.fieldErrors?.email ? " border-[#D98276]" : ""
                      }`}
                    />
                  </div>
                  {state.fieldErrors?.email ? (
                    <p className="text-[11px] text-[#F3B0A6]">{state.fieldErrors.email}</p>
                  ) : null}
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="password"
                    className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#BFCAC1]"
                  >
                    Password
                  </label>
                  <PasswordInput
                    id="password"
                    name="password"
                    autoComplete="current-password"
                    placeholder="••••••••"
                    leadingIcon={<Lock className="size-4 text-[#9AAFA1]" aria-hidden="true" />}
                    toggleTabIndex={-1}
                    wrapperClassName="w-full"
                    className={`h-[49px] w-full rounded-[13px] border border-[#355044] bg-[#0E2B20] text-sm text-[#FFFDF8] placeholder:text-[#7E9286] focus:border-[#C8A96B] focus:outline-none focus:ring-2 focus:ring-[#C8A96B]/25${
                      state.fieldErrors?.password ? " is-error border-[#D98276]" : ""
                    }`}
                  />
                  {state.fieldErrors?.password ? (
                    <p className="text-[11px] text-[#F3B0A6]">{state.fieldErrors.password}</p>
                  ) : null}
                </div>

                <button
                  type="submit"
                  disabled={pending}
                  className="mt-1 flex min-h-[52px] w-full items-center justify-center gap-2 rounded-[15px] bg-[#C8A96B] px-5 text-[14px] font-bold text-[#0E2B20] shadow-[0_8px_22px_rgba(0,0,0,0.2)] transition active:scale-[0.98] disabled:opacity-55"
                >
                  {pending ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      Signing in…
                    </>
                  ) : (
                    <>
                      <ShieldCheck size={17} />
                      Sign in
                    </>
                  )}
                </button>

                <Link
                  href="/forgot-password"
                  className="flex min-h-[44px] items-center justify-center text-xs font-semibold text-[#C8A96B] transition hover:text-[#EEE3CA]"
                >
                  Forgot password?
                </Link>
              </form>
            </div>
          </section>

          <p className="text-center text-[10px] leading-relaxed text-[#92A398]">
            Authenticated sessions enforce role &amp; branch permissions on the server.
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className={styles.screen}>
      <div className={styles.shell}>
        {/* =========================
            MOBILE BRAND HEADER
        ========================== */}

        <div className={`${styles.mobileBrand} mb-3 flex items-center justify-center gap-3`}>
          <div className={`${styles.logoTile} size-[52px] rounded-[16px]`}>
            <Image
              src={
                staffPwa
                  ? "/staff-pwa-icon-48-gold.png"
                  : "/images/brand/cradle-wellness-living-mark.png"
              }
              alt=""
              width={44}
              height={44}
              priority
              className="size-[40px] object-contain"
            />
          </div>

          <div>
            <div className="text-[23px] font-bold leading-none tracking-[-0.035em] text-[#153A2D]">
              Cradle Hub
            </div>

            <div className="mt-1 text-[9px] font-semibold uppercase tracking-[0.16em] text-[#9A805E]">
              {staffPwa ? "Staff app" : "Team Workspace"}
            </div>
          </div>
        </div>

        {/* =========================
            DESKTOP BRAND HERO
        ========================== */}

        <section className={styles.desktopHero}>
          <div
            className={`${styles.desktopLogo} ${styles.logoTile} grid size-[112px] rounded-[32px]`}
          >
            <Image
              src="/images/brand/cradle-wellness-living-mark.png"
              alt=""
              width={88}
              height={88}
              priority
              className="size-[84px] object-contain"
            />
          </div>

          <p className="mt-8 text-[10px] font-bold uppercase tracking-[0.22em] text-[#9A805E]">
            {isCrmWorkspace ? "CradleHub · CRM Desktop App" : "Cradle Wellness Living"}
          </p>

          <h1 className="mt-2 font-display text-[54px] font-semibold leading-none tracking-[-0.04em] text-[#153A2D]">
            {isCrmWorkspace ? "Front Desk CRM" : "Cradle Hub"}
          </h1>

          <p className="mt-4 max-w-[390px] text-[14px] leading-6 text-[#66776E]">
            {isCrmWorkspace
              ? "Sign in to launch Cradle Intake, pre-warm branch schedules & bookings, and sync Cradle Live across displays."
              : "Secure access to your operational workspace, schedules, attendance and daily responsibilities."}
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-2 rounded-full border border-[#D9E2DA] bg-white/60 px-3.5 py-2 text-[11px] font-semibold text-[#476052]">
              <ShieldCheck size={14} />
              {isCrmWorkspace && isStandalone ? "Installed Desktop PWA" : "Secure team access"}
            </div>
            {isCrmWorkspace && isExtendedScreen ? (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-700/20 bg-emerald-50/80 px-3 py-2 text-[11px] font-semibold text-emerald-900">
                <MonitorUp size={13} />
                2nd Display Ready · Cradle Live
              </div>
            ) : null}
          </div>
        </section>

        {/* =========================
            LOGIN CARD
        ========================== */}

        <section
          className={`${styles.card} w-full rounded-[24px] border border-white/80 bg-white/95 p-4 shadow-[0_18px_60px_rgba(34,48,42,0.12),0_4px_15px_rgba(34,48,42,0.05)] backdrop-blur-xl sm:p-6`}
        >
          <div className="mb-3">
            <h1 className="font-display text-[24px] font-semibold leading-tight tracking-[-0.025em] text-[#211C18]">
              Welcome back
            </h1>

            <p className="mt-0.5 text-[11.5px] text-[#756A61]">
              Sign in to continue to Cradle Hub.
            </p>
          </div>

          <div className="flex flex-col gap-3">
            {passwordUpdated ? (
              <div className="flex items-start gap-2 rounded-xl border border-[#CFE8D7] bg-[#EFF8F1] px-3 py-2.5 text-[11px] text-[#28633A]">
                <CheckCircle2 className="mt-px size-3.5 shrink-0" />

                <span>{PASSWORD_UPDATED_LOGIN_MESSAGE}</span>
              </div>
            ) : null}

            {coldStart && !visibleError ? (
              <div className="flex items-start gap-2 rounded-xl border border-[#D9E2DA] bg-[#F4F8F5] px-3 py-2.5 text-[11px] text-[#28503D]">
                <ShieldCheck className="mt-px size-3.5 shrink-0" />

                <span>
                  Fresh app session started. Sign in to prepare and sync your workspace.
                </span>
              </div>
            ) : null}

            {visibleError ? (
              <div
                className="flex items-start gap-2 whitespace-pre-line rounded-xl border border-[#EDCCCC] bg-[#F8EEEE] px-3 py-2.5 text-[11px] text-[#5A1A1A]"
                role={googleError ? "alert" : undefined}
              >
                <AlertCircle className="mt-px size-3.5 shrink-0" />

                <span>{visibleError}</span>
              </div>
            ) : null}

            {googleClientId ? (
              <>
                <GooglePersonalizedSignIn
                  clientId={googleClientId}
                  onError={setGoogleError}
                  staffPwa={staffPwa}
                  returnTo={returnTo}
                  loggedOut={loggedOut}
                />

                <CompactDivider />
              </>
            ) : null}

            <form
              action={formAction}
              className="flex flex-col gap-3"
              onFocusCapture={clearGoogleError}
              onSubmit={handlePasswordFormSubmit}
            >
              {staffPwa ? <input type="hidden" name="staffPwa" value="1" /> : null}
              {isDesktopPwaWorkspace ? (
                <input type="hidden" name="pwaSessionOnly" value="1" />
              ) : null}
              {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="email"
                  className="text-[10px] font-bold uppercase tracking-[0.1em] text-[#625A54]"
                >
                  Email address
                </label>

                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#B6AAA0]" />

                  <input
                    id="email"
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    placeholder="you@cradlespa.com"
                    className={`auth-input h-12 rounded-xl${state.fieldErrors?.email ? " is-error" : ""}`}
                  />
                </div>

                {state.fieldErrors?.email ? (
                  <p className="text-[10px] text-[#8A5A5A]">{state.fieldErrors.email}</p>
                ) : null}
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="password"
                  className="text-[10px] font-bold uppercase tracking-[0.1em] text-[#625A54]"
                >
                  Password
                </label>

                <PasswordInput
                  id="password"
                  name="password"
                  autoComplete="current-password"
                  placeholder="••••••••"
                  leadingIcon={<Lock className="size-4" aria-hidden="true" />}
                  toggleTabIndex={-1}
                  className={`auth-input h-12 rounded-xl${state.fieldErrors?.password ? " is-error" : ""}`}
                />

                {state.fieldErrors?.password ? (
                  <p className="text-[10px] text-[#8A5A5A]">{state.fieldErrors.password}</p>
                ) : null}
              </div>

              <button
                type="submit"
                disabled={pending}
                className={
                  staffPwa
                    ? "mt-0.5 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#163A2B] text-[13px] font-semibold text-white shadow-[0_6px_18px_rgba(22,58,43,0.2)] transition active:scale-[0.99] disabled:opacity-60"
                    : "cs-btn cs-btn-primary mt-0.5 h-12 w-full justify-center rounded-xl text-[13px] font-semibold shadow-[0_6px_18px_rgba(22,58,43,0.15)]"
                }
              >
                {pending ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {isCrmWorkspace ? "Signing in & preparing CRM…" : "Signing in…"}
                  </>
                ) : (
                  "Sign in"
                )}
              </button>

              <Link
                href="/forgot-password"
                className="flex min-h-12 items-center justify-center text-[11.5px] font-medium text-[#846B49] transition hover:text-[#5B4A40]"
              >
                Forgot password?
              </Link>
            </form>
          </div>

          <div className="mt-1 border-t border-[#F0EBE5] pt-2.5 text-center text-[9px] text-[#A09185]">
            Cradle Wellness Living
          </div>
        </section>
      </div>
    </main>
  );
}
