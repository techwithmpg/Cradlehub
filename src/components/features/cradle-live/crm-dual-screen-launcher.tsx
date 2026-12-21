"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { MonitorUp, Tv } from "lucide-react";
import { toast } from "sonner";
import { isCradleLivePath } from "@/lib/cradle-live/presentation-scope";
import { isColdPwaLogoutPending } from "@/lib/pwa/desktop-pwa-session";

export const CRADLE_LIVE_WINDOW_CHANNEL = "cradlehub:cradle-live-window";
export const CRADLE_LIVE_EXTERNAL_URL = "/crm/live-operations?external=1";
export const CRADLE_LIVE_WINDOW_NAME = "cradle-live-secondary";
export const CRADLE_LIVE_AUTO_LAUNCH_KEY = "cradlehub:cradle_live_auto_launch";
export const CRM_JUST_SIGNED_IN_KEY = "cradlehub:crm_just_signed_in";
const JUST_SIGNED_IN_WINDOW_MS = 120_000;

type DetailedScreen = {
  isPrimary: boolean;
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
};

type WindowWithScreenDetails = Window & {
  getScreenDetails?: () => Promise<{ screens: DetailedScreen[] }>;
};

type ExtendedScreen = Screen & {
  isExtended?: boolean;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
};

type LaunchState = "idle" | "active" | "blocked" | "needs-placement";

function getDockElement(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return document.getElementById("crm-dual-screen-dock");
}

function subscribeToDock(onChange: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  let previous = getDockElement();
  if (previous) return () => {};
  const observer = new MutationObserver(() => {
    const next = getDockElement();
    if (next !== previous) {
      previous = next;
      onChange();
      if (next) observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}

function getIsExtendedScreen(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean((window.screen as ExtendedScreen | undefined)?.isExtended);
}

function subscribeToExtendedScreen(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const scr = window.screen as ExtendedScreen | undefined;
  scr?.addEventListener?.("change", onChange);
  window.addEventListener("resize", onChange);
  return () => {
    scr?.removeEventListener?.("change", onChange);
    window.removeEventListener("resize", onChange);
  };
}

function readAutoLaunchPreference(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(CRADLE_LIVE_AUTO_LAUNCH_KEY) !== "false";
  } catch {
    return true;
  }
}

function writeAutoLaunchPreference(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CRADLE_LIVE_AUTO_LAUNCH_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage quota errors.
  }
}

function consumeFreshSignInFlag(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.sessionStorage.getItem(CRM_JUST_SIGNED_IN_KEY);
    if (!raw) return false;
    window.sessionStorage.removeItem(CRM_JUST_SIGNED_IN_KEY);
    const ts = Number(raw);
    return Number.isFinite(ts) && Date.now() - ts <= JUST_SIGNED_IN_WINDOW_MS;
  } catch {
    return false;
  }
}

async function queryWindowManagementGranted(): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.permissions?.query) return false;
  try {
    const status = await navigator.permissions.query({
      name: "window-management" as PermissionName,
    });
    return status.state === "granted";
  } catch {
    return false;
  }
}

async function positionPopupOnExternalScreen(popup: Window): Promise<boolean> {
  const win = window as WindowWithScreenDetails;
  if (!win.getScreenDetails) return false;
  try {
    const details = await win.getScreenDetails();
    const external = details.screens.find((scr) => !scr.isPrimary);
    if (!external) return false;
    popup.moveTo(external.availLeft, external.availTop);
    popup.resizeTo(external.availWidth, external.availHeight);
    popup.focus();
    return true;
  } catch {
    return false;
  }
}

