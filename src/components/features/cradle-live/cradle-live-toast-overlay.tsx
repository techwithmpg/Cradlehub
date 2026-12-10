"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, Radio, X } from "lucide-react";
import {
  deduplicateAndPrioritizeEvents,
  getOverlayDurationMs,
  presentOperationalEventForSurface,
  type OperationalEvent,
} from "@/lib/notifications/operational-event-contract";
import s from "./cradle-live-board.module.css";

function SeverityIcon({ severity }: { severity: OperationalEvent["severity"] }) {
  switch (severity) {
    case "critical":
    case "warning":
      return <AlertTriangle size={15} aria-hidden="true" />;
    case "success":
      return <CheckCircle2 size={15} aria-hidden="true" />;
    default:
      return <Info size={15} aria-hidden="true" />;
  }
}

export function CradleLiveToastOverlay({
  events,
  nowMs,
  online = true,
  feedDegraded = false,
  branchId = "branch",
}: {
  events: OperationalEvent[];
  nowMs: number;
  online?: boolean;
  feedDegraded?: boolean;
  branchId?: string;
}) {
  const [dismissedSignatures, setDismissedSignatures] = useState<Record<string, number>>({});
  const [showAcknowledgedCriticals, setShowAcknowledgedCriticals] = useState(false);
  const [restoredUntilMs, setRestoredUntilMs] = useState<number | null>(null);
  const previousDegradedRef = useRef(false);
  const firstSeenAtRef = useRef<Map<string, number>>(new Map());

  const degradedNow = !online || feedDegraded;

  useEffect(() => {
    if (previousDegradedRef.current && !degradedNow) {
      queueMicrotask(() => setRestoredUntilMs(Date.now() + 7_000));
    }
    previousDegradedRef.current = degradedNow;
  }, [degradedNow]);

  useEffect(() => {
    if (restoredUntilMs == null) return;
    const delay = Math.max(0, restoredUntilMs - Date.now());
    const timer = window.setTimeout(() => setRestoredUntilMs(null), delay);
    return () => window.clearTimeout(timer);
  }, [restoredUntilMs]);

  const combinedEvents = useMemo(() => {
    const list: OperationalEvent[] = [...events];
    const nowIso = new Date(nowMs).toISOString();
    if (degradedNow) {
      list.push({
        id: `health:degraded:${branchId}`,
        category: "system_health",
        sourceModule: "cradle_live",
        branchId,
        occurredAt: nowIso,
        severity: "critical",
        title: online ? "Live Feed Delayed" : "Realtime Connection Interrupted",
        explanation: online
          ? "Snapshot synchronization is delayed. Operational panels are showing cached data."
          : "Network connection offline. Live monitoring paused until reconnected.",
        systemResponse: "Monitoring connection recovery automatically.",
        interventionRequired: false,
        resolutionOwner: "automatic",
        audience: ["cradle_live"],
        entityType: "branch",
        entityId: branchId,
        actionHref: "/crm/cradle-live",
        status: "active",
        dedupeKey: `system-health:${branchId}:connection`,
        resolutionCondition: "Fresh snapshot restored.",
        transient: true,
      });
    } else if (restoredUntilMs !== null) {
      list.push({
        id: `health:restored:${branchId}`,
        category: "system_health",
        sourceModule: "cradle_live",
        branchId,
        occurredAt: nowIso,
        severity: "success",
        title: "Connection Restored",
        explanation:
          "Realtime operational feed synchronized cleanly without notification flooding.",
        systemResponse: "Live monitoring resumed.",
        interventionRequired: false,
        resolutionOwner: "automatic",
        audience: ["cradle_live"],
        entityType: "branch",
        entityId: branchId,
        actionHref: "/crm/cradle-live",
        status: "active",
        dedupeKey: `system-health:${branchId}:restored`,
        resolutionCondition: "Auto-expires.",
        transient: true,
      });
    }
    return list;
  }, [events, nowMs, degradedNow, online, branchId, restoredUntilMs]);

  const deduplicated = useMemo(
    () => deduplicateAndPrioritizeEvents(combinedEvents, 3).allDeduplicated,
    [combinedEvents]
  );

  useEffect(() => {
    const timers: number[] = [];
    const currentWall = Date.now();
    for (const event of deduplicated) {
      const signature = `${event.dedupeKey}::${event.occurredAt}`;
      if (!firstSeenAtRef.current.has(signature)) {
        firstSeenAtRef.current.set(signature, currentWall);
      }
      const durationMs = getOverlayDurationMs(event.severity);
      if (durationMs != null && !dismissedSignatures[signature]) {
        const seenAt = firstSeenAtRef.current.get(signature) ?? currentWall;
        const remaining = Math.max(0, durationMs - (currentWall - seenAt));
        timers.push(
          window.setTimeout(() => {
            setDismissedSignatures((prev) =>
              prev[signature] ? prev : { ...prev, [signature]: Date.now() }
            );
          }, remaining)
        );
      }
    }
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [deduplicated, dismissedSignatures]);

  const acknowledgedCriticals = deduplicated.filter((event) => {
    const signature = `${event.dedupeKey}::${event.occurredAt}`;
    return event.severity === "critical" && Boolean(dismissedSignatures[signature]);
  });

  const activeCandidates = deduplicated.filter((event) => {
    const signature = `${event.dedupeKey}::${event.occurredAt}`;
    if (event.severity === "critical" && showAcknowledgedCriticals) return true;
    return !dismissedSignatures[signature];
  });

  const visibleEvents = activeCandidates.slice(0, 3);
  const queuedCount = Math.max(0, activeCandidates.length - visibleEvents.length);

  if (visibleEvents.length === 0 && acknowledgedCriticals.length === 0) {
    return null;
  }

  return (
    <aside className={s.toastLayer} aria-label="Live operational alerts">
      {acknowledgedCriticals.length > 0 && !showAcknowledgedCriticals && (
        <button
          type="button"
          className={s.toastCriticalPill}
          onClick={() => setShowAcknowledgedCriticals(true)}
        >
          <Radio size={13} aria-hidden="true" />
          {acknowledgedCriticals.length} unresolved critical alert
          {acknowledgedCriticals.length === 1 ? "" : "s"}
        </button>
      )}
      {visibleEvents.map((event) => {
        const presented = presentOperationalEventForSurface(event, "cradle_live");
        const signature = `${event.dedupeKey}::${event.occurredAt}`;
        return (
          <div
            key={signature}
            className={s.toastCard}
            data-severity={event.severity}
            role={event.severity === "critical" ? "alert" : "status"}
          >
            <div className={s.toastHead}>
              <span className={s.toastBadge} data-severity={event.severity}>
                <SeverityIcon severity={event.severity} />
                {presented.moduleLabel} · {event.severity.toUpperCase()}
              </span>
              <button
                type="button"
                className={s.toastAck}
                aria-label={
                  event.severity === "critical"
                    ? `Acknowledge ${presented.title}`
                    : `Dismiss ${presented.title}`
                }
                onClick={() => {
                  setDismissedSignatures((prev) => ({ ...prev, [signature]: Date.now() }));
                  if (event.severity === "critical") setShowAcknowledgedCriticals(false);
                }}
              >
                <X size={14} />
              </button>
            </div>
            <strong className={s.toastTitle}>{presented.title}</strong>
            <p className={s.toastBody}>{presented.body}</p>
            <div className={s.toastFoot}>
              <span>{presented.systemResponse}</span>
              <span>{presented.interventionRequired ? "CRM review" : "Monitoring"}</span>
            </div>
          </div>
        );
      })}
      {queuedCount > 0 && (
        <div className={s.toastQueue}>
          +{queuedCount} additional operational event{queuedCount === 1 ? "" : "s"} queued
        </div>
      )}
    </aside>
  );
}
