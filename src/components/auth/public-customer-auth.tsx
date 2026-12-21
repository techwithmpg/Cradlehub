"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Calendar,
  ChevronDown,
  LogOut,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import {
  getPublicCustomerSessionAction,
  type PublicCustomerSessionState,
} from "@/app/(public)/auth-actions";
import {
  markGoogleOneTapSuppressed,
  revokeGoogleAutoSelect,
} from "@/lib/auth/google-identity";

type PublicCustomerAuthContextValue = {
  session: PublicCustomerSessionState | null;
  loading: boolean;
  openSignInModal: () => void;
  signOut: () => Promise<void>;
  refreshSession: () => Promise<void>;
};

const PublicCustomerAuthContext = createContext<PublicCustomerAuthContextValue | null>(null);

export function usePublicCustomerAuth(): PublicCustomerAuthContextValue {
  const ctx = useContext(PublicCustomerAuthContext);
  if (!ctx) {
    return {
      session: null,
      loading: false,
      openSignInModal: () => {},
      signOut: async () => {},
      refreshSession: async () => {},
    };
  }
  return ctx;
}

export function PublicCustomerAuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();

  const [session, setSession] = useState<PublicCustomerSessionState | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);

  const fetchCurrentSession = useCallback(async (): Promise<PublicCustomerSessionState | null> => {
    const supabase = createClient();
    const {
      data: { session: localSession },
    } = await supabase.auth.getSession();

    if (!localSession?.user) {
      return null;
    }

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return null;
    }

    const fullSession = await getPublicCustomerSessionAction();
    return fullSession.signedIn ? fullSession : null;
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const nextSession = await fetchCurrentSession();
      setSession(nextSession);
    } catch {
      // Preserve public browsing if session lookup fails transiently.
    } finally {
      setLoading(false);
    }
  }, [fetchCurrentSession]);

  useEffect(() => {
    let active = true;
    void fetchCurrentSession()
      .then((nextSession) => {
        if (active) setSession(nextSession);
      })
      .catch(() => {
        // Preserve public browsing if session lookup fails transiently.
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchCurrentSession]);

  const signOut = useCallback(async () => {
    markGoogleOneTapSuppressed("logout");
    revokeGoogleAutoSelect();
    try {
      const supabase = createClient();
      await supabase.auth.signOut();
    } finally {
      setSession(null);
      setModalOpen(false);
      router.refresh();
    }
  }, [router]);

  const openSignInModal = useCallback(() => {
    setModalOpen(false);
  }, []);

  return (
    <PublicCustomerAuthContext.Provider
      value={{
        session,
        loading,
        openSignInModal,
        signOut,
        refreshSession,
      }}
    >
      {children}

      {modalOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="public-google-signin-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 px-4 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModalOpen(false);
          }}
        >
          <div className="w-full max-w-md rounded-3xl border border-[#D4B57A]/35 bg-[#0A2218] p-6 text-[#FAF5E9] shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-[#D4B57A]">
                  Cradle Wellness Living
                </p>
                <h2
                  id="public-google-signin-title"
                  className="mt-1 font-serif text-2xl font-medium text-[#FAF5E9]"
                >
                  Sign in unavailable
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close sign-in dialog"
                onClick={() => setModalOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 text-[#E5E2D7] transition hover:bg-white/10"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-5">
              <p className="rounded-xl border border-white/15 bg-white/5 p-3 text-xs text-[#CBD6CD]">
                Google sign-in has been disabled. You can still book appointments
                directly without signing in.
              </p>
            </div>

            <div className="mt-5 flex items-center justify-between border-t border-white/10 pt-4 text-xs text-[#B9C4BC]">
              <span>Team member?</span>
              <Link
                href="/login"
                onClick={() => setModalOpen(false)}
                className="inline-flex items-center gap-1.5 font-semibold text-[#D4B57A] hover:text-[#E8D5A3]"
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Staff &amp; CRM Portal
              </Link>
            </div>
          </div>
        </div>
      ) : null}
    </PublicCustomerAuthContext.Provider>
  );
}

export function PublicHeaderAccountControl({ mobile = false }: { mobile?: boolean }) {
  const { session, loading, signOut } = usePublicCustomerAuth();
  const [menuOpen, setMenuOpen] = useState(false);

  if (loading || !session?.signedIn) {
    return null;
  }

  const label = session.fullName?.split(" ")[0] || session.email?.split("@")[0] || "Account";

  if (mobile) {
    return (
      <div className="space-y-2 rounded-xl border border-[#D4B57A]/25 bg-[#0A2218]/90 p-3 text-left">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#163A2B] text-xs font-semibold text-[#D4B57A]">
            {label.slice(0, 2).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-[#FAF5E9]">
              {session.fullName ?? label}
            </p>
            {session.email ? (
              <p className="truncate text-[11px] text-[#B9C4BC]">{session.email}</p>
            ) : null}
          </div>
        </div>
        {session.hasStaffAccess && session.staffDestination ? (
          <Link
            href={session.staffDestination}
            className="flex min-h-[40px] items-center gap-2 rounded-lg bg-[#163A2B] px-3 py-2 text-xs font-semibold text-[#E8D5A3]"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Open Staff Workspace</span>
          </Link>
        ) : null}
        <button
          type="button"
          onClick={() => void signOut()}
          className="flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs font-medium text-[#E5E2D7] transition hover:bg-white/10"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Sign out</span>
        </button>
      </div>
    );
  }

  return (
    <div className="relative hidden sm:block">
      <button
        type="button"
        onClick={() => setMenuOpen((prev) => !prev)}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#D4B57A]/40 bg-[#102E22] px-3 text-xs font-medium text-[#FAF5E9] transition hover:border-[#D4B57A] focus-visible:outline-2 focus-visible:outline-[#D4B57A]"
      >
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#D4B57A]/20 text-[10px] font-bold text-[#E8D5A3]">
          {label.slice(0, 1).toUpperCase()}
        </span>
        <span className="max-w-[96px] truncate">{label}</span>
        <ChevronDown className="h-3 w-3 text-[#D4B57A]" aria-hidden="true" />
      </button>

      {menuOpen ? (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-2 w-64 rounded-2xl border border-[#D4B57A]/30 bg-[#082016]/98 p-2 text-[#FAF5E9] shadow-2xl backdrop-blur-md"
        >
          <div className="px-3 py-2">
            <p className="truncate text-xs font-semibold text-[#FAF5E9]">
              {session.fullName ?? "Cradle Guest"}
            </p>
            {session.email ? (
              <p className="truncate text-[11px] text-[#B9C4BC]">{session.email}</p>
            ) : null}
          </div>
          <div className="my-1 h-px bg-white/10" />
          <Link
            href="/book"
            onClick={() => setMenuOpen(false)}
            className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs text-[#E5E2D7] transition hover:bg-[#14402E]"
          >
            <Calendar className="h-3.5 w-3.5 text-[#D4B57A]" aria-hidden="true" />
            <span>Book an Appointment</span>
          </Link>
          {session.hasStaffAccess && session.staffDestination ? (
            <Link
              href={session.staffDestination}
              onClick={() => setMenuOpen(false)}
              className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-[#E8D5A3] transition hover:bg-[#14402E]"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Open Staff Workspace</span>
            </Link>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              void signOut();
            }}
            className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-[#F3B0A6] transition hover:bg-white/10"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
