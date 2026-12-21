"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Loader2, ShieldCheck } from "lucide-react";
import {
  WORKSPACE_PWA_CONFIG,
  type DesktopPwaWorkspace,
} from "@/lib/pwa/workspace-pwa-config";
import {
  clearDesktopPwaWindowSession,
  hasDesktopPwaWindowSession,
  isStandaloneDesktopPwa,
  markDesktopPwaWindowSessionActive,
} from "@/lib/pwa/desktop-pwa-session";
import { clearCrmTemporalDb } from "@/lib/workspace/crm-temporal-db";
import { clearSharedStationClientState } from "@/lib/station/client-storage";
import { createClient } from "@/lib/supabase/client";
import { CRADLE_LIVE_WINDOW_CHANNEL } from "@/components/features/cradle-live/crm-dual-screen-launcher";

const PARENT_RELOAD_GRACE_MS = 3_500;

async function executeColdPwaLogout(workspace: DesktopPwaWorkspace): Promise<void> {
  clearDesktopPwaWindowSession();
  clearSharedStationClientState();
  await clearCrmTemporalDb().catch(() => undefined);

  if (workspace === "crm" || workspace === "owner") {
    try {
      await fetch("/api/auth/pwa-cold-logout", {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
      });
    } catch {
      // Fall back to client local signOut below.
    }
    try {
      await createClient().auth.signOut({ scope: "local" });
    } catch {
      // Ignore client signOut errors when offline.
    }
  }
}

export function DesktopPwaSessionGuard({
  workspace,
  isExternalLiveWindow = false,
}: {
  workspace: DesktopPwaWorkspace;
  isExternalLiveWindow?: boolean;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [coldLoggingOut, setColdLoggingOut] = useState(false);
  const logoutStartedRef = useRef(false);
  const cfg = WORKSPACE_PWA_CONFIG[workspace];

  useLayoutEffect(() => {
    if (typeof window === "undefined") return;

    const standalone = isStandaloneDesktopPwa();
    if (!standalone && !isExternalLiveWindow) return;

    const triggerLogoutRedirect = (attemptClose: boolean) => {
      if (logoutStartedRef.current) return;
      logoutStartedRef.current = true;
      setColdLoggingOut(true);

      const search = searchParams?.toString();
      const currentTarget = `${pathname}${search ? `?${search}` : ""}`;
      const loginUrl = `${cfg.loginPath}?coldStart=1&returnTo=${encodeURIComponent(
        isExternalLiveWindow ? "/crm/today" : currentTarget
      )}`;

      void executeColdPwaLogout(workspace).finally(() => {
        if (attemptClose) {
          try {
            window.close();
          } catch {
            // Browser may block closing if not script-opened.
          }
        }
        window.location.replace(loginUrl);
      });
    };

    if (isExternalLiveWindow && workspace === "crm") {
      let disposed = false;
      let unloadGraceTimer: number | null = null;
      let channel: BroadcastChannel | null = null;

      if (typeof BroadcastChannel !== "undefined") {
        try {
          channel = new BroadcastChannel(CRADLE_LIVE_WINDOW_CHANNEL);
        } catch {
          channel = null;
        }
      }

      const verifyParentOrSession = () => {
        if (hasDesktopPwaWindowSession()) {
          return Promise.resolve(true);
        }
        if (!channel) return Promise.resolve(false);
        return new Promise<boolean>((resolve) => {
          let settled = false;
          const done = (ok: boolean) => {
            if (settled) return;
            settled = true;
            channel?.removeEventListener("message", onPingReply);
            window.clearTimeout(timer);
            resolve(ok);
          };
          const onPingReply = (event: MessageEvent<{ type?: string }>) => {
            if (
              event.data?.type === "crm-alive-pong" ||
              event.data?.type === "crm-window-alive"
            ) {
              markDesktopPwaWindowSessionActive();
              done(true);
            }
          };
          const timer = window.setTimeout(() => done(false), 450);
          channel?.addEventListener("message", onPingReply);
          try {
            channel?.postMessage({ type: "crm-alive-ping" });
          } catch {
            done(false);
          }
        });
      };

      void verifyParentOrSession().then((active) => {
        if (disposed) return;
        if (!active) {
          triggerLogoutRedirect(true);
        }
      });

      const onChannelMessage = (event: MessageEvent<{ type?: string }>) => {
        const type = event.data?.type;
        if (type === "crm-window-unloading") {
          if (unloadGraceTimer !== null) window.clearTimeout(unloadGraceTimer);
          unloadGraceTimer = window.setTimeout(() => {
            unloadGraceTimer = null;
            triggerLogoutRedirect(true);
          }, PARENT_RELOAD_GRACE_MS);
        } else if (type === "crm-window-alive" || type === "crm-alive-pong") {
          if (unloadGraceTimer !== null) {
            window.clearTimeout(unloadGraceTimer);
            unloadGraceTimer = null;
          }
        }
      };

      channel?.addEventListener("message", onChannelMessage);
      return () => {
        disposed = true;
        if (unloadGraceTimer !== null) window.clearTimeout(unloadGraceTimer);
        channel?.removeEventListener("message", onChannelMessage);
        channel?.close();
      };
    }

    if (!hasDesktopPwaWindowSession()) {
      triggerLogoutRedirect(false);
      return undefined;
    }

    if (workspace === "crm" && typeof BroadcastChannel !== "undefined") {
      let channel: BroadcastChannel | null = null;
      try {
        channel = new BroadcastChannel(CRADLE_LIVE_WINDOW_CHANNEL);
        channel.postMessage({ type: "crm-window-alive" });
      } catch {
        channel = null;
      }

      const onMessage = (event: MessageEvent<{ type?: string }>) => {
        if (event.data?.type === "crm-alive-ping") {
          channel?.postMessage({ type: "crm-alive-pong" });
        }
      };
      const onPageHide = () => {
        try {
          channel?.postMessage({ type: "crm-window-unloading" });
        } catch {
          // Ignore channel teardown errors.
        }
      };

      channel?.addEventListener("message", onMessage);
      window.addEventListener("pagehide", onPageHide);
      return () => {
        channel?.removeEventListener("message", onMessage);
        window.removeEventListener("pagehide", onPageHide);
        channel?.close();
      };
    }

    return undefined;
  }, [cfg.loginPath, isExternalLiveWindow, pathname, searchParams, workspace]);

  if (!coldLoggingOut) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pwa-cold-launch-logout-veil"
      className="fixed inset-0 z-[99999] flex flex-col items-center justify-center bg-[#F5F2EE] p-6 text-center"
    >
      <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-[#E6DFD6] bg-white px-7 py-6 shadow-xl">
        <div className="flex size-11 items-center justify-center rounded-xl bg-[#153A2D] text-white">
          <ShieldCheck className="size-5" aria-hidden="true" />
        </div>
        <h2 className="font-display text-lg font-semibold text-[#1E1916]">
          Starting fresh {cfg.shortName} session
        </h2>
        <p className="text-xs leading-relaxed text-[#6B5D52]">
          Clearing previous session state and opening sign-in so your workspace can prepare cleanly.
        </p>
        <div className="mt-1 inline-flex items-center gap-2 text-xs font-medium text-[#153A2D]">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          <span>Redirecting to sign-in…</span>
        </div>
      </div>
    </div>
  );
}
