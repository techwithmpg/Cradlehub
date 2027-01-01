"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { placeManifestInHead } from "@/lib/pwa/manifest-link";
import {
  WORKSPACE_PWA_CONFIG,
  type DesktopPwaWorkspace,
} from "@/lib/pwa/workspace-pwa-config";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const UPDATE_CHECK_INTERVAL_MS = 15 * 60_000;

function subscribeNoop() {
  return () => {};
}

function getIsStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in window.navigator &&
      (window.navigator as unknown as { standalone?: boolean }).standalone === true)
  );
}

function getInstallDock(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return document.getElementById("workspace-pwa-install-dock");
}

function subscribeToInstallDock(onChange: () => void) {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  let previous = getInstallDock();
  if (previous) return () => {};
  const observer = new MutationObserver(() => {
    const next = getInstallDock();
    if (next !== previous) {
      previous = next;
      onChange();
      if (next) observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}

export function WorkspacePwaRuntime({
  workspace,
  showInstallControl = true,
}: {
  workspace: DesktopPwaWorkspace;
  showInstallControl?: boolean;
}) {
  const cfg = WORKSPACE_PWA_CONFIG[workspace];
  const isStandalone = useSyncExternalStore(subscribeNoop, getIsStandalone, () => false);
  const installDock = useSyncExternalStore(subscribeToInstallDock, getInstallDock, () => null);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [installing, setInstalling] = useState(false);
  const updateToastShownRef = useRef(false);
  const reloadingForUpdateRef = useRef(false);
  const lastUpdateCheckAtRef = useRef(0);

  const promptForUpdate = useCallback(
    (registration: ServiceWorkerRegistration) => {
      if (updateToastShownRef.current || !registration.waiting) return;
      updateToastShownRef.current = true;

      toast.info(`${cfg.shortName} update ready`, {
        id: `pwa-update:${cfg.workspace}`,
        description: "A newer version is ready. Refresh when convenient.",
        duration: Infinity,
        action: {
          label: "Refresh Now",
          onClick: () => {
            reloadingForUpdateRef.current = true;
            registration.waiting?.postMessage({ type: "CRADLEHUB_SKIP_WAITING" });
          },
        },
        cancel: {
          label: "Later",
          onClick: () => {
            updateToastShownRef.current = false;
            toast.dismiss(`pwa-update:${cfg.workspace}`);
          },
        },
      });
    },
    [cfg.shortName, cfg.workspace]
  );

  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

    let activeRegistration: ServiceWorkerRegistration | null = null;
    let disposed = false;

    const onControllerChange = () => {
      if (reloadingForUpdateRef.current) {
        reloadingForUpdateRef.current = false;
        window.location.reload();
      }
    };

    const watchRegistration = (registration: ServiceWorkerRegistration) => {
      activeRegistration = registration;
      if (registration.waiting && navigator.serviceWorker.controller) {
        promptForUpdate(registration);
      }

      registration.addEventListener("updatefound", () => {
        const installingWorker = registration.installing;
        if (!installingWorker) return;
        installingWorker.addEventListener("statechange", () => {
          if (
            disposed ||
            installingWorker.state !== "installed" ||
            !navigator.serviceWorker.controller
          ) {
            return;
          }
          promptForUpdate(registration);
        });
      });
    };

    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

    void navigator.serviceWorker
      .register(cfg.swPath, {
        scope: cfg.swScope,
        updateViaCache: "none",
      })
      .then((registration) => {
        if (disposed) return;
        watchRegistration(registration);
        lastUpdateCheckAtRef.current = Date.now();
        void registration.update().catch(() => undefined);
      })
      .catch(() => {
        // Progressive enhancement: registration failure must never block workspace use.
      });

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible" || !activeRegistration) return;
      const now = Date.now();
      if (now - lastUpdateCheckAtRef.current < UPDATE_CHECK_INTERVAL_MS) return;
      lastUpdateCheckAtRef.current = now;
      void activeRegistration.update().catch(() => undefined);
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      disposed = true;
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [cfg.swPath, cfg.swScope, promptForUpdate]);

  // Listens before the manifest is placed, so the install offer cannot be missed.
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
      toast.success(`${cfg.shortName} installed for desktop launch.`);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, [cfg.shortName]);

  useEffect(() => placeManifestInHead(cfg.manifestPath), [cfg.manifestPath]);

  const handleInstall = async () => {
    if (!deferredPrompt || installing) return;
    setInstalling(true);
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setInstalled(true);
      }
      setDeferredPrompt(null);
    } catch {
      // Browser may decline prompt if cancelled
    } finally {
      setInstalling(false);
    }
  };

  if (
    !showInstallControl ||
    isStandalone ||
    installed ||
    !deferredPrompt ||
    !installDock
  ) {
    return null;
  }

  return createPortal(
    <button
      type="button"
      onClick={() => void handleInstall()}
      disabled={installing}
      title={cfg.installSublabel}
      data-testid={`install-${workspace}-pwa`}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface-warm)] px-2.5 text-xs font-semibold text-[var(--cs-text)] transition hover:border-[var(--cs-sand)] hover:bg-[var(--cs-sand-tint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cs-sand)]/40 disabled:opacity-50"
    >
      <Download className="size-3.5 text-[var(--cs-sand-dark)]" aria-hidden="true" />
      <span>{installing ? "Installing…" : cfg.installLabel}</span>
    </button>,
    installDock
  );
}
