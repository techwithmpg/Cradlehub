"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  ChevronDown,
  ChevronUp,
  User,
  MapPin,
  Calendar,
  CheckCircle2,
  CircleAlert,
  Sparkles,
  Flower2,
  Droplets,
  Home,
  Footprints,
  Tag,
  Loader2,
} from "lucide-react";
import type { CrmBookingGroup } from "@/lib/bookings/crm-booking-groups";
import type { BookingActionFn, WorkspaceBookingRow } from "./booking-workspace-types";
import {
  firstBookingRelation,
  getBookingDurationMinutes,
  readBookingPrice,
} from "@/lib/bookings/booking-display";
import { isHomeServiceBooking } from "@/lib/bookings/bookings-workspace-filters";
import {
  isBookingLineClosed,
  isBookingLineCompleted,
} from "@/lib/bookings/operational-booking-eligibility";
import { getBookingPaymentDisplayState } from "@/lib/bookings/crm-booking-groups";
import { formatTime12h } from "@/lib/utils/time-format";
import { PaymentActionMenu } from "@/components/features/dashboard/payment-action-menu";
import {
  crmStartServiceAction,
  crmCompleteServiceAction,
} from "@/app/(dashboard)/crm/bookings/actions";
import { emitWorkspaceEntityDelta } from "@/lib/workspace/entity-delta-bus";
import { HorizontalBookingQuickEdit } from "./horizontal-booking-quick-edit";
import { BookingSessionWorkspace } from "./booking-session-workspace";
import { AnimatedSessionTimer } from "./animated-session-timer";

type HorizontalBookingRowProps = {
  group: CrmBookingGroup;
  isExpanded: boolean;
  isSelected?: boolean;
  onSelect?: () => void;
  onToggleExpand: () => void;
  onBookingsChanged?: () => void;
  paymentAction?: BookingActionFn;
  onOpenFallbackReschedule?: (booking: WorkspaceBookingRow) => void;
  onOpenDetails?: (booking: WorkspaceBookingRow) => void;
};

function getServiceIcon(name: string) {
  const lower = name.toLowerCase();
  if (lower.includes("facial") || lower.includes("skin") || lower.includes("aroma")) {
    return <Droplets className="size-4 text-emerald-600" />;
  }
  if (lower.includes("detox") || lower.includes("package") || lower.includes("divine")) {
    return <Sparkles className="size-4 text-emerald-600" />;
  }
  return <Flower2 className="size-4 text-emerald-600" />;
}

