"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  Play,
  Plus,
  Search,
  Zap,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  MapPin,
  MoreHorizontal,
  Leaf,
  Flower2,
} from "lucide-react";
import { toast } from "sonner";
import { firstBookingRelation, getBookingDurationMinutes } from "@/lib/bookings/booking-display";
import { resolveBookingPartyIdentity } from "@/lib/bookings/booking-party-identity";
import {
  groupCrmBookings,
  getBookingPaymentDisplayState,
  type CrmBookingGroup,
} from "@/lib/bookings/crm-booking-groups";
import { bookingGuestCount } from "@/lib/bookings/bookings-presentation";
import {
  bookingMatchesQuickFilter,
  resolveBookingQuickFilter,
  type BookingQuickFilter,
} from "@/lib/bookings/bookings-workspace-filters";
import { resolveBookingLifecycleState } from "@/lib/bookings/operational-booking-eligibility";
import { formatTime12h } from "@/lib/utils/time-format";
import {
  crmStartServiceAction,
} from "@/app/(dashboard)/crm/bookings/actions";
import { AnimatedSessionTimer } from "./animated-session-timer";
import { BookingsModalStack, type BookingModalState } from "./bookings-modal-stack";
import { BookingSourceSwitch } from "./booking-source-switch";
import {
  ServiceStartActionDialog,
  type ServiceStartActionDetails,
} from "./service-start-action-dialog";
import { useGlobalServiceStartActions } from "./global-service-start-provider";
import { serviceTransitionEventId } from "@/lib/bookings/service-transition-event";
import type { BookingActionFn, WorkspaceBookingRow } from "./booking-workspace-types";

type Tab = "today" | "upcoming" | "in_service" | "completed";
type Entry = { group: CrmBookingGroup; line: WorkspaceBookingRow; grouped: boolean };
type Option = { id: string; name: string };

function recipient(line: WorkspaceBookingRow): string {
  return (
    firstBookingRelation(line.booking_attendees)?.display_name?.trim() ||
    firstBookingRelation(line.customers)?.full_name?.trim() ||
    "Guest"
  );
}

function party(line: WorkspaceBookingRow) {
  return resolveBookingPartyIdentity({
    bookedBy: firstBookingRelation(line.customers)?.full_name,
    serviceRecipient: recipient(line),
  });
}

function lifecycle(line: WorkspaceBookingRow) {
  const state = resolveBookingLifecycleState(line);
  switch (state) {
    case "in_service":
      return { text: "In Service", color: "bg-emerald-100 text-emerald-900", icon: Play };
    case "checked_in":
      return { text: "Booked", color: "bg-violet-100 text-violet-900", icon: CalendarDays };
    case "completed":
      return { text: "Completed", color: "bg-slate-100 text-slate-700", icon: CheckCircle2 };
    case "cancelled":
      return { text: "Cancelled", color: "bg-slate-100 text-slate-600", icon: Clock3 };
    case "no_show":
      return { text: "No Show", color: "bg-slate-100 text-slate-600", icon: Clock3 };
    case "expired":
      return { text: "Expired", color: "bg-slate-100 text-slate-600", icon: Clock3 };
    default:
      return { text: ["pending", "pending_payment", "pending_crm_confirmation"].includes(line.status) ? "Awaiting Confirmation" : "Booked", color: "bg-violet-100 text-violet-900", icon: CalendarDays };
  }
}

