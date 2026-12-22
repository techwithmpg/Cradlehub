"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { toast } from "sonner";
import { firstBookingRelation, readBookingPrice } from "@/lib/bookings/booking-display";
import { resolveBookingPartyIdentity } from "@/lib/bookings/booking-party-identity";
import { getBookingPaymentDisplayState, groupCrmBookings, type CrmBookingGroup } from "@/lib/bookings/crm-booking-groups";
import { bookingGuestCount } from "@/lib/bookings/bookings-presentation";
import { resolveBookingLifecycleState } from "@/lib/bookings/operational-booking-eligibility";
import { isHomeServiceBooking } from "@/lib/bookings/bookings-workspace-filters";
import { notifyBookingsChanged } from "@/lib/bookings/bookings-client-events";
import { emitWorkspaceEntityDelta } from "@/lib/workspace/entity-delta-bus";
import { formatTime12h } from "@/lib/utils/time-format";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PaymentActionMenu } from "@/components/features/dashboard/payment-action-menu";
import {
  crmCompleteServiceAction,
  crmStartServiceAction,
  recordBookingFollowupAction,
} from "@/app/(dashboard)/crm/bookings/actions";
import { readServiceStartNotArrivedAt } from "@/lib/bookings/service-start-reminders";

const CradleFlowFinancialEntry = dynamic(
  () =>
    import("@/components/features/crm/today/cradle-flow-financial-entry").then(
      (mod) => mod.CradleFlowFinancialEntry
    ),
  { ssr: false }
);
import { serviceTransitionEventId } from "@/lib/bookings/service-transition-event";
import { useAdministrativeBookingModal } from "./booking-modal/booking-modal-provider";
import type { BookingActionFn, WorkspaceBookingRow } from "./booking-workspace-types";
import { BookingSessionWorkspace } from "./booking-session-workspace";
import { HorizontalBookingQuickEdit } from "./horizontal-booking-quick-edit";

