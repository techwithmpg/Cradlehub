"use client";

import { ChevronLeft, ChevronRight, MapPin } from "lucide-react";
import { cn, formatCurrency } from "@/lib/utils";
import {
  addDaysYmd,
  formatBookingClock,
  formatDistanceKm,
  formatDurationLabel,
  normalizeClockTime,
  timeToMinutes,
  type PaymentMethod,
} from "./booking-modal-types";
import type { BookingModalStateHandle } from "./use-booking-modal-state";

type BookingSummaryPanelProps = {
  state: BookingModalStateHandle;
};

const PAYMENT_METHOD_OPTIONS: Array<{ value: PaymentMethod; label: string }> = [
  { value: "", label: "Select payment method" },
  { value: "cash", label: "Cash" },
  { value: "gcash", label: "GCash" },
  { value: "maya", label: "Maya" },
  { value: "card", label: "Card" },
];

/**
 * Compact operational summary column showing live schedule window, guest breakdown, pricing, and payment intent.
 */
export function BookingSummaryPanel({ state }: BookingSummaryPanelProps) {
  const {
    mode,
    isHomeService,
    isReschedule,
    branchName,
    selectedCustomer,
    fullName,
    phone,
    notes,
    rescheduleOrderId,
    groupBooking,
    attendeeDrafts,
    services,
    quotedService,
    selectedQuotedServices,
    selectedStaff,
    selectedResource,
    selectedBed,
    effectiveProviderAvailability,
    provisionalGuestStaff,
    date,
    time,
    totalDurationMinutes,
    groupTotalPrice,
    homeServiceAddress,
    homeServiceAccessNote,
    homeServiceDistanceStatus,
    homeServiceDistanceQuote,
    homeServiceDistanceError,
    driverId,
    selectedDriverRec,
    visibleSummaryPage,
    setSummaryGuestPage,
    paymentReceived,
    setPaymentReceived,
    paymentMethod,
    setPaymentMethod,
    fieldErrors,
    setFieldErrors,
    isSaving,
  } = state;

  const modeLabel =
    mode === "home_service"
      ? "Home Service"
      : mode === "phone" || mode === "standard_future"
        ? "Phone / Future"
        : "Walk-in";

  const travelFee = isHomeService ? (homeServiceDistanceQuote?.travelFee ?? 0) : 0;
  const grandTotal = groupTotalPrice + travelFee;

  const summaryStartClock = time ? formatBookingClock(time) : "--";
  const singleEndTimeLabel = (() => {
    if (!time || totalDurationMinutes <= 0) return "--";
    const startMins = timeToMinutes(normalizeClockTime(time));
    if (startMins === null) return "--";
    const endMins = startMins + totalDurationMinutes;
    const endHours = Math.floor(endMins / 60) % 24;
    const endRem = endMins % 60;
    const dayShift = endMins >= 1440 && date ? ` (${addDaysYmd(date, 1)})` : "";
    return `${formatBookingClock(`${String(endHours).padStart(2, "0")}:${String(endRem).padStart(2, "0")}`)}${dayShift}`;
  })();

  const guestPageCount = Math.max(1, Math.ceil(attendeeDrafts.length / 2));
  const pagedGuests = attendeeDrafts.slice(visibleSummaryPage * 2, visibleSummaryPage * 2 + 2);

  return (
    <aside
      aria-label="Booking summary"
      className="flex min-w-0 flex-col gap-3 border-t border-[var(--cs-border)] bg-[var(--cs-surface-warm)]/65 p-4 lg:min-h-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--cs-border)] pb-2">
        <span className="text-xs font-bold tracking-wide text-[var(--cs-text)] uppercase">
          Summary
        </span>
        <span className="text-xs font-medium text-[var(--cs-text-muted)]">
          {modeLabel} · {branchName}
        </span>
      </div>

      <dl className="space-y-2 text-xs">
        {/* Customer */}
        <div className="flex items-start justify-between gap-3">
          <dt className="shrink-0 text-[var(--cs-text-muted)]">Customer</dt>
          <dd className="min-w-0 text-right font-medium text-[var(--cs-text)]">
            <span className="block truncate">
              {selectedCustomer?.fullName || fullName.trim() || "Not specified"}
            </span>
            {phone.trim() ? (
              <span className="block text-[11px] font-normal text-[var(--cs-text-muted)]">
                {phone.trim()}
              </span>
            ) : null}
          </dd>
        </div>

        {/* Appointment Window */}
        <div className="flex items-start justify-between gap-3">
          <dt className="shrink-0 text-[var(--cs-text-muted)]">Window</dt>
          <dd className="min-w-0 text-right font-medium text-[var(--cs-text)]">
            {date || "--"} · {summaryStartClock}
            {!groupBooking && totalDurationMinutes > 0 ? ` – ${singleEndTimeLabel}` : ""}
          </dd>
        </div>

        {/* Therapist / Provider */}
        {!groupBooking ? (
          <div className="flex items-start justify-between gap-3">
            <dt className="shrink-0 text-[var(--cs-text-muted)]">Therapist</dt>
            <dd className="min-w-0 text-right">
              <span className="block font-medium text-[var(--cs-text)]">
                {selectedStaff?.nickname ||
                  selectedStaff?.name ||
                  effectiveProviderAvailability?.nickname ||
                  effectiveProviderAvailability?.fullName ||
                  "Automatic / First available"}
              </span>
              {effectiveProviderAvailability?.overtimeMinutes &&
              effectiveProviderAvailability.overtimeMinutes > 0 ? (
                <span className="block text-[11px] font-medium text-amber-800">
                  +{effectiveProviderAvailability.overtimeMinutes}m past scheduled shift
                </span>
              ) : null}
            </dd>
          </div>
        ) : null}

        {/* Operational Block (Home Service) */}
        {isHomeService && effectiveProviderAvailability?.operationalStartTime ? (
          <div className="flex items-start justify-between gap-3">
            <dt className="shrink-0 text-[var(--cs-text-muted)]">Operational</dt>
            <dd className="min-w-0 text-right text-[var(--cs-text)]">
              <span className="font-medium">
                {formatBookingClock(effectiveProviderAvailability.operationalStartTime)} –{" "}
                {formatBookingClock(effectiveProviderAvailability.operationalEndTime)}
              </span>
              {(effectiveProviderAvailability.operationalOvertimeMinutes ?? 0) > 0 ? (
                <span className="block text-[11px] text-amber-800">
                  +{effectiveProviderAvailability.operationalOvertimeMinutes ?? 0}m operational overtime
                </span>
              ) : null}
            </dd>
          </div>
        ) : null}

        {/* Room or Home Service Destination */}
        {!isHomeService ? (
          <div className="flex items-start justify-between gap-3">
            <dt className="shrink-0 text-[var(--cs-text-muted)]">Room</dt>
            <dd className="min-w-0 text-right font-medium text-[var(--cs-text)]">
              {groupBooking
                ? "Assigned automatically on Save"
                : selectedResource
                  ? selectedBed
                    ? `${selectedResource.name} · Bed ${selectedBed.bedNumber}`
                    : selectedResource.name
                  : "First available room"}
            </dd>
          </div>
        ) : (
          <div className="space-y-1 rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] p-2">
            <div className="flex items-start justify-between gap-2">
              <span className="inline-flex items-center gap-1 font-medium text-[var(--cs-text)]">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-[#1F4E33]" aria-hidden="true" />
                <span>Destination</span>
              </span>
              {homeServiceDistanceStatus === "ready" && homeServiceDistanceQuote ? (
                <span className="shrink-0 font-semibold text-[#1F4E33]">
                  {formatDistanceKm(homeServiceDistanceQuote.distanceKm)}
                </span>
              ) : homeServiceDistanceStatus === "loading" ? (
                <span className="text-[11px] text-[var(--cs-text-muted)]">Calculating…</span>
              ) : null}
            </div>
            <p className="text-[11px] leading-snug text-[var(--cs-text-muted)]">
              {homeServiceAddress.trim() || "No address selected yet"}
            </p>
            {homeServiceAccessNote.trim() ? (
              <p className="text-[11px] text-[var(--cs-text-muted)]">
                Access: {homeServiceAccessNote.trim()}
              </p>
            ) : null}
            {homeServiceDistanceError ? (
              <p className="text-[11px] font-medium text-red-700">{homeServiceDistanceError}</p>
            ) : null}
            {driverId || selectedDriverRec ? (
              <p className="text-[11px] font-medium text-[var(--cs-text)]">
                Driver: {selectedDriverRec?.displayName || "Assigned"}
              </p>
            ) : (
              <p className="text-[11px] text-[var(--cs-text-muted)]">Driver: Assign later</p>
            )}
          </div>
        )}

        {rescheduleOrderId ? (
          <div className="flex items-start justify-between gap-3">
            <dt className="shrink-0 text-[var(--cs-text-muted)]">Original order</dt>
            <dd className="min-w-0 truncate font-mono text-[11px] text-[var(--cs-text)]">
              {rescheduleOrderId}
            </dd>
          </div>
        ) : null}

        {notes.trim() ? (
          <div className="flex items-start justify-between gap-3">
            <dt className="shrink-0 text-[var(--cs-text-muted)]">Notes</dt>
            <dd className="min-w-0 text-right text-[11px] text-[var(--cs-text-muted)]">
              {notes.trim()}
            </dd>
          </div>
        ) : null}
      </dl>

      {/* Services / Guests Line Items */}
      <div className="border-t border-[var(--cs-border)] pt-2.5">
        {!groupBooking ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-semibold tracking-wide text-[var(--cs-text-muted)] uppercase">
              <span>Services</span>
              <span>{formatDurationLabel(totalDurationMinutes)}</span>
            </div>
            {selectedQuotedServices.length === 0 ? (
              <p className="text-xs text-[var(--cs-text-muted)]">No service selected yet.</p>
            ) : (
              <ul className="space-y-1">
                {selectedQuotedServices.map((service) => (
                  <li
                    key={service.id}
                    className="flex items-baseline justify-between gap-2 text-xs"
                  >
                    <span className="min-w-0 truncate text-[var(--cs-text)]">
                      {service.name}{" "}
                      <span className="text-[11px] text-[var(--cs-text-muted)]">
                        ({formatDurationLabel(service.durationMinutes)})
                      </span>
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums text-[var(--cs-text)]">
                      {formatCurrency(service.price)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold tracking-wide text-[var(--cs-text-muted)] uppercase">
                Guests {visibleSummaryPage * 2 + 1}–
                {Math.min(attendeeDrafts.length, visibleSummaryPage * 2 + pagedGuests.length)} of{" "}
                {attendeeDrafts.length}
              </span>
              {guestPageCount > 1 ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Previous summary guests"
                    disabled={visibleSummaryPage === 0}
                    onClick={() => setSummaryGuestPage(Math.max(0, visibleSummaryPage - 1))}
                    className="grid h-6 w-6 place-items-center rounded border border-[var(--cs-border)] bg-[var(--cs-surface)] text-[var(--cs-text)] disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Next summary guests"
                    disabled={visibleSummaryPage >= guestPageCount - 1}
                    onClick={() =>
                      setSummaryGuestPage(Math.min(guestPageCount - 1, visibleSummaryPage + 1))
                    }
                    className="grid h-6 w-6 place-items-center rounded border border-[var(--cs-border)] bg-[var(--cs-surface)] text-[var(--cs-text)] disabled:opacity-40"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : null}
            </div>

            <div className="space-y-1.5">
              {pagedGuests.map((guest, pageIdx) => {
                const overallIdx = visibleSummaryPage * 2 + pageIdx;
                const guestServices = guest.serviceIds
                  .map((id) => services.find((svc) => svc.id === id))
                  .filter((svc): svc is NonNullable<typeof svc> => Boolean(svc))
                  .map((svc) => quotedService(guest.id, svc));
                const guestTotal = guestServices.reduce((sum, svc) => sum + svc.price, 0);
                const guestStaff = provisionalGuestStaff.get(guest.id);
                const isAlreadyBooked = state.confirmedAttendeeIds.includes(guest.id);
                const isSelectedForConfirmation = state.confirmationGuests.some(
                  (selected) => selected.id === guest.id
                );
                return (
                  <div
                    key={guest.id}
                    className={cn(
                      "rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2.5 py-1.5 text-xs",
                      isAlreadyBooked && "opacity-70"
                    )}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-semibold text-[var(--cs-text)]">
                        {overallIdx + 1}. {guest.name?.trim() || `Guest ${overallIdx + 1}`}
                        {isAlreadyBooked
                          ? " · Booked"
                          : !isSelectedForConfirmation
                            ? " · Pending"
                            : ""}
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums text-[var(--cs-text)]">
                        {formatCurrency(guestTotal)}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-[var(--cs-text-muted)]">
                      {guestServices.length > 0
                        ? guestServices.map((s) => `${s.name} (${formatDurationLabel(s.durationMinutes)})`).join(", ")
                        : "No services selected"}
                    </p>
                    <p className="text-[11px] text-[var(--cs-text-muted)]">
                      Therapist:{" "}
                      {guestStaff?.nickname || guestStaff?.fullName || "Assigned automatically"}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Pricing & Payment */}
      <div className="space-y-2 border-t border-[var(--cs-border)] pt-2.5">
        {isHomeService && homeServiceDistanceQuote ? (
          <div className="flex items-center justify-between text-xs text-[var(--cs-text-muted)]">
            <span>Transportation fee</span>
            <span className="font-medium tabular-nums text-[var(--cs-text)]">
              {formatCurrency(travelFee)}
            </span>
          </div>
        ) : null}

        <div className="flex items-baseline justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-[var(--cs-text)]">Total amount</p>
            <p className="text-[11px] text-[var(--cs-text-muted)]">
              {groupBooking &&
              (state.confirmedAttendeeIds.length > 0 ||
                state.confirmationGuests.length !== attendeeDrafts.length)
                ? `Selected ${state.confirmationGuests.length} guest(s) · Provisional until Save`
                : "Provisional until Save"}
            </p>
          </div>
          <p className="text-base font-bold tabular-nums text-[#1F4E33]">
            {formatCurrency(grandTotal)}
          </p>
        </div>

        <div className="rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] p-2.5 text-xs">
          {isReschedule ? (
            <div className="flex items-center justify-between">
              <span className="font-medium text-[var(--cs-text)]">Payment</span>
              <span className="text-[11px] font-medium text-[var(--cs-text-muted)]">
                Preserved from original order
              </span>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-2 font-medium text-[var(--cs-text)]">
                  <input
                    type="checkbox"
                    checked={paymentReceived}
                    disabled={isSaving}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setPaymentReceived(checked);
                      if (!checked) {
                        setPaymentMethod("");
                        setFieldErrors((current) => ({ ...current, paymentMethod: undefined }));
                      }
                    }}
                    className="h-4 w-4 rounded border-[var(--cs-border)] text-[#1F4E33] focus:ring-[#1F4E33]"
                  />
                  <span>Full advance payment received</span>
                </label>
                <span className="text-[11px] font-medium text-[var(--cs-text-muted)]">
                  {paymentReceived ? "Payment to record" : "Unpaid"}
                </span>
              </div>

              {paymentReceived ? (
                <div>
                  <select
                    aria-label="Payment method"
                    value={paymentMethod}
                    disabled={isSaving}
                    onChange={(event) => {
                      setPaymentMethod(event.target.value as PaymentMethod);
                      setFieldErrors((current) => ({ ...current, paymentMethod: undefined }));
                    }}
                    className={cn(
                      "h-8 w-full rounded-lg border bg-[var(--cs-surface)] px-2.5 text-xs text-[var(--cs-text)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25",
                      fieldErrors.paymentMethod ? "border-red-400" : "border-[var(--cs-border)]"
                    )}
                  >
                    {PAYMENT_METHOD_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {fieldErrors.paymentMethod ? (
                    <p className="mt-1 text-[11px] font-medium text-red-700">
                      {fieldErrors.paymentMethod}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
