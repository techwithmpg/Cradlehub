"use client";

import { WorkspaceOnlyPresentation } from "@/components/features/cradle-live/workspace-only-presentation";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  SERVICE_COUNTDOWN_DUE_EVENT,
} from "@/lib/bookings/bookings-client-events";
import { emitWorkspaceEntityDelta } from "@/lib/workspace/entity-delta-bus";
import { CheckCircle2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CrmPaymentReadyItem } from "@/app/(dashboard)/crm/service-completion-actions";
import {
  CRM_OFFLINE_MS,
  requestCrmSnapshot,
  watchCrmCheck,
} from "@/lib/workspace/crm-snapshot-batcher";

const MIN_FOCUS_INTERVAL_MS = 45_000;
const INITIAL_DELAY_MS = 8_000;
const PRESENT_RETRY_MS = 30_000;

function canInterrupt(): boolean {
  const editing =
    document.activeElement instanceof HTMLInputElement ||
    document.activeElement instanceof HTMLTextAreaElement;
  return (
    !document.hidden &&
    !editing &&
    !document.querySelector(
      '[role="dialog"][data-open], [role="dialog"][data-state="open"], [role="alertdialog"][data-open], [role="alertdialog"][data-state="open"]'
    )
  );
}

const seenKey = (branchId: string, id: string) => `crm-payment-ready-dismissed:${branchId}:${id}`;
const notifiedKey = (branchId: string, id: string) => `crm-payment-ready-notified:${branchId}:${id}`;

export function GlobalServiceCompletionProvider({
  children,
  branchId,
}: {
  children: ReactNode;
  branchId: string;
}) {
  const router = useRouter();
  const [items, setItems] = useState<CrmPaymentReadyItem[]>([]);
  const [show, setShow] = useState(false);
  const inFlight = useRef(false);
  const lastFetchedAtRef = useRef(0);

  useEffect(() => {
    let mounted = true;
    async function refresh(force = false) {
      if (document.hidden || inFlight.current) return;
      const now = Date.now();
      if (!force && now - lastFetchedAtRef.current < MIN_FOCUS_INTERVAL_MS) return;

      inFlight.current = true;
      lastFetchedAtRef.current = now;
      try {
        const snapshot = await requestCrmSnapshot("paymentReady");
        if (!mounted || !snapshot.ok) return;
        watching.wakeIn(snapshot.nextCheckInMs);

        const completedPatches = new Map<string, string>();
        for (const entry of snapshot.autoCompleted ?? []) {
          completedPatches.set(entry.bookingId, entry.completedAt);
        }
        for (const item of snapshot.items) {
          const nKey = notifiedKey(branchId, item.notificationId);
          if (!sessionStorage.getItem(nKey)) {
            sessionStorage.setItem(nKey, "1");
            if (!completedPatches.has(item.bookingId)) {
              completedPatches.set(item.bookingId, item.completedAt);
            }
          }
        }

        for (const [bookingId, completedAt] of completedPatches) {
          emitWorkspaceEntityDelta({
            kind: "booking.status_patched",
            branchId,
            timestamp: Date.now(),
            booking: {
              id: bookingId,
              branchId,
              status: "completed",
              bookingProgressStatus: "completed",
              sessionCompletedAt: completedAt,
            },
          });
        }

        const eligible = snapshot.items.filter(
          (item) => !sessionStorage.getItem(seenKey(branchId, item.notificationId))
        );
        setItems(eligible);
        if (eligible.length && canInterrupt()) setShow(true);
        if (!eligible.length) setShow(false);
      } catch {
        // Preserve queued state during transient connectivity failures.
        watching.wakeIn(CRM_OFFLINE_MS);
      } finally {
        inFlight.current = false;
      }
    }

    const initial = window.setTimeout(() => void refresh(true), INITIAL_DELAY_MS);
    const watching = watchCrmCheck(() => void refresh(true));
    const onVisible = () => {
      if (!document.hidden) void refresh(false);
    };
    const onCountdownDue = () => {
      if (!document.hidden) void refresh(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(SERVICE_COUNTDOWN_DUE_EVENT, onCountdownDue);
    return () => {
      mounted = false;
      window.clearTimeout(initial);
      watching.stop();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(SERVICE_COUNTDOWN_DUE_EVENT, onCountdownDue);
    };
  }, [branchId]);

  // A payment that became ready while staff were busy appears once they are free.
  useEffect(() => {
    if (show || items.length === 0) return;
    const timer = window.setInterval(() => {
      if (canInterrupt()) setShow(true);
    }, PRESENT_RETRY_MS);
    return () => window.clearInterval(timer);
  }, [items.length, show]);

  const active = items[0] ?? null;
  function dismiss() {
    if (active) sessionStorage.setItem(seenKey(branchId, active.notificationId), "1");
    setItems((previous) => previous.slice(1));
    setShow(false);
  }
  function openCheckout() {
    if (!active) return;
    const bookingId = active.bookingId;
    dismiss();
    router.push(`/crm/bookings?bookingId=${encodeURIComponent(bookingId)}`);
  }

  return (
    <>
      {children}
      <WorkspaceOnlyPresentation>
      {items.length > 0 && !show ? (
        <button
          type="button"
          onClick={() => setShow(true)}
          className="fixed bottom-5 right-5 z-40 rounded-full bg-emerald-800 px-4 py-3 text-sm font-semibold text-white shadow-lg"
        >
          Payments ready · {items.length}
        </button>
      ) : null}
      <Dialog
        open={show && Boolean(active)}
        onOpenChange={(open) => {
          if (!open) dismiss();
        }}
      >
        <DialogContent
          data-testid="crm-service-completion-payment-modal"
          className="w-[min(94vw,490px)] rounded-2xl bg-white"
        >
          <DialogHeader>
            <span className="mb-2 flex size-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-800">
              <CheckCircle2 className="size-6" aria-hidden="true" />
            </span>
            <DialogTitle>Service Completed — Ready for Payment</DialogTitle>
            <DialogDescription>
              {active?.automaticallyCompleted
                ? "The service reached its recorded completion time."
                : "The service was marked completed."}{" "}
              Please review the customer&apos;s balance and collect payment through the existing
              checkout.
            </DialogDescription>
          </DialogHeader>
          {active ? (
            <div className="rounded-xl bg-emerald-50 p-4 text-sm">
              <p className="font-semibold text-neutral-950">{active.recipientName}</p>
              <p className="text-neutral-700">{active.serviceName}</p>
              <p className="mt-1 text-xs text-neutral-600">
                Completed{" "}
                {new Intl.DateTimeFormat("en-PH", {
                  timeZone: "Asia/Manila",
                  hour: "numeric",
                  minute: "2-digit",
                }).format(new Date(active.completedAt))}
              </p>
            </div>
          ) : null}
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={openCheckout}
              className="min-h-11 flex-1 rounded-xl bg-emerald-800 px-4 text-sm font-semibold text-white hover:bg-emerald-900"
            >
              Open Booking / Checkout
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="min-h-11 rounded-xl border border-neutral-300 px-4 text-sm font-semibold text-neutral-800"
            >
              Later
            </button>
          </div>
        </DialogContent>
      </Dialog>
      </WorkspaceOnlyPresentation>
    </>
  );
}