export function HorizontalBookingRow({
  group,
  isExpanded,
  isSelected = false,
  onSelect,
  onToggleExpand,
  onBookingsChanged,
  paymentAction,
  onOpenFallbackReschedule,
  onOpenDetails,
}: HorizontalBookingRowProps) {
  const primaryLine: WorkspaceBookingRow = group.lines[0]!;

  const [showDetails, setShowDetails] = useState(false);

  const [isActionPending, startActionTransition] = useTransition();

  // Multi-guest & line-aware lifecycle resolution:
  // Find the active actionable unfinished line:
  // 1. In-service line
  // 2. Checked-in / waiting line
  // 3. Upcoming non-completed line
  // 4. Fallback to primaryLine
  const activeUnfinishedLine =
    group.lines.find(
      (line) =>
        !isBookingLineCompleted(line) &&
        !isBookingLineClosed(line) &&
        (line.status === "in_progress" ||
          line.booking_progress_status === "session_started" ||
          line.booking_progress_status === "in_service" ||
          Boolean(line.session_started_at))
    ) ??
    group.lines.find(
      (line) =>
        !isBookingLineCompleted(line) &&
        !isBookingLineClosed(line) &&
        (line.booking_progress_status === "checked_in" ||
          line.booking_progress_status === "arrived" ||
          Boolean(line.checked_in_at) ||
          Boolean(line.arrived_at))
    ) ??
    group.lines.find((line) => !isBookingLineCompleted(line) && !isBookingLineClosed(line)) ??
    primaryLine;

  const targetLine = activeUnfinishedLine;
  const isHomeService = isHomeServiceBooking(targetLine);
  const isDifferentTarget = targetLine.id !== primaryLine.id;

  const targetCustomer = firstBookingRelation(targetLine.customers);
  const targetAttendee = firstBookingRelation(targetLine.booking_attendees);
  const targetService = firstBookingRelation(targetLine.services);
  const staff = firstBookingRelation(targetLine.staff);
  const resource = firstBookingRelation(targetLine.branch_resources);
  const customer = targetCustomer;
  const service = targetService;

  const targetIndex = group.lines.findIndex((l) => l.id === targetLine.id);
  const targetGuestName =
    targetAttendee?.display_name?.trim() ||
    targetCustomer?.full_name?.trim() ||
    (targetIndex === 0
      ? (group.organizerName ?? "Organizer")
      : targetIndex > 0
        ? `Guest ${targetIndex + 1}`
        : "Guest");
  const recipientMatchesCustomer =
    !targetAttendee?.display_name?.trim() ||
    targetAttendee.display_name.trim().toLocaleLowerCase() ===
      targetCustomer?.full_name?.trim().toLocaleLowerCase();

  const targetServiceName = targetService?.name?.trim() || "Standard Service";
  const recipientInitials = targetGuestName
    .trim()
    .split(/\s+/)
    .map((part) => part[0])
    .filter(Boolean);
  const avatarLabel =
    `${recipientInitials[0] ?? "C"}${recipientInitials.length > 1 ? recipientInitials.at(-1) : ""}`.toUpperCase();

  const activeLines = group.lines.filter((line) => !isBookingLineClosed(line));

  const isCancelled =
    group.lines.length > 0 &&
    group.lines.every(
      (line) => line.status === "cancelled" || line.booking_progress_status === "cancelled"
    );

  const isNoShow =
    !isCancelled &&
    group.lines.length > 0 &&
    group.lines.every(
      (line) => line.status === "no_show" || line.booking_progress_status === "no_show"
    );

  const isExpired =
    !isCancelled &&
    !isNoShow &&
    group.lines.length > 0 &&
    group.lines.every((line) => line.status === "expired");

  const isClosed = isCancelled || isNoShow || isExpired;

  const allActiveCompleted = activeLines.length > 0 && activeLines.every(isBookingLineCompleted);

  const isCompleted = !isClosed && allActiveCompleted;

  const isInService =
    !isClosed &&
    !isCompleted &&
    activeLines.some(
      (line) =>
        !isBookingLineCompleted(line) &&
        (line.status === "in_progress" ||
          line.booking_progress_status === "session_started" ||
          line.booking_progress_status === "in_service" ||
          (Boolean(line.session_started_at) && !line.session_completed_at))
    );

  const isCheckedIn =
    !isClosed &&
    !isCompleted &&
    !isInService &&
    activeLines.some(
      (line) =>
        !isBookingLineCompleted(line) &&
        (line.booking_progress_status === "checked_in" ||
          line.booking_progress_status === "arrived" ||
          Boolean(line.checked_in_at) ||
          Boolean(line.arrived_at))
    );

  // Calculate duration
  const totalDurationMinutes = getBookingDurationMinutes(targetLine);

  // Payment display resolution:
  // Use authoritative settlement verification and separate unverified states into Payment Review
  const paymentState = getBookingPaymentDisplayState(group.payment, primaryLine);
  const isPaid = paymentState.isPaid;
  const isPartial = paymentState.isPartial;
  const isPaymentReview = paymentState.isPaymentReview;
  const isPaymentDue = isCompleted && !isPaid && !isPaymentReview;

  // Time substatus label and color
  let timeSubstatusLabel = "Upcoming";
  let timeSubstatusDotColor = "bg-slate-400";
  let timeSubstatusTextColor = "text-slate-600";

  if (isCancelled) {
    timeSubstatusLabel = "Cancelled";
    timeSubstatusDotColor = "bg-rose-500";
    timeSubstatusTextColor = "text-rose-600";
  } else if (isNoShow) {
    timeSubstatusLabel = "No-Show";
    timeSubstatusDotColor = "bg-stone-500";
    timeSubstatusTextColor = "text-stone-600";
  } else if (isExpired) {
    timeSubstatusLabel = "Expired";
    timeSubstatusDotColor = "bg-stone-400";
    timeSubstatusTextColor = "text-stone-500";
  } else if (isPaymentDue) {
    timeSubstatusLabel = "Payment Due";
    timeSubstatusDotColor = "bg-amber-500";
    timeSubstatusTextColor = "text-amber-700";
  } else if (isCompleted && isPaymentReview) {
    timeSubstatusLabel = "Payment Review";
    timeSubstatusDotColor = "bg-purple-500";
    timeSubstatusTextColor = "text-purple-700";
  } else if (isCompleted) {
    timeSubstatusLabel = "Completed";
    timeSubstatusDotColor = "bg-slate-300";
    timeSubstatusTextColor = "text-slate-500";
  } else if (isInService) {
    timeSubstatusLabel = "In service";
    timeSubstatusDotColor = "bg-emerald-500";
    timeSubstatusTextColor = "text-emerald-700";
  } else if (isCheckedIn) {
    timeSubstatusLabel = "Waiting";
    timeSubstatusDotColor = "bg-amber-500";
    timeSubstatusTextColor = "text-amber-700";
  }

  // Type badge resolution
  let typeLabel = "Appointment";
  let typeBadgeClass = "bg-stone-50 text-stone-700 border-stone-200";
  let TypeIcon = Calendar;

  if (isHomeService) {
    typeLabel = "Home Service";
    typeBadgeClass = "bg-purple-50 text-purple-700 border-purple-200";
    TypeIcon = Home;
  } else if (targetLine.type === "walkin" || targetLine.type === "walk_in") {
    typeLabel = "Walk-in";
    typeBadgeClass = "bg-amber-50/80 text-amber-800 border-amber-200/80";
    TypeIcon = Footprints;
  } else if (targetLine.metadata?.membership || targetLine.type === "membership") {
    typeLabel = "Membership";
    typeBadgeClass = "bg-teal-50 text-teal-800 border-teal-200";
    TypeIcon = Tag;
  }

  // Status pill resolution
  let statusPillLabel = "Upcoming";
  let statusPillClass = "bg-slate-100 text-slate-700 border-slate-200";

  if (isCancelled) {
    statusPillLabel = "Cancelled";
    statusPillClass = "bg-rose-50 text-rose-600 border-rose-200";
  } else if (isNoShow) {
    statusPillLabel = "No-Show";
    statusPillClass = "bg-stone-100 text-stone-600 border-stone-200";
  } else if (isExpired) {
    statusPillLabel = "Expired";
    statusPillClass = "bg-stone-100 text-stone-500 border-stone-200";
  } else if (isCompleted) {
    statusPillLabel = "Completed";
    statusPillClass = "bg-slate-100 text-slate-500 border-slate-200";
  } else if (isInService) {
    statusPillLabel = "In Service";
    statusPillClass = "bg-[#e6f4ee] text-[#006044] border-[#a7d7c5]";
  } else if (isCheckedIn) {
    statusPillLabel = "Checked In";
    statusPillClass = "bg-sky-50 text-sky-700 border-sky-200";
  }

  // Action button resolution
  let actionButtonLabel = "Start Service";
  if (isCancelled) {
    actionButtonLabel = "Cancelled";
  } else if (isNoShow) {
    actionButtonLabel = "No-Show";
  } else if (isExpired) {
    actionButtonLabel = "Expired";
  } else if (isCompleted) {
    actionButtonLabel = "Completed";
  } else if (isInService) {
    actionButtonLabel = "Complete Service";
  } else if (isCheckedIn) {
    actionButtonLabel = "Start Service";
  }

  function handleActionClick() {
    if (isCompleted || isClosed) return;

    startActionTransition(async () => {
      try {
        if (isInService) {
          const res = await crmCompleteServiceAction({ bookingId: targetLine.id });
          if (res.success) {
            if (res.turnoverSyncStatus === "failed" || res.turnoverWarning) {
              toast.warning(
                res.turnoverWarning ??
                  `Completed service for ${targetGuestName}, but room turnover task sync failed. Please alert utility staff.`
              );
            } else {
              toast.success("Service completed", {
                description: `Completed service for ${targetGuestName}.`,
              });
            }
            if (targetLine.branch_id) {
              emitWorkspaceEntityDelta({
                kind: "booking.status_patched",
                branchId: targetLine.branch_id,
                timestamp: Date.now(),
                booking: {
                  id: targetLine.id,
                  branchId: targetLine.branch_id,
                  status: "completed",
                  bookingProgressStatus: "completed",
                  ...(res.completedAt ? { sessionCompletedAt: res.completedAt } : {}),
                },
              });
            } else {
              onBookingsChanged?.();
            }
          } else {
            toast.error("Could not complete service", { description: res.error });
          }
        } else {
          // If not checked in, we start service (which also checks in if required)
          const res = await crmStartServiceAction({ bookingId: targetLine.id });
          if (res.success) {
            toast.success("Service started", {
              description: `Service session started for ${targetGuestName}.`,
            });
            if (targetLine.branch_id) {
              emitWorkspaceEntityDelta({
                kind: "booking.status_patched",
                branchId: targetLine.branch_id,
                timestamp: Date.now(),
                booking: {
                  id: targetLine.id,
                  branchId: targetLine.branch_id,
                  status: "in_progress",
                  bookingProgressStatus: "session_started",
                  ...(res.startedAt ? { sessionStartedAt: res.startedAt } : {}),
                  ...(res.dueAt ? { sessionDueAt: res.dueAt } : {}),
                },
              });
            } else {
              onBookingsChanged?.();
            }
          } else {
            toast.error("Could not start service", { description: res.error });
          }
        }
      } catch (err) {
        console.error("Action error", err);
        toast.error("Operation failed. Please try again.");
      }
    });
  }

  return (
    <div
      className={`rounded-xl border bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04)] transition-all ${
        isExpanded
          ? "border-[#a7d7c5] ring-1 ring-[#a7d7c5]/50 shadow-md mb-3"
          : "border-neutral-200/80 hover:border-neutral-300 hover:shadow-sm mb-2"
      }`}
    >
      {/* Row Header Content */}
      <div
        role="row"
        aria-selected={isSelected}
        onClick={onSelect}
        className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5"
      >
        {/* 1. Time */}
        <div className="w-[90px] shrink-0">
          <div className="text-sm font-bold text-neutral-900 tracking-tight">
            {formatTime12h(targetLine.start_time)}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5">
            <span className={`size-2 shrink-0 rounded-full ${timeSubstatusDotColor}`} />
            <span className={`text-xs font-medium ${timeSubstatusTextColor}`}>
              {timeSubstatusLabel}
            </span>
          </div>
        </div>

        {/* 2. Customer */}
        <div className="flex min-w-[180px] flex-[1.3] items-center gap-2.5">
          <span
            aria-hidden="true"
            className="grid size-10 shrink-0 place-items-center rounded-full bg-emerald-100 text-sm font-bold text-emerald-900"
          >
            {avatarLabel}
          </span>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-neutral-900">
              {customer?.id && recipientMatchesCustomer ? (
                <Link
                  href={`/crm/${customer.id}`}
                  onClick={(e) => e.stopPropagation()}
                  className="hover:text-[#006044] hover:underline"
                >
                  {targetGuestName}
                </Link>
              ) : (
                targetGuestName
              )}
              {group.lines.length > 1 ? (
                <span className="ml-1 text-xs font-normal text-neutral-500">
                  (+{group.lines.length - 1} service lines)
                </span>
              ) : null}
              {isDifferentTarget && !isCompleted && !isClosed ? (
                <div
                  data-testid="customer-action-target"
                  className="mt-0.5 truncate text-[11px] font-medium text-emerald-700"
                >
                  Next action: {targetGuestName} ({targetServiceName})
                </div>
              ) : null}
            </div>
            <div className="mt-0.5 text-xs text-neutral-500">
              {recipientMatchesCustomer
                ? customer?.phone || "No phone on file"
                : "Guest contact not on file"}
            </div>
            {group.orderNumber ? <div className="text-[11px] text-neutral-500">Booking {group.orderNumber}</div> : null}
          </div>
        </div>

        {/* 3. Service */}
        <div className="flex min-w-[140px] flex-[1.2] items-center gap-2.5">
          <div className="grid size-8 shrink-0 place-items-center rounded-full bg-[#e6f4ee]">
            {getServiceIcon(service?.name ?? "")}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-neutral-900">
              {service?.name ?? "Standard Service"}
            </div>
            <div className="mt-0.5 truncate text-xs text-neutral-500">
              {group.lines.length > 1
                ? `${group.lines.length} services booked`
                : `${totalDurationMinutes} min`}
            </div>
          </div>
        </div>

        {/* 5. Therapist */}
        <div className="flex min-w-[90px] max-w-[140px] shrink-0 items-center gap-1.5 text-xs text-neutral-800">
          <User className="size-3.5 text-neutral-400" />
          <span className="truncate font-medium">
            {staff?.full_name || staff?.nickname || "Unassigned"}
          </span>
        </div>

        {/* 6. Room */}
        <div className="flex min-w-[90px] shrink-0 items-center gap-1.5 text-xs text-neutral-800">
          {isHomeService ? (
            <>
              <Home className="size-3.5 text-purple-500" />
              <span className="truncate font-medium text-purple-700">Home Service</span>
            </>
          ) : (
            <>
              <MapPin className="size-3.5 text-neutral-400" />
              <span className="truncate font-medium">{resource?.name || "Unassigned"}</span>
            </>
          )}
        </div>

        {/* 7. Type */}
        <div className="shrink-0">
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium ${typeBadgeClass}`}
          >
            <TypeIcon className="size-3" />
            {typeLabel}
          </span>
        </div>

        {/* 8. Status */}
        <div className="shrink-0">
          <span
            className={`inline-block rounded-full border px-2.5 py-1 text-xs font-semibold ${statusPillClass}`}
          >
            {statusPillLabel}
          </span>
        </div>

        {/* 9. Payment */}
        <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {isPaid ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-[#a7d7c5] bg-[#e6f4ee] px-2.5 py-1 text-xs font-semibold text-[#006044]">
              <CheckCircle2 className="size-3.5 text-[#006044]" />
              Paid
            </span>
          ) : isPartial ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700">
              <CircleAlert className="size-3.5 text-amber-600" />
              Partial
            </span>
          ) : isPaymentReview ? (
            <span
              data-testid="payment-review-badge"
              title="Payment evidence requires review before collecting"
              className="inline-flex items-center gap-1 rounded-full border border-purple-200 bg-purple-50 px-2.5 py-1 text-xs font-semibold text-purple-700"
            >
              <CircleAlert className="size-3.5 text-purple-600" />
              Payment Review
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-600">
              <CircleAlert className="size-3.5 text-rose-500" />
              Unpaid
            </span>
          )}
          {isSelected && paymentAction ? (
            <PaymentActionMenu
              bookingId={primaryLine.id}
              orderId={primaryLine.order_id ?? group.orderId}
              branchId={primaryLine.branch_id}
              paymentStatus={primaryLine.payment_status}
              paymentMethod={primaryLine.payment_method}
              amountPaid={primaryLine.amount_paid}
              pricePaid={readBookingPrice(primaryLine.metadata)}
              paymentAction={paymentAction}
              triggerLabel={isPaymentReview ? "Review payment" : "Payment"}
              triggerVariant="panelSecondary"
              reviewRequired={isPaymentReview}
            />
          ) : null}
        </div>

        {/* 10. Action & Chevron */}
        <div
          className="ml-auto flex shrink-0 flex-col items-end justify-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleActionClick}
              disabled={isActionPending || isCompleted || isClosed}
              aria-describedby={
                isDifferentTarget && !isCompleted && !isClosed
                  ? `action-target-${targetLine.id}`
                  : undefined
              }
              title={
                isDifferentTarget && !isCompleted && !isClosed
                  ? `Action target: ${targetGuestName} · ${targetServiceName}`
                  : undefined
              }
              className={`min-h-10 rounded-lg px-3 py-1.5 text-xs font-semibold transition active:scale-[0.98] ${
                isCompleted || isClosed
                  ? "bg-slate-100 text-slate-400 cursor-default"
                  : "bg-[#006044] text-white shadow-sm hover:bg-[#004d37] disabled:opacity-50"
              }`}
            >
              {isActionPending ? (
                <span className="flex items-center gap-1">
                  <Loader2 className="size-3.5 animate-spin" />
                  Working...
                </span>
              ) : (
                actionButtonLabel
              )}
            </button>

            <details className="relative">
              <summary className="cursor-pointer list-none rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-emerald-700">
                Manage
              </summary>
              <div className="absolute right-0 z-20 mt-1 w-44 rounded-lg border border-neutral-200 bg-white p-1 shadow-lg">
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenDetails) onOpenDetails(targetLine);
                    else {
                      setShowDetails(true);
                      if (!isExpanded) onToggleExpand();
                    }
                  }}
                  className="min-h-10 w-full rounded px-3 text-left text-sm hover:bg-neutral-50"
                >
                  Booking Details
                </button>
                {onOpenFallbackReschedule ? (
                  <button
                    type="button"
                    onClick={() => onOpenFallbackReschedule(targetLine)}
                    className="min-h-10 w-full rounded px-3 text-left text-sm hover:bg-neutral-50"
                  >
                    Reschedule
                  </button>
                ) : null}
                {isInService ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (onOpenDetails) onOpenDetails(targetLine);
                      else if (!isExpanded) onToggleExpand();
                    }}
                    className="min-h-10 w-full rounded px-3 text-left text-sm hover:bg-neutral-50"
                  >
                    Extend Session
                  </button>
                ) : null}
              </div>
            </details>
            <button
              type="button"
              onClick={onToggleExpand}
              className="grid size-10 place-items-center rounded-lg border border-neutral-200 text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-800 focus-visible:ring-2 focus-visible:ring-emerald-700"
              aria-label={isExpanded
                ? onOpenDetails ? "Collapse booking preview" : "Collapse quick edit"
                : onOpenDetails ? "Expand booking preview" : "Expand quick edit"}
              aria-expanded={isExpanded}
            >
              {isExpanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
            </button>
          </div>

          {/* Explicit Multi-Guest Action Target Indicator */}
          {isDifferentTarget && !isCompleted && !isClosed ? (
            <div
              id={`action-target-${targetLine.id}`}
              data-testid="action-target-indicator"
              className="max-w-[155px] truncate rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800 border border-emerald-200/90"
              title={`Target: ${targetGuestName} · ${targetServiceName}`}
            >
              Target: <span className="font-semibold">{targetGuestName}</span> · {targetServiceName}
            </div>
          ) : null}
        </div>
      </div>

      {isExpanded && onOpenDetails ? (
        <section
          data-testid="booking-inline-preview"
          aria-label={`Service summary for ${targetGuestName}`}
          className="grid gap-3 border-t border-neutral-200 bg-stone-50/40 px-4 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center sm:px-5"
        >
          <div className="flex items-center gap-3">
            {isInService || isCompleted ? (
              <AnimatedSessionTimer session={{ ...targetLine, durationMinutes: totalDurationMinutes }} />
            ) : (
              <span className="grid size-16 place-items-center rounded-full border-4 border-neutral-200 bg-white text-center text-[11px] font-semibold text-neutral-600">
                Not started
              </span>
            )}
            <div className="text-xs text-neutral-600">
              <p className="font-semibold text-neutral-900">{statusPillLabel}</p>
              <p>{totalDurationMinutes} min planned</p>
              {targetLine.session_due_at ? (
                <p>Due: {new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" }).format(new Date(targetLine.session_due_at))}</p>
              ) : null}
            </div>
          </div>
          <div className="min-w-0 space-y-1 text-xs text-neutral-700">
            <p><span className="font-semibold text-neutral-900">{targetGuestName}</span> · {targetServiceName}</p>
            <p>Therapist: {staff?.full_name || staff?.nickname || "Unassigned"} · Room: {isHomeService ? "Home Service" : resource?.name || "Unassigned"}</p>
            <p>Payment: {paymentState.label}</p>
          </div>
          <button
            type="button"
            onClick={() => onOpenDetails(targetLine)}
            className="min-h-9 rounded-lg border border-emerald-700 bg-white px-4 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
          >
            View Details
          </button>
        </section>
      ) : null}
      {isExpanded && !onOpenDetails ? (
        <>
          <BookingSessionWorkspace
            line={targetLine}
            recipientName={targetGuestName}
            onClose={onToggleExpand}
          />
          {group.lines.length > 1 ? (
            <div className="border-t border-neutral-200 px-4 py-3 sm:px-5">
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-neutral-500">
                Recipients and services
              </h3>
              <ul className="grid gap-2 sm:grid-cols-2">
                {group.lines.map((line, index) => {
                  const attendee = firstBookingRelation(line.booking_attendees);
                  const lineCustomer = firstBookingRelation(line.customers);
                  return (
                    <li
                      key={line.id}
                      className="rounded-lg border border-neutral-200 px-3 py-2 text-sm"
                    >
                      <strong>
                        {attendee?.display_name?.trim() ||
                          lineCustomer?.full_name?.trim() ||
                          `Guest ${index + 1}`}
                      </strong>
                      <span className="ml-2 text-neutral-600">
                        {firstBookingRelation(line.services)?.name ?? "Service"} ·{" "}
                        {getBookingDurationMinutes(line)} min
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
          <div className="border-t border-neutral-200 px-4 py-3 sm:px-5">
            <button
              type="button"
              onClick={() => setShowDetails((value) => !value)}
              aria-expanded={showDetails}
              className="inline-flex min-h-10 items-center gap-2 text-sm font-semibold text-emerald-800"
            >
              Booking Details{" "}
              {showDetails ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
            </button>
          </div>
        </>
      ) : null}
      {/* Existing quick edit retains its server validation. */}
      {isExpanded && !onOpenDetails && showDetails ? (
        <HorizontalBookingQuickEdit
          group={group}
          onCancel={onToggleExpand}
          onPartialSave={onBookingsChanged}
          onOpenFallbackReschedule={onOpenFallbackReschedule}
          onSaved={() => {
            onToggleExpand();
            onBookingsChanged?.();
          }}
        />
      ) : null}
    </div>
  );
}
