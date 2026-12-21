"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { rescheduleBookingAction } from "@/app/(dashboard)/crm/bookings/actions";
import { getPlacesComponentsForResult } from "./booking-location-helpers";
import type { PlaceSelectResult } from "@/components/public/places-autocomplete";
import { getAdministrativeBookingCustomerPrefillAction } from "@/lib/actions/administrative-booking";
import { getProspectiveDriverRecommendationsAction } from "@/lib/actions/assignment-recommendations";
import { getAttendanceQueueSuggestionAction } from "@/lib/actions/attendance-queue";
import { assignBookingDriverAction } from "@/lib/actions/driver-actions";
import { createInhouseBookingMultiAction } from "@/lib/actions/inhouse-booking";
import { savePendingBookingRequestAction } from "@/lib/actions/pending-booking-requests";
import type { ScoredStaff } from "@/lib/assignments/recommendation-engine";
import {
  computeManilaSessionTimestamps,
  getBranchRecentPastStartTime,
  parseBookingTime,
} from "@/lib/bookings/booking-clock-time";
import { notifyBookingsChanged } from "@/lib/bookings/bookings-client-events";
import { emitWorkspaceDomainEvent } from "@/components/features/dashboard/workspace-domain-events";
import type { BookingOrderAttendeeInput } from "@/lib/bookings/booking-order-contract";
import { isConsultationOnlyService } from "@/lib/bookings/consultation-only-service";
import type {
  CrmNextBestAlternative,
  CrmRoomCapacitySummary,
} from "@/lib/optimization/onsite-availability-adapter";
import type { ServiceLineQuote } from "@/lib/services/service-line-quote";
import {
  addDaysYmd,
  CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE,
  customerDisplayName,
  formatDurationLabel,
  mapServerErrorToFieldErrors,
  nextQuarterBranchTime,
  NO_SCHEDULED_THERAPIST_MESSAGE,
  normalizeClockTime,
  serviceAvailableForMode,
  timeToMinutes,
  todayBranchYmd,
  type AttendanceQueueHint,
  type BookingCustomerOption,
  type BookingDraftSnapshot,
  type BookingFailureDiagnostic,
  type BookingFieldErrors,
  type BookingServiceOption,
  type CrmAvailabilityResponse,
  type CrmBookingMode,
  type CrmBookingWorkspaceProps,
  type CrmProviderAvailability,
  type CustomerSearchSuggestion,
  type HomeServiceDistanceQuote,
  type PaymentMethod,
  type PendingDriverRetryState,
  type SavedCustomerPlace,
  type TherapistAvailabilityStatus,
  type UnresolvedSubmissionState,
} from "./booking-modal-types";

type CustomerSearchRow = {
  id: string;
  full_name: string;
  phone_suffix: string;
};

async function requestCrmAvailability(params: {
  branchId: string;
  serviceIds: string[];
  serviceLines?: Array<{
    serviceId: string;
    requestedDurationMinutes?: number;
    expectedQuoteVersion?: string;
  }>;
  date: string;
  time: string;
  staffId?: string;
  excludeBookingId?: string;
  bookingMode: CrmBookingMode;
  deliveryType: "in_spa" | "home_service";
  allowPastStartTime?: boolean;
  signal?: AbortSignal;
}): Promise<CrmAvailabilityResponse> {
  const response = await fetch("/api/booking/crm-availability", {
    method: "POST",
    credentials: "same-origin",
    signal: params.signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      branchId: params.branchId,
      serviceIds: params.serviceIds,
      serviceLines: params.serviceLines,
      date: params.date,
      time: normalizeClockTime(params.time),
      staffId: params.staffId || undefined,
      excludeBookingId: params.excludeBookingId || undefined,
      bookingMode: params.bookingMode,
      deliveryType: params.deliveryType,
      ...(params.allowPastStartTime ? { allowPastStartTime: true } : {}),
    }),
  });
  const data = (await response.json()) as CrmAvailabilityResponse & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? "Unable to check CRM availability.");
  }
  return data;
}

