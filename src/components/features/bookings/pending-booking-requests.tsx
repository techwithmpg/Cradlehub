"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createCoalescedRefresh } from "@/lib/crm/coalesced-refresh";
import { listPendingBookingRequestsAction } from "@/lib/actions/pending-booking-requests";
import type { PendingBookingRequest } from "@/lib/bookings/pending-request-contract";
import { BOOKINGS_CHANGED_EVENT } from "@/lib/bookings/bookings-client-events";
import {
  WORKSPACE_DOMAIN_EVENT,
  type WorkspaceDomainEvent,
} from "@/components/features/dashboard/workspace-domain-events";
import { useAdministrativeBookingModal } from "./booking-modal/booking-modal-provider";
import { PendingIntakeAdvisory } from "./pending-intake-advisory";

const PENDING_PAGE_SIZE = 50;

/** Customer intake only: these requests reserve no staff, room, transport or revenue. */
export function PendingBookingRequests() {
  const { branchId, openBookingModal } = useAdministrativeBookingModal();
  const [requests, setRequests] = useState<PendingBookingRequest[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [message, setMessage] = useState("Loading client intake…");
  const refreshQueue = useRef<ReturnType<typeof createCoalescedRefresh> | null>(null);
  const readVersion = useRef(0);
  const refresh = useCallback(() => refreshQueue.current?.request(), []);
  useEffect(() => {
    let active = true;
    const queue = createCoalescedRefresh(async () => {
      const version = ++readVersion.current;
      try {
        const result = await listPendingBookingRequestsAction({ limit: PENDING_PAGE_SIZE, offset: 0 });
        if (!active || version !== readVersion.current) return;
        if (!result.ok) {
          setMessage(result.message ?? "Pending requests could not be loaded.");
          return;
        }
        const scoped = result.requests.filter((request) => request.branchId === branchId);
        setRequests(scoped);
        setTotalCount(result.totalCount ?? scoped.length);
        setHasMore(Boolean(result.hasMore));
        setMessage("");
      } catch {
        if (active && version === readVersion.current)
          setMessage("Pending requests could not be refreshed. Retry before confirming a saved request.");
      }
    }, 200);
    refreshQueue.current = queue;
    queue.request(true);
    return () => {
      active = false;
      readVersion.current += 1;
      queue.dispose();
      refreshQueue.current = null;
    };
  }, [branchId]);
  async function loadMore() {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    const version = readVersion.current;
    try {
      const result = await listPendingBookingRequestsAction({
        limit: PENDING_PAGE_SIZE,
        offset: requests.length,
      });
      if (version !== readVersion.current) return;
      if (!result.ok) {
        setMessage(result.message ?? "Older pending requests could not be loaded.");
        return;
      }
      const scoped = result.requests.filter((request) => request.branchId === branchId);
      setRequests((current) => {
        const seen = new Set(current.map((item) => item.id));
        return [...current, ...scoped.filter((item) => !seen.has(item.id))];
      });
      if (typeof result.totalCount === "number") setTotalCount(result.totalCount);
      setHasMore(Boolean(result.hasMore));
      if (!result.ok && result.message) setMessage(result.message);
    } catch {
      if (version === readVersion.current)
        setMessage("Older pending requests could not be loaded. Try again.");
    } finally {
      setLoadingMore(false);
    }
  }
  useEffect(() => {
    const onDomain = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceDomainEvent>).detail;
      if (detail?.name === "booking.request_changed" && detail.branchId === branchId) refresh();
    };
    window.addEventListener(BOOKINGS_CHANGED_EVENT, refresh);
    window.addEventListener(WORKSPACE_DOMAIN_EVENT, onDomain);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener(BOOKINGS_CHANGED_EVENT, refresh);
      window.removeEventListener(WORKSPACE_DOMAIN_EVENT, onDomain);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh, branchId]);
  return (
    <section
      aria-label="Pending customer requests"
      className="mb-3 rounded-xl border border-[var(--cs-border)] bg-[var(--cs-surface)] p-3"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">
          Live client intake{" "}
          {requests.length
            ? `(${requests.length}${totalCount > requests.length ? ` of ${totalCount}` : hasMore ? "+" : ""})`
            : ""}
        </h2>
        <button type="button" onClick={refresh} className="text-xs underline">
          Refresh requests
        </button>
      </div>
      <p className="mt-1 text-xs text-[var(--cs-text-muted)]">
        Received clients awaiting arrangements. No resources reserved or payment collected. The newest request is checked in the background; older requests can be reviewed individually.
      </p>
      {message ? (
        <p role="status" className="mt-2 text-xs">
          {message}
        </p>
      ) : null}
      {!requests.length && !message ? (
        <p className="mt-2 text-xs text-[var(--cs-text-muted)]">No clients awaiting arrangements.</p>
      ) : null}
      {requests.length ? (
        <ul className="mt-2 max-h-52 divide-y divide-[var(--cs-border)] overflow-y-auto">
          {requests.map((request, index) => (
            <li key={request.id} className="flex items-center justify-between gap-3 py-2 text-xs">
              <div>
                <p className="font-medium">
                  {request.input.fullName} · {(request.input.attendees?.length ?? 1)-(request.confirmedAttendeeIds?.length??0)} guest(s) awaiting arrangement
                </p>
                <p>
                  {request.input.date} · {request.input.startTime.slice(0, 5)} ·{" "}
                  {request.input.deliveryType === "home_service" ? "Home Service" : "In Spa"}
                </p>
                <p className="text-[var(--cs-text-muted)]">
                  Needs {request.dependencies.join(", ")}
                </p>
                <PendingIntakeAdvisory
                  key={`${request.id}:${request.revision}`}
                  request={request}
                  automatic={index === 0}
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  openBookingModal({
                    branchId,
                    pendingRequest: request,
                    mode: request.input.crmBookingMode ?? "walkin",
                  })
                }
                className="rounded-lg border border-[var(--cs-border)] px-3 py-2 font-semibold"
              >
                Resume request
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {hasMore ? (
        <div className="mt-2 flex justify-end">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void loadMore()}
            className="text-xs font-semibold underline disabled:opacity-50"
          >
            {loadingMore ? "Loading older requests…" : "Load older requests"}
          </button>
        </div>
      ) : null}
    </section>
  );
}
