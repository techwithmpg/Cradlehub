"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

const REFRESH_COALESCE_MS = 800;

/**
 * Event-driven foreground listener for the canonical Driver PWA workspace.
 * Refreshes the driver queue and shift readiness on Realtime schedule updates,
 * push wakes, tab visibility changes, and network reconnection without polling
 * or forcing navigation away from the current view on future assignments.
 */
export function DriverDispatchWakeListener({ staffId }: { staffId?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const lastRefreshAt = useRef(0);

  useEffect(() => {
    if (!pathname?.startsWith("/staff/driver")) return;

    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastRefreshAt.current < REFRESH_COALESCE_MS) return;
      lastRefreshAt.current = now;

      window.dispatchEvent(new Event("CRADLEHUB_DRIVER_DISPATCH_UPDATE"));
      router.refresh();
    };

    const handler = (event: MessageEvent) => {
      const data = event.data as { type?: unknown } | null;
      if (
        data?.type === "CRADLEHUB_DRIVER_DISPATCH_WAKE" ||
        data?.type === "CRADLEHUB_PUSH_RECONCILE"
      ) {
        refresh();
      }
    };

    const syncChannel =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel("cradlehub:staff-notices-sync")
        : null;
    if (syncChannel) {
      syncChannel.onmessage = (event) => {
        const msg = event.data as { type?: string; staffId?: string } | null;
        if (msg?.type === "reconciled" && (!msg.staffId || !staffId || msg.staffId === staffId)) {
          refresh();
        }
      };
    }

    let supabase: ReturnType<typeof createClient> | null = null;
    let scheduleChannel: ReturnType<ReturnType<typeof createClient>["channel"]> | null = null;
    if (staffId) {
      try {
        supabase = createClient();
        scheduleChannel = supabase
          .channel(`driver-schedule-sync:${staffId}`)
          .on(
            "postgres_changes",
            {
              event: "*",
              schema: "public",
              table: "staff_schedules",
              filter: `staff_id=eq.${staffId}`,
            },
            refresh
          )
          .on(
            "postgres_changes",
            {
              event: "*",
              schema: "public",
              table: "schedule_overrides",
              filter: `staff_id=eq.${staffId}`,
            },
            refresh
          )
          .subscribe();
      } catch {
        // Fallback listeners remain active in browser-only test environments.
      }
    }

    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", handler);
    }

    return () => {
      syncChannel?.close();
      if (supabase && scheduleChannel) {
        void supabase.removeChannel(scheduleChannel);
      }
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);

      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", handler);
      }
    };
  }, [router, pathname, staffId]);

  return null;
}