export function useBookingModalState(props: CrmBookingWorkspaceProps) {
  const pendingInput = props.pendingRequest?.input;
  const seededProps = pendingInput
    ? {
        ...props,
        initialMode:
          pendingInput.crmBookingMode ??
          (pendingInput.type === "home_service" ? ("home_service" as const) : ("walkin" as const)),
        initialCustomer: pendingInput.customerId
          ? {
              id: pendingInput.customerId,
              fullName: pendingInput.fullName,
              phone: pendingInput.phone ?? "",
              email: pendingInput.email ?? null,
            }
          : null,
        initialName: pendingInput.fullName,
        initialPhone: pendingInput.phone,
        initialServiceId: pendingInput.attendees?.[0]?.serviceIds[0] ?? pendingInput.serviceIds[0],
        initialStaffId: pendingInput.staffId,
        initialDriverId: pendingInput.driverId ?? "",
        initialResourceId: pendingInput.resourceId ?? "",
        initialDate: pendingInput.date,
        initialTime: pendingInput.startTime,
        initialNotes: pendingInput.notes,
        initialHomeServiceAddress:
          pendingInput.homeServiceAddress ?? pendingInput.homeServiceFormattedAddress,
        initialHomeServiceAccessNote: pendingInput.homeServiceAccessNote,
      }
    : props;
  const {
    branchId,
    branchName,
    bookingRules,
    initialMode,
    initialCustomer = null,
    initialName = "",
    initialPhone = "",
    initialServiceId = "",
    initialStaffId = "",
    initialDriverId = "",
    initialResourceId = "",
    initialDate,
    initialTime,
    initialNotes = "",
    initialHomeServiceAddress = "",
    initialHomeServiceAccessNote = "",
    rescheduleBookingId,
    rescheduleOrderId,
    rebookedFromBookingId,
    rebookedGuestName,
    services,
    staff,
    resources,
    successBehavior = "redirect",
    onCancel,
    onSuccess,
    onDirtyChange,
    onGroupBookingChange,
  } = seededProps;

  const router = useRouter();
  const formId = useId();
  const [initialDateValue] = useState(() => initialDate ?? todayBranchYmd());
  const [initialTimeValue] = useState(() =>
    initialTime ? initialTime.slice(0, 5) : nextQuarterBranchTime()
  );
  const seededCustomerQuery = initialCustomer?.fullName || initialName || "";

  const [mode, setMode] = useState<CrmBookingMode>(initialMode);
  const isPhoneFuture = mode === "phone" || mode === "standard_future";
  const isHomeService = mode === "home_service";
  const isReschedule = Boolean(rescheduleBookingId);

  // Customer identity & autocomplete
  const [selectedCustomer, setSelectedCustomer] = useState<BookingCustomerOption | null>(
    initialCustomer
  );
  const [customerQuery, setCustomerQuery] = useState(seededCustomerQuery);
  const [customerResults, setCustomerResults] = useState<CustomerSearchSuggestion[]>([]);
  const [searchingCustomers, setSearchingCustomers] = useState(false);
  const [customerSearchOpen, setCustomerSearchOpen] = useState(false);
  const [customerSearchError, setCustomerSearchError] = useState("");
  const [customerSearchRetry, setCustomerSearchRetry] = useState(0);
  const [activeCustomerIndex, setActiveCustomerIndex] = useState(-1);
  const [loadingCustomerIdentity, setLoadingCustomerIdentity] = useState(false);
  const selectionGeneration = useRef(0);

  const [fullName, setFullName] = useState(initialCustomer?.fullName ?? initialName);
  const [phone, setPhone] = useState(initialCustomer?.phone ?? initialPhone);
  const [email, setEmail] = useState(initialCustomer?.email ?? "");
  const [notes, setNotes] = useState(initialNotes);
  const [emailExpanded, setEmailExpanded] = useState(Boolean(initialCustomer?.email));

  // Guests & services
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>(
    () =>
      pendingInput?.attendees?.[0]?.serviceIds ??
      pendingInput?.serviceIds ??
      (initialServiceId ? [initialServiceId] : [])
  );
  const [lineQuotes, setLineQuotes] = useState<Record<string, ServiceLineQuote>>({});
  const [firstAttendeeId] = useState(() => pendingInput?.attendees?.[0]?.id ?? crypto.randomUUID());
  const savedLineRequests = useMemo(
    () =>
      pendingInput?.attendees
        ? Object.fromEntries(
            pendingInput.attendees.flatMap((guest) =>
              (guest.serviceLines ?? []).map((line) => [`${guest.id}:${line.serviceId}`, line])
            )
          )
        : Object.fromEntries(
            (pendingInput?.serviceLines ?? []).map((line) => [
              `${firstAttendeeId}:${line.serviceId}`,
              line,
            ])
          ),
    [pendingInput, firstAttendeeId]
  );
  const [additionalGuests, setAdditionalGuests] = useState<BookingOrderAttendeeInput[]>(
    () => pendingInput?.attendees?.slice(1) ?? []
  );
  const [activeGuestId, setActiveGuestId] = useState(
    () =>
      pendingInput?.attendees?.find(
        (guest) => !(props.pendingRequest?.confirmedAttendeeIds ?? []).includes(guest.id)
      )?.id ?? firstAttendeeId
  );
  const [durationEditorServiceByGuest, setDurationEditorServiceByGuest] = useState<
    Record<string, string>
  >({});
  const [summaryGuestPage, setSummaryGuestPage] = useState(0);
  const guestScrollRef = useRef<HTMLDivElement>(null);
  const [serviceModeNotice, setServiceModeNotice] = useState("");

  // Schedule, therapist, room
  const [date, setDate] = useState(initialDateValue);
  const [time, setTime] = useState(initialTimeValue);
  const [allowPastStartTime, setAllowPastStartTime] = useState(false);
  const scheduledTimeBeforeRetroactiveRef = useRef(initialTimeValue);
  const [staffId, setStaffId] = useState(initialStaffId);
  const [therapistSelectionMode, setTherapistSelectionMode] = useState<"automatic" | "manual">(
    initialStaffId ? "manual" : "automatic"
  );
  const [customerRequestedTherapist, setCustomerRequestedTherapist] = useState(
    pendingInput?.customerRequestedTherapist ?? false
  );
  const [resourceId, setResourceId] = useState(initialResourceId);
  const [resourceBedId, setResourceBedId] = useState("");

  // Availability & suggestions
  const [attendanceHint, setAttendanceHint] = useState<AttendanceQueueHint | null>(null);
  const [availableStaffIds, setAvailableStaffIds] = useState<string[]>([]);
  const [providerAvailability, setProviderAvailability] = useState<CrmProviderAvailability[]>([]);
  const [guestProviderAvailability, setGuestProviderAvailability] = useState<
    Record<string, CrmProviderAvailability[]>
  >({});
  const [guestAvailabilityPending, setGuestAvailabilityPending] = useState(false);
  const [guestSelectedStaffIds, setGuestSelectedStaffIds] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (pendingInput?.attendees ?? []).map((guest) => [guest.id, guest.staffId ?? ""])
    )
  );
  const [guestStartTimes, setGuestStartTimes] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (pendingInput?.attendees ?? []).map((guest) => [guest.id, guest.startTime ?? ""])
    )
  );
  const [guestResourceIds, setGuestResourceIds] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (pendingInput?.attendees ?? []).map((guest) => [guest.id, guest.resourceId ?? ""])
    )
  );
  const [guestResourceBedIds, setGuestResourceBedIds] = useState<Record<string, string>>({});
  const [availableTimeSlots, setAvailableTimeSlots] = useState<string[]>([]);
  const [roomSummary, setRoomSummary] = useState<CrmRoomCapacitySummary | null>(null);
  const [nextBestAlternatives, setNextBestAlternatives] = useState<CrmNextBestAlternative[]>([]);
  const [therapistAvailabilityStatus, setTherapistAvailabilityStatus] =
    useState<TherapistAvailabilityStatus>("idle");
  const [therapistAvailabilityMessage, setTherapistAvailabilityMessage] = useState("");
  const [loadingNextSlot, setLoadingNextSlot] = useState(false);

  // Home service location, distance & driver
  const [homeServiceAddress, setHomeServiceAddress] = useState(initialHomeServiceAddress);
  const [homeServicePlace, setHomeServicePlace] = useState<PlaceSelectResult | null>(() =>
    pendingInput?.homeServicePlaceId &&
    typeof pendingInput.homeServiceLat === "number" &&
    typeof pendingInput.homeServiceLng === "number"
      ? {
          placeId: pendingInput.homeServicePlaceId,
          lat: pendingInput.homeServiceLat,
          lng: pendingInput.homeServiceLng,
          formattedAddress:
            pendingInput.homeServiceFormattedAddress ?? pendingInput.homeServiceAddress ?? "",
          addressComponents: pendingInput.homeServiceAddressComponents ?? [],
          mapUrl: pendingInput.homeServiceMapUrl ?? "",
          source: "google_places",
        }
      : null
  );
  const [homeServiceBarangay, setHomeServiceBarangay] = useState(
    pendingInput?.homeServiceBarangay ?? ""
  );
  const [homeServiceCity, setHomeServiceCity] = useState(pendingInput?.homeServiceCity ?? "");
  const [homeServiceAccessNote, setHomeServiceAccessNote] = useState(initialHomeServiceAccessNote);
  const [placesStatus, setPlacesStatus] = useState<
    "idle" | "missing_key" | "loading" | "ready" | "failed" | "place_missing_coordinates"
  >("idle");
  const [homeServiceDistanceStatus, setHomeServiceDistanceStatus] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [homeServiceDistanceError, setHomeServiceDistanceError] = useState("");
  const [homeServiceDistanceQuote, setHomeServiceDistanceQuote] =
    useState<HomeServiceDistanceQuote | null>(null);
  const [savedCustomerPlaces, setSavedCustomerPlaces] = useState<SavedCustomerPlace[]>([]);

  const [driverId, setDriverId] = useState(initialDriverId ?? "");
  const [driverArrangement,setDriverArrangement]=useState<"automatic"|"manual"|"later">(
    pendingInput?.driverArrangement ?? (initialDriverId ? "manual" : "automatic"));
  const [driverRecommendations, setDriverRecommendations] = useState<ScoredStaff[]>([]);
  const [driverLoading, setDriverLoading] = useState(false);
  const [driverFetchError, setDriverFetchError] = useState("");
  const [pendingDriverRetry, setPendingDriverRetry] = useState<PendingDriverRetryState | null>(
    null
  );
  const driverRequestSeq = useRef(0);

  // Payment, errors & submission
  const [paymentReceived, setPaymentReceived] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("");
  const [fieldErrors, setFieldErrors] = useState<BookingFieldErrors>({});
  const [formError, setFormError] = useState("");
  const [formDiagnostic, setFormDiagnostic] = useState<BookingFailureDiagnostic | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const mutationInFlight = useRef(false);
  const pendingIdentity = useRef({
    id: props.pendingRequest?.id ?? crypto.randomUUID(),
    revision: props.pendingRequest?.revision ?? 0,
  });
  const [pendingSaveMessage, setPendingSaveMessage] = useState("");
  const [slotChecking, setSlotChecking] = useState(false);

  const submissionKey = useRef<{ fingerprint: string; key: string } | null>(null);
  const [unresolvedSubmission, setUnresolvedSubmission] =
    useState<UnresolvedSubmissionState | null>(null);

  const groupBooking = additionalGuests.length > 0;
  const attendeeDrafts = useMemo<BookingOrderAttendeeInput[]>(
    () => [
      {
        id: firstAttendeeId,
        name: fullName.trim(),
        isOrganizer: true,
        serviceIds: selectedServiceIds,
      },
      ...additionalGuests,
    ],
    [firstAttendeeId, fullName, selectedServiceIds, additionalGuests]
  );
  const [extraConfirmedAttendeeIds, setExtraConfirmedAttendeeIds] = useState<string[]>([]);
  const confirmedAttendeeIds = useMemo(
    () => [
      ...new Set([
        ...(props.pendingRequest?.confirmedAttendeeIds ?? []),
        ...extraConfirmedAttendeeIds,
      ]),
    ],
    [extraConfirmedAttendeeIds, props.pendingRequest]
  );
  const [selectedConfirmationIds,setSelectedConfirmationIds]=useState<string[]|null>(null);
  const confirmationGuests=useMemo(()=>attendeeDrafts.filter((guest)=>!confirmedAttendeeIds.includes(guest.id) &&
    (selectedConfirmationIds===null || selectedConfirmationIds.includes(guest.id))),[attendeeDrafts,confirmedAttendeeIds,selectedConfirmationIds]);
  function setConfirmationGuestChecked(id:string,checked:boolean) {
    const current=confirmationGuests.map((guest)=>guest.id);
    setSelectedConfirmationIds(checked?[...new Set([...current,id])]:current.filter((value)=>value!==id));
  }

  useEffect(() => {
    if (!pendingInput) return;
    const controller = new AbortController();
    const byService = [...new Set(Object.values(savedLineRequests).map((line) => line.serviceId))];
    void Promise.allSettled(
      byService.map(async (serviceId) => {
        const response = await fetch("/api/booking/service-line-quotes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            branchId,
            serviceId,
            audience: "crm",
            deliveryMode: pendingInput.deliveryType ?? "in_spa",
          }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Saved service durations require review.");
        const result = (await response.json()) as { options: ServiceLineQuote[] };
        if (controller.signal.aborted) return;
        setLineQuotes((current) => {
          const next = { ...current };
          for (const [key, line] of Object.entries(savedLineRequests)) {
            if (line.serviceId !== serviceId || next[key]) continue;
            const quote = result.options.find(
              (option) =>
                option.selectedDurationMinutes === line.requestedDurationMinutes &&
                (!line.expectedQuoteVersion || option.quoteVersion === line.expectedQuoteVersion)
            );
            if (quote) next[key] = quote;
          }
          return next;
        });
      })
    );
    return () => controller.abort();
  }, [pendingInput, branchId, savedLineRequests]);

  const visibleSummaryPage = Math.min(
    summaryGuestPage,
    Math.max(0, Math.ceil(attendeeDrafts.length / 2) - 1)
  );
  const allSelectedServiceIds = useMemo(
    () => [...new Set(attendeeDrafts.flatMap((attendee) => attendee.serviceIds))],
    [attendeeDrafts]
  );

  const initialSelectedServiceIds = useMemo(
    () => (initialServiceId ? [initialServiceId] : []),
    [initialServiceId]
  );

  const eligibleServices = useMemo(
    () => services.filter((service) => serviceAvailableForMode(service, mode)),
    [mode, services]
  );

  const selectedServices = useMemo(
    () =>
      selectedServiceIds
        .map((id) => services.find((service) => service.id === id))
        .filter((service): service is BookingServiceOption => Boolean(service)),
    [selectedServiceIds, services]
  );

  const quotedService = useCallback(
    (guestId: string, service: BookingServiceOption): BookingServiceOption => {
      const quote = lineQuotes[`${guestId}:${service.id}`];
      return quote
        ? {
            ...service,
            durationMinutes: quote.selectedDurationMinutes,
            price: quote.calculatedPrice,
            durationAdjusted: quote.selectedDurationMinutes !== service.durationMinutes,
          }
        : service;
    },
    [lineQuotes]
  );

  const selectedQuotedServices = useMemo(
    () => selectedServices.map((service) => quotedService(firstAttendeeId, service)),
    [firstAttendeeId, quotedService, selectedServices]
  );

  const totalDurationMinutes = selectedQuotedServices.reduce(
    (sum, service) => sum + service.durationMinutes,
    0
  );
  const totalPrice = selectedQuotedServices.reduce((sum, service) => sum + service.price, 0);

  const groupServices = useMemo(
    () =>
      groupBooking
        ? confirmationGuests.flatMap((attendee) =>
            attendee.serviceIds
              .map((id) => services.find((service) => service.id === id))
              .filter((service): service is BookingServiceOption => Boolean(service))
              .map((service) => quotedService(attendee.id, service))
          )
        : selectedQuotedServices,
    [confirmationGuests, groupBooking, quotedService, selectedQuotedServices, services]
  );

  const groupTotalPrice = groupServices.reduce((sum, service) => sum + service.price, 0);
  const hasConsultationService = groupServices.some((service) =>
    isConsultationOnlyService({
      name: service.name,
      categoryName: service.categoryName,
    })
  );

  const groupMaxDurationMinutes = useMemo(() => {
    if (!groupBooking) return totalDurationMinutes > 0 ? totalDurationMinutes : 60;
    const durations = confirmationGuests.map((attendee) =>
      attendee.serviceIds.reduce((sum, id) => {
        const svc = services.find((service) => service.id === id);
        if (!svc) return sum;
        const quote = lineQuotes[`${attendee.id}:${id}`];
        return sum + (quote?.selectedDurationMinutes ?? svc.durationMinutes);
      }, 0)
    );
    return Math.max(...durations, 60);
  }, [confirmationGuests, groupBooking, lineQuotes, services, totalDurationMinutes]);

  const toggleAlreadyStartedBooking = useCallback(
    (enabled: boolean, prefillPastTime?: string) => {
      if (enabled) {
        if (!allowPastStartTime) {
          scheduledTimeBeforeRetroactiveRef.current = time;
        }
        const candidate = prefillPastTime?.trim() || time;
        const alreadyInPast =
          Boolean(candidate) &&
          date === todayBranchYmd() &&
          Boolean(
            computeManilaSessionTimestamps({
              date,
              startTime: normalizeClockTime(candidate),
              durationMinutes: 60,
            })?.hasStarted
          );
        const nextTime = prefillPastTime?.trim()
          ? prefillPastTime.trim()
          : alreadyInPast
            ? candidate
            : getBranchRecentPastStartTime(15);
        setDate(todayBranchYmd());
        setTime(nextTime);
        setAllowPastStartTime(true);
      } else {
        setAllowPastStartTime(false);
        if (scheduledTimeBeforeRetroactiveRef.current) {
          setTime(scheduledTimeBeforeRetroactiveRef.current);
        }
      }
      setFieldErrors((current) => ({ ...current, time: undefined, date: undefined }));
      setFormError("");
    },
    [allowPastStartTime, date, time]
  );

  const retroactivePreview = useMemo(() => {
    if (isReschedule || !allowPastStartTime || date !== todayBranchYmd() || !time) {
      return null;
    }
    return computeManilaSessionTimestamps({
      date,
      startTime: normalizeClockTime(time),
      durationMinutes: Math.max(1, totalDurationMinutes || 60),
    });
  }, [allowPastStartTime, date, isReschedule, time, totalDurationMinutes]);

  const selectedStaff = staff.find((member) => member.id === staffId) ?? null;
  const selectedResource = resources.find((resource) => resource.id === resourceId) ?? null;
  const selectedBed =
    selectedResource?.beds?.find((bed) => bed.id === resourceBedId) ?? null;

  const selectedDriverRec = useMemo(
    () => (driverId ? (driverRecommendations.find((d) => d.staffId === driverId) ?? null) : null),
    [driverId, driverRecommendations]
  );
  const selectedDriverUnavailable = Boolean(
    driverId && !driverLoading && selectedDriverRec && selectedDriverRec.status === "unavailable"
  );

  const availableStaffIdSet = useMemo(() => new Set(availableStaffIds), [availableStaffIds]);
  const providerById = useMemo(
    () => new Map(providerAvailability.map((provider) => [provider.staffId, provider])),
    [providerAvailability]
  );
  const selectedProviderAvailability = staffId ? (providerById.get(staffId) ?? null) : null;
  const effectiveProviderAvailability =
    selectedProviderAvailability ??
    providerAvailability.find((provider) => provider.selectable) ??
    null;

  const provisionalGuestStaff = useMemo(() => {
    const map = new Map<string, CrmProviderAvailability>();
    const reserved = new Set<string>();
    for (const attendee of attendeeDrafts) {
      const providers =
        attendee.id === firstAttendeeId
          ? providerAvailability
          : (guestProviderAvailability[attendee.id] ?? []);
      const exactId =
        attendee.id === firstAttendeeId ? staffId : guestSelectedStaffIds[attendee.id];
      const provisional = exactId
        ? providers.find((provider) => provider.staffId === exactId && provider.selectable)
        : (providers.find(
            (provider) =>
              provider.selectable && provider.recommended && !reserved.has(provider.staffId)
          ) ??
          providers.find((provider) => provider.selectable && !reserved.has(provider.staffId)));
      if (provisional) {
        map.set(attendee.id, provisional);
        reserved.add(provisional.staffId);
      }
    }
    return map;
  }, [
    attendeeDrafts,
    firstAttendeeId,
    guestProviderAvailability,
    guestSelectedStaffIds,
    providerAvailability,
    staffId,
  ]);

  const therapistPrerequisitesReady =
    selectedServiceIds.length > 0 && Boolean(date) && Boolean(time);
  const eligibleAttendanceHint =
    attendanceHint && availableStaffIdSet.has(attendanceHint.staffId) ? attendanceHint : null;

  const slotIsAllowedByRules = useCallback(
    (slotTime: string, candidateMode: CrmBookingMode): boolean => {
      if (candidateMode === "home_service" && !bookingRules.homeServiceEnabled) return false;
      const slotMinutes = timeToMinutes(slotTime);
      const startMinutes = timeToMinutes(
        candidateMode === "home_service"
          ? bookingRules.homeServiceStartTime
          : bookingRules.inSpaStartTime
      );
      const endMinutes = timeToMinutes(
        candidateMode === "home_service"
          ? bookingRules.homeServiceEndTime
          : bookingRules.inSpaEndTime
      );
      return (
        slotMinutes !== null &&
        startMinutes !== null &&
        endMinutes !== null &&
        slotMinutes >= startMinutes &&
        slotMinutes <= endMinutes
      );
    },
    [bookingRules]
  );

  const savedRescheduleBaseline = useRef({
    date: initialDateValue,
    time: normalizeClockTime(initialTimeValue),
    notes: initialNotes.trim(),
    homeServiceAddress: initialHomeServiceAddress.trim(),
    homeServiceAccessNote: initialHomeServiceAccessNote.trim(),
    staffId: initialStaffId,
    resourceId: initialResourceId,
  });

  const dirty = useMemo(
    () =>
      mode !== initialMode ||
      selectedCustomer?.id !== initialCustomer?.id ||
      customerQuery !== seededCustomerQuery ||
      fullName !== (initialCustomer?.fullName ?? initialName) ||
      phone !== (initialCustomer?.phone ?? initialPhone) ||
      email !== (initialCustomer?.email ?? "") ||
      selectedServiceIds.length !== initialSelectedServiceIds.length ||
      selectedServiceIds.some((id, index) => id !== initialSelectedServiceIds[index]) ||
      additionalGuests.length > 0 ||
      Object.values(guestSelectedStaffIds).some(Boolean) ||
      Object.keys(lineQuotes).length > 0 ||
      date !== initialDateValue ||
      time !== initialTimeValue ||
      notes !== initialNotes ||
      homeServiceAddress !== initialHomeServiceAddress ||
      homeServicePlace !== null ||
      homeServiceBarangay !== "" ||
      homeServiceCity !== "" ||
      homeServiceAccessNote !== initialHomeServiceAccessNote ||
      paymentReceived ||
      paymentMethod !== "" ||
      staffId !== initialStaffId ||
      customerRequestedTherapist ||
      resourceId !== initialResourceId,
    [
      additionalGuests.length,
      customerQuery,
      customerRequestedTherapist,
      date,
      email,
      fullName,
      guestSelectedStaffIds,
      homeServiceAccessNote,
      homeServiceAddress,
      homeServiceBarangay,
      homeServiceCity,
      homeServicePlace,
      initialCustomer?.email,
      initialCustomer?.fullName,
      initialCustomer?.id,
      initialCustomer?.phone,
      initialDateValue,
      initialHomeServiceAccessNote,
      initialHomeServiceAddress,
      initialMode,
      initialName,
      initialNotes,
      initialPhone,
      initialResourceId,
      initialSelectedServiceIds,
      initialStaffId,
      initialTimeValue,
      lineQuotes,
      mode,
      notes,
      paymentMethod,
      paymentReceived,
      phone,
      resourceId,
      seededCustomerQuery,
      selectedCustomer?.id,
      selectedServiceIds,
      staffId,
      time,
    ]
  );

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    onGroupBookingChange?.(groupBooking);
  }, [groupBooking, onGroupBookingChange]);

  useEffect(() => {
    const guestArea = guestScrollRef.current;
    if (guestArea) guestArea.scrollTop = 0;
  }, [activeGuestId, additionalGuests.length]);

  useEffect(() => {
    if (!isHomeService && driverId) setDriverId("");
  }, [isHomeService, driverId]);

  // Saved home-service locations for existing customer
  useEffect(() => {
    const customerId = selectedCustomer?.id;
    if (!isHomeService || !customerId) {
      setSavedCustomerPlaces([]);
      return;
    }
    let cancelled = false;
    setSavedCustomerPlaces([]);
    void (async () => {
      try {
        const { createClient } = await import("@/lib/supabase/client");
        const supabase = createClient();
        const { data } = await supabase
          .from("bookings")
          .select("id, metadata, booking_date")
          .eq("customer_id", customerId)
          .eq("branch_id", branchId)
          .eq("delivery_type", "home_service")
          .order("booking_date", { ascending: false })
          .limit(10);
        if (cancelled || !data) return;

        const seen = new Set<string>();
        const places: SavedCustomerPlace[] = [];
        for (const row of data) {
          const meta = row.metadata;
          if (!meta || typeof meta !== "object" || Array.isArray(meta)) continue;
          const address = meta.home_service_address;
          if (!address || typeof address !== "object" || Array.isArray(address)) continue;
          const addr =
            typeof address.formatted_address === "string"
              ? address.formatted_address.trim()
              : typeof address.full_address === "string"
                ? address.full_address.trim()
                : "";
          const { lat, lng, place_id: placeId } = address;
          if (
            address.source !== "google_places" ||
            !addr ||
            typeof placeId !== "string" ||
            !placeId.trim() ||
            typeof lat !== "number" ||
            !Number.isFinite(lat) ||
            Math.abs(lat) > 90 ||
            typeof lng !== "number" ||
            !Number.isFinite(lng) ||
            Math.abs(lng) > 180
          ) {
            continue;
          }
          const addressComponents: SavedCustomerPlace["addressComponents"] = [];
          if (Array.isArray(address.address_components)) {
            for (const component of address.address_components) {
              if (!component || typeof component !== "object" || Array.isArray(component)) continue;
              if (
                typeof component.long_name !== "string" ||
                typeof component.short_name !== "string" ||
                !Array.isArray(component.types)
              ) {
                continue;
              }
              addressComponents.push({
                long_name: component.long_name,
                short_name: component.short_name,
                types: component.types.filter(
                  (value): value is string => typeof value === "string"
                ),
              });
            }
          }
          const norm = addr.toLowerCase();
          if (seen.has(norm)) continue;
          seen.add(norm);
          places.push({
            key: row.id,
            formattedAddress: addr,
            lat,
            lng,
            placeId,
            accessNote: typeof address.access_note === "string" ? address.access_note.trim() : "",
            addressComponents,
            mapUrl: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`,
          });
        }
        setSavedCustomerPlaces(places);
      } catch {
        // Ignore lookup error
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isHomeService, selectedCustomer?.id, branchId]);

  // Prospective home-service driver recommendations
  useEffect(() => {
    if (!isHomeService || isReschedule || !branchId || !date || !time) {
      setDriverRecommendations([]);
      setDriverFetchError("");
      return;
    }
    const parsedTime = parseBookingTime(time);
    if (!parsedTime.ok) return;

    const seq = ++driverRequestSeq.current;
    setDriverLoading(true);
    setDriverFetchError("");

    void getProspectiveDriverRecommendationsAction({
      branchId,
      bookingDate: date,
      startTime: parsedTime.value.canonicalTime,
      durationMinutes: Math.max(15, groupMaxDurationMinutes || 60),
      attendeeCount: groupBooking
        ? Math.max(1, confirmationGuests.length || attendeeDrafts.length)
        : 1,
    })
      .then((res) => {
        if (seq !== driverRequestSeq.current) return;
        if (res.success) {
          setDriverRecommendations(res.data.drivers);
        } else {
          setDriverRecommendations([]);
          setDriverFetchError(res.error);
        }
      })
      .catch(() => {
        if (seq !== driverRequestSeq.current) return;
        setDriverRecommendations([]);
        setDriverFetchError("Could not load driver availability right now.");
      })
      .finally(() => {
        if (seq === driverRequestSeq.current) setDriverLoading(false);
      });
  }, [
    isHomeService,
    isReschedule,
    branchId,
    date,
    time,
    groupMaxDurationMinutes,
    groupBooking,
    confirmationGuests.length,
    attendeeDrafts.length,
    homeServicePlace?.placeId,
  ]);

  // Primary guest CRM availability
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const id = window.setTimeout(() => {
      if (!therapistPrerequisitesReady) {
        setAvailableStaffIds([]);
        setProviderAvailability([]);
        setAvailableTimeSlots([]);
        setRoomSummary(null);
        setNextBestAlternatives([]);
        setTherapistAvailabilityStatus("idle");
        setTherapistAvailabilityMessage("");
        return;
      }

      setAvailableStaffIds([]);
      setProviderAvailability([]);
      setAvailableTimeSlots([]);
      setRoomSummary(null);
      setNextBestAlternatives([]);
      setTherapistAvailabilityStatus("loading");
      setTherapistAvailabilityMessage("");

      requestCrmAvailability({
        branchId,
        serviceIds: selectedServiceIds,
        serviceLines: selectedServiceIds.map((serviceId) => ({
          serviceId,
          requestedDurationMinutes:
            lineQuotes[`${firstAttendeeId}:${serviceId}`]?.selectedDurationMinutes ??
            savedLineRequests[`${firstAttendeeId}:${serviceId}`]?.requestedDurationMinutes,
          expectedQuoteVersion:
            lineQuotes[`${firstAttendeeId}:${serviceId}`]?.quoteVersion ??
            savedLineRequests[`${firstAttendeeId}:${serviceId}`]?.expectedQuoteVersion ??
            services.find((service) => service.id === serviceId)?.quoteVersion,
        })),
        date,
        time,
        excludeBookingId: rescheduleBookingId || undefined,
        bookingMode: mode,
        deliveryType: isHomeService ? "home_service" : "in_spa",
        allowPastStartTime: !isReschedule && allowPastStartTime,
        signal: controller.signal,
      })
        .then((result) => {
          if (!active || controller.signal.aborted) return;
          const nextAvailableStaffIds = Array.from(new Set(result.availableStaffIds ?? []));
          const nextProviders =
            result.providers ??
            staff.map((member) => ({
              staffId: member.id,
              fullName: member.name,
              nickname: member.nickname ?? null,
              checkedIn: false,
              checkedOut: false,
              scheduledForDay: nextAvailableStaffIds.includes(member.id),
              scheduledAtTime: nextAvailableStaffIds.includes(member.id),
              availableAtTime: nextAvailableStaffIds.includes(member.id),
              selectable: nextAvailableStaffIds.includes(member.id),
              recommended: false,
              scheduleStartTime: null,
              scheduleEndTime: null,
              serviceEndTime: null,
              operationalStartTime: null,
              operationalEndTime: null,
              overtimeMinutes: 0,
              operationalOvertimeMinutes: 0,
              operationalStartsBeforeShift: false,
              nextAvailableAt: null,
              reasonCode: nextAvailableStaffIds.includes(member.id)
                ? "scheduled_available_not_checked_in"
                : "not_scheduled_at_time",
              statusLabel: nextAvailableStaffIds.includes(member.id)
                ? "Scheduled · Available"
                : "Not available at this time",
              warning: null,
            }));
          const selectableProviders = nextProviders.filter((provider) => provider.selectable);
          setAvailableStaffIds(nextAvailableStaffIds);
          setProviderAvailability(nextProviders);
          setRoomSummary(result.roomSummary ?? null);
          setNextBestAlternatives(result.nextBestAlternatives ?? []);
          setAvailableTimeSlots(
            isPhoneFuture
              ? [
                  ...new Set(
                    (result.slots ?? [])
                      .filter(
                        (slot) =>
                          slot.available &&
                          (!staffId || slot.staff_id === staffId) &&
                          slotIsAllowedByRules(slot.slot_time, mode)
                      )
                      .map((slot) => slot.slot_time.slice(0, 5))
                  ),
                ].slice(0, 8)
              : []
          );
          setTherapistAvailabilityStatus(selectableProviders.length > 0 ? "ready" : "empty");
          setTherapistAvailabilityMessage(
            selectableProviders.length > 0 ? "" : (result.message ?? NO_SCHEDULED_THERAPIST_MESSAGE)
          );

          if (nextAvailableStaffIds.length > 0) {
            setFieldErrors((current) => ({ ...current, time: undefined }));
            setFormError("");
          }
        })
        .catch((error: unknown) => {
          if (!active || (error instanceof DOMException && error.name === "AbortError")) return;
          setAvailableStaffIds([]);
          setProviderAvailability([]);
          setAvailableTimeSlots([]);
          setRoomSummary(null);
          setNextBestAlternatives([]);
          setTherapistAvailabilityStatus("error");
          setTherapistAvailabilityMessage(
            error instanceof Error ? error.message : "Therapist availability could not be checked."
          );
        });
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(id);
      controller.abort();
    };
  }, [
    allowPastStartTime,
    branchId,
    date,
    firstAttendeeId,
    isHomeService,
    isReschedule,
    isPhoneFuture,
    lineQuotes,
    savedLineRequests,
    mode,
    rescheduleBookingId,
    selectedServiceIds,
    services,
    slotIsAllowedByRules,
    staff,
    staffId,
    therapistPrerequisitesReady,
    time,
  ]);

  // Active additional guest availability
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    if (!groupBooking || !date || !time) return;
    const guestsToCheck = additionalGuests.filter(
      (guest) => guest.id === activeGuestId && guest.serviceIds.length > 0
    );
    if (guestsToCheck.length === 0) return;

    const id = window.setTimeout(() => {
      setGuestAvailabilityPending(true);
      setGuestProviderAvailability({});
      Promise.all(
        guestsToCheck.map(async (guest) => {
          const result = await requestCrmAvailability({
            branchId,
            serviceIds: guest.serviceIds,
            serviceLines: guest.serviceIds.map((serviceId) => ({
              serviceId,
              requestedDurationMinutes:
                lineQuotes[`${guest.id}:${serviceId}`]?.selectedDurationMinutes ??
                savedLineRequests[`${guest.id}:${serviceId}`]?.requestedDurationMinutes,
              expectedQuoteVersion:
                lineQuotes[`${guest.id}:${serviceId}`]?.quoteVersion ??
                savedLineRequests[`${guest.id}:${serviceId}`]?.expectedQuoteVersion ??
                services.find((service) => service.id === serviceId)?.quoteVersion,
            })),
            date,
            time: guestStartTimes[guest.id] || time,
            excludeBookingId: rescheduleBookingId || undefined,
            bookingMode: mode,
            deliveryType: isHomeService ? "home_service" : "in_spa",
            allowPastStartTime: !isReschedule && allowPastStartTime,
            signal: controller.signal,
          });
          return [guest.id, result.providers ?? []] as const;
        })
      )
        .then((results) => {
          if (active && !controller.signal.aborted) {
            setGuestProviderAvailability(Object.fromEntries(results));
          }
        })
        .catch(() => {
          if (active && !controller.signal.aborted) {
            setGuestProviderAvailability({});
          }
        })
        .finally(() => {
          if (active && !controller.signal.aborted) {
            setGuestAvailabilityPending(false);
          }
        });
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(id);
      controller.abort();
    };
  }, [
    activeGuestId,
    additionalGuests,
    allowPastStartTime,
    guestStartTimes,
    branchId,
    date,
    groupBooking,
    isHomeService,
    isReschedule,
    lineQuotes,
    savedLineRequests,
    mode,
    rescheduleBookingId,
    services,
    time,
  ]);

  // Attendance queue suggestion for walk-in today
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const id = window.setTimeout(() => {
      if (!branchId || !date || controller.signal.aborted) return;
      if (mode !== "walkin" || date !== todayBranchYmd()) {
        setAttendanceHint(null);
        return;
      }
      getAttendanceQueueSuggestionAction({
        branchId,
        date,
        serviceIds: selectedServiceIds,
        serviceId: selectedServiceIds[0] ?? null,
      })
        .then((result) => {
          if (!active || controller.signal.aborted) return;
          setAttendanceHint(result.success ? result.suggestion : null);
        })
        .catch(() => {
          if (active && !controller.signal.aborted) setAttendanceHint(null);
        });
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(id);
      controller.abort();
    };
  }, [branchId, date, mode, selectedServiceIds]);

  // Customer search autocomplete (race-free via AbortController + active flag)
  useEffect(() => {
    const query = customerQuery.trim();
    if (query.length < 2 || customerDisplayName(selectedCustomer) === query) {
      return;
    }

    const controller = new AbortController();
    let active = true;
    const id = window.setTimeout(() => {
      fetch(`/api/customers/search?q=${encodeURIComponent(query)}`, {
        credentials: "same-origin",
        signal: controller.signal,
      })
        .then((response) => {
          if (!response.ok) throw new Error("Customer search unavailable.");
          return response.json();
        })
        .then((data: { customers?: CustomerSearchRow[] }) => {
          if (!active) return;
          setCustomerResults(
            (data.customers ?? []).map((customer) => ({
              id: customer.id,
              fullName: customer.full_name,
              phoneSuffix: customer.phone_suffix,
            }))
          );
          setCustomerSearchError("");
          setActiveCustomerIndex(-1);
        })
        .catch((error) => {
          if (active && !(error instanceof DOMException && error.name === "AbortError")) {
            setCustomerResults([]);
            setCustomerSearchError("Customer search unavailable. Try again.");
          }
        })
        .finally(() => {
          if (active) setSearchingCustomers(false);
        });
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(id);
      controller.abort();
    };
  }, [customerQuery, selectedCustomer, customerSearchRetry]);

  // Home service distance quote
  useEffect(() => {
    if (!isHomeService || !homeServicePlace) return;

    const controller = new AbortController();
    let active = true;
    const id = window.setTimeout(() => {
      setHomeServiceDistanceStatus("loading");
      setHomeServiceDistanceError("");

      fetch("/api/home-service/distance", {
        method: "POST",
        credentials: "same-origin",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          branchId,
          bookingType: "home_service",
          destination: {
            lat: homeServicePlace.lat,
            lng: homeServicePlace.lng,
          },
        }),
      })
        .then(async (response) => {
          const data = (await response.json()) as HomeServiceDistanceQuote | { error?: string };
          if (!response.ok) {
            throw new Error(
              "error" in data && data.error
                ? data.error
                : "Could not calculate home-service distance."
            );
          }
          if (!active) return;
          setHomeServiceDistanceQuote(data as HomeServiceDistanceQuote);
          setHomeServiceDistanceStatus("ready");
        })
        .catch((error: unknown) => {
          if (!active || (error instanceof DOMException && error.name === "AbortError")) return;
          setHomeServiceDistanceQuote(null);
          setHomeServiceDistanceStatus("error");
          setHomeServiceDistanceError(
            error instanceof Error ? error.message : "Could not calculate home-service distance."
          );
        });
    }, 0);

    return () => {
      active = false;
      window.clearTimeout(id);
      controller.abort();
    };
  }, [branchId, homeServicePlace, isHomeService]);

  const handleDurationChange = useCallback(
    (guestId: string, service: BookingServiceOption, quote: ServiceLineQuote) => {
      setLineQuotes((current) => ({
        ...current,
        [`${guestId}:${service.id}`]: quote,
      }));
      setResourceId("");
      setAvailableStaffIds([]);
      setProviderAvailability([]);
      setTherapistAvailabilityStatus("loading");
      setFormError("");
    },
    []
  );

  function changeMode(nextMode: CrmBookingMode) {
    if (nextMode === mode) return;
    const validServiceIds = selectedServiceIds.filter((id) => {
      const service = services.find((item) => item.id === id);
      return service ? serviceAvailableForMode(service, nextMode) : false;
    });
    const removedOrganizer = selectedServiceIds.length - validServiceIds.length;
    let removedGuests = 0;
    const nextGuests = additionalGuests.map((guest) => {
      const filtered = guest.serviceIds.filter((id) => {
        const service = services.find((item) => item.id === id);
        return service ? serviceAvailableForMode(service, nextMode) : false;
      });
      removedGuests += guest.serviceIds.length - filtered.length;
      return { ...guest, serviceIds: filtered };
    });
    const removedCount = removedOrganizer + removedGuests;

    setMode(nextMode);
    setLineQuotes({});
    setFieldErrors({});
    setFormError("");
    setFormDiagnostic(null);
    setSelectedServiceIds(validServiceIds);
    setAdditionalGuests(nextGuests);

    if (removedCount > 0) {
      setServiceModeNotice(
        validServiceIds.length === 0 && nextGuests.every((g) => g.serviceIds.length === 0)
          ? `Services were cleared because they are not available for ${nextMode === "home_service" ? "Home Service" : "in-spa"} bookings.`
          : `${removedCount} service${removedCount === 1 ? "" : "s"} removed because ${removedCount === 1 ? "it is" : "they are"} not available for ${nextMode === "home_service" ? "Home Service" : "in-spa"} bookings.`
      );
    } else {
      setServiceModeNotice("");
    }
    if (nextMode === "walkin") {
      setDate(todayBranchYmd());
      setTime(nextQuarterBranchTime());
    }
    setPaymentReceived(false);
    setPaymentMethod("");
    if (nextMode === "home_service") {
      setResourceId("");
      setResourceBedId("");
    }
  }

  function handleServiceSelectionChange(nextServiceIds: string[]) {
    setLineQuotes((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([key]) =>
            !key.startsWith(`${firstAttendeeId}:`) ||
            nextServiceIds.includes(key.slice(firstAttendeeId.length + 1))
        )
      )
    );
    setSelectedServiceIds(nextServiceIds);
    setServiceModeNotice("");
    setFieldErrors((current) => ({ ...current, service: undefined }));
  }

  function setGuestServiceIds(guestId: string, serviceIds: string[]) {
    if (guestId === firstAttendeeId) {
      handleServiceSelectionChange(serviceIds);
      return;
    }
    setLineQuotes((current) =>
      Object.fromEntries(
        Object.entries(current).filter(
          ([key]) =>
            !key.startsWith(`${guestId}:`) || serviceIds.includes(key.slice(guestId.length + 1))
        )
      )
    );
    setAdditionalGuests((current) =>
      current.map((guest) => (guest.id === guestId ? { ...guest, serviceIds } : guest))
    );
    setFieldErrors((current) => ({ ...current, service: undefined }));
  }

  function setGuestName(guestId: string, name: string) {
    setAdditionalGuests((current) =>
      current.map((guest) => (guest.id === guestId ? { ...guest, name } : guest))
    );
  }

  function addGuest() {
    const id = crypto.randomUUID();
    setAdditionalGuests((current) => [
      ...current,
      { id, name: "", isOrganizer: false, serviceIds: [] },
    ]);
    setActiveGuestId(customerRequestedTherapist ? firstAttendeeId : id);
    setResourceId("");
    setResourceBedId("");
    setFieldErrors((current) => ({ ...current, service: undefined, staffId: undefined }));
  }

  function removeGuest(id: string) {
    if (confirmedAttendeeIds.includes(id)) return;
    if (activeGuestId === id) {
      const nextActive = attendeeDrafts.find(
        (guest) => guest.id !== id && !confirmedAttendeeIds.includes(guest.id)
      );
      setActiveGuestId(nextActive?.id ?? firstAttendeeId);
    }
    setSummaryGuestPage(0);
    setLineQuotes((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${id}:`)))
    );
    setAdditionalGuests((current) => current.filter((guest) => guest.id !== id));
    setGuestSelectedStaffIds((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    setFieldErrors((current) => ({ ...current, service: undefined, staffId: undefined }));
  }

  function returnToSingleBooking() {
    if (confirmedAttendeeIds.length > 0) return;
    setActiveGuestId(firstAttendeeId);
    setSummaryGuestPage(0);
    setAdditionalGuests([]);
    setGuestSelectedStaffIds({});
    setLineQuotes((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([key]) => key.startsWith(`${firstAttendeeId}:`))
      )
    );
    setFieldErrors((current) => ({ ...current, staffId: undefined, service: undefined }));
  }

  function copyServicesToNextGuest(sourceId: string) {
    const sourceIndex = attendeeDrafts.findIndex((guest) => guest.id === sourceId);
    const source = attendeeDrafts[sourceIndex];
    const target = attendeeDrafts[sourceIndex + 1];
    if (!source || !target || source.serviceIds.length === 0) return;
    setAdditionalGuests((current) =>
      current.map((guest) =>
        guest.id === target.id ? { ...guest, serviceIds: [...source.serviceIds] } : guest
      )
    );
    setLineQuotes((current) => {
      const next = Object.fromEntries(
        Object.entries(current).filter(([key]) => !key.startsWith(`${target.id}:`))
      );
      for (const serviceId of source.serviceIds) {
        const quote = current[`${source.id}:${serviceId}`];
        if (quote) next[`${target.id}:${serviceId}`] = quote;
      }
      return next;
    });
  }

  function clearBookingGuests() {
    if (confirmedAttendeeIds.length > 0) return;
    setActiveGuestId(firstAttendeeId);
    setSummaryGuestPage(0);
    setSelectedServiceIds([]);
    setAdditionalGuests([]);
    setGuestSelectedStaffIds({});
    setLineQuotes({});
    setDurationEditorServiceByGuest({});
    setStaffId("");
    setTherapistSelectionMode("automatic");
    setCustomerRequestedTherapist(false);
    setResourceId("");
    setFieldErrors((current) => ({ ...current, service: undefined }));
  }

  async function selectCustomer(customer: CustomerSearchSuggestion) {
    const generation = ++selectionGeneration.current;
    setSearchingCustomers(false);
    setLoadingCustomerIdentity(true);
    setCustomerSearchOpen(false);
    setActiveCustomerIndex(-1);
    setCustomerSearchError("");
    try {
      const result = await getAdministrativeBookingCustomerPrefillAction({
        customerId: customer.id,
      });
      if (generation !== selectionGeneration.current) return;
      if (!result.ok || !result.customer || result.customer.id !== customer.id) {
        setCustomerSearchError("Customer could not be loaded. Try selecting again.");
        setCustomerSearchOpen(true);
        return;
      }
      const identity = result.customer;
      setSelectedCustomer(identity);
      setCustomerQuery(identity.fullName);
      setFullName(identity.fullName);
      setPhone(identity.phone);
      setEmail(identity.email ?? "");
      if (identity.email) setEmailExpanded(true);
      setCustomerResults([]);
      setFieldErrors((current) => ({
        ...current,
        customer: undefined,
        fullName: undefined,
        phone: undefined,
      }));
    } catch {
      if (generation === selectionGeneration.current) {
        setCustomerSearchError("Customer could not be loaded. Try selecting again.");
        setCustomerSearchOpen(true);
      }
    } finally {
      if (generation === selectionGeneration.current) setLoadingCustomerIdentity(false);
    }
  }

  function handleCustomerQueryChange(nextQuery: string) {
    ++selectionGeneration.current;
    setCustomerQuery(nextQuery);
    setFullName(nextQuery);
    setCustomerSearchOpen(nextQuery.trim().length >= 2);
    setActiveCustomerIndex(-1);
    setCustomerSearchError("");
    if (selectedCustomer) {
      setSelectedCustomer(null);
      setPhone("");
      setEmail("");
    }
    if (nextQuery.trim().length < 2) {
      setCustomerResults([]);
      setSearchingCustomers(false);
    } else {
      setCustomerResults([]);
      setSearchingCustomers(true);
    }
  }

  function chooseNewCustomerName() {
    ++selectionGeneration.current;
    setSelectedCustomer(null);
    setCustomerSearchOpen(false);
    setActiveCustomerIndex(-1);
    setCustomerSearchError("");
    setLoadingCustomerIdentity(false);
    setSearchingCustomers(false);
  }

  function clearSelectedCustomer() {
    ++selectionGeneration.current;
    setSelectedCustomer(null);
    setPhone("");
    setEmail("");
    setCustomerResults([]);
    setCustomerSearchOpen(true);
    setActiveCustomerIndex(-1);
    setSearchingCustomers(customerQuery.trim().length >= 2);
    setCustomerSearchRetry((current) => current + 1);
  }

  function handleHomeServicePlaceSelect(result: PlaceSelectResult | null) {
    const verified =
      result &&
      result.placeId.trim() &&
      result.formattedAddress.trim() &&
      Number.isFinite(result.lat) &&
      Math.abs(result.lat) <= 90 &&
      Number.isFinite(result.lng) &&
      Math.abs(result.lng) <= 180
        ? result
        : null;
    setHomeServicePlace(verified);
    setHomeServiceDistanceQuote(null);
    setHomeServiceDistanceStatus("idle");
    setHomeServiceDistanceError("");

    if (!verified) {
      setHomeServiceBarangay("");
      setHomeServiceCity("");
      if (result) {
        setFieldErrors((current) => ({
          ...current,
          homeServiceAddress: CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE,
        }));
      }
      return;
    }

    const { barangay, city } = getPlacesComponentsForResult(verified);
    setHomeServiceAddress(verified.formattedAddress);
    setHomeServiceBarangay(barangay);
    setHomeServiceCity(city);
    setFieldErrors((current) => ({ ...current, homeServiceAddress: undefined }));
  }

  function applySavedCustomerPlace(saved: SavedCustomerPlace) {
    const place: PlaceSelectResult = {
      placeId: saved.placeId,
      formattedAddress: saved.formattedAddress,
      lat: saved.lat,
      lng: saved.lng,
      mapUrl: saved.mapUrl,
      addressComponents: saved.addressComponents,
      source: "google_places",
    };
    setHomeServiceAddress(saved.formattedAddress);
    setHomeServiceAccessNote(saved.accessNote);
    setHomeServicePlace(place);
    const { barangay, city } = getPlacesComponentsForResult(place);
    setHomeServiceBarangay(barangay);
    setHomeServiceCity(city);
    setFieldErrors((current) => ({ ...current, homeServiceAddress: undefined }));
  }

  function clearHomeServiceLocation() {
    setHomeServiceAddress("");
    setHomeServicePlace(null);
    setHomeServiceBarangay("");
    setHomeServiceCity("");
    setHomeServiceAccessNote("");
    setHomeServiceDistanceQuote(null);
    setHomeServiceDistanceStatus("idle");
    setHomeServiceDistanceError("");
    setFieldErrors((current) => ({ ...current, homeServiceAddress: undefined }));
  }

  function applyAlternativeSuggestion(alt: CrmNextBestAlternative) {
    setTime(alt.startTime.slice(0, 5));
    if (!groupBooking && alt.staffId) {
      setStaffId(alt.staffId);
      setTherapistSelectionMode("manual");
    }
    if (!groupBooking && !isHomeService && alt.resourceId) {
      setResourceId(alt.resourceId);
    }
    setFieldErrors((current) => ({ ...current, time: undefined, staffId: undefined }));
    setFormError("");
    setFormDiagnostic(null);
  }

  function validate(): BookingFieldErrors {
    const nextErrors: BookingFieldErrors = {};
    if (
      Object.entries(savedLineRequests).some(
        ([key, line]) =>
          line.requestedDurationMinutes !== undefined &&
          !lineQuotes[key] &&
          confirmationGuests.some(
            (guest) =>
              key === `${guest.id}:${line.serviceId}` && guest.serviceIds.includes(line.serviceId)
          )
      )
    ) {
      nextErrors.service =
        "Review saved service durations and current prices before confirming. Your pending request remains saved.";
    }
    if (!fullName.trim()) nextErrors.fullName = "Enter the customer's name.";
    const isWalkIn = mode === "walkin";
    if (isWalkIn) {
      if (phone.trim() && phone.trim().length < 7) {
        nextErrors.phone = "Enter a valid phone number (at least 7 digits).";
      }
    } else if (!phone.trim()) {
      nextErrors.phone = isHomeService
        ? "Enter the customer's phone number for home service."
        : "Enter the customer's phone number.";
    } else if (phone.trim().length < 7) {
      nextErrors.phone = "Enter a valid phone number (at least 7 digits).";
    }

    if (selectedServiceIds.length === 0) {
      nextErrors.service = "Select at least one service.";
    } else if (
      rescheduleBookingId &&
      initialServiceId &&
      (selectedServiceIds.length !== 1 ||
        selectedServiceIds[0] !== initialServiceId ||
        additionalGuests.length > 0 ||
        Object.keys(lineQuotes).length > 0)
    ) {
      nextErrors.service =
        "Service or duration changes require financial adjustment and cannot be applied during a schedule update.";
    }

    if (groupBooking) {
      const missingGuestIndex = attendeeDrafts.findIndex(
        (guest, idx) => idx > 0 && guest.serviceIds.length === 0
      );
      if (missingGuestIndex > 0) {
        nextErrors.service = `Select at least one service for Guest ${missingGuestIndex + 1}.`;
      }
      const invalidNameGuest = additionalGuests.find(
        (guest) => (guest.name?.trim().length ?? 0) < 2
      );
      if (invalidNameGuest) {
        nextErrors.fullName = "Enter each guest's name (at least 2 characters).";
      }
    }

    if (!date) nextErrors.date = "Choose a valid date and time.";
    if (!time) nextErrors.time = "Choose a valid date and time.";

    if (groupBooking && confirmationGuests.length===0) nextErrors.service="Select at least one unconfirmed guest to confirm.";
    if (groupBooking && confirmationGuests.length > 1 && customerRequestedTherapist) {
      nextErrors.staffId =
        "Exact therapist allocation is unsupported for group bookings. Proceed with a non-guaranteed preference or return to single booking.";
    } else if (hasConsultationService && !staffId) {
      nextErrors.staffId = "Select a coordinating provider for this package.";
    } else if (!groupBooking && therapistSelectionMode === "manual" && !staffId) {
      nextErrors.staffId = "Choose an available therapist or select Automatic.";
    }

    if (isHomeService) {
      const addressUnchangedDuringReschedule =
        Boolean(rescheduleBookingId) &&
        Boolean(initialHomeServiceAddress.trim()) &&
        homeServiceAddress.trim() === initialHomeServiceAddress.trim();
      if (!homeServiceAddress.trim()) {
        nextErrors.homeServiceAddress = "Enter the complete home-service address.";
      } else if (!homeServicePlace && !addressUnchangedDuringReschedule) {
        nextErrors.homeServiceAddress = CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE;
      }
    }

    if (paymentReceived && !paymentMethod) {
      nextErrors.paymentMethod = "Please select a payment method.";
    }

    return nextErrors;
  }

  async function fetchCrmAvailability(
    availabilityDate: string,
    availabilityTime: string,
    candidateStaffId: string | null
  ): Promise<CrmAvailabilityResponse> {
    if (selectedServiceIds.length === 0 || !availabilityDate || !availabilityTime) {
      return { available: false, message: NO_SCHEDULED_THERAPIST_MESSAGE, slots: [] };
    }
    return requestCrmAvailability({
      branchId,
      serviceIds: selectedServiceIds,
      serviceLines: selectedServiceIds.map((serviceId) => ({
        serviceId,
        requestedDurationMinutes:
          lineQuotes[`${firstAttendeeId}:${serviceId}`]?.selectedDurationMinutes ??
          savedLineRequests[`${firstAttendeeId}:${serviceId}`]?.requestedDurationMinutes,
        expectedQuoteVersion:
          lineQuotes[`${firstAttendeeId}:${serviceId}`]?.quoteVersion ??
          savedLineRequests[`${firstAttendeeId}:${serviceId}`]?.expectedQuoteVersion ??
          services.find((service) => service.id === serviceId)?.quoteVersion,
      })),
      date: availabilityDate,
      time: availabilityTime,
      staffId: candidateStaffId || undefined,
      excludeBookingId: rescheduleBookingId || undefined,
      bookingMode: mode,
      deliveryType: isHomeService ? "home_service" : "in_spa",
      allowPastStartTime: !isReschedule && allowPastStartTime,
    });
  }

  async function chooseNextAvailable() {
    if (selectedServiceIds.length === 0) {
      setFieldErrors((current) => ({ ...current, service: "Select at least one service." }));
      return;
    }
    if (!date) {
      setFieldErrors((current) => ({ ...current, date: "Choose a valid date and time." }));
      return;
    }

    setLoadingNextSlot(true);
    setFormError("");
    try {
      const maxDaysToSearch = Math.min(14, Math.max(1, bookingRules.maxAdvanceBookingDays + 1));
      for (let offset = 0; offset < maxDaysToSearch; offset += 1) {
        const candidateDate = addDaysYmd(date, offset);
        const data = await fetchCrmAvailability(candidateDate, time || "00:00", staffId || null);
        const nextSlot = (data.slots ?? []).find(
          (slot) =>
            slot.available &&
            (!staffId || slot.staff_id === staffId) &&
            slotIsAllowedByRules(slot.slot_time, mode)
        );
        if (nextSlot) {
          setDate(candidateDate);
          setTime(nextSlot.slot_time.slice(0, 5));
          setFieldErrors((current) => ({ ...current, date: undefined, time: undefined }));
          return;
        }
      }
      setFieldErrors((current) => ({ ...current, time: NO_SCHEDULED_THERAPIST_MESSAGE }));
    } catch {
      setFormError("Unable to find the next available time. Choose a valid date and time.");
    } finally {
      setLoadingNextSlot(false);
    }
  }

  function buildBookingInputDraft() {
    return {
      ...pendingInput,
      branchId,
      ...(rebookedFromBookingId ? { rebookedFromBookingId } : {}),
      ...(rebookedGuestName ? { rebookedRecipientName: rebookedGuestName } : {}),
      ...(groupBooking ? {confirmAttendeeIds:confirmationGuests.map((guest)=>guest.id)}:{}),
      customerId: selectedCustomer?.id,
      serviceIds: groupBooking ? allSelectedServiceIds : selectedServiceIds,
      ...(!groupBooking && {
        serviceLines: selectedServiceIds.map((serviceId) => ({
          serviceId,
          requestedDurationMinutes:
            lineQuotes[`${firstAttendeeId}:${serviceId}`]?.selectedDurationMinutes ??
            savedLineRequests[`${firstAttendeeId}:${serviceId}`]?.requestedDurationMinutes,
          expectedQuoteVersion:
            lineQuotes[`${firstAttendeeId}:${serviceId}`]?.quoteVersion ??
            savedLineRequests[`${firstAttendeeId}:${serviceId}`]?.expectedQuoteVersion ??
            services.find((service) => service.id === serviceId)?.quoteVersion,
        })),
      }),
      ...(groupBooking && {
        bookingFor: "me_and_others" as const,
        attendees: attendeeDrafts.map((attendee) => confirmedAttendeeIds.includes(attendee.id)
          ? pendingInput!.attendees!.find((guest)=>guest.id===attendee.id)! : ({
          id: attendee.id,
          name: attendee.name?.trim() ?? "",
          isOrganizer: attendee.isOrganizer ?? false,
          serviceIds: attendee.serviceIds,
          staffId:
            (attendee.id === firstAttendeeId ? staffId : guestSelectedStaffIds[attendee.id]) ||
            undefined,
          resourceId: guestResourceIds[attendee.id] || undefined,
          resourceBedId: guestResourceBedIds[attendee.id] || undefined,
          startTime: guestStartTimes[attendee.id]
            ? normalizeClockTime(guestStartTimes[attendee.id]!)
            : undefined,
          serviceLines: attendee.serviceIds.map((serviceId) => ({
            serviceId,
            requestedDurationMinutes:
              lineQuotes[`${attendee.id}:${serviceId}`]?.selectedDurationMinutes ??
              savedLineRequests[`${attendee.id}:${serviceId}`]?.requestedDurationMinutes,
            expectedQuoteVersion:
              lineQuotes[`${attendee.id}:${serviceId}`]?.quoteVersion ??
              savedLineRequests[`${attendee.id}:${serviceId}`]?.expectedQuoteVersion ??
              services.find((service) => service.id === serviceId)?.quoteVersion,
          })),
        })),
      }),
      staffId: staffId || undefined,
      ...(isHomeService ? { driverId: driverArrangement === "manual" ? driverId || null : null, driverArrangement } : {}),
      customerRequestedTherapist: groupBooking
        ? false
        : Boolean(staffId && customerRequestedTherapist),
      resourceId: isHomeService || groupBooking ? undefined : resourceId || undefined,
      resourceBedId:
        isHomeService || groupBooking || !resourceId ? undefined : resourceBedId || undefined,
      date,
      startTime: normalizeClockTime(time),
      type: (isHomeService ? "home_service" : "walkin") as "home_service" | "walkin",
      deliveryType: (isHomeService ? "home_service" : "in_spa") as "home_service" | "in_spa",
      crmBookingMode: mode,
      markArrived: mode === "walkin",
      ...(!isReschedule && allowPastStartTime && date === todayBranchYmd()
        ? { allowPastStartTime: true }
        : {}),
      fullName: fullName.trim(),
      phone: phone.trim(),
      email: email.trim() || undefined,
      notes: notes.trim() || undefined,
      paymentReceived,
      paymentMethod: paymentReceived && paymentMethod ? paymentMethod : undefined,
      homeServiceAddress: isHomeService ? homeServiceAddress.trim() : undefined,
      homeServiceBarangay: isHomeService ? homeServiceBarangay.trim() || undefined : undefined,
      homeServiceCity: isHomeService ? homeServiceCity.trim() : undefined,
      homeServiceAccessNote: isHomeService ? homeServiceAccessNote.trim() || undefined : undefined,
      homeServiceLat: isHomeService ? homeServicePlace?.lat : undefined,
      homeServiceLng: isHomeService ? homeServicePlace?.lng : undefined,
      homeServicePlaceId: isHomeService ? homeServicePlace?.placeId : undefined,
      homeServiceFormattedAddress: isHomeService ? homeServicePlace?.formattedAddress : undefined,
      homeServiceAddressComponents: isHomeService ? homeServicePlace?.addressComponents : undefined,
      homeServiceMapUrl: isHomeService ? homeServicePlace?.mapUrl : undefined,
    };
  }

  const currentDraftFingerprint = JSON.stringify(buildBookingInputDraft());
  const availabilityDraftFingerprint = JSON.stringify([
    currentDraftFingerprint,
    guestSelectedStaffIds,
    rescheduleBookingId,
    rescheduleOrderId,
    loadingCustomerIdentity,
  ]);

  const committedAvailabilityDraft = useRef<string | null>(null);
  useLayoutEffect(() => {
    committedAvailabilityDraft.current = availabilityDraftFingerprint;
    return () => {
      committedAvailabilityDraft.current = null;
    };
  }, [availabilityDraftFingerprint]);

  const isDraftModifiedSinceSubmission = Boolean(
    unresolvedSubmission && unresolvedSubmission.fingerprint !== currentDraftFingerprint
  );

  function captureSubmissionSnapshot(): BookingDraftSnapshot {
    return {
      mode,
      selectedCustomer,
      fullName,
      phone,
      email,
      notes,
      date,
      time,
      staffId,
      customerRequestedTherapist,
      resourceId,
      paymentMethod,
      paymentReceived,
      selectedServiceIds,
      additionalGuests,
      lineQuotes,
      homeServiceAddress,
      homeServicePlace,
      homeServiceBarangay,
      homeServiceCity,
      homeServiceAccessNote,
    };
  }

  function restoreSubmittedDraft() {
    if (!unresolvedSubmission) return;
    const s = unresolvedSubmission.snapshot;
    setMode(s.mode);
    setSelectedCustomer(s.selectedCustomer);
    setFullName(s.fullName);
    setCustomerQuery(s.selectedCustomer?.fullName ?? s.fullName);
    setPhone(s.phone);
    setEmail(s.email);
    setNotes(s.notes);
    setDate(s.date);
    setTime(s.time);
    setStaffId(s.staffId);
    setTherapistSelectionMode(s.staffId ? "manual" : "automatic");
    setCustomerRequestedTherapist(s.customerRequestedTherapist);
    setResourceId(s.resourceId);
    setPaymentReceived(s.paymentReceived);
    setPaymentMethod(s.paymentMethod);
    setSelectedServiceIds(s.selectedServiceIds);
    setAdditionalGuests(s.additionalGuests);
    setLineQuotes(s.lineQuotes);
    setHomeServiceAddress(s.homeServiceAddress);
    setHomeServicePlace(s.homeServicePlace);
    setHomeServiceBarangay(s.homeServiceBarangay);
    setHomeServiceCity(s.homeServiceCity);
    setHomeServiceAccessNote(s.homeServiceAccessNote);
  }

  function clearUnresolvedSubmissionState() {
    submissionKey.current = null;
    setUnresolvedSubmission(null);
    setFormDiagnostic(null);
    setFormError("");
  }

  async function persistPendingDraft() {
    const result = await savePendingBookingRequestAction({
      requestId: pendingIdentity.current.id,
      expectedRevision: pendingIdentity.current.revision,
      input: buildBookingInputDraft(),
      dependencies: ["arrangement"],
    });
    if (result.ok) {
      pendingIdentity.current = { id: result.id, revision: result.revision };
      setPendingSaveMessage(
        "Request saved. It remains pending until its arrangements are confirmed."
      );
      emitWorkspaceDomainEvent({
        name: "booking.request_changed",
        branchId,
        payload: { requestId: result.id },
      });
    } else setPendingSaveMessage(result.message);
    return result;
  }

  async function savePendingRequest() {
    if (
      mutationInFlight.current || isReschedule || pendingDriverRetry ||
      unresolvedSubmission || loadingCustomerIdentity
    ) return;
    // Intake is not a payment receipt. Never silently discard a cashier's
    // explicit payment intent when switching to the arrangement queue.
    if (paymentReceived) {
      setPendingSaveMessage(
        "Client intake does not record payments. Confirm the booking to record payment, or clear the payment selection if no payment was collected."
      );
      return;
    }
    mutationInFlight.current = true;
    setFormError("");
    setFormDiagnostic(null);
    setIsSaving(true);
    try {
      const result = await persistPendingDraft();
      if (result.ok) {
        toast.success("Customer request saved");
        (props.onRequestSaved ?? onCancel)?.();
      } else toast.error(result.message);
    } catch {
      setPendingSaveMessage(
        "Save could not be verified. Keep this form open and retry the same request."
      );
    } finally {
      mutationInFlight.current = false;
      setIsSaving(false);
    }
  }

  async function submit() {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    try {
      await submitOnce();
    } finally {
      mutationInFlight.current = false;
    }
  }

  async function submitOnce() {
    if (isSaving || slotChecking || loadingCustomerIdentity || isDraftModifiedSinceSubmission) {
      mutationInFlight.current = false;
      return;
    }

    const nextErrors = validate();
    setFieldErrors(nextErrors);
    setFormError("");
    if (Object.values(nextErrors).some(Boolean)) {
      setFormDiagnostic({
        title: "Incomplete booking details",
        message: "Please complete the highlighted fields before saving.",
        correctiveAction: "Review and complete the highlighted fields above.",
        retrySafety: "safe",
      });
      const incompleteGuest = additionalGuests.find(
        (guest) => guest.serviceIds.length === 0 || (guest.name?.trim().length ?? 0) < 2
      );
      if (nextErrors.staffId && (customerRequestedTherapist || hasConsultationService)) {
        setActiveGuestId(firstAttendeeId);
      } else if (incompleteGuest) {
        setActiveGuestId(incompleteGuest.id);
      } else if (nextErrors.service) {
        setActiveGuestId(firstAttendeeId);
      }
      if (incompleteGuest && guestScrollRef.current) {
        guestScrollRef.current.scrollTop = guestScrollRef.current.scrollHeight;
      } else if (nextErrors.service && guestScrollRef.current) {
        guestScrollRef.current.scrollTop = 0;
      }
      mutationInFlight.current = false;
      return;
    }
    setFormDiagnostic(null);

    // Receive the request before allocation. A failed availability check cannot discard it.
    if (!isReschedule && !unresolvedSubmission) {
      try {
        const saved = await persistPendingDraft();
        if (!saved.ok) {
          setFormError(saved.message);
          return;
        }
      } catch {
        setFormError(
          "Request save could not be verified. Keep this form open and retry with the same request."
        );
        return;
      }
    }

    if (!allowPastStartTime && !groupBooking) {
      setSlotChecking(true);
      let availability: CrmAvailabilityResponse;
      try {
        availability = await fetchCrmAvailability(date, time, staffId || null);
      } catch {
        setSlotChecking(false);
        const message = "Unable to check CRM availability. Choose another time or try again.";
        setFieldErrors((current) => ({ ...current, time: message }));
        setFormError(message);
        setFormDiagnostic({
          title: "Availability check failed",
          message,
          field: "time",
          correctiveAction: "Check your network connection and select another time or try again.",
          retrySafety: "safe",
        });
        return;
      }
      setSlotChecking(false);
      if (!availability.available) {
        const message = availability.message ?? NO_SCHEDULED_THERAPIST_MESSAGE;
        setFieldErrors((current) => ({ ...current, time: message }));
        setFormError(message);
        setFormDiagnostic({
          title: "Time slot unavailable",
          message,
          field: "time",
          correctiveAction: "Choose another available time or select a different therapist.",
          retrySafety: "safe",
        });
        return;
      }
    } else if (!allowPastStartTime && groupBooking) {
      setSlotChecking(true);
      try {
        const guestResults = await Promise.all(
          confirmationGuests.map(async (attendee) => {
            const idx=attendeeDrafts.findIndex((guest)=>guest.id===attendee.id);
            const attendeeStaffId =
              idx === 0 ? staffId || undefined : guestSelectedStaffIds[attendee.id] || undefined;
            const res = await requestCrmAvailability({
              branchId,
              serviceIds: attendee.serviceIds,
              serviceLines: attendee.serviceIds.map((serviceId) => ({
                serviceId,
                requestedDurationMinutes:
                  lineQuotes[`${attendee.id}:${serviceId}`]?.selectedDurationMinutes ??
                  savedLineRequests[`${attendee.id}:${serviceId}`]?.requestedDurationMinutes,
                expectedQuoteVersion:
                  lineQuotes[`${attendee.id}:${serviceId}`]?.quoteVersion ??
                  savedLineRequests[`${attendee.id}:${serviceId}`]?.expectedQuoteVersion ??
                  services.find((service) => service.id === serviceId)?.quoteVersion,
              })),
              date,
              time: guestStartTimes[attendee.id] || time,
              staffId: attendeeStaffId,
              excludeBookingId: rescheduleBookingId || undefined,
              bookingMode: mode,
              deliveryType: isHomeService ? "home_service" : "in_spa",
              allowPastStartTime: !isReschedule && allowPastStartTime,
            });
            return { attendee, idx, res };
          })
        );
        const unavailableGuest = guestResults.find((item) => !item.res.available);
        if (unavailableGuest) {
          const guestLabel =
            unavailableGuest.attendee.name?.trim() ||
            (unavailableGuest.idx === 0 ? "Organizer" : `Guest ${unavailableGuest.idx + 1}`);
          const message =
            unavailableGuest.res.message ??
            `${guestLabel}'s selected services are not available at this time.`;
          setFieldErrors((current) => ({ ...current, time: message }));
          setFormError(message);
          setFormDiagnostic({
            title: "Group slot unavailable",
            message,
            field: "time",
            guestIndex: unavailableGuest.idx,
            guestName: guestLabel,
            correctiveAction: "Choose another time or adjust services for each guest.",
            retrySafety: "safe",
          });
          setSlotChecking(false);
          return;
        }
      } catch {
        setSlotChecking(false);
        const message = "Unable to check group CRM availability. Choose another time or try again.";
        setFieldErrors((current) => ({ ...current, time: message }));
        setFormError(message);
        setFormDiagnostic({
          title: "Availability check failed",
          message,
          field: "time",
          correctiveAction: "Check your network connection and try again.",
          retrySafety: "safe",
        });
        return;
      }
      setSlotChecking(false);
    }

    // Abort if form closed or draft changed during async availability check
    if (committedAvailabilityDraft.current === null) return;
    if (committedAvailabilityDraft.current !== availabilityDraftFingerprint) {
      const message =
        "Booking details changed while checking availability. Review your changes and press Save again.";
      setFormError(message);
      setFormDiagnostic({
        title: "Booking details changed",
        message,
        field: "general",
        correctiveAction:
          "Review the updated booking details and press Save to check availability again.",
        retrySafety: "safe",
      });
      return;
    }

    setIsSaving(true);
    try {
      if (rescheduleBookingId) {
        const baseline = savedRescheduleBaseline.current;
        const normalizedTime = normalizeClockTime(time);
        const trimmedNotes = notes.trim();
        const trimmedAddress = homeServiceAddress.trim();
        const trimmedAccessNote = homeServiceAccessNote.trim();

        const therapistChanged = Boolean(staffId) && staffId !== baseline.staffId;
        const roomChanged = !isHomeService && resourceId !== baseline.resourceId;
        const addressChanged =
          isHomeService &&
          (trimmedAddress !== baseline.homeServiceAddress ||
            trimmedAccessNote !== baseline.homeServiceAccessNote ||
            Boolean(homeServicePlace));
        const scheduleOrAssignmentChanged =
          date !== baseline.date ||
          normalizedTime !== baseline.time ||
          therapistChanged ||
          roomChanged ||
          addressChanged;
        const noteChanged = trimmedNotes !== baseline.notes;

        if (scheduleOrAssignmentChanged || noteChanged) {
          const rescheduleResult = await rescheduleBookingAction({
            bookingId: rescheduleBookingId,
            date,
            startTime: normalizedTime,
            note: trimmedNotes || undefined,
            customerNotes: trimmedNotes,
            expected: {
              date: baseline.date,
              startTime: baseline.time,
              staffId: baseline.staffId || null,
              resourceId: baseline.resourceId || null,
              notes: baseline.notes,
            },
            ...(therapistChanged ? { therapistId: staffId, overrideReason: "other" } : {}),
            ...(roomChanged ? { resourceId: resourceId || null } : {}),
            homeServiceAddress: isHomeService ? trimmedAddress : undefined,
            homeServiceAccessNote: isHomeService ? trimmedAccessNote || undefined : undefined,
            homeServicePlaceId: homeServicePlace?.placeId,
            homeServiceFormattedAddress: homeServicePlace?.formattedAddress,
            homeServiceLat: homeServicePlace?.lat,
            homeServiceLng: homeServicePlace?.lng,
            homeServiceMapUrl: homeServicePlace?.mapUrl,
            homeServiceAddressComponents: homeServicePlace?.addressComponents,
          });

          if (!rescheduleResult.success) {
            const message =
              rescheduleResult.error || "Could not reschedule booking. Please try again.";
            setFormError(message);
            toast.error("Reschedule failed", { description: message });
            return;
          }

          baseline.date = date;
          baseline.time = normalizedTime;
          baseline.homeServiceAddress = trimmedAddress;
          baseline.homeServiceAccessNote = trimmedAccessNote;
          if (therapistChanged) baseline.staffId = staffId;
          if (roomChanged) baseline.resourceId = resourceId;
          baseline.notes = trimmedNotes;
        }

        notifyBookingsChanged();
        if (onSuccess) {
          onSuccess({
            bookingId: rescheduleBookingId,
            date,
            mode,
            customerId: selectedCustomer?.id,
            isHomeService,
          });
        } else {
          toast.success("Booking updated successfully", {
            description: "The booking schedule has been updated.",
          });
          if (onCancel) {
            onCancel();
          } else if (successBehavior === "redirect") {
            const params = new URLSearchParams({ date, bookingId: rescheduleBookingId });
            router.push(`/crm/bookings?${params.toString()}`);
          }
        }
        return;
      }

      if (pendingDriverRetry) return;

      if (isHomeService && driverId && selectedDriverUnavailable) {
        const conflictMsg =
          selectedDriverRec?.warnings[0] ??
          "Selected driver has a schedule or transport conflict for this time. Choose another driver or Assign later.";
        setFieldErrors((current) => ({ ...current, driverId: conflictMsg }));
        setFormError(conflictMsg);
        return;
      }

      const bookingInput = buildBookingInputDraft();
      const fingerprint = currentDraftFingerprint;
      if (unresolvedSubmission) {
        submissionKey.current = {
          fingerprint: unresolvedSubmission.fingerprint,
          key: unresolvedSubmission.key,
        };
      } else if (submissionKey.current?.fingerprint !== fingerprint) {
        submissionKey.current = { fingerprint, key: crypto.randomUUID() };
      }
      const activeSubmissionKey = submissionKey.current.key;

      const result = await createInhouseBookingMultiAction({
        ...bookingInput,
        idempotencyKey: activeSubmissionKey,
        ...(rebookedFromBookingId ? { rebookedFromBookingId } : {}),
        ...(rebookedGuestName ? { rebookedRecipientName: rebookedGuestName } : {}),
        ...(pendingIdentity.current.revision > 0
          ? {
              pendingRequestId: pendingIdentity.current.id,
              pendingRequestRevision: pendingIdentity.current.revision,
            }
          : {}),
      });

      if (!result.ok) {
        const message = result.message || "Could not save booking. Please try again.";
        const fallbackErrors = mapServerErrorToFieldErrors(message);
        const nextFieldErrors = { ...fallbackErrors };
        if (result.field && result.field !== "general") {
          nextFieldErrors[result.field as keyof BookingFieldErrors] = message;
        }
        setFieldErrors(nextFieldErrors);
        setFormError(message);
        setFormDiagnostic({
          title: result.title ?? "Booking could not be saved",
          message,
          correctiveAction:
            result.correctiveAction ??
            "Review the details above and choose an available alternative.",
          field: result.field,
          guestIndex: result.guestIndex,
          guestName: result.guestName,
          serviceName: result.serviceName,
          target:
            result.guestName && result.serviceName
              ? `${result.guestName} — ${result.serviceName}`
              : (result.guestName ?? result.serviceName),
          retrySafety: result.retrySafety ?? "safe",
        });
        toast.error(result.title ?? "Booking not saved", { description: message });

        if (result.retrySafety === "verify_first") {
          setUnresolvedSubmission({
            key: activeSubmissionKey,
            fingerprint,
            snapshot: captureSubmissionSnapshot(),
          });
        } else {
          setUnresolvedSubmission(null);
        }

        if (result.guestIndex !== undefined && guestScrollRef.current) {
          guestScrollRef.current.scrollTop =
            result.guestIndex > 0 ? guestScrollRef.current.scrollHeight : 0;
        }
        return;
      }

      submissionKey.current = null;
      setUnresolvedSubmission(null);
      if (result.requestRevision) pendingIdentity.current.revision = result.requestRevision;
      if (result.remainingAttendeeIds) {
        const remainingSet = new Set(result.remainingAttendeeIds);
        const newlyConfirmed = attendeeDrafts
          .map((guest) => guest.id)
          .filter((id) => !remainingSet.has(id));
        if (newlyConfirmed.length > 0) {
          setExtraConfirmedAttendeeIds((current) => [...new Set([...current, ...newlyConfirmed])]);
          setSelectedConfirmationIds(null);
          if (result.remainingAttendeeIds[0]) {
            setActiveGuestId(result.remainingAttendeeIds[0]);
          }
        }
      }
      emitWorkspaceDomainEvent({
        name: "booking.created",
        branchId,
        payload: {
          bookingId: result.bookingId,
          bookingIds: result.serviceLineIds ?? [result.bookingId],
          orderId: result.orderId,
          deliveryType: isHomeService ? "home_service" : "in_spa",
        },
      });

      if (result.driverAssignmentStatus === "attention_required") {
        setFormError("");
        setFormDiagnostic(null);
        setPendingDriverRetry({
          bookingId: result.bookingId,
          orderId: result.orderId ?? null,
          serviceLineIds: result.serviceLineIds ?? [result.bookingId],
          errorMessage:
            result.driverAssignmentError ??
            "Driver assignment could not be confirmed automatically.",
          retrying: false,
        });
        onSuccess?.({
          bookingId: result.bookingId,
          date,
          mode,
          customerId: selectedCustomer?.id,
          isHomeService,
          warning: result.warning,
          driverId: null,
          driverAssignmentStatus: "attention_required",
          driverAssignmentError: result.driverAssignmentError ?? null,
        });
        return;
      }

      if (onSuccess) {
        onSuccess({
          bookingId: result.bookingId,
          date,
          mode,
          customerId: selectedCustomer?.id,
          isHomeService,
          warning: result.warning,
          driverId: result.driverId ?? null,
          driverAssignmentStatus: result.driverAssignmentStatus,
          driverAssignmentError: result.driverAssignmentError ?? null,
        });
      } else {
        toast.success("Booking saved", {
          description: result.warning ?? "The booking is now in the CRM workspace.",
        });
        if (successBehavior === "redirect") {
          const params = new URLSearchParams({ date, bookingId: result.bookingId });
          router.push(`/crm/bookings?${params.toString()}`);
        }
      }
    } catch {
      const message = "The request may have reached the server, but confirmation was interrupted.";
      if (submissionKey.current) {
        setUnresolvedSubmission({
          key: submissionKey.current.key,
          fingerprint: submissionKey.current.fingerprint,
          snapshot: captureSubmissionSnapshot(),
        });
      }
      setFormError(message);
      setFormDiagnostic({
        title: "Booking confirmation could not be verified",
        message,
        correctiveAction:
          "Check existing bookings or refresh before attempting to submit again to prevent duplicate bookings.",
        field: "general",
        retrySafety: "verify_first",
      });
      toast.error("Confirmation unverified", { description: message });
    } finally {
      setIsSaving(false);
    }
  }

  async function retryDriverAssignment() {
    if (!pendingDriverRetry || pendingDriverRetry.retrying || !driverId) return;
    setPendingDriverRetry((prev) => (prev ? { ...prev, retrying: true } : prev));
    try {
      const assignRes = await assignBookingDriverAction({
        bookingId: pendingDriverRetry.bookingId,
        bookingIds: pendingDriverRetry.serviceLineIds,
        driverId,
        applyToGroupOrder: true,
        expectedDriverId: null,
        requestId: crypto.randomUUID(),
      });
      if (!assignRes.success) {
        const msg = assignRes.error ?? "Driver assignment could not be completed.";
        setPendingDriverRetry((prev) =>
          prev ? { ...prev, retrying: false, errorMessage: msg } : prev
        );
        toast.error("Driver assignment still needs attention", { description: msg });
        return;
      }
      const savedBookingId = pendingDriverRetry.bookingId;
      setPendingDriverRetry(null);
      notifyBookingsChanged();
      if (onSuccess) {
        onSuccess({
          bookingId: savedBookingId,
          date,
          mode,
          customerId: selectedCustomer?.id,
          isHomeService,
          driverId,
          driverAssignmentStatus: "assigned",
        });
      } else {
        toast.success("Driver assigned", {
          description: "Booking and home-service driver dispatch are confirmed.",
        });
        if (successBehavior === "redirect") {
          const params = new URLSearchParams({ date, bookingId: savedBookingId });
          router.push(`/crm/bookings?${params.toString()}`);
        }
      }
    } catch (retryErr) {
      setPendingDriverRetry((prev) =>
        prev
          ? {
              ...prev,
              retrying: false,
              errorMessage: retryErr instanceof Error ? retryErr.message : "Driver retry failed.",
            }
          : prev
      );
    }
  }

  function assignDriverLater() {
    if (!pendingDriverRetry) return;
    const savedBookingId = pendingDriverRetry.bookingId;
    setPendingDriverRetry(null);
    if (onSuccess) {
      onSuccess({
        bookingId: savedBookingId,
        date,
        mode,
        customerId: selectedCustomer?.id,
        isHomeService,
        driverId: null,
        driverAssignmentStatus: "unassigned",
      });
    } else if (onCancel) {
      onCancel();
    } else if (successBehavior === "redirect") {
      const params = new URLSearchParams({ date, bookingId: savedBookingId });
      router.push(`/crm/bookings?${params.toString()}`);
    }
  }

  function handleCancel() {
    if (onCancel) {
      onCancel();
    } else {
      router.push("/crm/bookings");
    }
  }

  const serviceSummaryLabel =
    selectedServices.length === 0
      ? "Not selected"
      : `${selectedServices.length} service${selectedServices.length === 1 ? "" : "s"} · ${formatDurationLabel(totalDurationMinutes)} · ₱${totalPrice.toLocaleString("en-PH")}`;

  const intakeFirst =
    !isReschedule && !props.pendingRequest && !unresolvedSubmission && !pendingDriverRetry;

  return {
    intakeFirst,
    confirmedAttendeeIds,confirmationGuests,setConfirmationGuestChecked,
    driverArrangement,setDriverArrangement,
    savePendingRequest,
    pendingSaveMessage,
    guestStartTimes,
    setGuestStartTimes,
    guestResourceIds,
    setGuestResourceIds,
    guestResourceBedIds,
    setGuestResourceBedIds,
    setGuestSelectedStaffIds,
    // Context & identity
    formId,
    branchId,
    branchName,
    services,
    staff,
    resources,
    rescheduleBookingId,
    rescheduleOrderId,
    isReschedule,
    initialMode,
    mode,
    isPhoneFuture,
    isHomeService,
    changeMode,

    // Customer
    selectedCustomer,
    customerQuery,
    customerResults,
    searchingCustomers,
    customerSearchOpen,
    setCustomerSearchOpen,
    customerSearchError,
    setCustomerSearchError,
    setSearchingCustomers,
    setCustomerSearchRetry,
    activeCustomerIndex,
    setActiveCustomerIndex,
    loadingCustomerIdentity,
    fullName,
    phone,
    setPhone,
    email,
    setEmail,
    notes,
    setNotes,
    emailExpanded,
    setEmailExpanded,
    selectCustomer,
    handleCustomerQueryChange,
    chooseNewCustomerName,
    clearSelectedCustomer,

    // Home Service
    homeServiceAddress,
    setHomeServiceAddress,
    homeServicePlace,
    homeServiceAccessNote,
    setHomeServiceAccessNote,
    placesStatus,
    setPlacesStatus,
    homeServiceDistanceStatus,
    homeServiceDistanceError,
    homeServiceDistanceQuote,
    savedCustomerPlaces,
    handleHomeServicePlaceSelect,
    applySavedCustomerPlace,
    clearHomeServiceLocation,

    // Guests & Services
    firstAttendeeId,
    additionalGuests,
    activeGuestId,
    setActiveGuestId,
    attendeeDrafts,
    groupBooking,
    eligibleServices,
    selectedServiceIds,
    selectedQuotedServices,
    totalDurationMinutes,
    totalPrice,
    groupTotalPrice,
    serviceSummaryLabel,
    hasConsultationService,
    lineQuotes,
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

    // Schedule, Therapist, Room & Driver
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
    selectedStaff,
    selectedResource,
    selectedBed,
    providerAvailability,
    guestProviderAvailability,
    guestAvailabilityPending,
    guestSelectedStaffIds,
    provisionalGuestStaff,
    effectiveProviderAvailability,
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
    selectedDriverRec,
    selectedDriverUnavailable,

    // Summary & Payment
    summaryGuestPage,
    setSummaryGuestPage,
    visibleSummaryPage,
    paymentReceived,
    setPaymentReceived,
    paymentMethod,
    setPaymentMethod,

    // Errors & Submission
    rebookedFromBookingId,
    rebookedGuestName,
    fieldErrors,
    setFieldErrors,
    formError,
    formDiagnostic,
    isSaving,
    slotChecking,
    unresolvedSubmission,
    isDraftModifiedSinceSubmission,
    pendingDriverRetry,
    submit,
    restoreSubmittedDraft,
    clearUnresolvedSubmissionState,
    retryDriverAssignment,
    assignDriverLater,
    handleCancel,
  };
}

export type BookingModalStateHandle = ReturnType<typeof useBookingModalState>;