export function BookingDetailsModal({
  open, group, initialSelectedLineId, onOpenChange, onChanged, onReschedule, onAssignRoom, onRebook, paymentAction,
}: {
  open: boolean;
  group: CrmBookingGroup | null;
  initialSelectedLineId?: string;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
  onReschedule: (booking: WorkspaceBookingRow) => void;
  onArrive: (booking: WorkspaceBookingRow) => void;
  onAssignRoom?: (booking: WorkspaceBookingRow) => void;
  onRebook?: (booking: WorkspaceBookingRow) => void;
  paymentAction?: BookingActionFn;
}) {
  let optionalBookingModal: ReturnType<typeof useAdministrativeBookingModal> | null = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    optionalBookingModal = useAdministrativeBookingModal();
  } catch {
    optionalBookingModal = null;
  }
  const [resetKey, setResetKey] = useState(0);
  const [editResetKey, setEditResetKey] = useState(0);
  const [selectedLineId, setSelectedLineId] = useState<string | null>(initialSelectedLineId ?? null);
  const [actionBusy, setActionBusy] = useState(false);
  const [orderPaymentOpen, setOrderPaymentOpen] = useState(false);
  const line = group?.lines.find((item) => item.id === selectedLineId) ?? group?.lines[0];
  const attendee = line ? firstBookingRelation(line.booking_attendees) : null;
  const customer = line ? firstBookingRelation(line.customers) : null;
  const service = line ? firstBookingRelation(line.services) : null;
  const staff = line ? firstBookingRelation(line.staff) : null;
  const room = line ? firstBookingRelation(line.branch_resources) : null;
  const recipient = attendee?.display_name?.trim() || customer?.full_name?.trim() || "Customer";
  const partyIdentity = resolveBookingPartyIdentity({
    bookedBy: customer?.full_name,
    serviceRecipient: recipient,
  });
  const payment = group && line ? getBookingPaymentDisplayState(group.payment, line) : null;
  const isGroup = Boolean(group && bookingGuestCount(group) > 1);
  const editGroup = line ? groupCrmBookings([line])[0] : null;
  const progress = line ? resolveBookingLifecycleState(line) : null;
  const notArrivedMarkedAt = line ? readServiceStartNotArrivedAt(line.metadata) : null;
  const customerProfileId = customer?.id && (!attendee?.customer_id || attendee.customer_id === customer.id)
    ? customer.id : null;

  async function runNotArrivedAction() {
    if (!line || actionBusy || (progress !== "upcoming" && progress !== "checked_in") || isHomeServiceBooking(line)) return;
    setActionBusy(true);
    try {
      const result = await recordBookingFollowupAction({
        bookingId: line.id,
        result: "not_arrived",
      });
      if (result.success) {
        const markedAt = new Date().toISOString();
        toast.success("Marked as Not Arrived", {
          description: `${recipient} — Resume from Service Actions when the client arrives.`,
        });
        if (line.branch_id) {
          emitWorkspaceEntityDelta({
            kind: "booking.status_patched",
            branchId: line.branch_id,
            timestamp: Date.now(),
            booking: {
              id: line.id,
              branchId: line.branch_id,
              bookingProgressStatus: "not_started",
              checkedInAt: null,
              notArrivedMarkedAt: markedAt,
            },
          });
        } else {
          notifyBookingsChanged();
          onChanged?.();
        }
      } else {
        toast.error(result.error || "Could not mark client as not arrived.");
      }
    } catch {
      toast.error("Could not mark client as not arrived.");
    } finally {
      setActionBusy(false);
    }
  }

  async function runLifecycleAction() {
    if (!line || actionBusy || (progress !== "upcoming" && progress !== "checked_in" && progress !== "in_service")) return;
    setActionBusy(true);
    try {
      const result = progress === "in_service"
        ? await crmCompleteServiceAction({ bookingId: line.id })
        : await crmStartServiceAction({ bookingId: line.id });
      if (result.success) {
        const transition = progress === "in_service" ? "completed" : "started";
        const timestamp = transition === "completed" ? result.completedAt : result.startedAt;
        if (
          transition === "completed" &&
          (result.turnoverSyncStatus === "failed" || result.turnoverWarning)
        ) {
          toast.warning(
            result.turnoverWarning ??
              "Service completed, but room turnover task sync failed. Please alert utility staff."
          );
        } else if (!(transition === "completed" ? result.alreadyCompleted : result.alreadyStarted)) {
          toast.success(transition === "completed" ? "Service Completed" : "Service Started", {
            ...(timestamp ? { id: serviceTransitionEventId(transition, line.id, timestamp) } : {}),
            description: `Service session ${progress === "in_service" ? "completed" : "started"} for ${recipient}.`,
          });
        }
        if (line.branch_id) {
          emitWorkspaceEntityDelta({
            kind: "booking.status_patched",
            branchId: line.branch_id,
            timestamp: Date.now(),
            booking:
              transition === "completed"
                ? {
                    id: line.id,
                    branchId: line.branch_id,
                    status: "completed",
                    bookingProgressStatus: "completed",
                    ...(result.completedAt ? { sessionCompletedAt: result.completedAt } : {}),
                  }
                : {
                    id: line.id,
                    branchId: line.branch_id,
                    status: "in_progress",
                    bookingProgressStatus: "session_started",
                    ...(result.startedAt ? { sessionStartedAt: result.startedAt } : {}),
                    ...(result.dueAt ? { sessionDueAt: result.dueAt } : {}),
                  },
          });
        } else {
          onChanged?.();
        }
      } else {
        toast.error(result.error || "Service could not be updated.");
      }
    } catch {
      toast.error("Service could not be updated.");
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && actionBusy) return;
          onOpenChange(nextOpen);
        }}
      >
      <DialogContent
        data-testid="booking-details-modal"
        className="flex max-h-[92dvh] w-[min(96vw,1100px)] max-w-none flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[1100px]"
      >
        <DialogHeader className="shrink-0 border-b border-[var(--cs-border-soft)] bg-white px-5 py-4 pr-14">
          <DialogTitle className="text-lg font-bold text-neutral-950">{isGroup ? "Group Booking Details" : "Booking Details"}</DialogTitle>
          <DialogDescription className="text-xs">
            {group?.orderNumber ? `Order ${group.orderNumber} · ` : ""}
            {isGroup ? `${bookingGuestCount(group!)} guests · ${group!.lines.length} sessions` : "Review this service and manage validated booking changes."}
          </DialogDescription>
        </DialogHeader>
        {line && group ? (
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            {isGroup ? <section aria-label="Parent booking order" className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-neutral-200 bg-amber-50/60 px-5 py-3 text-sm">
              <div><span className="block text-xs text-neutral-600">Booked by (main contact)</span><strong>{group.organizerName}</strong></div>
              <div><span className="block text-xs text-neutral-600">Booking reference</span><strong>{group.orderNumber || group.orderId || "Unavailable"}</strong></div>
              <div><span className="block text-xs text-neutral-600">Guests / sessions</span><strong>{bookingGuestCount(group)} / {group.lines.length}</strong></div>
              <div><span className="block text-xs text-neutral-600">Parent payment</span><strong>{payment?.label || "Payment Review"}</strong></div>
              {group.orderId ?? line.order_id ? (
                !payment?.isPaid ? (
                  <div className="ml-auto">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => setOrderPaymentOpen(true)}
                      className="min-h-9 rounded-lg border border-emerald-800 bg-white px-3 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-50"
                    >
                      {payment?.isPaymentReview ? "Open Cash Flow / Settlement" : "Collect Order Payment"}
                    </button>
                  </div>
                ) : null
              ) : paymentAction ? <div className="ml-auto"><PaymentActionMenu
                bookingId={group.lines[0]!.id}
                orderId={group.orderId ?? group.lines[0]?.order_id}
                branchId={group.lines[0]?.branch_id}
                paymentStatus={group.lines[0]!.payment_status}
                paymentMethod={group.lines[0]!.payment_method}
                amountPaid={group.lines[0]!.amount_paid}
                pricePaid={readBookingPrice(group.lines[0]!.metadata)}
                paymentAction={paymentAction}
                triggerLabel={payment?.isPaymentReview ? "Review payment" : "Payment"}
                triggerVariant="panelSecondary"
                reviewRequired={payment?.isPaymentReview}
              /></div> : null}
            </section> : null}
            {group.lines.length > 1 ? <section aria-label="Booking sessions" className="border-b border-[var(--cs-border-soft)] px-5 py-4">
              <h3 className="mb-2 text-sm font-bold">{isGroup ? "Guest sessions" : "Service sessions"}</h3>
              <div className="overflow-x-auto rounded-lg border border-[var(--cs-border-soft)]">
                <table className="w-full min-w-[680px] text-left text-xs">
                  <thead className="bg-neutral-100"><tr><th scope="col" className="px-3 py-2">Guest</th><th scope="col" className="px-3 py-2">Scheduled time</th><th scope="col" className="px-3 py-2">Service</th><th scope="col" className="px-3 py-2">Therapist</th><th scope="col" className="px-3 py-2">Room</th><th scope="col" className="px-3 py-2">Status</th></tr></thead>
                  <tbody>{group.lines.map((item) => {
                    const guest = firstBookingRelation(item.booking_attendees)?.display_name?.trim() || firstBookingRelation(item.customers)?.full_name?.trim() || "Guest";
                    const selected = item.id === line.id;
                    return <tr key={item.id} className={`border-t border-neutral-100 ${selected ? "bg-emerald-50" : "hover:bg-neutral-50"}`}>
                      <td className="p-0"><button type="button" aria-pressed={selected} onClick={() => setSelectedLineId(item.id)} className="min-h-10 w-full px-3 text-left font-semibold text-neutral-950 focus-visible:outline-2 focus-visible:outline-emerald-700">{guest}</button></td>
                      <td className="px-3 py-2">{formatTime12h(item.start_time)}</td>
                      <td className="px-3 py-2">{firstBookingRelation(item.services)?.name || "Service"}</td>
                      <td className="px-3 py-2">{firstBookingRelation(item.staff)?.full_name || "Unassigned"}</td>
                      <td className="px-3 py-2">{firstBookingRelation(item.branch_resources)?.name || "Unassigned"}</td>
                      <td className="px-3 py-2">{resolveBookingLifecycleState(item).replaceAll("_", " ")}</td>
                    </tr>;
                  })}</tbody>
                </table>
              </div>
            </section> : null}
            {!isGroup && <section
              aria-label="Booking identity and status"
              className="grid gap-3 border-b border-neutral-200 bg-stone-50/70 px-5 py-4 text-sm sm:grid-cols-2 xl:grid-cols-4"
            >
              <div className="min-w-0">
                <p className="text-xs text-neutral-500">Service for · {partyIdentity.roleLabel}</p>
                <p className="truncate font-semibold text-neutral-950">{recipient}</p>
                <p className="truncate text-xs text-neutral-600" title={partyIdentity.bookedBy ?? undefined}>Booked by: {partyIdentity.bookedBy ?? "Not recorded"}</p>
              </div>
              <div className="min-w-0">
                <p className="text-xs text-neutral-500">Service / scheduled start</p>
                <p className="truncate font-semibold">{service?.name || "Service"}</p>
                <p className="text-xs text-neutral-600">{formatTime12h(line.start_time)}</p>
              </div>
              <div className="min-w-0">
                <p className="text-xs text-neutral-500">Therapist / room</p>
                <p className="truncate font-semibold">{staff?.full_name || staff?.nickname || "Unassigned"}</p>
                <p className="truncate text-xs text-neutral-600">{room?.name || "No room assigned"}</p>
              </div>
              <div className="min-w-0">
                <p className="text-xs text-neutral-500">Service / payment</p>
                <p className="font-semibold">{progress === "upcoming" || progress === "checked_in" ? (["pending", "pending_payment", "pending_crm_confirmation"].includes(line.status) ? "Awaiting Confirmation" : "Booked") : progress === "in_service" ? "In Service" : progress === "completed" ? "Completed" : line.status}</p>
                <p className="text-xs text-neutral-600">{payment?.label || "Payment unavailable"}</p>
              </div>
            </section>}
            {!isGroup && <section aria-label="Service lifecycle" className="border-b border-neutral-200 px-5 py-3">
              <h3 className="mb-2 text-sm font-bold">Service lifecycle</h3>
              <ol className="flex flex-wrap items-center gap-2 text-xs">
                {["Booked", "In Service", "Completed"].map((step, index) => {
                  const reached = index === 0 ||
                    (index === 1 && (progress === "in_service" || progress === "completed")) ||
                    (index === 2 && progress === "completed");
                  return <li key={step} className={`rounded-full px-3 py-1.5 font-semibold ${reached ? "bg-emerald-100 text-emerald-900" : "bg-neutral-100 text-neutral-500"}`}>{step}</li>;
                })}
              </ol>
            </section>}
            <section aria-label="Selected service actions" className="flex flex-wrap items-center gap-2 border-b border-[var(--cs-border-soft)] px-5 py-3">
              <strong className="mr-auto text-sm">{recipient}</strong>
              {customerProfileId && <Link href={`/crm/${customerProfileId}`} className="min-h-9 rounded-lg border border-[var(--cs-border)] bg-white px-3 py-2 text-xs font-semibold text-[var(--cs-text)] hover:bg-[#FAF8F5]">Customer Profile</Link>}
              {onAssignRoom && !isHomeServiceBooking(line) && progress !== "completed" && progress !== "cancelled" && progress !== "no_show" && (
                <button type="button" disabled={actionBusy} onClick={() => onAssignRoom(line)} className="min-h-9 rounded-lg border border-[var(--cs-border)] bg-white px-3 text-xs font-semibold text-[var(--cs-text)] hover:bg-[#FAF8F5] disabled:opacity-50">
                  {line.resource_id ? "Change Room" : "Assign Room"}
                </button>
              )}
              {!isHomeServiceBooking(line) && (progress === "upcoming" || progress === "checked_in") && (
                notArrivedMarkedAt ? (
                  <span className="inline-flex min-h-9 items-center rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-950">
                    Awaiting Client Arrival
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void runNotArrivedAction()}
                    className="min-h-9 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-semibold text-amber-950 transition hover:bg-amber-100 disabled:opacity-50"
                  >
                    {actionBusy ? "Working…" : "Client Has Not Arrived"}
                  </button>
                )
              )}
              {(progress === "upcoming" || progress === "checked_in" || progress === "in_service") &&
                <button type="button" disabled={actionBusy} onClick={() => void runLifecycleAction()}
                  className="min-h-9 rounded-lg bg-[#1F4E33] px-3 text-xs font-semibold text-white transition hover:bg-[#163B26] disabled:opacity-50">
                  {actionBusy ? "Working…" : progress === "in_service" ? "Complete Service" : "Start Service"}
                </button>}
              {line.status === "cancelled" && (line.service_id ?? firstBookingRelation(line.services)?.id) && (onRebook || optionalBookingModal?.openBookingModal) && (
                <button
                  type="button"
                  data-testid="rebook-cancelled-booking-button"
                  disabled={actionBusy}
                  onClick={() => {
                    onOpenChange(false);
                    if (onRebook) {
                      onRebook(line);
                      return;
                    }
                    const order = firstBookingRelation(line.booking_orders);
                    const organizerCustomerId =
                      order?.organizer_customer_id ??
                      attendee?.customer_id ??
                      customer?.id ??
                      undefined;
                    const organizerName =
                      (group.organizerName && group.organizerName !== "Customer"
                        ? group.organizerName
                        : null) ??
                      customer?.full_name?.trim() ??
                      "";
                    const isHS = isHomeServiceBooking(line);
                    const rawAddr = line.metadata?.home_service_address;
                    const homeAddress =
                      typeof rawAddr === "string"
                        ? rawAddr.trim()
                        : rawAddr && typeof rawAddr === "object" && !Array.isArray(rawAddr)
                          ? String(
                              (rawAddr as Record<string, unknown>).formatted_address ??
                                (rawAddr as Record<string, unknown>).full_address ??
                                ""
                            ).trim()
                          : undefined;
                    const homeAccessNote =
                      rawAddr && typeof rawAddr === "object" && !Array.isArray(rawAddr)
                        ? String((rawAddr as Record<string, unknown>).access_note ?? "").trim() || undefined
                        : undefined;
                    optionalBookingModal?.openBookingModal({
                      mode: isHS ? "home_service" : "phone",
                      rebookedFromBookingId: line.id,
                      rebookedGuestName: partyIdentity.isGuest ? recipient : undefined,
                      branchId: line.branch_id ?? undefined,
                      customerId: organizerCustomerId,
                      name: organizerName,
                      phone: customer?.phone ?? "",
                      serviceId: line.service_id ?? firstBookingRelation(line.services)?.id ?? undefined,
                      notes: typeof line.metadata?.customer_notes === "string" ? line.metadata.customer_notes : undefined,
                      homeServiceAddress: isHS ? homeAddress : undefined,
                      homeServiceAccessNote: isHS ? homeAccessNote : undefined,
                    });
                  }}
                  className="min-h-9 rounded-lg bg-[#1F4E33] px-3 text-xs font-semibold text-white transition hover:bg-[#163B26] disabled:opacity-50"
                >
                  Rebook appointment
                </button>
              )}
              {!isGroup && (group.orderId ?? line.order_id) ? (
                !payment?.isPaid ? (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setOrderPaymentOpen(true)}
                    className="min-h-9 rounded-lg border border-emerald-800 bg-white px-3 text-xs font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-50"
                  >
                    {payment?.isPaymentReview ? "Open Cash Flow / Settlement" : "Collect Order Payment"}
                  </button>
                ) : null
              ) : !isGroup && paymentAction ? <PaymentActionMenu
                bookingId={group.lines[0]!.id}
                orderId={group.orderId ?? group.lines[0]?.order_id}
                branchId={group.lines[0]?.branch_id}
                paymentStatus={group.lines[0]!.payment_status}
                paymentMethod={group.lines[0]!.payment_method}
                amountPaid={group.lines[0]!.amount_paid}
                pricePaid={readBookingPrice(group.lines[0]!.metadata)}
                paymentAction={paymentAction}
                triggerLabel={payment?.isPaymentReview ? "Review payment" : "Payment"}
                triggerVariant="panelSecondary"
                reviewRequired={payment?.isPaymentReview}
              /> : null}
            </section>
            <BookingSessionWorkspace
              key={`session:${line.id}:${resetKey}`}
              line={line}
              recipientName={recipient}
              onClose={() => setResetKey((value) => value + 1)}
            />
            {editGroup && <HorizontalBookingQuickEdit
              key={`edit:${line.id}:${editResetKey}`}
              group={editGroup}
              onCancel={() => setEditResetKey((value) => value + 1)}
              onPartialSave={onChanged}
              onOpenFallbackReschedule={onReschedule}
              onSaved={() => {
                onOpenChange(false);
                onChanged?.();
              }}
            />}
          </div>
        ) : (
          <p className="px-5 py-6 text-sm text-neutral-600">
            Booking details are unavailable. Close and refresh the booking list.
          </p>
        )}
      </DialogContent>
      </Dialog>
      {orderPaymentOpen && (group?.orderId ?? line?.order_id) ? (
        <CradleFlowFinancialEntry
          request={{
            mode: "customer_payment",
            orderId: (group?.orderId ?? line?.order_id)!,
            branchId: line?.branch_id ?? undefined,
            allowLegacyCheckout: false,
          }}
          onClose={() => setOrderPaymentOpen(false)}
          onLegacyCheckout={() => setOrderPaymentOpen(false)}
          onSuccess={() => {
            setOrderPaymentOpen(false);
            notifyBookingsChanged();
            onChanged?.();
          }}
        />
      ) : null}
    </>
  );
}
