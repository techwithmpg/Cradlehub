"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Info, X } from "lucide-react";
import { BOOKINGS_CHANGED_EVENT } from "@/lib/bookings/bookings-client-events";
import { STATION_ASSIGNMENT_CHANGED_EVENT } from "@/lib/station/client-storage";
import {
  deduplicateAndPrioritizeEvents,
  presentOperationalEventForSurface,
  type OperationalEvent,
} from "@/lib/notifications/operational-event-contract";
import { CrmAlertCard, type CrmCardTone } from "@/components/features/crm/shared/crm-cards";
import { createClient } from "@/lib/supabase/client";
import { CrmOperationalAlertIsland } from "./crm-operational-alert-island";

function toneForSeverity(severity: OperationalEvent["severity"]): CrmCardTone {
  switch (severity) {
    case "critical":
      return "danger";
    case "warning":
      return "warning";
    case "success":
      return "success";
    default:
      return "info";
  }
}

function alertDismissSignature(event: OperationalEvent) {
  return `${event.dedupeKey}::${event.severity}`;
}

function dismissStorageKey(branchId: string, event: OperationalEvent) {
  return `crm-op-alert-dismiss:${branchId}:${alertDismissSignature(event)}`;
}

function readDismissedSet(branchId: string, events: readonly OperationalEvent[]): Set<string> {
  const out = new Set<string>();
  try {
    for (const event of events) {
      if (window.sessionStorage.getItem(dismissStorageKey(branchId, event)) === "1") {
        out.add(alertDismissSignature(event));
      }
    }
  } catch {
    // Session storage unavailable; keep in-memory dismissals working.
  }
  return out;
}

export function CrmOperationalAlertBar(props: { branchId: string; role: string }) {
  return <ScopedOperationalAlertBar key={`${props.branchId}:${props.role}`} {...props} />;
}

