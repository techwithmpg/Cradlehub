"use client";

import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { BOOKINGS_CHANGED_EVENT } from "@/lib/bookings/bookings-client-events";
import { broadcastPendingCrmQueue } from "@/lib/notifications/pending-booking-client-events";
import {
  pendingBookingPresentation,
  type PendingCrmBookingSnapshot,
} from "@/lib/notifications/pending-booking-policy";
import {
  CRM_SAFETY_MS,
  requestCrmSnapshot,
  watchCrmCheck,
} from "@/lib/workspace/crm-snapshot-batcher";

/** Booking changes arrive as events, so the last answer holds until the next check. */
const MAX_REUSE_MS = CRM_SAFETY_MS + 30_000;
const REPEAT_TICK_MS = 30_000;

function isSafeToPresent() {
  if (document.visibilityState !== "visible") return false;
  if (
    document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
    )
  )
    return false;
  const active = document.activeElement;
  return !(
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement ||
    (active instanceof HTMLElement && active.isContentEditable)
  );
}

function readLastShown(key: string): number | null {
  try {
    const value = Number(window.localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function rememberShown(key: string, now: number) {
  try {
    window.localStorage.setItem(key, String(now));
  } catch {
    // Storage may be disabled; current-tab presentation remains usable.
  }
}

/**
 * Global CRM-only presenter. The authoritative queue is the bookings table.
 * No dismissal or snooze action mutates shared booking/notification state.
 * Repeated reminders are per signed-in CSR + branch + booking, not a global
 * "mark read" that could suppress a colleague's action.
 */
export function CrmPendingBookingAlert({ branchId, userId }: { branchId: string; userId: string }) {
  const router = useRouter();
  const inFlight = useRef(false);
  const currentToast = useRef<string | null>(null);
  const active = useRef(true);
  const latest = useRef<{ snapshot: PendingCrmBookingSnapshot; receivedAt: number } | null>(null);

  const present = useCallback(
    async (snapshot: PendingCrmBookingSnapshot) => {
      const one = snapshot.onDuty && snapshot.pendingCount === 1 ? snapshot.first : null;
      const toastId = one
        ? "crm-pending-confirmation:" + userId + ":" + branchId + ":" + one.id
        : null;
      if (currentToast.current && currentToast.current !== toastId) {
        toast.dismiss(currentToast.current);
        currentToast.current = null;
      }
      if (!toastId || !one) return;

      const now = Date.now();
      const key = "crm-pending-reminder:" + userId + ":" + branchId + ":" + one.id;
      const mode = pendingBookingPresentation(snapshot, {
        now,
        lastPresentedAt: readLastShown(key),
        safeToInterrupt: isSafeToPresent(),
      });
      if (mode !== "single") return;

      // Best-effort tab coordination. A cross-tab lock avoids simultaneous
      // reminders when the browser exposes the Web Locks API.
      const show = () => {
        if (!active.current || !isSafeToPresent()) return;
        if (
          pendingBookingPresentation(snapshot, {
            now: Date.now(),
            lastPresentedAt: readLastShown(key),
            safeToInterrupt: true,
          }) !== "single"
        )
          return;
        rememberShown(key, Date.now());
        currentToast.current = toastId;
        toast("Booking awaiting confirmation", {
          id: toastId,
          description:
            one.customerName +
            " · " +
            one.serviceName +
            " · " +
            one.bookingDate +
            " at " +
            one.startTime.slice(0, 5),
          duration: 12_000,
          action: {
            label: "Review booking",
            onClick: () =>
              router.push(
                "/crm/bookings?bookingId=" + encodeURIComponent(one.id) + "&tab=needs-action"
              ),
          },
          cancel: { label: "Later", onClick: () => toast.dismiss(toastId) },
        });
      };
      if ("locks" in navigator && navigator.locks) {
        await navigator.locks.request(
          "crm-pending:" + userId + ":" + branchId + ":" + one.id,
          show
        );
      } else {
        show();
      }
    },
    [branchId, router, userId]
  );

  const reconcile = useCallback(async () => {
    if (inFlight.current || document.visibilityState !== "visible") return;
    inFlight.current = true;
    try {
      const snapshot = await requestCrmSnapshot("pendingBookings");
      if (!active.current || !snapshot.ok) return;
      latest.current = { snapshot, receivedAt: Date.now() };
      broadcastPendingCrmQueue({
        count: snapshot.pendingCount,
        onDuty: snapshot.onDuty,
        checkedAt: snapshot.checkedAt,
      });
      await present(snapshot);
    } catch {
      // An unreachable server is not a resolved booking. The next focus/poll
      // reconciles from authoritative status without generating false alerts.
    } finally {
      inFlight.current = false;
    }
  }, [present]);

  useEffect(() => {
    active.current = true;
    const initial = window.setTimeout(() => void reconcile(), 0);
    const watching = watchCrmCheck(() => void reconcile());
    const onVisible = () => {
      if (document.visibilityState === "visible") void reconcile();
    };
    // Repeats, and reminders held back while typing, are shown from the latest
    // check without asking the server again. Old checks are ignored.
    const presentLatest = () => {
      const last = latest.current;
      if (!active.current || !last || Date.now() - last.receivedAt > MAX_REUSE_MS) return;
      present(last.snapshot).catch(() => undefined);
    };
    const repeat = window.setInterval(presentLatest, REPEAT_TICK_MS);
    const onEditEnd = () => void window.setTimeout(presentLatest, 0);
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("focusout", onEditEnd);
    window.addEventListener("focus", onVisible);
    window.addEventListener(BOOKINGS_CHANGED_EVENT, onVisible);
    return () => {
      active.current = false;
      window.clearTimeout(initial);
      watching.stop();
      window.clearInterval(repeat);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("focusout", onEditEnd);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener(BOOKINGS_CHANGED_EVENT, onVisible);
      if (currentToast.current) toast.dismiss(currentToast.current);
    };
  }, [present, reconcile]);

  return null;
}