export function CrmDualScreenLauncher({ enabled = true }: { enabled?: boolean }) {
  const pathname = usePathname();
  const isLiveBoardRoute = isCradleLivePath(pathname);
  const dock = useSyncExternalStore(subscribeToDock, getDockElement, () => null);
  const isExtended = useSyncExternalStore(
    subscribeToExtendedScreen,
    getIsExtendedScreen,
    () => false
  );

  const [autoLaunch, setAutoLaunch] = useState<boolean>(readAutoLaunchPreference);
  const [externalWindowOpen, setExternalWindowOpen] = useState(false);
  const [launchState, setLaunchState] = useState<LaunchState>("idle");
  const popupRef = useRef<Window | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const autoAttemptedRef = useRef(false);
  const launchRef = useRef<((opts: { fromAuto: boolean }) => Promise<void>) | null>(null);

  const pingExistingExternalWindow = useCallback((): Promise<boolean> => {
    if (typeof window === "undefined") return Promise.resolve(false);
    if (popupRef.current && !popupRef.current.closed) {
      return Promise.resolve(true);
    }
    const ch = channelRef.current;
    if (!ch) return Promise.resolve(false);

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (open: boolean) => {
        if (settled) return;
        settled = true;
        ch.removeEventListener("message", onMessage);
        window.clearTimeout(timer);
        resolve(open);
      };
      const onMessage = (event: MessageEvent<{ type?: string }>) => {
        if (event.data?.type === "pong" || event.data?.type === "opened") {
          finish(true);
        }
      };
      const timer = window.setTimeout(() => finish(false), 300);
      ch.addEventListener("message", onMessage);
      try {
        ch.postMessage({ type: "ping" });
      } catch {
        finish(false);
      }
    });
  }, []);

  const launchExternalWindow = useCallback(
    async ({ fromAuto }: { fromAuto: boolean }) => {
      if (typeof window === "undefined") return;

      const existing = popupRef.current;
      if (existing && !existing.closed) {
        if (!fromAuto) {
          const moved = await positionPopupOnExternalScreen(existing);
          if (moved) setLaunchState("active");
        }
        existing.focus();
        setExternalWindowOpen(true);
        return;
      }

      const popup = window.open(
        CRADLE_LIVE_EXTERNAL_URL,
        CRADLE_LIVE_WINDOW_NAME,
        "popup=yes,width=1600,height=960"
      );

      if (!popup) {
        setLaunchState("blocked");
        toast.info("Extended display detected", {
          id: "cradle-live-dual-screen",
          description:
            "Browser blocked automatic popup. Click Open to launch Cradle Live on your 2nd monitor, and allow pop-ups in site settings for automatic launch.",
          duration: 12_000,
          action: {
            label: "Open Cradle Live",
            onClick: () => {
              void launchRef.current?.({ fromAuto: false });
            },
          },
        });
        return;
      }

      popupRef.current = popup;
      setExternalWindowOpen(true);

      const canQueryScreens = !fromAuto || (await queryWindowManagementGranted());
      if (canQueryScreens) {
        const placed = await positionPopupOnExternalScreen(popup);
        if (placed) {
          setLaunchState("active");
          toast.dismiss("cradle-live-dual-screen");
          return;
        }
      }

      setLaunchState("needs-placement");
      if (fromAuto) {
        toast.info("Cradle Live opened", {
          id: "cradle-live-dual-screen",
          description:
            "Click Snap to 2nd Display once to grant window placement onto your external screen.",
          duration: 10_000,
          action: {
            label: "Snap to 2nd Display",
            onClick: () => {
              void positionPopupOnExternalScreen(popup).then((placed) => {
                if (placed) {
                  setLaunchState("active");
                  toast.dismiss("cradle-live-dual-screen");
                }
              });
            },
          },
        });
      }
    },
    []
  );

  useEffect(() => {
    launchRef.current = launchExternalWindow;
  }, [launchExternalWindow]);

  // Listen for lifecycle messages from external Cradle Live windows.
  useEffect(() => {
    if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
    let ch: BroadcastChannel | null = null;
    try {
      ch = new BroadcastChannel(CRADLE_LIVE_WINDOW_CHANNEL);
      channelRef.current = ch;
    } catch {
      return;
    }

    const onMessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === "opened" || event.data?.type === "pong") {
        setExternalWindowOpen(true);
        setLaunchState((prev) => (prev === "blocked" ? "active" : prev));
      } else if (event.data?.type === "closed") {
        popupRef.current = null;
        setExternalWindowOpen(false);
        setLaunchState("idle");
      }
    };

    ch.addEventListener("message", onMessage);
    return () => {
      ch?.removeEventListener("message", onMessage);
      ch?.close();
      channelRef.current = null;
    };
  }, []);

  // Automatically launch Cradle Live onto the extended display when CRM mounts.
  useEffect(() => {
    if (!enabled || isLiveBoardRoute || !isExtended || autoAttemptedRef.current) return;
    if (isColdPwaLogoutPending()) return;

    const justSignedIn = consumeFreshSignInFlag();
    if (!autoLaunch && !justSignedIn) return;

    autoAttemptedRef.current = true;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void pingExistingExternalWindow().then((alreadyOpen) => {
        if (cancelled) return;
        if (alreadyOpen) {
          setExternalWindowOpen(true);
          setLaunchState("active");
          return;
        }
        void launchExternalWindow({ fromAuto: true });
      });
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    autoLaunch,
    enabled,
    isExtended,
    isLiveBoardRoute,
    launchExternalWindow,
    pingExistingExternalWindow,
  ]);

  if (!enabled || isLiveBoardRoute || !dock || (!isExtended && !externalWindowOpen)) {
    return null;
  }

  const toggleAutoLaunch = () => {
    const next = !autoLaunch;
    setAutoLaunch(next);
    writeAutoLaunchPreference(next);
  };

  return createPortal(
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => void launchExternalWindow({ fromAuto: false })}
        data-testid="crm-cradle-live-external-btn"
        title={
          externalWindowOpen
            ? "Focus or move Cradle Live window on 2nd display"
            : launchState === "blocked"
              ? "Click to open Cradle Live on your extended display"
              : "Open Cradle Live in its own external window"
        }
        className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cs-sand)]/40 ${
          externalWindowOpen
            ? "border-emerald-700/25 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
            : "border-[var(--cs-border)] bg-[var(--cs-surface-warm)] text-[var(--cs-text)] hover:border-[var(--cs-sand)] hover:bg-[var(--cs-sand-tint)]"
        }`}
      >
        {externalWindowOpen ? (
          <Tv className="size-3.5 text-emerald-700" aria-hidden="true" />
        ) : (
          <MonitorUp className="size-3.5 text-[var(--cs-sand-dark)]" aria-hidden="true" />
        )}
        <span>
          {externalWindowOpen
            ? launchState === "needs-placement"
              ? "Snap Cradle Live"
              : "Cradle Live · 2nd Screen"
            : "Open Cradle Live"}
        </span>
      </button>
      <button
        type="button"
        onClick={toggleAutoLaunch}
        aria-pressed={autoLaunch}
        title={
          autoLaunch
            ? "Auto-launch Cradle Live when a 2nd screen is connected (On)"
            : "Auto-launch Cradle Live on 2nd screen (Off)"
        }
        className={`inline-flex h-8 items-center rounded-lg border px-2 text-[11px] font-medium transition ${
          autoLaunch
            ? "border-emerald-700/20 bg-emerald-50/70 text-emerald-900"
            : "border-[var(--cs-border)] bg-[var(--cs-surface)] text-[var(--cs-text-muted)]"
        }`}
      >
        {autoLaunch ? "Auto" : "Manual"}
      </button>
    </div>,
    dock
  );
}
