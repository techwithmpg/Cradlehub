"use client";

import { useId } from "react";
import { AlertTriangle, Clock, Loader2, Plus, Sparkles, Trash2, Users } from "lucide-react";
import { cn, formatCurrency } from "@/lib/utils";
import {
  decodeRoomBedValue,
  encodeRoomBedValue,
  supportsPerBedSelection,
} from "@/lib/bookings/booking-room-beds";
import { todayBranchYmd } from "./booking-modal-types";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { BookingDurationPicker } from "./booking-duration-picker";
import {
  formatAttendanceTime,
  formatBookingClock,
  formatDurationLabel,
} from "./booking-modal-types";
import { BookingServicePicker } from "./booking-service-picker";
import type { BookingModalStateHandle } from "./use-booking-modal-state";

type BookingGuestWorkspaceProps = {
  state: BookingModalStateHandle;
};

/**
 * Unified guest selector, per-guest service/duration editor, shared schedule grid, therapist/room/driver pickers.
 */
export function BookingGuestWorkspace({ state }: BookingGuestWorkspaceProps) {
  const guestTherapistReadonlyId = useId();
  const {
    branchId,
    isHomeService,
    isPhoneFuture,
    isReschedule,
    isSaving,
    services,
    resources,
    staff,
    firstAttendeeId,
    activeGuestId,
    setActiveGuestId,
    attendeeDrafts,
    groupBooking,
    eligibleServices,
    selectedServiceIds,
    hasConsultationService,
    quotedService,
    durationEditorServiceByGuest,
    setDurationEditorServiceByGuest,
    serviceModeNotice,
    guestScrollRef,
    addGuest,
    removeGuest,
    returnToSingleBooking,
    copyServicesToNextGuest,
    clearBookingGuests,
    setGuestServiceIds,
    setGuestName,
    handleDurationChange,
    date,
    setDate,
    time,
    setTime,
    allowPastStartTime,
    setAllowPastStartTime,
    toggleAlreadyStartedBooking,
    retroactivePreview,
    staffId,
    setStaffId,
    setTherapistSelectionMode,
    customerRequestedTherapist,
    setCustomerRequestedTherapist,
    resourceId,
    setResourceId,
    resourceBedId,
    setResourceBedId,
    providerAvailability,
    guestProviderAvailability,
    provisionalGuestStaff,
    therapistPrerequisitesReady,
    therapistAvailabilityStatus,
    therapistAvailabilityMessage,
    availableTimeSlots,
    roomSummary,
    nextBestAlternatives,
    eligibleAttendanceHint,
    loadingNextSlot,
    chooseNextAvailable,
    applyAlternativeSuggestion,
    driverId,
    setDriverId,
    driverRecommendations,
    driverLoading,
    driverFetchError,
    selectedDriverUnavailable,
    fieldErrors,
    setFieldErrors,
  } = state;

  const activeGuestIndex = Math.max(
    0,
    attendeeDrafts.findIndex((guest) => guest.id === activeGuestId)
  );
  const activeGuest = attendeeDrafts[activeGuestIndex] ?? attendeeDrafts[0];
  if (!activeGuest) return null;
  if(state.confirmedAttendeeIds.includes(activeGuest.id)) return <section className="mt-3 rounded-lg border border-[var(--cs-border)] p-3 text-xs">
    <p className="font-semibold">{activeGuest.name} is already booked.</p>
    <p className="mt-1">This guest is retained for request history. Revise the existing booking through its normal booking controls.</p>
    <label className="mt-2 block">Arrange another guest
      <select value={activeGuest.id} onChange={(event)=>setActiveGuestId(event.target.value)} className="ml-2 rounded border p-1.5">
        {attendeeDrafts.map((guest)=><option key={guest.id} value={guest.id}>{guest.name}{state.confirmedAttendeeIds.includes(guest.id)?" · booked":" · awaiting arrangement"}</option>)}
      </select>
    </label>
  </section>;

  const isOrganizer = activeGuestIndex === 0;
  const guestLabelNum = activeGuestIndex + 1;
  const deliveryMode: "in_spa" | "home_service" = isHomeService ? "home_service" : "in_spa";

  const activeGuestQuotedServices = activeGuest.serviceIds
    .map((id) => services.find((svc) => svc.id === id))
    .filter((svc): svc is NonNullable<typeof svc> => Boolean(svc))
    .map((svc) => quotedService(activeGuest.id, svc));

  const guestDurationTotal = activeGuestQuotedServices.reduce(
    (sum, svc) => sum + svc.durationMinutes,
    0
  );
  const guestPriceTotal = activeGuestQuotedServices.reduce((sum, svc) => sum + svc.price, 0);

  const selectedEditableServiceId =
    durationEditorServiceByGuest[activeGuest.id] &&
    activeGuestQuotedServices.some((s) => s.id === durationEditorServiceByGuest[activeGuest.id])
      ? durationEditorServiceByGuest[activeGuest.id]
      : activeGuestQuotedServices[0]?.id;
  const activeDurationService = activeGuestQuotedServices.find(
    (s) => s.id === selectedEditableServiceId
  );

  const activeProviders = isOrganizer
    ? providerAvailability
    : (guestProviderAvailability[activeGuest.id] ?? []);
  const selectableProviders = activeProviders.filter((p) => p.selectable);
  const selectedProvider = activeProviders.find((p) => p.staffId === staffId) ?? null;

  const filteredRooms = resources.filter((resource) => {
    if (isHomeService) return false;
    const roomType = (resource.type ?? "").toLowerCase();
    const isCouplesRoom = roomType.includes("couple");
    if (activeGuestQuotedServices.length === 0) return true;
    const requiresSpecialized = activeGuestQuotedServices.some((svc) => {
      const n = svc.name.toLowerCase();
      return n.includes("facial") || n.includes("scrub") || n.includes("sauna");
    });
    if (requiresSpecialized) return true;
    return !isCouplesRoom || groupBooking;
  });

  const organizerTherapistLabel = hasConsultationService
    ? "Coordinating provider"
    : groupBooking && !customerRequestedTherapist && staffId
      ? "Preferred therapist (Organizer)"
      : "Therapist";

  const activeGuestServicesForPicker = eligibleServices.map((svc) =>
    activeGuest.serviceIds.includes(svc.id) ? quotedService(activeGuest.id, svc) : svc
  );

  return (
    <section aria-label="Booking details workspace" className="min-w-0 space-y-2.5 pt-2.5">
      {/* Toolbar */}
      {groupBooking ? (
        <div className="flex flex-wrap items-end gap-3 rounded-lg border border-[var(--cs-border)] p-2 text-xs">
          <label className="space-y-1">
            <span className="block">Guest {guestLabelNum} start · optional stagger</span>
            <input
              type="time"
              step={60}
              value={state.guestStartTimes[activeGuest.id] ?? ""}
              disabled={isSaving}
              aria-label={`Guest ${guestLabelNum} arranged start time`}
              onChange={(event) =>
                state.setGuestStartTimes((current) => ({
                  ...current,
                  [activeGuest.id]: event.target.value,
                }))
              }
              className="rounded border border-[var(--cs-border)] p-1.5"
            />
          </label>
          <p className="max-w-sm text-[var(--cs-text-muted)]">
            Blank uses the shared start. Services for each guest run sequentially. Every guest must
            fit before the group can be confirmed.
          </p>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-[#1F4E33]" aria-hidden="true" />
          <h3 className="text-xs font-bold tracking-wide text-[var(--cs-text)] uppercase">
            {groupBooking ? `Guests & services (${attendeeDrafts.length})` : "Guests & Services"}
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {groupBooking &&
          attendeeDrafts.length >= 2 &&
          attendeeDrafts[0]!.serviceIds.length > 0 ? (
            <button
              type="button"
              disabled={isSaving || isReschedule}
              onClick={() => copyServicesToNextGuest(firstAttendeeId)}
              className="inline-flex h-7 items-center rounded-md border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2.5 text-xs font-medium text-[var(--cs-text)] transition hover:bg-[var(--cs-surface-warm)] disabled:opacity-50"
            >
              Copy to Guest 2
            </button>
          ) : null}

          {groupBooking || selectedServiceIds.length > 0 ? (
            <button
              type="button"
              disabled={isSaving || isReschedule || state.confirmedAttendeeIds.length > 0}
              onClick={clearBookingGuests}
              className="inline-flex h-7 items-center rounded-md border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2.5 text-xs font-medium text-[var(--cs-text-muted)] transition hover:text-[var(--cs-text)] disabled:opacity-50"
            >
              Clear All
            </button>
          ) : null}

          <button
            type="button"
            disabled={isSaving || isReschedule}
            onClick={addGuest}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#1F4E33]/35 bg-[#1F4E33]/5 px-2.5 text-xs font-semibold text-[#1F4E33] transition hover:bg-[#1F4E33]/10 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add Guest</span>
          </button>
        </div>
      </div>

      {serviceModeNotice ? (
        <div
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950"
        >
          {serviceModeNotice}
        </div>
      ) : null}

      {/* Guest Tabs Strip when Group Booking */}
      {groupBooking ? (
        <div
          role="group"
          aria-label="Guest list"
          className="flex items-center gap-1.5 overflow-x-auto pb-1"
        >
          {attendeeDrafts.map((attendee, index) => {
            const active = attendee.id === activeGuest.id;
            const labelName =
              index === 0
                ? state.fullName.trim() || "Guest 1"
                : attendee.name?.trim() || `Guest ${index + 1}`;
            return (
              <button
                key={attendee.id}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveGuestId(attendee.id)}
                className={cn(
                  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium whitespace-nowrap transition-colors",
                  active
                    ? "border-[#1F4E33] bg-[#1F4E33] text-white"
                    : "border-[var(--cs-border)] bg-[var(--cs-surface)] text-[var(--cs-text)] hover:border-[#1F4E33]/40"
                )}
              >
                <span>
                  {index + 1}. {labelName} · {attendee.serviceIds.length} services
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Active Guest Editor */}
      <div
        ref={guestScrollRef}
        aria-label="Expanded guest booking cards"
        className="min-w-0 space-y-3"
      >
        <section
          aria-label={`Guest ${guestLabelNum} booking details`}
          className="space-y-2.5 rounded-xl border border-[var(--cs-border)] bg-[var(--cs-surface)] p-2.5"
        >
          {/* Guest 2+ Name Header */}
          {!isOrganizer ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--cs-border)] pb-2.5">
              <div className="min-w-0 flex-1">
                <label className="mb-1 block text-xs font-medium text-[var(--cs-text)]">
                  Guest {guestLabelNum} name
                </label>
                <input
                  type="text"
                  aria-label={`Guest ${guestLabelNum} name`}
                  disabled={isSaving || isReschedule}
                  value={activeGuest.name ?? ""}
                  onChange={(event) => {
                    setGuestName(activeGuest.id, event.target.value);
                    setFieldErrors((current) => ({ ...current, fullName: undefined }));
                  }}
                  placeholder={`Guest name (e.g. Guest ${guestLabelNum})`}
                  className="h-8 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2.5 text-sm text-[var(--cs-text)] placeholder:text-[var(--cs-text-muted)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25"
                />
              </div>

              <div className="flex items-center gap-1.5 self-end">
                {activeGuestIndex + 1 < attendeeDrafts.length &&
                activeGuest.serviceIds.length > 0 ? (
                  <button
                    type="button"
                    disabled={isSaving || isReschedule}
                    onClick={() => copyServicesToNextGuest(activeGuest.id)}
                    className="inline-flex h-8 items-center rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2.5 text-xs font-medium text-[var(--cs-text)] hover:bg-[var(--cs-surface-warm)]"
                  >
                    Copy to Guest {guestLabelNum + 1}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={isSaving || isReschedule}
                  onClick={() => removeGuest(activeGuest.id)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Remove</span>
                </button>
              </div>
            </div>
          ) : null}

          {/* Service Picker */}
          <BookingServicePicker
            services={activeGuestServicesForPicker}
            selectedServiceIds={activeGuest.serviceIds}
            onChange={(nextServiceIds) => setGuestServiceIds(activeGuest.id, nextServiceIds)}
            disabled={isSaving || isReschedule}
            error={fieldErrors.service}
            maxServices={isReschedule ? 1 : Number.POSITIVE_INFINITY}
          />

          {/* Duration Control Row (when at least 1 service selected) */}
          {activeGuestQuotedServices.length > 0 && activeDurationService ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface-warm)]/60 px-2.5 py-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--cs-text)]">
                  <Clock className="h-3.5 w-3.5 text-[#1F4E33]" aria-hidden="true" />
                  <span>Duration</span>
                </span>
                {activeGuestQuotedServices.length > 1 ? (
                  <select
                    aria-label={`Service to adjust for Guest ${guestLabelNum}`}
                    value={activeDurationService.id}
                    disabled={isSaving || isReschedule}
                    onChange={(event) =>
                      setDurationEditorServiceByGuest((current) => ({
                        ...current,
                        [activeGuest.id]: event.target.value,
                      }))
                    }
                    className="h-7 rounded-md border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2 text-xs text-[var(--cs-text)]"
                  >
                    {activeGuestQuotedServices.map((svc) => (
                      <option key={svc.id} value={svc.id}>
                        {svc.name} · {formatDurationLabel(svc.durationMinutes)} ·{" "}
                        {formatCurrency(svc.price)}
                      </option>
                    ))}
                  </select>
                ) : null}
                <BookingDurationPicker
                  branchId={branchId}
                  service={activeDurationService}
                  deliveryMode={deliveryMode}
                  disabled={isSaving || isReschedule}
                  onSelectQuote={(quote) =>
                    handleDurationChange(activeGuest.id, activeDurationService, quote)
                  }
                />
              </div>

              <div className="text-xs font-medium tabular-nums text-[var(--cs-text)]">
                {formatDurationLabel(guestDurationTotal)} · {formatCurrency(guestPriceTotal)}
              </div>
            </div>
          ) : null}

          {/* Exact Therapist Unsupported Warning (Group + Customer Requested) */}
          {groupBooking && customerRequestedTherapist ? (
            <div
              role="alert"
              aria-label="Exact therapist unsupported"
              className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                  aria-hidden="true"
                />
                <p className="leading-snug">
                  Exact therapist allocation is unsupported for group bookings. Proceed with a
                  non-guaranteed preference after customer agreement, or return to single booking.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setCustomerRequestedTherapist(false);
                    setFieldErrors((current) => ({ ...current, staffId: undefined }));
                  }}
                  className="inline-flex h-7 items-center rounded-md bg-[#1F4E33] px-2.5 text-xs font-semibold text-white hover:bg-[#173c27]"
                >
                  Proceed with non-guaranteed preference
                </button>
                <button
                  type="button"
                  onClick={returnToSingleBooking}
                  className="inline-flex h-7 items-center rounded-md border border-amber-400 bg-white px-2.5 text-xs font-semibold text-amber-950 hover:bg-amber-100"
                >
                  Return to single booking
                </button>
              </div>
            </div>
          ) : null}

          {/* Shared Schedule Row (Date, Time, Find Next Available) */}
          <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
            <div className="min-w-0">
              <label className="mb-1 block text-xs font-medium text-[var(--cs-text)]">
                {groupBooking ? "Shared Date" : "Date"}
              </label>
              <input
                type="date"
                aria-label={`Guest ${guestLabelNum} shared date`}
                value={date}
                disabled={isSaving}
                onChange={(event) => {
                  const nextDate = event.target.value;
                  setDate(nextDate);
                  if (nextDate !== todayBranchYmd()) setAllowPastStartTime(false);
                  setFieldErrors((current) => ({ ...current, date: undefined, time: undefined }));
                }}
                className={cn(
                  "h-9 w-full rounded-lg border bg-[var(--cs-surface)] px-2.5 text-sm text-[var(--cs-text)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25",
                  fieldErrors.date ? "border-red-400" : "border-[var(--cs-border)]"
                )}
              />
              {fieldErrors.date ? (
                <p className="mt-1 text-[11px] font-medium text-red-700">{fieldErrors.date}</p>
              ) : null}
            </div>

            <div className="min-w-0">
              <label className="mb-1 block text-xs font-medium text-[var(--cs-text)]">
                {allowPastStartTime
                  ? "Intake Timing"
                  : groupBooking
                    ? "Shared Start Time"
                    : "Start Time"}
              </label>
              {allowPastStartTime ? (
                <div className="flex h-9 items-center rounded-lg border border-emerald-300 bg-emerald-50/70 px-2.5 text-xs font-semibold text-emerald-950">
                  Already active (using actual start below)
                </div>
              ) : (
                <input
                  type="time"
                  aria-label={`Guest ${guestLabelNum} shared start time`}
                  value={time}
                  disabled={isSaving}
                  onChange={(event) => {
                    setTime(event.target.value);
                    setFieldErrors((current) => ({ ...current, time: undefined }));
                  }}
                  className={cn(
                    "h-9 w-full rounded-lg border bg-[var(--cs-surface)] px-2.5 text-sm text-[var(--cs-text)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25",
                    fieldErrors.time ? "border-red-400" : "border-[var(--cs-border)]"
                  )}
                />
              )}
            </div>

            {!allowPastStartTime ? (
              <div className="flex items-end">
                <button
                  type="button"
                  disabled={isSaving || loadingNextSlot || selectedServiceIds.length === 0}
                  onClick={() => void chooseNextAvailable()}
                  className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface-warm)] px-3 text-xs font-semibold text-[#1F4E33] transition hover:bg-[#1F4E33]/10 disabled:opacity-50 sm:w-auto"
                >
                  {loadingNextSlot ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>Choose next available time</span>
                </button>
              </div>
            ) : null}
          </div>

          {fieldErrors.time ? (
            <p className="text-[11px] font-medium text-red-700">{fieldErrors.time}</p>
          ) : null}

          {!isReschedule && date === todayBranchYmd() ? (
            <div className="space-y-1.5 rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface-warm)]/60 p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--cs-text-muted)]">
                  Session start
                </span>
                <div
                  role="group"
                  aria-label="Session start timing option"
                  className="inline-flex rounded-md border border-[var(--cs-border)] bg-[var(--cs-surface)] p-0.5"
                >
                  <button
                    type="button"
                    aria-pressed={!allowPastStartTime}
                    disabled={isSaving}
                    onClick={() => toggleAlreadyStartedBooking(false)}
                    className={cn(
                      "rounded px-2.5 py-1 text-xs font-semibold transition",
                      !allowPastStartTime
                        ? "bg-[#1F4E33] text-white shadow-2xs"
                        : "text-[var(--cs-text)] hover:bg-[var(--cs-surface-warm)]"
                    )}
                  >
                    Current / Scheduled
                  </button>
                  <button
                    type="button"
                    aria-pressed={allowPastStartTime}
                    disabled={isSaving}
                    onClick={() => toggleAlreadyStartedBooking(true)}
                    className={cn(
                      "rounded px-2.5 py-1 text-xs font-semibold transition",
                      allowPastStartTime
                        ? "bg-[#1F4E33] text-white shadow-2xs"
                        : "text-[var(--cs-text)] hover:bg-[var(--cs-surface-warm)]"
                    )}
                  >
                    Already started
                  </button>
                </div>

                {allowPastStartTime ? (
                  <label className="flex items-center gap-1.5 text-xs font-medium text-[var(--cs-text)]">
                    <span className="whitespace-nowrap font-semibold text-[#1F4E33]">
                      Started at
                    </span>
                    <input
                      type="time"
                      aria-label="Actual service start time"
                      value={time}
                      disabled={isSaving}
                      onChange={(event) => {
                        setTime(event.target.value);
                        setFieldErrors((current) => ({ ...current, time: undefined }));
                      }}
                      className={cn(
                        "h-8 w-32 rounded-md border bg-[var(--cs-surface)] px-2 text-xs font-semibold text-[var(--cs-text)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25",
                        fieldErrors.time ? "border-red-400" : "border-[#1F4E33]/40"
                      )}
                    />
                  </label>
                ) : null}
              </div>
              {retroactivePreview ? (
                <p
                  className={cn(
                    "rounded-md px-2.5 py-1 text-[11px] font-medium",
                    retroactivePreview.effectiveState === "completed"
                      ? "bg-sky-50 text-sky-900"
                      : retroactivePreview.effectiveState === "overtime"
                        ? "bg-amber-50 text-amber-900"
                        : retroactivePreview.effectiveState === "in_service"
                          ? "bg-emerald-50 text-emerald-900"
                          : "bg-stone-100 text-stone-600"
                  )}
                >
                  {retroactivePreview.effectiveState === "completed"
                    ? `Ended ${retroactivePreview.overdueMinutes}m ago · saves as Completed (ready to pay)`
                    : retroactivePreview.effectiveState === "overtime"
                      ? `Started ${retroactivePreview.elapsedMinutes}m ago · overdue by ${retroactivePreview.overdueMinutes}m (active until grace ends)`
                      : retroactivePreview.effectiveState === "in_service"
                        ? `Started ${retroactivePreview.elapsedMinutes}m ago · ${retroactivePreview.remainingMinutes}m left (auto-syncs live timer)`
                        : "Enter an earlier start time today to log elapsed time."}
                </p>
              ) : null}
            </div>
          ) : null}

          {/* Available Quick Slots (Phone / Future) */}
          {!allowPastStartTime && isPhoneFuture && availableTimeSlots.length > 0 ? (
            <div
              role="group"
              aria-label={`Available booking slots for Guest ${guestLabelNum}`}
              className="flex flex-wrap items-center gap-1.5"
            >
              <span className="text-[11px] font-medium text-[var(--cs-text-muted)]">
                Available slots:
              </span>
              {availableTimeSlots.map((slot) => (
                <button
                  key={slot}
                  type="button"
                  aria-pressed={time === slot}
                  onClick={() => {
                    setTime(slot);
                    setFieldErrors((current) => ({ ...current, time: undefined }));
                  }}
                  className={cn(
                    "h-6 rounded border px-2 text-[11px] font-semibold tabular-nums transition",
                    time === slot
                      ? "border-[#1F4E33] bg-[#1F4E33] text-white"
                      : "border-[var(--cs-border)] bg-[var(--cs-surface)] text-[var(--cs-text)] hover:border-[#1F4E33]/50"
                  )}
                >
                  {formatBookingClock(slot)}
                </button>
              ))}
            </div>
          ) : null}

          {/* Floating Popover Bubble for Alternative Open Slots (prevents vertical layout push) */}
          {therapistAvailabilityStatus === "empty" && nextBestAlternatives.length > 0 ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200/90 bg-amber-50/75 px-2.5 py-1.5 text-xs">
              <span className="font-medium text-amber-950">
                Requested slot is full — {nextBestAlternatives.length} nearby open slot
                {nextBestAlternatives.length === 1 ? "" : "s"} found.
              </span>
              <Popover defaultOpen>
                <PopoverTrigger
                  type="button"
                  className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-amber-300 bg-white px-2.5 text-[11px] font-bold text-amber-950 shadow-2xs transition hover:bg-amber-100"
                >
                  <Sparkles className="h-3 w-3 text-amber-600" aria-hidden="true" />
                  <span>View open slots</span>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  side="top"
                  className="w-[min(420px,calc(100vw-2rem))] space-y-2 rounded-xl border-amber-200 bg-[#fffdf8] p-3 shadow-xl"
                >
                  <p className="text-xs font-bold text-amber-950">Alternative open slots nearby:</p>
                  <div className="flex flex-col gap-1.5">
                    {nextBestAlternatives.slice(0, 4).map((alt, idx) => (
                      <button
                        key={`${alt.startTime}-${alt.staffId ?? "any"}-${idx}`}
                        type="button"
                        onClick={() => applyAlternativeSuggestion(alt)}
                        className="inline-flex min-h-8 items-center justify-between rounded-lg border border-amber-300/90 bg-white px-3 py-1.5 text-left text-[11px] font-semibold text-amber-950 transition hover:bg-amber-100"
                      >
                        <span>{alt.summary || formatBookingClock(alt.startTime)}</span>
                        <span className="ml-2 shrink-0 text-[10px] font-bold text-[#1F4E33]">
                          Apply
                        </span>
                      </button>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            </div>
          ) : null}

          {/* Therapist + Room OR Home Service Driver Grid */}
          <div className="grid gap-2.5 sm:grid-cols-2">
            {/* Therapist Assignment */}
            <div className="min-w-0">
              <div className="mb-1 flex items-center justify-between gap-2">
                <label
                  htmlFor={!isOrganizer ? guestTherapistReadonlyId : undefined}
                  className="text-xs font-medium text-[var(--cs-text)]"
                >
                  {isOrganizer ? organizerTherapistLabel : `Guest ${guestLabelNum} therapist`}
                </label>
                {therapistAvailabilityStatus === "loading" ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-[var(--cs-text-muted)]">
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    <span>Checking…</span>
                  </span>
                ) : null}
              </div>

              {isOrganizer ? (
                <>
                  <select
                    aria-label={`Guest ${guestLabelNum} therapist`}
                    value={staffId}
                    disabled={isSaving || !therapistPrerequisitesReady}
                    onChange={(event) => {
                      const nextId = event.target.value;
                      setStaffId(nextId);
                      setTherapistSelectionMode(nextId ? "manual" : "automatic");
                      if (!nextId) setCustomerRequestedTherapist(false);
                      setFieldErrors((current) => ({ ...current, staffId: undefined }));
                    }}
                    className={cn(
                      "h-9 w-full rounded-lg border bg-[var(--cs-surface)] px-2.5 text-sm text-[var(--cs-text)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25 disabled:bg-[var(--cs-surface-warm)]",
                      fieldErrors.staffId ? "border-red-400" : "border-[var(--cs-border)]"
                    )}
                  >
                    <option value="">
                      {therapistPrerequisitesReady
                        ? selectableProviders.length > 0
                          ? `Automatic (${selectableProviders[0]?.nickname || selectableProviders[0]?.fullName})`
                          : "Automatic / First available"
                        : "Select service, date, and time first"}
                    </option>
                    {activeProviders.length > 0
                      ? activeProviders.map((provider) => (
                          <option
                            key={provider.staffId}
                            value={provider.staffId}
                            disabled={!allowPastStartTime && !provider.selectable}
                          >
                            {provider.nickname || provider.fullName}
                            {provider.recommended
                              ? ` · Suggested · ${provider.statusLabel}`
                              : ` · ${provider.statusLabel}`}
                          </option>
                        ))
                      : staff.map((member) => (
                          <option key={member.id} value={member.id}>
                            {member.nickname || member.name}
                          </option>
                        ))}
                  </select>

                  {groupBooking &&
                  !customerRequestedTherapist &&
                  staffId &&
                  !hasConsultationService ? (
                    <p className="mt-1 text-[11px] font-medium text-[var(--cs-text-muted)]">
                      Soft preference for Organizer — not guaranteed
                    </p>
                  ) : null}

                  {selectedProvider?.warning ? (
                    <p className="mt-1 text-[11px] font-medium text-amber-800">
                      {selectedProvider.warning}
                    </p>
                  ) : null}

                  {!allowPastStartTime &&
                  therapistAvailabilityMessage &&
                  therapistAvailabilityStatus !== "ready" ? (
                    <div
                      className={cn(
                        "mt-1 flex flex-wrap items-center gap-2 text-[11px]",
                        therapistAvailabilityStatus === "error"
                          ? "font-medium text-red-700"
                          : "text-amber-800"
                      )}
                    >
                      <span>{therapistAvailabilityMessage}</span>
                      {!isReschedule &&
                      date === todayBranchYmd() &&
                      therapistAvailabilityMessage.toLowerCase().includes("already passed") ? (
                        <button
                          type="button"
                          onClick={() => toggleAlreadyStartedBooking(true, time)}
                          className="rounded border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-[#1F4E33] hover:bg-amber-100"
                        >
                          Log as already started
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {fieldErrors.staffId ? (
                    <p className="mt-1 text-[11px] font-medium text-red-700">
                      {fieldErrors.staffId}
                    </p>
                  ) : null}

                  {!groupBooking && !hasConsultationService ? (
                    <label className="mt-1.5 flex cursor-pointer items-center gap-2 text-xs text-[var(--cs-text)]">
                      <input
                        type="checkbox"
                        checked={customerRequestedTherapist}
                        disabled={isSaving || isReschedule || !staffId}
                        onChange={(event) => {
                          setCustomerRequestedTherapist(event.target.checked);
                          setFieldErrors((current) => ({ ...current, staffId: undefined }));
                        }}
                        className="h-3.5 w-3.5 rounded border-[var(--cs-border)] text-[#1F4E33] focus:ring-[#1F4E33]"
                      />
                      <span>Customer requested this therapist</span>
                    </label>
                  ) : null}

                  {eligibleAttendanceHint && !staffId ? (
                    <button
                      type="button"
                      onClick={() => {
                        setStaffId(eligibleAttendanceHint.staffId);
                        setTherapistSelectionMode("manual");
                      }}
                      className="mt-1 text-left text-[11px] font-medium text-[#1F4E33] hover:underline"
                    >
                      Queue suggestion:{" "}
                      {eligibleAttendanceHint.nickname || eligibleAttendanceHint.fullName} ( Checked
                      in {formatAttendanceTime(eligibleAttendanceHint.checkedInAt)}) — Use
                    </button>
                  ) : null}
                </>
              ) : (
                <div
                  id={guestTherapistReadonlyId}
                  tabIndex={0}
                  aria-label={`Guest ${guestLabelNum} therapist`}
                  className="rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface-warm)]/60 px-2.5 py-2 text-xs text-[var(--cs-text-muted)]"
                >
                  <span className="font-medium text-[var(--cs-text)]">
                    Assigned automatically on Save
                  </span>
                  <select
                    aria-label={`Guest ${guestLabelNum} manual therapist`}
                    disabled={isSaving}
                    value={state.guestSelectedStaffIds[activeGuest.id] ?? ""}
                    onChange={(event) =>
                      state.setGuestSelectedStaffIds((current) => ({
                        ...current,
                        [activeGuest.id]: event.target.value,
                      }))
                    }
                    className="mt-1 block w-full rounded border border-[var(--cs-border)] p-1.5"
                  >
                    <option value="">Automatic qualified therapist</option>
                    {staff
                      .filter((person) =>
                        activeGuest.serviceIds.every((id) => person.serviceIds.includes(id))
                      )
                      .map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.nickname || person.name}
                        </option>
                      ))}
                  </select>
                  {provisionalGuestStaff.get(activeGuest.id) ? (
                    <span className="block text-[11px]">
                      Provisional match:{" "}
                      {provisionalGuestStaff.get(activeGuest.id)?.nickname ||
                        provisionalGuestStaff.get(activeGuest.id)?.fullName}
                    </span>
                  ) : null}
                </div>
              )}
            </div>

            {/* Room (In-Spa) OR Driver (Home Service) */}
            {!isHomeService ? (
              <div className="min-w-0">
                <label className="mb-1 block text-xs font-medium text-[var(--cs-text)]">Room</label>
                {groupBooking ? (
                  <select
                    aria-label={`Guest ${guestLabelNum} room`}
                    disabled={isSaving}
                    value={encodeRoomBedValue(
                      state.guestResourceIds[activeGuest.id] ?? "",
                      state.guestResourceBedIds[activeGuest.id]
                    )}
                    onChange={(event) => {
                      const next = decodeRoomBedValue(event.target.value);
                      state.setGuestResourceIds((current) => ({
                        ...current,
                        [activeGuest.id]: next.resourceId,
                      }));
                      state.setGuestResourceBedIds((current) => ({
                        ...current,
                        [activeGuest.id]: next.resourceBedId,
                      }));
                    }}
                    className="h-9 w-full rounded-lg border border-[var(--cs-border)] px-2.5 text-xs"
                  >
                    <option value="">Automatic room</option>
                    {filteredRooms.map((room) =>
                      supportsPerBedSelection(room) ? (
                        <optgroup key={room.id} label={room.name}>
                          <option value={room.id}>{room.name} (Auto bed)</option>
                          {room.beds!.map((bed) => (
                            <option key={bed.id} value={encodeRoomBedValue(room.id, bed.id)}>
                              {room.name} · Bed {bed.bedNumber}
                            </option>
                          ))}
                        </optgroup>
                      ) : (
                        <option key={room.id} value={room.id}>
                          {room.name}
                        </option>
                      )
                    )}
                  </select>
                ) : (
                  <>
                    <select
                      aria-label="Room"
                      value={encodeRoomBedValue(resourceId, resourceBedId)}
                      disabled={isSaving}
                      onChange={(event) => {
                        const next = decodeRoomBedValue(event.target.value);
                        setResourceId(next.resourceId);
                        setResourceBedId(next.resourceBedId);
                      }}
                      className="h-9 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2.5 text-sm text-[var(--cs-text)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25"
                    >
                      <option value="">First available room</option>
                      {filteredRooms.map((room) =>
                        supportsPerBedSelection(room) ? (
                          <optgroup key={room.id} label={room.name}>
                            <option value={room.id}>{room.name} (Auto bed)</option>
                            {room.beds!.map((bed) => (
                              <option key={bed.id} value={encodeRoomBedValue(room.id, bed.id)}>
                                {room.name} · Bed {bed.bedNumber}
                              </option>
                            ))}
                          </optgroup>
                        ) : (
                          <option key={room.id} value={room.id}>
                            {room.name}
                          </option>
                        )
                      )}
                    </select>
                    {roomSummary ? (
                      <p className="mt-1 text-[11px] text-[var(--cs-text-muted)]">
                        {roomSummary.availableRooms} of {roomSummary.totalActiveRooms} rooms open (
                        {roomSummary.availableRoomSpots} bed
                        {roomSummary.availableRoomSpots === 1 ? "" : "s"})
                        {roomSummary.recommendedRoomName
                          ? ` · Suggested: ${roomSummary.recommendedRoomName}`
                          : ""}
                      </p>
                    ) : null}
                  </>
                )}
              </div>
            ) : !isReschedule ? (
              <div data-testid="quick-booking-driver-section" className="min-w-0">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-[var(--cs-text)]">
                    Home-service driver
                  </label>
                  {driverId ? (
                    <button
                      type="button"
                      aria-label="Clear driver selection"
                      disabled={isSaving}
                      onClick={() => setDriverId("")}
                      className="text-[11px] font-medium text-[var(--cs-text-muted)] hover:text-[var(--cs-text)]"
                    >
                      Clear driver selection
                    </button>
                  ) : null}
                </div>
                <select
                  aria-label="Home-service driver"
                  value={state.driverArrangement === "automatic" ? "__automatic__" : state.driverArrangement === "later" ? "" : driverId}
                  disabled={isSaving || driverLoading}
                  onChange={(event) => {
                    const value=event.target.value;
                    state.setDriverArrangement(value === "__automatic__" ? "automatic" : value ? "manual" : "later");
                    setDriverId(value === "__automatic__" ? "" : value);
                    setFieldErrors((current) => ({ ...current, driverId: undefined }));
                  }}
                  className="h-9 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2.5 text-sm text-[var(--cs-text)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25 disabled:bg-[var(--cs-surface-warm)]"
                >
                  <option value="__automatic__">Automatic eligible driver</option>
                  <option value="">Arrange driver later · not dispatch-ready</option>
                  {driverRecommendations.map((driver) => (
                    <option
                      key={driver.staffId}
                      value={driver.staffId}
                      disabled={driver.status === "unavailable"}
                    >
                      {driver.displayName} ·{" "}
                      {driver.status === "unavailable"
                        ? driver.reasons[0] || driver.eligibilityStatusLabel || "Unavailable"
                        : driver.eligibilityStatusLabel ||
                          (driver.status === "recommended" ? "Recommended" : "Available")}
                    </option>
                  ))}
                </select>
                {driverLoading ? (
                  <p className="mt-1 text-[11px] text-[var(--cs-text-muted)]">
                    Checking driver availability…
                  </p>
                ) : driverFetchError ? (
                  <p className="mt-1 text-[11px] font-medium text-amber-800">{driverFetchError}</p>
                ) : selectedDriverUnavailable ? (
                  <p className="mt-1 text-[11px] font-medium text-red-700">
                    Selected driver is unavailable at this time. Choose another driver or assign
                    later.
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </section>
  );
}
