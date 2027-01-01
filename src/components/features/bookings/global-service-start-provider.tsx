"use client";

import { WorkspaceOnlyPresentation } from "@/components/features/cradle-live/workspace-only-presentation";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  CRM_OFFLINE_MS,
  requestCrmSnapshot,
  watchCrmCheck,
  type CrmCheck,
} from "@/lib/workspace/crm-snapshot-batcher";
import { crmStartServiceAction, recordBookingFollowupAction } from "@/app/(dashboard)/crm/bookings/actions";
import { BOOKINGS_CHANGED_EVENT } from "@/lib/bookings/bookings-client-events";
import { emitWorkspaceEntityDelta } from "@/lib/workspace/entity-delta-bus";
import { serviceTransitionEventId } from "@/lib/bookings/service-transition-event";
import type { ServiceStartReminder } from "@/lib/bookings/service-start-reminders";
import { ServiceStartActionDialog } from "./service-start-action-dialog";

const PRESENT_RETRY_MS = 10_000;

type GlobalServiceStartContextValue = {
  queue: ServiceStartReminder[];
  openAction: (bookingId: string) => void;
};
const GlobalServiceStartContext = createContext<GlobalServiceStartContextValue | null>(null);

export function useGlobalServiceStartActions(): GlobalServiceStartContextValue | null {
  return useContext(GlobalServiceStartContext);
}

function isAnotherCriticalDialogOpen(): boolean {
  return Boolean(
    document.querySelector(
      '[role="dialog"][data-open], [role="dialog"][data-state="open"], [role="alertdialog"][data-open], [role="alertdialog"][data-state="open"]'
    )
  );
}

function isEditing(): boolean {
  const element = document.activeElement;
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
    || Boolean(element instanceof HTMLElement && element.isContentEditable);
}

function dismissalKey(branchId: string, action: ServiceStartReminder): string {
  return `service-start-dismissed:${branchId}:${action.bookingId}:${action.scheduledAtIso}`;
}

/** Null while staff are typing or another dialog is open, so as not to interrupt. */
function nextActionToShow(branchId: string, actions: ServiceStartReminder[]): string | null {
  if (document.hidden || isAnotherCriticalDialogOpen() || isEditing()) return null;
  return actions.find(
    (entry) => !entry.notArrivedMarkedAt && !window.sessionStorage.getItem(dismissalKey(branchId, entry))
  )?.bookingId ?? null;
}

function formatStartedAt(timestamp: string | undefined): string | null {
  if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return null;
  return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" })
    .format(new Date(timestamp));
}

