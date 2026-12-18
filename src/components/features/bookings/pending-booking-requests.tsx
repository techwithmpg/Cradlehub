"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { ChevronRight, ClipboardList, RefreshCw, TriangleAlert } from "lucide-react";
import { listPendingBookingRequestsAction } from "@/lib/actions/pending-booking-requests";
import type { PendingBookingRequest } from "@/lib/bookings/pending-request-contract";
import { BOOKINGS_CHANGED_EVENT } from "@/lib/bookings/bookings-client-events";
import {
  WORKSPACE_DOMAIN_EVENT,
  type WorkspaceDomainEvent,
} from "@/components/features/dashboard/workspace-domain-events";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useAdministrativeBookingModal } from "./booking-modal/booking-modal-provider";

const PENDING_PAGE_SIZE = 50;
const DESKTOP_HEADER_QUERY = "(min-width: 768px)";

function getPendingRequestsDock() {
  return typeof window.matchMedia === "function" && window.matchMedia(DESKTOP_HEADER_QUERY).matches
    ? document.getElementById("crm-pending-requests-dock")
    : null;
}

function subscribeToPendingRequestsDock(onChange: () => void) {
  if (typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia(DESKTOP_HEADER_QUERY);
  let previousDock = getPendingRequestsDock();
  let observer: MutationObserver | null = null;

  const checkDock = () => {
    const nextDock = getPendingRequestsDock();
    if (nextDock !== previousDock) {
      previousDock = nextDock;
      onChange();
    }
    if (nextDock && observer) {
      observer.disconnect();
      observer = null;
    }
  };

  media.addEventListener("change", checkDock);
  if (!previousDock) {
    observer = new MutationObserver(checkDock);
    observer.observe(document.body, { childList: true, subtree: true });
  }

  return () => {
    media.removeEventListener("change", checkDock);
    observer?.disconnect();
  };
}

const getServerDock = () => null;

/** Customer intake only: these requests reserve no staff, room, transport or revenue. */
export function PendingBookingRequests() {
  const { branchId, openBookingModal } = useAdministrativeBookingModal();
  const pathname = usePathname();
  const enabled = pathname === "/crm/today" || pathname.startsWith("/crm/bookings");
  const [requests, setRequests] = useState<PendingBookingRequest[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const [message, setMessage] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [open, setOpen] = useState(false);
  const dock = useSyncExternalStore(
    subscribeToPendingRequestsDock,
    getPendingRequestsDock,
    getServerDock
  );
  const refresh = useCallback(() => {
    setRefreshing(true);
    setRefreshKey((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void listPendingBookingRequestsAction({ limit: PENDING_PAGE_SIZE, offset: 0 })
      .then((result) => {
        if (!active) return;
        const scoped = result.requests.filter((request) => request.branchId === branchId);
        setRequests(scoped);
        setTotalCount(result.totalCount ?? scoped.length);
        setHasMore(Boolean(result.hasMore));
        setMessage(result.ok ? "" : (result.message ?? "Pending requests could not be loaded."));
      })
      .catch(() => {
        if (active) {
          setMessage("Pending requests could not be refreshed. Retry before confirming a saved request.");
        }
      })
      .finally(() => {
        if (active) setRefreshing(false);
      });
    return () => {
      active = false;
    };
  }, [branchId, enabled, refreshKey]);

  async function loadMore() {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const result = await listPendingBookingRequestsAction({
        limit: PENDING_PAGE_SIZE,
        offset: requests.length,
      });
      const scoped = result.requests.filter((request) => request.branchId === branchId);
      setRequests((current) => {
        const seen = new Set(current.map((item) => item.id));
        return [...current, ...scoped.filter((item) => !seen.has(item.id))];
      });
      if (typeof result.totalCount === "number") setTotalCount(result.totalCount);
      setHasMore(Boolean(result.hasMore));
      if (!result.ok && result.message) setMessage(result.message);
    } catch {
      setMessage("Older pending requests could not be loaded. Try again.");
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    if (!enabled) return;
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
  }, [refresh, branchId, enabled]);

  if (!enabled || (!message && !requests.length)) return null;

  const pendingCount = Math.max(totalCount, requests.length);
  const countLabel = pendingCount > 99 ? "99+" : String(pendingCount);
  const queue = (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        type="button"
        data-pending-requests-trigger
        aria-label={`${pendingCount} pending customer request${pendingCount === 1 ? "" : "s"}`}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-amber-200/90 bg-amber-50 px-2.5 text-[11px] font-semibold text-amber-950 shadow-xs transition-colors hover:border-amber-300 hover:bg-amber-100/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700"
      >
        {message && !requests.length ? (
          <TriangleAlert className="size-3.5 text-amber-700" aria-hidden="true" />
        ) : (
          <ClipboardList className="size-3.5 text-amber-800" aria-hidden="true" />
        )}
        <span className="hidden lg:inline">Requests</span>
        <span className="min-w-5 rounded-full bg-amber-700 px-1.5 py-0.5 text-center text-[10px] font-bold leading-4 text-white">
          {pendingCount > 0 ? countLabel : "!"}
        </span>
      </PopoverTrigger>

      <PopoverContent
        data-pending-requests-panel
        side={dock ? "bottom" : "top"}
        align="end"
        sideOffset={8}
        className="gap-0 overflow-hidden rounded-xl border border-[#E5DED5] bg-white p-0 text-[#1E1916] shadow-xl ring-0"
        style={{ width: "min(430px, calc(100vw - 24px))" }}
      >
        <div className="flex items-start justify-between gap-3 px-4 pb-3 pt-4">
          <div>
            <PopoverTitle className="flex items-center gap-2 text-sm font-semibold">
              Pending requests
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                {pendingCount}
              </span>
            </PopoverTitle>
            <PopoverDescription className="mt-1 text-[11px] text-[#786D61]">
              No resources reserved · No payment collected
            </PopoverDescription>
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={refreshing}
            aria-label="Refresh pending requests"
            title="Refresh pending requests"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[#786D61] transition-colors hover:bg-[#F7F4EF] hover:text-[#1E1916] disabled:opacity-50"
          >
            <RefreshCw
              className={`size-3.5 ${refreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>

        {message ? (
          <p role="status" className="border-y border-amber-200 bg-amber-50 px-4 py-2 text-[11px] text-amber-950">
            {message}
          </p>
        ) : null}

        {requests.length ? (
          <ul className="max-h-[min(55dvh,430px)] divide-y divide-[#EFEAE4] overflow-y-auto border-t border-[#EFEAE4]">
            {requests.map((request) => {
              const awaitingGuests =
                (request.input.attendees?.length ?? 1) -
                (request.confirmedAttendeeIds?.length ?? 0);
              return (
                <li key={request.id}>
                  <button
                    type="button"
                    aria-label={`Resume request for ${request.input.fullName}`}
                    onClick={() => {
                      setOpen(false);
                      openBookingModal({
                        branchId,
                        pendingRequest: request,
                        mode: request.input.crmBookingMode ?? "walkin",
                      });
                    }}
                    className="group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[#FAF8F5] focus-visible:bg-[#FAF8F5] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-800"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                        <span className="truncate text-xs font-semibold text-[#26382E]">
                          {request.input.fullName}
                        </span>
                        <span className="shrink-0 text-[10px] font-medium text-[#786D61]">
                          {awaitingGuests} guest{awaitingGuests === 1 ? "" : "s"}
                        </span>
                      </span>
                      <span className="mt-1 block text-[11px] text-[#5C5349]">
                        {request.input.date} · {request.input.startTime.slice(0, 5)} ·{" "}
                        {request.input.deliveryType === "home_service" ? "Home Service" : "In Spa"}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] capitalize text-[#8A8177]">
                        Needs {request.dependencies.join(", ") || "arrangement"}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-0.5 text-[10px] font-semibold text-[#164B36]">
                      Resume
                      <ChevronRight
                        className="size-3.5 transition-transform group-hover:translate-x-0.5"
                        aria-hidden="true"
                      />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}

        <div className="flex items-center justify-between gap-3 border-t border-[#EFEAE4] bg-[#FAF8F5] px-4 py-2.5 text-[10px] text-[#786D61]">
          <span>
            Showing {requests.length} of {pendingCount}
          </span>
          {hasMore ? (
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void loadMore()}
              className="font-semibold text-[#164B36] underline-offset-2 hover:underline disabled:opacity-50"
            >
              {loadingMore ? "Loading older requests…" : "Load older requests"}
            </button>
          ) : (
            <span>Customer intake only</span>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );

  if (dock) return createPortal(queue, dock);
  return <div className="fixed bottom-20 right-3 z-40 md:hidden">{queue}</div>;
}