function ScopedOperationalAlertBar({ branchId, role }: { branchId: string; role: string }) {
  const [events, setEvents] = useState<OperationalEvent[]>([]);
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState(false);

  const canDisplay = role === "crm" || role === "manager" || role === "owner";

  useEffect(() => {
    if (!canDisplay || !branchId) return;

    let active = true;
    let latestRequest = 0;

    const refresh = async () => {
      if (!active) return;

      const requestId = ++latestRequest;

      try {
        const response = await fetch(
          `/api/crm/operational-alerts?branchId=${encodeURIComponent(branchId)}`,
          { cache: "no-store" }
        );

        if (!response.ok || !active || requestId !== latestRequest) return;

        const payload = (await response.json()) as {
          ok?: boolean;
          events?: OperationalEvent[];
        };

        if (!active || requestId !== latestRequest) return;

        if (payload.ok && Array.isArray(payload.events)) {
          setEvents(payload.events);

          const persistedDismissals = readDismissedSet(branchId, payload.events);

          setDismissedKeys((prev) =>
            new Set([...prev, ...persistedDismissals])
          );
        }
      } catch {
        // Preserve the last validated alerts until the next refresh.
      }
    };
    const initial = window.setTimeout(() => void refresh(), 250);
    let debounce: number | null = null;
    const scheduleRefresh = () => {
      if (debounce !== null) window.clearTimeout(debounce);
      debounce = window.setTimeout(() => {
        debounce = null;
        void refresh();
      }, 350);
    };

    const onBookingsChanged = () => scheduleRefresh();
    window.addEventListener(BOOKINGS_CHANGED_EVENT, onBookingsChanged);
    window.addEventListener(STATION_ASSIGNMENT_CHANGED_EVENT, onBookingsChanged);

    const supabase = createClient();
    const channel = supabase
      .channel(`crm-operational-alerts:${branchId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "attendance_exceptions",
          filter: `branch_id=eq.${branchId}`,
        },
        scheduleRefresh
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "workspace_notifications",
          filter: `branch_id=eq.${branchId}`,
        },
        scheduleRefresh
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "staff_shift_checkins",
          filter: `branch_id=eq.${branchId}`,
        },
        scheduleRefresh
      )
      .subscribe();

    return () => {
      active = false;
      window.clearTimeout(initial);
      if (debounce !== null) window.clearTimeout(debounce);
      window.removeEventListener(BOOKINGS_CHANGED_EVENT, onBookingsChanged);
      window.removeEventListener(STATION_ASSIGNMENT_CHANGED_EVENT, onBookingsChanged);
      void supabase.removeChannel(channel);
    };
  }, [branchId, canDisplay]);

  if (!canDisplay) return null;

  const activeEvents = deduplicateAndPrioritizeEvents(events, 20).allDeduplicated.filter(
    (event) =>
      event.interventionRequired &&
      !dismissedKeys.has(alertDismissSignature(event))
  );

  if (activeEvents.length === 0) return null;

  const visibleEvents = expanded ? activeEvents : activeEvents.slice(0, 2);
  const hiddenCount = Math.max(0, activeEvents.length - visibleEvents.length);

  function dismissLocally(event: OperationalEvent) {
    const signature = alertDismissSignature(event);
    setDismissedKeys((prev) => new Set([...prev, signature]));
    try {
      window.sessionStorage.setItem(dismissStorageKey(branchId, event), "1");
    } catch {
      // Non-fatal if sessionStorage disabled.
    }
  }

  return (
    <CrmOperationalAlertIsland
      events={activeEvents}
      cards={activeEvents.map((event) => {
        const presented = presentOperationalEventForSurface(event, "crm");
        const tone = toneForSeverity(event.severity);
        return (
          <CrmAlertCard
            key={`${event.dedupeKey}::${event.occurredAt}`}
            compact
            tone={tone}
            icon={
              event.severity === "info" ? (
                <Info className="size-4" />
              ) : (
                <AlertTriangle className="size-4" />
              )
            }
            badge={presented.moduleLabel}
            title={presented.title}
            description={`${presented.body} ${presented.systemResponse}`}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                {presented.actionHref ? (
                  <Link
                    href={presented.actionHref}
                    className="rounded-lg bg-[#1F4E33] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#163B26]"
                  >
                    {presented.actionLabel ?? "Open Record"}
                  </Link>
                ) : null}
                <button
                  type="button"
                  aria-label={`Dismiss ${presented.title}`}
                  onClick={() => dismissLocally(event)}
                  className="inline-flex items-center gap-1 rounded-lg border border-black/10 bg-white px-2.5 py-1.5 text-xs font-medium text-[var(--cs-text)] hover:bg-black/5"
                >
                  <X className="size-3.5" />
                  Later
                </button>
              </div>
            }
          />
        );
      })}
      fallback={() => (
        <section
          className="mx-auto mb-3 grid max-w-screen-2xl gap-2 px-4 pt-2 sm:px-6"
          aria-label="CRM operational alerts"
        >
          {visibleEvents.map((event) => {
            const presented = presentOperationalEventForSurface(event, "crm");
            const tone = toneForSeverity(event.severity);
            return (
              <CrmAlertCard
                key={`${event.dedupeKey}::${event.occurredAt}`}
                compact
                tone={tone}
                icon={
                  event.severity === "info" ? (
                    <Info className="size-4" />
                  ) : (
                    <AlertTriangle className="size-4" />
                  )
                }
                badge={presented.moduleLabel}
                title={presented.title}
                description={`${presented.body} ${presented.systemResponse}`}
                actions={
                  <div className="flex flex-wrap items-center gap-2">
                    {presented.actionHref ? (
                      <Link
                        href={presented.actionHref}
                        className="rounded-lg bg-[#1F4E33] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#163B26]"
                      >
                        {presented.actionLabel ?? "Open Record"}
                      </Link>
                    ) : null}
                    <button
                      type="button"
                      aria-label={`Dismiss ${presented.title}`}
                      onClick={() => dismissLocally(event)}
                      className="inline-flex items-center gap-1 rounded-lg border border-black/10 bg-white px-2.5 py-1.5 text-xs font-medium text-[var(--cs-text)] hover:bg-black/5"
                    >
                      <X className="size-3.5" />
                      Later
                    </button>
                  </div>
                }
              />
            );
          })}
          {(hiddenCount > 0 || (expanded && activeEvents.length > 2)) && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--cs-border)] bg-white px-3 py-1 text-xs font-medium text-[var(--cs-text-muted)] hover:bg-[#FAF8F5]"
              >
                {expanded ? (
                  <>
                    <ChevronUp className="size-3.5" />
                    Show fewer operational alerts
                  </>
                ) : (
                  <>
                    <ChevronDown className="size-3.5" />
                    Show {hiddenCount} more operational alert{hiddenCount === 1 ? "" : "s"}
                  </>
                )}
              </button>
            </div>
          )}
        </section>
      )}
    />
  );
}
