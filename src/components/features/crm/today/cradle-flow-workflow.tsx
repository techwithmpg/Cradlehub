"use client";

import { CalendarClock, RotateCcw, Search, MoreHorizontal, Play, AlertTriangle, Flower2 } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { CrmSectionCard } from "@/components/features/crm/shared/crm-cards";
import { CradleFlowTicket } from "./cradle-flow-ticket";
import {
  CRADLE_FLOW_FILTERS,
  getCradleFlowDisplayCounts,
  getCradleFlowDisplayStatus,
  isHomeServiceVisit,
  groupCradleFlowBookings,
  matchesCradleFlowGroupFilter,
  matchesCradleFlowGroupSearch,
  type CradleFlowGroup,
  type CradleFlowFilter,
} from "./cradle-flow-display";
import { useAdministrativeBookingModal } from "@/components/features/bookings/booking-modal/booking-modal-provider";
import {
  getCradleFlowStage,
  getCradleFlowServiceRecipientName,
  type CradleFlowBooking,
} from "@/lib/crm/cradle-flow";
import { formatTime12h } from "@/lib/utils/time-format";
import type { PredictiveConflictItem } from "@/lib/optimization/types";
import { cn } from "@/lib/utils";

export function CradleFlowWorkflow({
  bookings,
  businessDate,
  pendingBooking,
  onOpen,
  onOpenGroup,
  onPrimary,
  onAssignRoom,
  onAssignTherapist,
  onAssignDriver,
  activeBookingId,
  bookingConflictsById,
  filter,
  onFilterChange,
}: {
  bookings: CradleFlowBooking[];
  businessDate: string;
  staffAvailable: number;
  pendingFollowUps: number;
  pendingBooking?: CradleFlowBooking | null;
  onOpen: (booking: CradleFlowBooking) => void;
  onOpenGroup?: (group: CradleFlowGroup) => void;
  onPrimary: (booking: CradleFlowBooking) => void;
  onAssignRoom: (booking: CradleFlowBooking) => void;
  onAssignTherapist: (booking: CradleFlowBooking) => void;
  onAssignDriver?: (booking: CradleFlowBooking) => void;
  activeBookingId: string | null;
  bookingConflictsById?: Map<string, PredictiveConflictItem[]>;
  filter: CradleFlowFilter;
  onFilterChange: (filter: CradleFlowFilter) => void;
}) {
  const { openBookingModal } = useAdministrativeBookingModal();
  const [query, setQuery] = useState("");
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const groups = useMemo(() => groupCradleFlowBookings(bookings), [bookings]);
  const counts = useMemo(
    () => getCradleFlowDisplayCounts(bookings, businessDate),
    [bookings, businessDate]
  );
  const visible = useMemo(
    () =>
      groups.filter(
        (group) =>
          matchesCradleFlowGroupFilter(group, filter, businessDate) &&
          matchesCradleFlowGroupSearch(group, query)
      ),
    [groups, query, filter, businessDate]
  );

  return (
    <CrmSectionCard
      title={
        <>
          Active service workflow{" "}
          <span className="font-medium text-[var(--cs-text-muted)]">({counts.all})</span>
        </>
      }
      description="Manage today’s customer visits and service flow."
      icon={<Flower2 className="size-6" />}
      className="w-full min-w-0"
      noPadding
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {pendingBooking ? (
            <button
              type="button"
              onClick={() => onOpen(pendingBooking)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-dashed border-[var(--cs-sand)] bg-[var(--cs-sand-tint)] px-3 text-xs font-bold text-[var(--cs-sand-dark)] transition hover:bg-[#F5EBD6]"
            >
              <RotateCcw className="size-3.5" />
              <span>Resume pending · {pendingBooking.customer_name ?? "Unfinished booking"}</span>
            </button>
          ) : null}
          <label className="relative block w-full sm:w-68">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--cs-text-muted)]" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Customer, phone, booking ID, therapist…"
              className="h-9 w-full rounded-xl border border-[var(--cs-border)] bg-[#FAF8F5] pl-9 pr-3 text-sm text-[var(--cs-text)] outline-none focus:border-[#1F4E33]"
            />
          </label>
        </div>
      }
    >
      <div className="border-b border-[var(--cs-border-soft)] bg-[#FAF8F5]/60 px-4 py-2.5 sm:px-5">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Service status">
          {CRADLE_FLOW_FILTERS.map((item) => {
            const count = counts[item.key];
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={filter === item.key}
                onClick={() => onFilterChange(item.key)}
                className={cn(
                  "flex h-8 items-center justify-between gap-2 rounded-lg border px-2.5 text-[11px] font-bold transition sm:justify-center",
                  filter === item.key
                    ? "border-[#1F4E33] bg-[#1F4E33] text-white"
                    : "border-[var(--cs-border-soft)] bg-white text-[var(--cs-text-secondary)] hover:border-[#CFE5D6]"
                )}
              >
                {item.label}
                <span
                  className={filter === item.key ? "text-white/75" : "text-[var(--cs-text-muted)]"}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="w-full min-w-0 p-3 sm:p-4">
        {visible.length > 0 ? (

          <>
            <div className="hidden w-full overflow-x-auto rounded-xl border border-[#E4E1D9] md:block">
              <table className="w-full min-w-[800px] table-fixed border-collapse text-left text-sm">
                <colgroup>
                  <col className="w-[10%]" />
                  <col className="w-[22%]" />
                  <col className="w-[23%]" />
                  <col className="w-[17%]" />
                  <col className="w-[11%]" />
                  <col className="w-[11%]" />
                  <col className="w-[6%]" />
                </colgroup>

                <thead className="bg-[#F3F0EA] text-xs font-semibold">
                  <tr>
                    <th scope="col" className="px-3 py-3">Time</th>
                    <th scope="col" className="px-3 py-3">Customer / Booking</th>
                    <th scope="col" className="px-3 py-3">Service(s)</th>
                    <th scope="col" className="px-3 py-3">Provider</th>
                    <th scope="col" className="px-3 py-3">Room</th>
                    <th scope="col" className="px-3 py-3">Status</th>
                    <th scope="col" className="px-2 py-3 text-center">Actions</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-[#EEEAE3] bg-white">
                  {visible.map(group => {
                    const booking = group.lines[0]!;
                    const grouped = Boolean(group.orderId && group.serviceCount > 1);
                    const opened = expandedGroup === group.displayId;
                    const stage = grouped ? group.stage : getCradleFlowStage(booking);
                    const home = group.lines.some(isHomeServiceVisit);

                    const customer = grouped
                      ? group.organizerName
                      : getCradleFlowServiceRecipientName(booking);

                    const status = grouped
                      ? stage === "in_service"
                        ? "In Service"
                        : stage === "ready_to_pay"
                          ? "Ready to Pay"
                          : stage === "completed"
                            ? "Completed"
                            : group.lines.some(line =>
                                getCradleFlowDisplayStatus(line) === "Awaiting Confirmation"
                              )
                              ? "Awaiting Confirmation"
                              : "Booked"
                      : getCradleFlowDisplayStatus(booking);

                    const tone =
                      stage === "in_service"
                        ? "bg-[#E6F3E6] text-[#174B36]"
                        : stage === "ready_to_pay"
                          ? "bg-blue-50 text-blue-900"
                          : stage === "completed"
                            ? "bg-neutral-100 text-neutral-700"
                            : "bg-amber-50 text-amber-900";

              const seenKeys = new Set<string>();
              const groupConflicts: PredictiveConflictItem[] = [];
              for (const line of group.lines) {
                for (const item of bookingConflictsById?.get(line.id) ?? []) {
                  if (!seenKeys.has(item.dedupe_key)) {
                    seenKeys.add(item.dedupe_key);
                    groupConflicts.push(item);
                  }
                }
              }


                    return (
                      <Fragment key={group.displayId}>
                        <tr className={opened ? "bg-[#F0F6EE]" : "hover:bg-[#FAFBF8]"}>

                          <td className="px-3 py-3 font-semibold tabular-nums">
                            {booking.start_time ? formatTime12h(booking.start_time) : "—"}
                            {group.bookingDate !== businessDate && (
                              <p className="mt-1 text-xs font-normal text-neutral-500">
                                {group.bookingDate}
                              </p>
                            )}
                          </td>

                          <td className="min-w-0 break-words px-3 py-3">
                            <button
                              type="button"
                              className="text-left font-semibold hover:text-[#174B36] hover:underline"
                              onClick={() => {
                                if (grouped && onOpenGroup) onOpenGroup(group);
                                else onOpen(booking);
                              }}
                            >
                              {customer}
                            </button>

                            {group.orderNumber && (
                              <p className="mt-0.5 text-xs text-neutral-500">
                                {group.orderNumber}
                              </p>
                            )}

                            {!grouped && booking.customer_name &&
                              booking.customer_name !== customer && (
                                <p className="text-xs text-neutral-500">
                                  Booked by {booking.customer_name}
                                </p>
                              )}

                            {grouped && (
                              <p className="text-xs text-neutral-500">
                                {group.guestCount} guests
                              </p>
                            )}
                          </td>

                          <td className="break-words px-3 py-3">
                            <p className="font-medium">
                              {grouped
                                ? group.serviceCount + " treatments"
                                : booking.service_name || "Service not recorded"}
                            </p>

                            {!grouped && booking.service_duration && (
                              <p className="text-xs text-neutral-500">
                                {booking.service_duration} min
                              </p>
                            )}

                            {grouped && (
                              <p className="text-xs text-neutral-500">
                                {group.lines.map(line => line.service_name).filter(Boolean).join(" · ")}
                              </p>
                            )}
                          </td>

                          <td className="break-words px-3 py-3">
                            {grouped
                              ? "Per guest"
                              : booking.staff_name || "Unassigned"}
                          </td>

                          <td className="break-words px-3 py-3">
                            {grouped
                              ? "Per guest"
                              : home
                                ? "Home service"
                                : booking.resource_name || "Unassigned"}
                          </td>

                          <td className="px-3 py-3">
                            <span className={"inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium " + tone}>
                              {stage === "in_service" && (
                                <Play className="size-3 shrink-0" />
                              )}
                              {status}
                            </span>

                            {home && (
                              <p className="mt-1 text-xs font-medium text-blue-800">
                                Home service
                              </p>
                            )}

                            {group.attentionSummary.length > 0 && (
                              <p className="mt-1 flex items-start gap-1 text-[11px] text-amber-800">
                                <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                                {group.attentionSummary.join(" · ")}
                              </p>
                            )}

                            {groupConflicts.length > 0 && (
                              <p className="mt-1 text-[11px] text-amber-800">
                                Schedule review
                              </p>
                            )}
                          </td>

                          <td className="px-2 py-3 text-center">
                            <button
                              type="button"
                              aria-label={"More actions for " + customer}
                              aria-expanded={opened}
                              onClick={() =>
                                setExpandedGroup(opened ? null : group.displayId)
                              }
                              className="inline-grid size-9 place-items-center rounded-lg border border-[#E4E1D9] bg-white transition hover:bg-[#EDF4ED] focus-visible:outline-2 focus-visible:outline-[#174B36]"
                            >
                              <MoreHorizontal className="size-5" />
                            </button>
                          </td>
                        </tr>

                        {opened && (
                          <tr className="bg-[#F7F8F4]">
                            <td colSpan={7} className="p-3">
                <CradleFlowTicket
                  key={group.displayId}
                  booking={group.lines[0]!}
                  group={group}
                  businessDate={businessDate}
                  onOpen={onOpen}
                  onOpenGroup={onOpenGroup}
                  onPrimary={onPrimary}
                  onAssignRoom={onAssignRoom}
                  onAssignTherapist={onAssignTherapist}
                  onAssignDriver={onAssignDriver}
                  primaryPending={activeBookingId === group.primaryBookingId}
                  optimizationConflicts={groupConflicts}
                />

                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

          <div className="grid gap-2.5 md:hidden">
            {visible.map((group) => {
              const seenKeys = new Set<string>();
              const groupConflicts: PredictiveConflictItem[] = [];
              for (const line of group.lines) {
                for (const item of bookingConflictsById?.get(line.id) ?? []) {
                  if (!seenKeys.has(item.dedupe_key)) {
                    seenKeys.add(item.dedupe_key);
                    groupConflicts.push(item);
                  }
                }
              }
              return (
                <CradleFlowTicket
                  key={group.displayId}
                  booking={group.lines[0]!}
                  group={group}
                  businessDate={businessDate}
                  onOpen={onOpen}
                  onOpenGroup={onOpenGroup}
                  onPrimary={onPrimary}
                  onAssignRoom={onAssignRoom}
                  onAssignTherapist={onAssignTherapist}
                  onAssignDriver={onAssignDriver}
                  primaryPending={activeBookingId === group.primaryBookingId}
                  optimizationConflicts={groupConflicts}
                />
              );
            })}
          </div>

          </>
        ) : (
          <div className="grid min-h-40 place-items-center py-5">
            <div className="w-full max-w-2xl text-center">
              <span className="mx-auto grid size-12 place-items-center rounded-xl bg-[#EEF7F1] text-[#1F4E33] ring-1 ring-[#CFE5D6]">
                <CalendarClock className="size-5" />
              </span>
              <h3 className="mt-3 text-base font-extrabold text-[var(--cs-text)]">
                {query
                  ? "No matching bookings"
                  : `No ${CRADLE_FLOW_FILTERS.find((item) => item.key === filter)?.label.toLowerCase()} bookings`}
              </h3>
              <p className="mt-1 text-sm text-[var(--cs-text-muted)]">
                {query
                  ? "Try a customer name, phone number, booking ID, therapist, or address."
                  : "Create a booking or select another service status."}
              </p>
              {!query && filter === "all" ? (
                <button
                  type="button"
                  onClick={() => openBookingModal({ mode: "walkin" })}
                  className="mt-4 h-10 rounded-xl bg-[#1F4E33] px-5 text-sm font-bold text-white transition hover:bg-[#163B26]"
                >
                  New Booking
                </button>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </CrmSectionCard>
  );
}