export function GlobalServiceStartProvider({ children, branchId }: { children: ReactNode; branchId: string }) {
  const [queue, setQueue] = useState<ServiceStartReminder[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState({ now: 0, offset: 0 });
  const inFlight = useRef(false);
  const check = useRef<CrmCheck | null>(null);

  const refresh = useCallback(async () => {
    if (inFlight.current || document.hidden) return;
    inFlight.current = true;
    try {
      const snapshot = await requestCrmSnapshot("serviceStart");
      if (!snapshot.ok) return;
      const offset = Date.parse(snapshot.serverNow) - Date.now();
      setClock({ now: Date.now(), offset });
      check.current?.wakeIn(snapshot.nextCheckInMs);
      setQueue(snapshot.actions);
      setActiveId((current) => {
        if (current) return snapshot.actions.some((entry) => entry.bookingId === current) ? current : null;
        return nextActionToShow(branchId, snapshot.actions);
      });
    } catch {
      // Keep outstanding actions visible through transient connection failures.
      check.current?.wakeIn(CRM_OFFLINE_MS);
    } finally {
      inFlight.current = false;
    }
  }, [branchId]);

  useEffect(() => {
    const initial = window.setTimeout(() => void refresh(), 0);
    const watching = watchCrmCheck(() => void refresh());
    check.current = watching;
    const onVisible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener(BOOKINGS_CHANGED_EVENT, onVisible);
    return () => {
      window.clearTimeout(initial);
      watching.stop();
      check.current = null;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener(BOOKINGS_CHANGED_EVENT, onVisible);
    };
  }, [refresh]);

  useEffect(() => {
    if (!activeId) return;
    const timer = window.setInterval(() => setClock((current) => ({ ...current, now: Date.now() })), 1000);
    return () => window.clearInterval(timer);
  }, [activeId]);

  // An action that fell due while staff were typing appears once they stop.
  useEffect(() => {
    if (activeId || queue.length === 0) return;
    const timer = window.setInterval(
      () => setActiveId((current) => current ?? nextActionToShow(branchId, queue)),
      PRESENT_RETRY_MS
    );
    return () => window.clearInterval(timer);
  }, [activeId, branchId, queue]);

  const active = useMemo(() => queue.find((entry) => entry.bookingId === activeId) ?? null, [queue, activeId]);
  const dueMinutes = active
    ? Math.ceil((Date.parse(active.scheduledAtIso) - clock.now - clock.offset) / 60_000)
    : 0;
  const dueLabel = dueMinutes > 0
    ? `Service due to start in ${dueMinutes} ${dueMinutes === 1 ? "minute" : "minutes"}.`
    : dueMinutes === 0
      ? "Service scheduled to start now."
      : `Service start overdue by ${Math.abs(dueMinutes)} ${Math.abs(dueMinutes) === 1 ? "minute" : "minutes"}.`;

  function dismiss() {
    if (active) window.sessionStorage.setItem(dismissalKey(branchId, active), "1");
    setActiveId(null);
  }

  async function handleStart() {
    if (!active || busy) return;
    setBusy(true);
    try {
      const result = await crmStartServiceAction({ bookingId: active.bookingId });
      if (!result.success) {
        toast.error(result.error || "Service could not be started.");
        return;
      }
      if (!result.alreadyStarted) {
        toast.success("Service Started", {
          ...(result.startedAt ? { id: serviceTransitionEventId("started", active.bookingId, result.startedAt) } : {}),
          description: `${active.recipientName} — ${active.serviceName}${formatStartedAt(result.startedAt) ? ` · Started at ${formatStartedAt(result.startedAt)}` : ""}`,
        });
      }
      setQueue((current) => current.filter((entry) => entry.bookingId !== active.bookingId));
      setActiveId(null);
      emitWorkspaceEntityDelta({
        kind: "booking.status_patched",
        branchId,
        timestamp: Date.now(),
        booking: {
          id: active.bookingId,
          branchId,
          status: "in_progress",
          bookingProgressStatus: "session_started",
          ...(result.startedAt ? { sessionStartedAt: result.startedAt } : {}),
          ...(result.dueAt ? { sessionDueAt: result.dueAt } : {}),
        },
      });
      void refresh();
    } catch {
      toast.error("Service could not be started.");
    } finally { setBusy(false); }
  }

  async function handleNotArrived() {
    if (!active || busy) return;
    setBusy(true);
    try {
      const result = await recordBookingFollowupAction({
        bookingId: active.bookingId,
        result: "not_arrived",
      });
      if (!result.success) {
        toast.error(result.error || "Could not mark client as not arrived.");
        return;
      }
      const markedAt = new Date().toISOString();
      toast.success("Marked as Not Arrived", {
        description: `${active.recipientName} — Resume from Service Actions when the client arrives.`,
      });
      setQueue((current) =>
        current.map((entry) =>
          entry.bookingId === active.bookingId ? { ...entry, notArrivedMarkedAt: markedAt } : entry
        )
      );
      setActiveId(null);
      emitWorkspaceEntityDelta({
        kind: "booking.status_patched",
        branchId,
        timestamp: Date.now(),
        booking: {
          id: active.bookingId,
          branchId,
          bookingProgressStatus: "not_started",
          checkedInAt: null,
          notArrivedMarkedAt: markedAt,
        },
      });
      void refresh();
    } catch {
      toast.error("Could not mark client as not arrived.");
    } finally {
      setBusy(false);
    }
  }

  const dueCount = queue.filter((entry) => !entry.notArrivedMarkedAt).length;
  const awaitingCount = queue.length - dueCount;
  const pillLabel = dueCount > 0 && awaitingCount > 0
    ? `Service Actions · ${dueCount} due · ${awaitingCount} awaiting`
    : dueCount > 0
      ? `Service Actions · ${dueCount} due`
      : `Service Actions · ${awaitingCount} awaiting`;

  const contextValue = useMemo(() => ({ queue, openAction: setActiveId }), [queue]);
  return <GlobalServiceStartContext.Provider value={contextValue}>
    {children}
    <WorkspaceOnlyPresentation>
    {queue.length > 0 && !active && <button type="button" onClick={() => setActiveId(queue[0]!.bookingId)}
      className="fixed bottom-6 right-[5.25rem] z-40 inline-flex h-12 items-center rounded-full border border-amber-300 bg-amber-50 px-4 text-sm font-bold text-amber-950 shadow-lg transition hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700 md:bottom-8 md:right-[5.75rem]">
      {pillLabel}
    </button>}
    <ServiceStartActionDialog
      action={active}
      dueLabel={dueLabel}
      busy={busy}
      onClose={dismiss}
      onStart={() => void handleStart()}
      onNotArrived={() => void handleNotArrived()}
      queueActions={queue}
      onSelectAction={setActiveId}
    />
    </WorkspaceOnlyPresentation>
  </GlobalServiceStartContext.Provider>;
}