function Status({ line }: { line: WorkspaceBookingRow }) {
  const status = lifecycle(line);
  const Icon = status.icon;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${status.color}`}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {status.text}
    </span>
  );
}

function scheduledMinutes(line: WorkspaceBookingRow, now: number): number {
  const start = Date.parse(`${line.booking_date}T${line.start_time.slice(0, 8)}+08:00`);
  return Number.isFinite(start) ? Math.ceil((start - now) / 60000) : Number.POSITIVE_INFINITY;
}

function ServiceActions({
  groups,
  businessDate,
  onOpen,
  onRefresh,
}: {
  groups: CrmBookingGroup[];
  businessDate: string;
  onOpen: (group: CrmBookingGroup, line: WorkspaceBookingRow) => void;
  onRefresh?: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [action, setAction] = useState<Entry | null>(null);
  const [busy, setBusy] = useState(false);
  const globalActions = useGlobalServiceStartActions();
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  const items = useMemo(
    () =>
      groups.flatMap((group) =>
        group.lines
          .filter((line) => line.booking_date <= businessDate)
          .map((line) => ({ group, line, grouped: false }))
      ),
    [groups, businessDate]
  );
  const due = items
    .filter(({ line }) => {
      const minutes = scheduledMinutes(line, now);
      return ["upcoming", "checked_in"].includes(resolveBookingLifecycleState(line)) && minutes >= 0 && minutes <= 60;
    })
    .sort((a, b) => a.line.start_time.localeCompare(b.line.start_time));
  const overdue = items.filter(({ line }) => {
    const minutes = scheduledMinutes(line, now);
    return ["upcoming", "checked_in"].includes(resolveBookingLifecycleState(line)) && minutes < 0;
  });
  const paymentDue = items
    .filter(
      ({ group, line }) =>
        resolveBookingLifecycleState(line) === "completed" &&
        ["unpaid", "partial"].includes(getBookingPaymentDisplayState(group.payment, line).status)
    )
    .filter(
      (item, index, rows) =>
        rows.findIndex((row) => row.group.displayId === item.group.displayId) === index
    );
  const paymentReview = items
    .filter(
      ({ group, line }) =>
        resolveBookingLifecycleState(line) === "completed" &&
        getBookingPaymentDisplayState(group.payment, line).isPaymentReview
    )
    .filter(
      (item, index, rows) =>
        rows.findIndex((row) => row.group.displayId === item.group.displayId) === index
    );
  const categories = [
    { label: "Due Soon", rows: due, tone: "amber" },
    { label: "Overdue", rows: overdue, tone: "red" },
    { label: "Payment Due", rows: paymentDue, tone: "neutral" },
    { label: "Payment Review", rows: paymentReview, tone: "neutral" },
  ] as const;
  const count =
    due.length + overdue.length + paymentDue.length + paymentReview.length;
  const dialogAction: ServiceStartActionDetails | null = action
    ? {
        bookingId: action.line.id,
        recipientName: recipient(action.line),
        serviceName: firstBookingRelation(action.line.services)?.name || "Service",
        durationMinutes: getBookingDurationMinutes(action.line),
        scheduledStart: action.line.start_time,
        therapistName: firstBookingRelation(action.line.staff)?.full_name || "Unassigned",
        roomName: firstBookingRelation(action.line.branch_resources)?.name || "No room assigned",
        groupReference:
          action.group.lines.length > 1 ? action.group.orderNumber || action.group.displayId : null,
      }
    : null;

  async function startService() {
    if (!action || busy) return;
    setBusy(true);
    try {
      const result = await crmStartServiceAction({ bookingId: action.line.id });
      if (result.success) {
        if (!result.alreadyStarted)
          toast.success("Service Started", {
            ...(result.startedAt
              ? { id: serviceTransitionEventId("started", action.line.id, result.startedAt) }
              : {}),
          });
        setAction(null);
        onRefresh?.();
      } else {
        toast.error(result.error || "Service could not be started.");
      }
    } catch {
      toast.error("Service could not be started.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>

      <details className="relative shrink-0">
        <summary className="flex h-10 cursor-pointer list-none items-center gap-2 rounded-lg border border-amber-300 bg-white px-3.5 text-sm font-semibold text-neutral-900 transition hover:bg-amber-50 focus-visible:outline-2 focus-visible:outline-emerald-700 [&::-webkit-details-marker]:hidden">
          <Zap className="size-4 text-amber-600" />
          Service actions ({count})
          <ChevronDown className="size-4" />
        </summary>

        <aside
          aria-label="Service Actions"
          className="absolute right-0 top-full z-40 mt-2 max-h-[60dvh] w-[min(360px,calc(100vw-32px))] overflow-y-auto rounded-xl border border-neutral-200 bg-white p-3 shadow-xl"
        >
          <div className="flex items-center gap-3 border-b border-neutral-100 px-2 pb-3">
            <Zap className="size-5 text-amber-600" />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-bold text-neutral-950">
                Service Actions
              </h2>
              <p className="text-xs text-neutral-500">
                Services requiring your attention
              </p>
            </div>
            <span className="text-sm font-semibold">{count}</span>
          </div>
        <div className="mt-3 space-y-3">
          {categories
            .filter((category) => category.rows.length > 0)
            .map((category) => (
              <section
                key={category.label}
                className={`overflow-hidden rounded-xl border ${category.tone === "amber" ? "border-amber-200" : category.tone === "red" ? "border-red-200" : "border-neutral-200"}`}
              >
                <h3
                  className={`flex items-center gap-2 px-3 py-2 text-sm font-bold ${category.tone === "amber" ? "bg-amber-50 text-amber-950" : category.tone === "red" ? "bg-red-50 text-red-950" : "bg-neutral-50 text-neutral-900"}`}
                >
                  <Clock3 className="size-4" />
                  {category.label}
                  <span className="ml-auto rounded-full bg-white/80 px-1.5 text-xs">
                    {category.rows.length}
                  </span>
                </h3>
                <ul className="divide-y divide-neutral-100">
                  {category.rows.slice(0, 5).map(({ group, line }) => {
                    const minutes = scheduledMinutes(line, now);
                    const subtitle =
                      category.label === "Due Soon"
                        ? `Due in ${minutes} min`
                        : category.label === "Overdue"
                          ? `Overdue ${Math.abs(minutes)} min`
                          : lifecycle(line).text;
                    return (
                      <li key={line.id}>
                        <button
                          type="button"
                          onClick={() => {
                            const actionWindow =
                              (category.label === "Due Soon" && minutes <= 2) ||
                              (category.label === "Overdue" && minutes >= -15);
                            if (!actionWindow) {
                              onOpen(group, line);
                              return;
                            }
                            if (globalActions?.queue.some((entry) => entry.bookingId === line.id))
                              globalActions.openAction(line.id);
                            else setAction({ group, line, grouped: false });
                          }}
                          className="flex min-h-16 w-full items-center gap-2 px-3 py-2 text-left hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-emerald-700"
                        >
                          <Clock3 className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold text-neutral-900">
                              {recipient(line)}
                            </span>
                            {party(line).isGuest && (
                              <span className="block truncate text-[11px] text-amber-800">
                                Guest · Booked by {party(line).bookedBy}
                              </span>
                            )}
                            <span className="block truncate text-xs text-neutral-600">
                              {firstBookingRelation(line.services)?.name || "Service"} ·{" "}
                              {formatTime12h(line.start_time)}
                            </span>
                            <span className="block truncate text-[11px] text-neutral-500">
                              {firstBookingRelation(line.staff)?.full_name || "Unassigned"} ·{" "}
                              {firstBookingRelation(line.branch_resources)?.name || "No room"}
                            </span>
                          </span>
                          <span className="shrink-0 text-[11px] font-semibold text-amber-800">
                            {subtitle}
                          </span>
                          <ChevronRight className="size-4 shrink-0 text-slate-500" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          {count === 0 && (
            <p className="px-2 py-5 text-sm text-neutral-600">No service actions for this date.</p>
          )}
        </div>
        </aside>
      </details>

      <ServiceStartActionDialog
        action={dialogAction}
        dueLabel={
          action
            ? scheduledMinutes(action.line, now) >= 0
              ? `Due in ${scheduledMinutes(action.line, now)} min`
              : `Overdue ${Math.abs(scheduledMinutes(action.line, now))} min`
            : ""
        }
        busy={busy}
        onClose={() => setAction(null)}
        onStart={() => void startService()}
      />
    </>
  );
}

export function CrmBookingsOperationsGrid({
  bookings,
  date,
  businessDate,
  initialQuickFilter,
  initialSelectedId,
  services,
  staff,
  rooms,
  onNewBooking,
  onChanged,
  onRefresh,
  isRefreshing,
  paymentAction,
  hasSheetReferences,
}: {
  bookings: WorkspaceBookingRow[];
  date: string;
  businessDate?: string;
  initialQuickFilter: string;
  initialSelectedId?: string;
  services: Option[];
  staff: Option[];
  rooms: Option[];
  onNewBooking: () => void;
  onChanged?: () => void;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  paymentAction?: BookingActionFn;
  hasSheetReferences?: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialTab: Tab =
    searchParams.get("tab") === "completed"
      ? "completed"
      : searchParams.get("tab") === "active"
        ? "in_service"
        : initialQuickFilter === "upcoming"
          ? "upcoming"
          : "today";
  const [tab, setTab] = useState<Tab>(initialTab);
  const [quickFilter, setQuickFilter] = useState<BookingQuickFilter>(
    () => resolveBookingQuickFilter(initialQuickFilter).quickFilter
  );
  const incomingSelectedId = initialSelectedId || searchParams.get("bookingId");
  const [selection, setSelection] = useState(() => ({
    id: incomingSelectedId,
    source: incomingSelectedId,
  }));
  const selectedId = incomingSelectedId !== selection.source ? incomingSelectedId : selection.id;
  const [search, setSearch] = useState(searchParams.get("search") || "");
  const [statusFilter, setStatusFilter] = useState("all");
  const [serviceFilter, setServiceFilter] = useState("all");
  const [staffFilter, setStaffFilter] = useState("all");
  const [roomFilter, setRoomFilter] = useState("all");
  const [sort, setSort] = useState("asc");
  const [mode, setMode] = useState<"individual" | "grouped">("individual");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [modal, setModal] = useState<BookingModalState>(null);
  const groups = useMemo(() => groupCrmBookings(bookings, true), [bookings]);
  const reconciledModal = useMemo<BookingModalState>(() => {
    if (!modal) return null;
    if (modal.type === "details") {
      const targetId = modal.selectedLineId ?? modal.group.primaryBookingId;
      const freshGroup =
        groups.find((item) => item.displayId === modal.group.displayId) ??
        groups.find((item) => item.lines.some((line) => line.id === targetId));
      return freshGroup ? { ...modal, group: freshGroup } : modal;
    }
    const freshBooking = bookings.find((item) => item.id === modal.booking.id);
    return freshBooking ? { ...modal, booking: freshBooking } : modal;
  }, [modal, groups, bookings]);
  const entries = useMemo(() => {
    const base = groups.flatMap<Entry>((group) =>
      mode === "grouped" && group.lines.length > 1
        ? [{ group, line: group.lines[0]!, grouped: true }]
        : group.lines.map((line) => ({ group, line, grouped: false }))
    );
    const query = search.trim().toLowerCase();
    return base
      .filter(({ group, line, grouped }) => {
        const candidates = grouped ? group.lines : [line];
        return candidates.some((candidate) => {
          const state = resolveBookingLifecycleState(candidate);
          if (!bookingMatchesQuickFilter(candidate, quickFilter)) return false;
          if (tab === "today" && candidate.booking_date !== date) return false;
          if (tab === "upcoming" && state !== "upcoming" && state !== "checked_in") return false;
          if (tab === "in_service" && state !== "in_service") return false;
          if (tab === "completed" && state !== "completed") return false;
          if (statusFilter === "all" && (state === "cancelled" || state === "no_show"))
            return false;
          if (
             statusFilter !== "all" &&
             state !== statusFilter &&
             !(statusFilter === "upcoming" && state === "checked_in")
           ) return false;
          if (
            serviceFilter !== "all" &&
            firstBookingRelation(candidate.services)?.id !== serviceFilter
          )
            return false;
          if (staffFilter !== "all" && candidate.staff_id !== staffFilter) return false;
          if (roomFilter !== "all" && candidate.resource_id !== roomFilter) return false;
          if (!query) return true;
          return [
            recipient(candidate),
            group.organizerName,
            firstBookingRelation(candidate.services)?.name,
            group.orderNumber,
            firstBookingRelation(candidate.customers)?.phone,
          ].some((value) => value?.toLowerCase().includes(query));
        });
      })
      .sort((a, b) => {
        const order =
          a.line.booking_date.localeCompare(b.line.booking_date) ||
          a.line.start_time.localeCompare(b.line.start_time);
        return sort === "desc" ? -order : order;
      });
  }, [
    groups,
    mode,
    search,
    tab,
    date,
    quickFilter,
    statusFilter,
    serviceFilter,
    staffFilter,
    roomFilter,
    sort,
  ]);

  function selectLine(id: string) {
    setSelection({ id, source: incomingSelectedId });
    const params = new URLSearchParams(window.location.search);
    params.set("bookingId", id);
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }

  function chooseTab(next: Tab) {
    setTab(next);
    setExpanded(null);
    const params = new URLSearchParams(window.location.search);
    if (next === "today") params.delete("tab");
    else params.set("tab", next === "in_service" ? "active" : next);
    const url = `${window.location.pathname}?${params.toString()}`;
    if (next === "upcoming" || tab === "upcoming") router.push(url);
    else window.history.replaceState(null, "", url);
  }
  function openDetails(group: CrmBookingGroup, line: WorkspaceBookingRow) {
    selectLine(line.id);
    setModal({ type: "details", group, selectedLineId: line.id });
  }
  function changeDate(value: string) {
    const params = new URLSearchParams(window.location.search);
    params.set("date", value);
    router.push(`${window.location.pathname}?${params.toString()}`);
  }
  return (
    <div
      className="w-full min-w-0 max-w-none px-4 py-5 sm:px-5 lg:px-6"
      data-cradle-bookings-enhanced
    >
      <header className="mb-4 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">

          <div className="flex items-center gap-4">
            <span className="grid size-14 shrink-0 place-items-center rounded-xl border border-[#DDE5D8] bg-[#F3F6EE] text-[#174B36]">
              <CalendarDays className="size-7" />
            </span>
            <div>
              <h1 className="text-3xl font-bold tracking-tight text-neutral-950">
                Bookings
              </h1>
              <p className="mt-0.5 text-sm text-neutral-600">
                Manage today&apos;s bookings, appointments, and service flow.
              </p>
            </div>
          </div>
          {hasSheetReferences && (
            <div className="mt-3">
              <BookingSourceSwitch source="cradlehub" />
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onNewBooking}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-emerald-800 px-4 text-xs font-semibold text-white hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
          >
            <Plus className="size-4" />
            New Booking
          </button>
        </div>
      </header>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3 border-b border-neutral-200">
        <div className="flex gap-2" role="tablist" aria-label="Booking views">
          {(["today", "upcoming", "in_service", "completed"] as const).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={tab === item}
              onClick={() => chooseTab(item)}
              className={`min-h-11 border-b-[3px] px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-emerald-700 ${tab === item ? "border-[#174B36] text-[#174B36]" : "border-transparent text-neutral-700 hover:bg-neutral-50"}`}
            >
              {item === "in_service" ? "In Service" : item[0]!.toUpperCase() + item.slice(1)}
            </button>
          ))}
        </div>
      </div>
      <div className="w-full min-w-0 max-w-none">
        <section className="w-full min-w-0" aria-label="Booking schedule">
          <div className="mb-4 flex w-full flex-wrap items-center gap-3">
          <label className="flex h-10 shrink-0 items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium">
            <CalendarDays className="size-4" />
            Date
            <input
              aria-label="Bookings date"
              type="date"
              value={date}
              onChange={(event) => changeDate(event.target.value)}
              className="h-8 min-w-0 border-0 bg-transparent px-1 text-sm focus-visible:outline-2 focus-visible:outline-emerald-700"
            />
          </label>

            <label className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
              <span className="sr-only">Search bookings</span>
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search customer, service, or booking no."
                className="h-10 w-full rounded-lg border border-neutral-200 bg-white pl-9 pr-3 text-sm placeholder:text-neutral-500 focus-visible:outline-2 focus-visible:outline-emerald-700"
              />
            </label>

            <details className="relative shrink-0">
              <summary className="flex h-10 cursor-pointer list-none items-center gap-2 rounded-lg border border-neutral-200 bg-white px-4 text-sm font-semibold hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-emerald-700 [&::-webkit-details-marker]:hidden">
                <SlidersHorizontal className="size-4" />
                Filters
                <ChevronDown className="size-4" />
              </summary>
              <div className="absolute right-0 top-full z-40 mt-2 max-h-[65dvh] w-[min(360px,calc(100vw-32px))] space-y-3 overflow-y-auto rounded-xl border border-neutral-200 bg-white p-4 shadow-xl">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div
              className="flex flex-wrap items-center gap-2"
              role="group"
              aria-label="Booking quick filters"
            >
              {(["all", "needs-attention", "active-now"] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  aria-pressed={quickFilter === filter}
                  onClick={() => setQuickFilter(filter)}
                  className={`min-h-9 rounded-lg border px-3 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-emerald-700 ${quickFilter === filter ? "border-emerald-700 bg-emerald-50 text-emerald-900" : "border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50"}`}
                >
                  {filter === "all"
                    ? "All"
                    : filter === "needs-attention"
                      ? "Needs attention"
                      : "Active now"}
                </button>
              ))}
            </div>
          </div>


                <div className="grid gap-2">
            <select
              aria-label="Status"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="h-10 min-w-[130px] max-w-full rounded-lg border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 focus-visible:outline-2 focus-visible:outline-emerald-700"
            >
              <option value="all">Status (Active)</option>
              <option value="upcoming">Booked</option>
              <option value="in_service">In Service</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
              <option value="no_show">No Show</option>
            </select>
            <select
              aria-label="Services"
              value={serviceFilter}
              onChange={(event) => setServiceFilter(event.target.value)}
              className="h-10 min-w-[120px] max-w-[200px] rounded-lg border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 focus-visible:outline-2 focus-visible:outline-emerald-700"
            >
              <option value="all">Services</option>
              {services.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Therapist"
              value={staffFilter}
              onChange={(event) => setStaffFilter(event.target.value)}
              className="h-10 min-w-[130px] max-w-[210px] rounded-lg border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 focus-visible:outline-2 focus-visible:outline-emerald-700"
            >
              <option value="all">Therapist</option>
              {staff.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Rooms"
              value={roomFilter}
              onChange={(event) => setRoomFilter(event.target.value)}
              className="h-10 min-w-[100px] max-w-[180px] rounded-lg border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 focus-visible:outline-2 focus-visible:outline-emerald-700"
            >
              <option value="all">Rooms</option>
              {rooms.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Sort bookings"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
              className="h-10 min-w-[135px] max-w-full rounded-lg border border-neutral-200 bg-white px-3 text-xs font-medium text-neutral-700 focus-visible:outline-2 focus-visible:outline-emerald-700"
            >
              <option value="asc">Time (earliest)</option>
              <option value="desc">Time (latest)</option>
            </select>
                </div>
              </div>
            </details>

            <ServiceActions
              groups={groups}
              businessDate={businessDate || date}
              onOpen={(group, line) => openDetails(group, line)}
              onRefresh={onChanged}
            />
          </div>
          <div className="mb-2 flex items-center justify-between gap-2 text-xs text-neutral-600">
            <span role="status">
              {entries.length}{" "}
              {mode === "grouped"
                ? entries.length === 1
                  ? "booking"
                  : "bookings"
                : entries.length === 1
                  ? "session"
                  : "sessions"}
            </span>
            <div className="flex items-center gap-2">
              <div
                role="group"
                aria-label="Booking display mode"
                className="inline-flex rounded-lg border border-neutral-200 bg-white p-0.5"
              >
                {(["individual", "grouped"] as const).map((item) => (
                  <button
                    key={item}
                    type="button"
                    aria-pressed={mode === item}
                    onClick={() => {
                      setMode(item);
                      setExpanded(null);
                    }}
                    className={`min-h-8 rounded-md px-3 text-xs font-semibold ${mode === item ? "bg-emerald-50 text-emerald-900" : "text-neutral-600"}`}
                  >
                    {item === "individual" ? "Individual" : "Grouped"}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                className="min-h-8 rounded-md px-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"
              >
                {isRefreshing ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>
          <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-sm">
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[800px] table-fixed border-collapse text-left text-sm">
                <colgroup>
                  <col className="w-[10%]" />
                  <col className="w-[23%]" />
                  <col className="w-[22%]" />
                  <col className="w-[17%]" />
                  <col className="w-[10%]" />
                  <col className="w-[12%]" />
                  <col className="w-[6%]" />
                </colgroup>
                <thead className="bg-[#EFF2EB] text-xs font-semibold text-neutral-900">
                  <tr>
                    <th scope="col" className="px-4 py-3">
                      Time
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Customer
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Service
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Therapist
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Room
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="w-10">
                      <span className="sr-only">Expand</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map(({ group, line, grouped }) => {
                    const id = grouped ? group.displayId : line.id;
                    const open = expanded === id;
                    const service = firstBookingRelation(line.services);
                    const therapist = firstBookingRelation(line.staff);
                    const room = firstBookingRelation(line.branch_resources);
                    const payment = getBookingPaymentDisplayState(group.payment, line);
                    return (
                      <FragmentRow
                        key={id}
                        entry={{ group, line, grouped }}
                        open={open}
                        selected={selectedId === line.id}
                        paymentLabel={payment.label}
                        onSelect={() => selectLine(line.id)}
                        onToggle={() => setExpanded(open ? null : id)}
                        onDetails={() => openDetails(group, line)}
                        customer={grouped ? group.organizerName : recipient(line)}
                        service={
                          grouped
                            ? `${group.lines.length} services · ${bookingGuestCount(group)} guests`
                            : `${service?.name || "Service"} (${getBookingDurationMinutes(line)} min)`
                        }
                        therapist={
                          grouped
                            ? "Multiple"
                            : therapist?.full_name || therapist?.nickname || "Unassigned"
                        }
                        room={
                          grouped
                            ? "Multiple"
                            : room?.name ||
                              (line.delivery_type === "home_service"
                                ? "Home Service"
                                : "Unassigned")
                        }
                      />
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="divide-y divide-neutral-100 md:hidden">
              {entries.map(({ group, line, grouped }) => {
                const id = grouped ? group.displayId : line.id;
                const open = expanded === id;
                const partyIdentity = party(line);
                const customer = grouped ? group.organizerName : partyIdentity.serviceFor;
                const guests = [...new Set(group.lines.map(recipient))];
                const service = grouped
                  ? `${group.lines.length} services · ${bookingGuestCount(group)} guests`
                  : `${firstBookingRelation(line.services)?.name || "Service"} (${getBookingDurationMinutes(line)} min)`;
                const therapist = grouped
                  ? "Multiple"
                  : firstBookingRelation(line.staff)?.full_name || "Unassigned";
                const room = grouped
                  ? "Multiple"
                  : firstBookingRelation(line.branch_resources)?.name || "Unassigned";
                return (
                  <article key={id} className={open ? "bg-amber-50/40 p-3" : "p-3"}>
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-neutral-600">
                          {formatTime12h(line.start_time)}
                          {grouped && " · Group"}
                        </p>
                        <button
                          type="button"
                          onClick={() => openDetails(group, line)}
                          className="mt-1 text-left font-bold text-neutral-950 underline-offset-2 hover:underline"
                        >
                          {customer}
                        </button>
                        <p className="mt-0.5 text-xs font-semibold text-neutral-600">
                          {grouped
                            ? `Booked by · ${guests.length} guests: ${guests.slice(0, 2).join(", ")}${guests.length > 2 ? "…" : ""}`
                            : `${partyIdentity.roleLabel} · Booked by ${partyIdentity.bookedBy ?? "Not recorded"}`}
                        </p>
                        {group.orderNumber && (
                          <p className="text-[11px] text-neutral-500">Order {group.orderNumber}</p>
                        )}
                        <p className="mt-0.5 text-sm text-neutral-700">{service}</p>
                        <p className="mt-1 text-xs text-neutral-500">
                          {therapist} · {room}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setExpanded(open ? null : id)}
                        aria-expanded={open}
                        aria-label={
                          open ? `Collapse ${customer} preview` : `Expand ${customer} preview`
                        }
                        className="grid size-10 shrink-0 place-items-center rounded-lg border border-neutral-200 bg-white focus-visible:outline-2 focus-visible:outline-emerald-700"
                      >
                        <ChevronDown className={`size-4 ${open ? "rotate-180" : ""}`} />
                      </button>
                    </div>
                    <div className="mt-3">
                      <Status line={line} />
                    </div>
                    {open && (
                      <section
                        aria-label={`Service summary for ${customer}`}
                        className="mt-3 rounded-xl border border-emerald-200 bg-white p-3"
                      >
                        <div className="flex items-center gap-4">
                          {resolveBookingLifecycleState(line) === "in_service" ||
                          resolveBookingLifecycleState(line) === "completed" ? (
                            <AnimatedSessionTimer
                              session={{
                                ...line,
                                durationMinutes: getBookingDurationMinutes(line),
                              }}
                            />
                          ) : (
                            <span className="grid size-16 shrink-0 place-items-center rounded-full border-4 border-emerald-200 text-center text-[11px] font-semibold text-emerald-900">
                              Not started
                            </span>
                          )}
                          <dl className="space-y-1 text-xs">
                            <div>
                              <dt className="text-neutral-500">Planned duration</dt>
                              <dd className="font-semibold">
                                {getBookingDurationMinutes(line)} min
                              </dd>
                            </div>
                            <div>
                              <dt className="text-neutral-500">Payment</dt>
                              <dd className="font-semibold">
                                {getBookingPaymentDisplayState(group.payment, line).label}
                              </dd>
                            </div>
                          </dl>
                        </div>
                        <button
                          type="button"
                          onClick={() => openDetails(group, line)}
                          className="mt-3 min-h-10 w-full rounded-lg bg-emerald-800 px-4 text-sm font-semibold text-white"
                        >
                          View Details
                        </button>
                      </section>
                    )}
                  </article>
                );
              })}
            </div>
            {entries.length === 0 && (
              <div className="px-6 py-16 text-center text-sm text-neutral-600">
                No bookings match this view.
              </div>
            )}
          </div>
        </section>
      </div>
      <BookingsModalStack
        state={reconciledModal}
        onStateChange={setModal}
        onChanged={onChanged}
        onArrived={() => onChanged?.()}
        paymentAction={paymentAction}
      />
      {initialSelectedId && <span className="sr-only">Selected booking loaded</span>}
    </div>
  );
}

function FragmentRow({
  entry,
  open,
  selected,
  paymentLabel,
  onSelect,
  onToggle,
  onDetails,
  customer,
  service,
  therapist,
  room,
}: {
  entry: Entry;
  open: boolean;
  selected: boolean;
  paymentLabel: string;
  onSelect: () => void;
  onToggle: () => void;
  onDetails: () => void;
  customer: string;
  service: string;
  therapist: string;
  room: string;
}) {
  const { line, grouped } = entry;
  return (
    <>
      <tr
        aria-selected={selected}
        tabIndex={0}
        onClick={onSelect}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect();
          }
        }}
        className={`border-t border-neutral-100 ${open || selected ? "bg-amber-50/50" : "hover:bg-neutral-50"}`}
      >
        <td className="whitespace-nowrap px-3 py-3 font-medium">
          {formatTime12h(line.start_time)}
        </td>
        <td className="min-w-0 px-3 py-3">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="grid size-9 shrink-0 place-items-center rounded-full bg-[#E6EFE0] text-xs font-semibold text-[#174B36]"
            >
              {customer.trim().split(/\s+/).slice(0, 2).map(p => p[0]?.toUpperCase()).join("")}
            </span>
            <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={onDetails}
            title={customer}
            className="block w-full whitespace-normal break-words text-left font-semibold leading-relaxed text-neutral-950 hover:text-emerald-800 hover:underline focus-visible:outline-2 focus-visible:outline-emerald-700"
          >
            {customer}
          </button>
          {grouped ? (
            <p
              className="whitespace-normal break-words leading-relaxed text-[11px] text-neutral-600"
              title={entry.group.lines.map(recipient).join(", ")}
            >
              Booked by · Group · {entry.group.lines.length} services ·{" "}
              {entry.group.lines
                .map(recipient)
                .filter((name, i, arr) => arr.indexOf(name) === i)
                .join(", ")}
            </p>
          ) : (
            <p
              className="whitespace-normal break-words leading-relaxed text-[11px] text-neutral-600"
              title={party(line).bookedBy ?? undefined}
            >
              {party(line).roleLabel} · Booked by {party(line).bookedBy ?? "Not recorded"}
            </p>
          )}
          {entry.group.orderNumber && (
            <p className="whitespace-normal break-words leading-relaxed text-[10px] text-neutral-500">
              Order {entry.group.orderNumber}
            </p>
          )}
            </div>
          </div>
        </td>
        <td
          className="whitespace-normal break-words px-3 py-3 text-sm leading-relaxed text-neutral-700"
          title={service}
        >
          <div className="flex items-center gap-2.5">
            {service.toLowerCase().includes("facial") ? (
              <Flower2 className="size-5 shrink-0 text-[#27844F]" />
            ) : service.toLowerCase().includes("massage") ? (
              <Leaf className="size-5 shrink-0 text-[#27844F]" />
            ) : (
              <Sparkles className="size-5 shrink-0 text-[#27844F]" />
            )}
            <div className="min-w-0">
              <p className="font-semibold text-neutral-950">
                {grouped ? service : service.replace(/\s*\(\d+ min\)$/, "")}
              </p>
              {!grouped && (
                <p className="text-xs text-neutral-500">
                  {getBookingDurationMinutes(line)} min
                </p>
              )}
            </div>
          </div>
        </td>
        <td
          className="whitespace-normal break-words px-3 py-3 text-sm leading-relaxed text-neutral-700"
          title={therapist}
        >
          <div className="flex items-center gap-2">
            <UserRound className="size-4 shrink-0 text-neutral-600" />
            <span>{therapist}</span>
          </div>
        </td>
        <td
          className="whitespace-normal break-words px-3 py-3 text-sm leading-relaxed text-neutral-700"
          title={room}
        >
          <div className="flex items-center gap-2">
            <MapPin className="size-4 shrink-0 text-neutral-600" />
            <span>{room}</span>
          </div>
        </td>
        <td className="px-3 py-3">
          <Status line={line} />
        </td>
        <td className="pr-3">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={open ? `Collapse ${customer} preview` : `Expand ${customer} preview`}
            className="grid size-9 place-items-center rounded-lg hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-emerald-700"
          >
            <MoreHorizontal className="size-5" />
          </button>
        </td>
      </tr>
      {open && (
        <tr className="border-t border-amber-100 bg-amber-50/40">
          <td colSpan={7} className="p-2">
            <section
              aria-label={`Service summary for ${customer}`}
              className="grid gap-3 rounded-xl border border-emerald-200 bg-white p-3 shadow-sm md:grid-cols-[minmax(230px,0.8fr)_minmax(0,1.2fr)]"
            >
              <div className="flex items-center gap-4 rounded-lg bg-emerald-50/60 p-3">
                {resolveBookingLifecycleState(line) === "in_service" ||
                resolveBookingLifecycleState(line) === "completed" ? (
                  <AnimatedSessionTimer
                    session={{ ...line, durationMinutes: getBookingDurationMinutes(line) }}
                  />
                ) : (
                  <span className="grid size-20 shrink-0 place-items-center rounded-full border-4 border-emerald-200 text-center text-xs font-semibold text-emerald-900">
                    Not started
                  </span>
                )}
                <dl className="space-y-2 text-xs">
                  <div>
                    <dt className="text-neutral-500">Scheduled</dt>
                    <dd className="font-semibold">{formatTime12h(line.start_time)}</dd>
                  </div>
                  <div>
                    <dt className="text-neutral-500">Planned duration</dt>
                    <dd className="font-semibold">{getBookingDurationMinutes(line)} min</dd>
                  </div>
                </dl>
              </div>
              <div className="min-w-0 p-2">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 pb-2">
                  <h3 className="font-bold text-neutral-950">{service}</h3>
                  <Status line={line} />
                </div>
                <dl className="grid gap-2 py-3 text-xs sm:grid-cols-3">
                  <div>
                    <dt className="text-neutral-500">Therapist</dt>
                    <dd className="font-semibold">{therapist}</dd>
                  </div>
                  <div>
                    <dt className="text-neutral-500">Room</dt>
                    <dd className="font-semibold">{room}</dd>
                  </div>
                  <div>
                    <dt className="text-neutral-500">Payment</dt>
                    <dd className="font-semibold">{paymentLabel}</dd>
                  </div>
                </dl>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100 pt-3">
                  <p className="text-xs text-neutral-500">
                    Detailed editing and booking history are in Booking Details.
                  </p>
                  <button
                    type="button"
                    onClick={onDetails}
                    className="min-h-9 rounded-lg border border-emerald-700 px-4 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                  >
                    View Details
                  </button>
                </div>
              </div>
            </section>
          </td>
        </tr>
      )}
    </>
  );
}
