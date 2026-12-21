"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Home,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Plus,
  Search,
  Trash2,
  User,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { notifyBookingsChanged } from "@/lib/bookings/bookings-client-events";
import { emitWorkspaceDomainEvent } from "@/components/features/dashboard/workspace-domain-events";
import {
  computeManilaSessionTimestamps,
  getBranchRecentPastStartTime,
  getBranchWalkInDefaults,
  parseBookingTime,
} from "@/lib/bookings/booking-clock-time";
import {
  decodeRoomBedValue,
  encodeRoomBedValue,
  supportsPerBedSelection,
  type BookingResourceBed,
} from "@/lib/bookings/booking-room-beds";
import { createInhouseBookingMultiAction } from "@/lib/actions/inhouse-booking";
import { assignBookingDriverAction } from "@/lib/actions/driver-actions";
import { getProspectiveDriverRecommendationsAction } from "@/lib/actions/assignment-recommendations";
import type { ScoredStaff } from "@/lib/assignments/recommendation-engine";
import {
  rescheduleBookingAction,
  updateBookingNotesAction,
} from "@/app/(dashboard)/crm/bookings/actions";
import { getAdministrativeBookingCustomerPrefillAction } from "@/lib/actions/administrative-booking";
import { getAttendanceQueueSuggestionAction } from "@/lib/actions/attendance-queue";
import {
  getBarangayFromGooglePlace,
  getCityFromGooglePlace,
} from "@/lib/location/google-address-components";
import { cn, formatCurrency } from "@/lib/utils";
import {
  PlacesAutocomplete,
  type PlaceSelectResult,
  type GoogleAddressComponent,
  type PlacesAutocompleteStatus,
} from "@/components/public/places-autocomplete";
import {
  QuickBookingServiceSelector,
  formatServiceDuration,
} from "@/components/features/bookings/quick-booking-service-selector";
import { InlineServiceDurationButtons } from "@/components/features/bookings/inline-service-duration-dropdown";
import type { ServiceLineQuote } from "@/lib/services/service-line-quote";
import { WorkspaceNotice } from "@/components/features/crm/shared/crm-workspace-primitives";
import type { BranchBookingRules } from "@/lib/validations/booking-rules";
import type { BookingOrderAttendeeInput } from "@/lib/bookings/booking-order-contract";
import { isConsultationOnlyService } from "@/lib/bookings/consultation-only-service";

export type QuickBookingMode = "walkin" | "phone" | "standard_future" | "home_service";

export type QuickBookingServiceOption = {
  id: string;
  name: string;
  price: number;
  durationMinutes: number;
  durationPolicy?: "fixed" | "extendable";
  quoteVersion?: string;
  durationAdjusted?: boolean;
  availableInSpa: boolean;
  availableHomeService: boolean;
  description?: string | null;
  imageUrl?: string | null;
  fallbackImageUrl?: string | null;
  categoryId?: string | null;
  categoryName?: string | null;
};

export type QuickBookingStaffOption = {
  id: string;
  name: string;
  nickname?: string | null;
  serviceIds: string[];
};

export type QuickBookingResourceOption = {
  id: string;
  name: string;
  type?: string | null;
  capacity?: number | null;
  eligibleServiceIds?: string[];
  beds?: BookingResourceBed[];
};

export type QuickBookingCustomerOption = {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
};

type QuickBookingFormProps = {
  branchId: string;
  branchName: string;
  bookingRules: Pick<
    BranchBookingRules,
    | "inSpaStartTime"
    | "inSpaEndTime"
    | "homeServiceEnabled"
    | "homeServiceStartTime"
    | "homeServiceEndTime"
    | "maxAdvanceBookingDays"
  >;
  initialMode: QuickBookingMode;
  initialCustomer?: QuickBookingCustomerOption | null;
  initialName?: string;
  initialPhone?: string;
  initialServiceId?: string;
  initialStaffId?: string;
  initialDriverId?: string;
  initialResourceId?: string;
  initialDate?: string;
  initialTime?: string;
  initialNotes?: string;
  initialHomeServiceAddress?: string;
  initialHomeServiceAccessNote?: string;
  rescheduleBookingId?: string;
  rescheduleOrderId?: string | null;
  services: QuickBookingServiceOption[];
  staff: QuickBookingStaffOption[];
  resources: QuickBookingResourceOption[];
  successBehavior?: "redirect" | "stay";
  onCancel?: () => void;
  onSuccess?: (result: {
    bookingId: string;
    date: string;
    mode: QuickBookingMode;
    customerId?: string;
    isHomeService: boolean;
    warning?: string;
    driverId?: string | null;
    driverAssignmentStatus?: "assigned" | "attention_required" | "unassigned";
    driverAssignmentError?: string | null;
  }) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onGroupBookingChange?: (groupBooking: boolean) => void;
};

type CustomerSearchRow = {
  id: string;
  full_name: string;
  phone_suffix: string;
};

type CustomerSuggestion = { id: string; fullName: string; phoneSuffix: string };

type SlotRow = {
  staff_id: string;
  slot_time: string;
  available: boolean;
};

type CrmProviderAvailability = {
  staffId: string;
  fullName: string;
  nickname: string | null;
  checkedIn: boolean;
  checkedOut: boolean;
  scheduledForDay: boolean;
  scheduledAtTime: boolean;
  availableAtTime: boolean;
  selectable: boolean;
  recommended: boolean;
  scheduleStartTime: string | null;
  scheduleEndTime: string | null;
  serviceEndTime?: string | null;
  operationalStartTime?: string | null;
  operationalEndTime?: string | null;
  overtimeMinutes?: number;
  operationalOvertimeMinutes?: number;
  operationalStartsBeforeShift?: boolean;
  nextAvailableAt: string | null;
  reasonCode: string;
  statusLabel: string;
  warning: string | null;
};

type CrmAvailabilityResponse = {
  available: boolean;
  message?: string | null;
  warning?: string | null;
  reasonCode?: string | null;
  slots?: SlotRow[];
  availableStaffIds?: string[];
  providers?: CrmProviderAvailability[];
};

type TherapistAvailabilityStatus = "idle" | "loading" | "ready" | "empty" | "error";

type HomeServiceDistanceQuote = {
  distanceKm: number;
  distanceSource: "google_driving" | "haversine_estimate";
  freeKm: number;
  extraKm: number;
  feePerExtraKm: number;
  travelFee: number;
  warning?: string;
};

type FieldErrors = Partial<
  Record<
    | "customer"
    | "fullName"
    | "phone"
    | "service"
    | "staffId"
    | "driverId"
    | "date"
    | "time"
    | "homeServiceAddress"
    | "paymentMethod",
    string
  >
>;

const MODES: Array<{
  value: QuickBookingMode;
  label: string;
  shortDesc: string;
}> = [
  { value: "walkin", label: "Walk-in", shortDesc: "Now · In branch" },
  { value: "phone", label: "Phone / Future", shortDesc: "Scheduled" },
  { value: "home_service", label: "Home Service", shortDesc: "Outcall" },
];

const CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE =
  "Select a verified address from the dropdown so travel distance can be calculated.";

const NO_SCHEDULED_THERAPIST_MESSAGE =
  "No qualified therapist can start at this exact time. Try another time or review staff schedules.";

function todayYmd(): string {
  return getBranchWalkInDefaults().date;
}

function nextQuarterTime(): string {
  return getBranchWalkInDefaults().time.slice(0, 5);
}

function normalizeTime(time: string): string {
  const parsed = parseBookingTime(time);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value.canonicalTime;
}

function addDaysYmd(value: string, days: number): string {
  const [year = 0, month = 1, day = 1] = value.split("-").map(Number);
  const next = new Date(year, month - 1, day + days);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(
    next.getDate()
  ).padStart(2, "0")}`;
}

function timeToMinutes(time: string): number | null {
  const [hourRaw, minuteRaw] = time.split(":");
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  return hour * 60 + minute;
}

function customerName(customer: QuickBookingCustomerOption | null): string {
  return customer?.fullName.trim() || "";
}

function serviceAvailableForMode(
  service: QuickBookingServiceOption,
  mode: QuickBookingMode
): boolean {
  return mode === "home_service" ? service.availableHomeService : service.availableInSpa;
}

function formatAttendanceTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatBookingClock(value: string | null | undefined): string {
  if (!value) return "--";
  const parsed = parseBookingTime(value);
  return parsed.ok ? parsed.value.displayTime : value.slice(0, 5);
}

function formatDistanceKm(distanceKm: number): string {
  return `${distanceKm.toFixed(1)} km`;
}

function mapServerErrorToFields(message: string): FieldErrors {
  const normalized = message.toLowerCase();
  if (normalized.includes("customer")) return { customer: message };
  if (normalized.includes("phone")) return { phone: message };
  if (
    normalized.includes("coordinating provider") ||
    normalized.includes("provider") ||
    normalized.includes("therapist")
  ) {
    return { staffId: message };
  }
  if (normalized.includes("service")) return { service: message };
  if (normalized.includes("date") || normalized.includes("time") || normalized.includes("slot")) {
    return { time: message };
  }
  if (normalized.includes("address") || normalized.includes("home-service")) {
    return { homeServiceAddress: message };
  }
  if (normalized.includes("payment")) return { paymentMethod: message };
  return {};
}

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
  bookingMode: QuickBookingMode;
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
      time: normalizeTime(params.time),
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

export function QuickBookingForm({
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
  services,
  staff,
  resources,
  successBehavior = "redirect",
  onCancel,
  onSuccess,
  onDirtyChange,
  onGroupBookingChange,
}: QuickBookingFormProps) {
  const router = useRouter();
  const formId = useId();
  const [initialDateValue] = useState(() => initialDate ?? todayYmd());
  const [initialTimeValue] = useState(() =>
    initialTime ? initialTime.slice(0, 5) : nextQuarterTime()
  );
  const seededCustomerQuery = initialCustomer?.fullName || initialName || "";
  const [mode, setMode] = useState<QuickBookingMode>(initialMode);
  const isPhoneFuture = mode === "phone" || mode === "standard_future";
  const [selectedCustomer, setSelectedCustomer] = useState<QuickBookingCustomerOption | null>(
    initialCustomer
  );
  const [customerQuery, setCustomerQuery] = useState(seededCustomerQuery);
  const [customerResults, setCustomerResults] = useState<CustomerSuggestion[]>([]);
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
  const [selectedServiceIds, setSelectedServiceIds] = useState<string[]>(() =>
    initialServiceId ? [initialServiceId] : []
  );
  const [lineQuotes, setLineQuotes] = useState<Record<string, ServiceLineQuote>>({});
  const [firstAttendeeId] = useState(() => crypto.randomUUID());
  const [additionalGuests, setAdditionalGuests] = useState<BookingOrderAttendeeInput[]>([]);
  const [activeGuestId, setActiveGuestId] = useState(firstAttendeeId);
  const [durationEditorServiceByGuest, setDurationEditorServiceByGuest] = useState<
    Record<string, string>
  >({});
  const [summaryGuestPage, setSummaryGuestPage] = useState(0);
  const guestScrollRef = useRef<HTMLDivElement>(null);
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
  const visibleSummaryPage = Math.min(summaryGuestPage, Math.ceil(attendeeDrafts.length / 2) - 1);
  const allSelectedServiceIds = [
    ...new Set(attendeeDrafts.flatMap((attendee) => attendee.serviceIds)),
  ];
  const [serviceModeNotice, setServiceModeNotice] = useState("");
  const [date, setDate] = useState(initialDateValue);
  const [time, setTime] = useState(initialTimeValue);
  const [allowPastStartTime, setAllowPastStartTime] = useState(false);
  const scheduledTimeBeforeRetroactiveRef = useRef(initialTimeValue);
  const [notes, setNotes] = useState(initialNotes);
  const [homeServiceAddress, setHomeServiceAddress] = useState(initialHomeServiceAddress);
  const [homeServicePlace, setHomeServicePlace] = useState<PlaceSelectResult | null>(null);
  const [homeServiceBarangay, setHomeServiceBarangay] = useState("");
  const [homeServiceCity, setHomeServiceCity] = useState("");
  const [homeServiceAccessNote, setHomeServiceAccessNote] = useState(initialHomeServiceAccessNote);
  const [placesStatus, setPlacesStatus] = useState<PlacesAutocompleteStatus>("idle");
  const [homeServiceDistanceStatus, setHomeServiceDistanceStatus] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [homeServiceDistanceError, setHomeServiceDistanceError] = useState("");
  const [homeServiceDistanceQuote, setHomeServiceDistanceQuote] =
    useState<HomeServiceDistanceQuote | null>(null);
  const [paymentReceived, setPaymentReceived] = useState(false);
  const submissionKey = useRef<{ fingerprint: string; key: string } | null>(null);
  const [unresolvedSubmission, setUnresolvedSubmission] = useState<{
    key: string;
    fingerprint: string;
    snapshot: {
      mode: QuickBookingMode;
      selectedCustomer: QuickBookingCustomerOption | null;
      fullName: string;
      phone: string;
      email: string;
      notes: string;
      date: string;
      time: string;
      staffId: string;
      customerRequestedTherapist: boolean;
      resourceId: string;
      paymentMethod: "cash" | "gcash" | "maya" | "card" | "";
      paymentReceived: boolean;
      selectedServiceIds: string[];
      additionalGuests: BookingOrderAttendeeInput[];
      lineQuotes: Record<string, ServiceLineQuote>;
      homeServiceAddress: string;
      homeServicePlace: PlaceSelectResult | null;
      homeServiceBarangay: string;
      homeServiceCity: string;
      homeServiceAccessNote: string;
    };
  } | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "gcash" | "maya" | "card" | "">("");
  const [staffId, setStaffId] = useState(initialStaffId);
  const [therapistSelectionMode, setTherapistSelectionMode] = useState<"automatic" | "manual">(
    initialStaffId ? "manual" : "automatic"
  );
  const [customerRequestedTherapist, setCustomerRequestedTherapist] = useState(false);
  const [resourceId, setResourceId] = useState(initialResourceId);
  const [resourceBedId, setResourceBedId] = useState("");
  const [moreOpen, setMoreOpen] = useState(Boolean(initialCustomer?.email));
  const [attendanceHint, setAttendanceHint] = useState<{
    staffId: string;
    fullName: string;
    nickname: string | null;
    queuePosition: number;
    checkedInAt: string | null;
  } | null>(null);
  const [, setLoadingAttendanceHint] = useState(false);
  const [availableStaffIds, setAvailableStaffIds] = useState<string[]>([]);
  const [providerAvailability, setProviderAvailability] = useState<CrmProviderAvailability[]>([]);
  const [guestProviderAvailability, setGuestProviderAvailability] = useState<
    Record<string, CrmProviderAvailability[]>
  >({});
  const [guestAvailabilityPending, setGuestAvailabilityPending] = useState(false);
  const [guestSelectedStaffIds, setGuestSelectedStaffIds] = useState<Record<string, string>>({});
  const [availableTimeSlots, setAvailableTimeSlots] = useState<string[]>([]);
  const [therapistAvailabilityStatus, setTherapistAvailabilityStatus] =
    useState<TherapistAvailabilityStatus>("idle");
  const [therapistAvailabilityMessage, setTherapistAvailabilityMessage] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState("");
  const [formDiagnostic, setFormDiagnostic] = useState<{
    title: string;
    message: string;
    correctiveAction?: string;
    field?: string;
    guestIndex?: number;
    guestName?: string;
    serviceName?: string;
    target?: string;
    retrySafety?: "safe" | "verify_first" | "do_not_retry";
  } | null>(null);
  const [loadingNextSlot, setLoadingNextSlot] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [slotChecking, setSlotChecking] = useState(false);
  const [driverId, setDriverId] = useState(initialDriverId ?? "");
  const [driverRecommendations, setDriverRecommendations] = useState<ScoredStaff[]>([]);
  const [driverLoading, setDriverLoading] = useState(false);
  const [driverFetchError, setDriverFetchError] = useState("");
  const [pendingDriverRetry, setPendingDriverRetry] = useState<{
    bookingId: string;
    orderId: string | null;
    serviceLineIds: string[];
    errorMessage: string;
    retrying: boolean;
  } | null>(null);
  const driverRequestSeq = useRef(0);

  useEffect(() => {
    if (additionalGuests.length === 0) return;
    const guestArea = guestScrollRef.current;
    if (guestArea) guestArea.scrollTop = guestArea.scrollHeight;
  }, [additionalGuests.length]);

  const handleDurationChange = (
    guestId: string,
    service: QuickBookingServiceOption,
    quote: ServiceLineQuote
  ) => {
    setLineQuotes((current) => ({
      ...current,
      [`${guestId}:${service.id}`]: quote,
    }));
    setResourceId("");
    setAvailableStaffIds([]);
    setProviderAvailability([]);
    setTherapistAvailabilityStatus("loading");
    setFormError("");
  };

  const isHomeService = mode === "home_service";
  const [savedCustomerPlaces, setSavedCustomerPlaces] = useState<
    Array<{
      key: string;
      formattedAddress: string;
      lat: number;
      lng: number;
      placeId: string;
      accessNote: string;
      addressComponents: GoogleAddressComponent[];
      mapUrl: string;
    }>
  >([]);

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
        const places: Array<{
          key: string;
          formattedAddress: string;
          lat: number;
          lng: number;
          placeId: string;
          accessNote: string;
          addressComponents: GoogleAddressComponent[];
          mapUrl: string;
        }> = [];
        for (const row of data) {
          const metadata = row.metadata;
          if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) continue;
          const address = metadata.home_service_address;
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
          )
            continue;
          const addressComponents: GoogleAddressComponent[] = [];
          if (Array.isArray(address.address_components)) {
            for (const component of address.address_components) {
              if (!component || typeof component !== "object" || Array.isArray(component)) continue;
              if (
                typeof component.long_name !== "string" ||
                typeof component.short_name !== "string" ||
                !Array.isArray(component.types)
              )
                continue;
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
        // Ignore lookup failure
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isHomeService, selectedCustomer?.id, branchId]);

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
        .filter((service): service is QuickBookingServiceOption => Boolean(service)),
    [selectedServiceIds, services]
  );
  const quotedService = (
    guestId: string,
    service: QuickBookingServiceOption
  ): QuickBookingServiceOption => {
    const quote = lineQuotes[`${guestId}:${service.id}`];
    return quote
      ? {
          ...service,
          durationMinutes: quote.selectedDurationMinutes,
          price: quote.calculatedPrice,
          durationAdjusted: quote.selectedDurationMinutes !== service.durationMinutes,
        }
      : service;
  };
  const selectedQuotedServices = selectedServices.map((service) =>
    quotedService(firstAttendeeId, service)
  );
  const selectedServiceCount = selectedServices.length;
  const totalDurationMinutes = selectedQuotedServices.reduce(
    (sum, service) => sum + service.durationMinutes,
    0
  );
  const totalPrice = selectedQuotedServices.reduce((sum, service) => sum + service.price, 0);
  const groupServices = groupBooking
    ? attendeeDrafts.flatMap((attendee) =>
        attendee.serviceIds
          .map((id) => services.find((service) => service.id === id))
          .filter((service): service is QuickBookingServiceOption => Boolean(service))
          .map((service) => quotedService(attendee.id, service))
      )
    : selectedQuotedServices;
  const groupTotalPrice = groupServices.reduce((sum, service) => sum + service.price, 0);
  const hasConsultationService = groupServices.some((service) =>
    isConsultationOnlyService({
      name: service.name,
      categoryName: service.categoryName,
    })
  );
  const serviceSummaryLabel =
    selectedServiceCount === 0
      ? "Not selected"
      : `${selectedServiceCount} service${selectedServiceCount === 1 ? "" : "s"} · ${formatServiceDuration(totalDurationMinutes)} · ${formatCurrency(totalPrice)}`;
  const selectedStaff = staff.find((member) => member.id === staffId) ?? null;
  const selectedResource = resources.find((resource) => resource.id === resourceId) ?? null;

  const groupMaxDurationMinutes = useMemo(() => {
    if (!groupBooking) return totalDurationMinutes > 0 ? totalDurationMinutes : 60;
    const durations = attendeeDrafts.map((attendee) =>
      attendee.serviceIds.reduce((sum, id) => {
        const svc = services.find((service) => service.id === id);
        if (!svc) return sum;
        const quote = lineQuotes[`${attendee.id}:${id}`];
        return sum + (quote?.selectedDurationMinutes ?? svc.durationMinutes);
      }, 0)
    );
    return Math.max(...durations, 60);
  }, [attendeeDrafts, groupBooking, lineQuotes, services, totalDurationMinutes]);

  useEffect(() => {
    if (!isHomeService && driverId) {
      setDriverId("");
    }
  }, [isHomeService, driverId]);

  useEffect(() => {
    if (!isHomeService || rescheduleBookingId || !branchId || !date || !time) {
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
      attendeeCount: groupBooking ? Math.max(1, attendeeDrafts.length) : 1,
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
    rescheduleBookingId,
    branchId,
    date,
    time,
    groupMaxDurationMinutes,
    groupBooking,
    attendeeDrafts.length,
    homeServicePlace?.placeId,
  ]);

  const selectedDriverRec = useMemo(
    () => (driverId ? (driverRecommendations.find((d) => d.staffId === driverId) ?? null) : null),
    [driverId, driverRecommendations]
  );
  const selectedDriverUnavailable = Boolean(
    driverId && !driverLoading && selectedDriverRec && selectedDriverRec.status === "unavailable"
  );
  const providerCandidates = useMemo(() => staff, [staff]);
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
  const provisionalGuestStaff = new Map<string, CrmProviderAvailability>();
  const reservedGuestStaffIds = new Set<string>();
  for (const attendee of attendeeDrafts) {
    const providers =
      attendee.id === firstAttendeeId
        ? providerAvailability
        : (guestProviderAvailability[attendee.id] ?? []);
    const exactId = attendee.id === firstAttendeeId ? staffId : guestSelectedStaffIds[attendee.id];
    const provisional = exactId
      ? providers.find((provider) => provider.staffId === exactId && provider.selectable)
      : (providers.find(
          (provider) =>
            provider.selectable &&
            provider.recommended &&
            !reservedGuestStaffIds.has(provider.staffId)
        ) ??
        providers.find(
          (provider) => provider.selectable && !reservedGuestStaffIds.has(provider.staffId)
        ));
    if (provisional) {
      provisionalGuestStaff.set(attendee.id, provisional);
      reservedGuestStaffIds.add(provisional.staffId);
    }
  }
  const therapistPrerequisitesReady =
    selectedServiceIds.length > 0 && Boolean(date) && Boolean(time);
  const eligibleAttendanceHint =
    attendanceHint && availableStaffIdSet.has(attendanceHint.staffId) ? attendanceHint : null;
  const slotIsAllowedByRules = useCallback(
    (slotTime: string, candidateMode: QuickBookingMode): boolean => {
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
    time: normalizeTime(initialTimeValue),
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
      customerQuery,
      date,
      email,
      fullName,
      homeServiceAddress,
      homeServiceAccessNote,
      homeServiceBarangay,
      homeServiceCity,
      homeServicePlace,
      initialCustomer,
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
      mode,
      notes,
      paymentMethod,
      paymentReceived,
      phone,
      resourceId,
      selectedCustomer,
      selectedServiceIds,
      additionalGuests,
      guestSelectedStaffIds,
      lineQuotes,
      seededCustomerQuery,
      staffId,
      customerRequestedTherapist,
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
    const controller = new AbortController();
    const id = window.setTimeout(() => {
      if (!therapistPrerequisitesReady) {
        setAvailableStaffIds([]);
        setProviderAvailability([]);
        setAvailableTimeSlots([]);
        setTherapistAvailabilityStatus("idle");
        setTherapistAvailabilityMessage("");
        return;
      }

      setAvailableStaffIds([]);
      setProviderAvailability([]);
      setAvailableTimeSlots([]);
      setTherapistAvailabilityStatus("loading");
      setTherapistAvailabilityMessage("");

      requestCrmAvailability({
        branchId,
        serviceIds: selectedServiceIds,
        serviceLines: selectedServiceIds.map((serviceId) => ({
          serviceId,
          requestedDurationMinutes:
            lineQuotes[`${firstAttendeeId}:${serviceId}`]?.selectedDurationMinutes,
          expectedQuoteVersion:
            lineQuotes[`${firstAttendeeId}:${serviceId}`]?.quoteVersion ??
            services.find((service) => service.id === serviceId)?.quoteVersion,
        })),
        date,
        time,
        excludeBookingId: rescheduleBookingId || undefined,
        bookingMode: mode,
        deliveryType: isHomeService ? "home_service" : "in_spa",
        allowPastStartTime: !rescheduleBookingId && allowPastStartTime,
        signal: controller.signal,
      })
        .then((result) => {
          if (controller.signal.aborted) return;
          const nextAvailableStaffIds = Array.from(new Set(result.availableStaffIds ?? []));
          const nextProviders =
            result.providers ??
            providerCandidates.map((member) => ({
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
          if (error instanceof DOMException && error.name === "AbortError") return;
          setAvailableStaffIds([]);
          setProviderAvailability([]);
          setAvailableTimeSlots([]);
          setTherapistAvailabilityStatus("error");
          setTherapistAvailabilityMessage(
            error instanceof Error ? error.message : "Therapist availability could not be checked."
          );
        });
    }, 250);

    return () => {
      window.clearTimeout(id);
      controller.abort();
    };
  }, [
    allowPastStartTime,
    branchId,
    date,
    isHomeService,
    isPhoneFuture,
    mode,
    rescheduleBookingId,
    selectedServiceIds,
    providerCandidates,
    staff,
    staffId,
    therapistPrerequisitesReady,
    time,
    lineQuotes,
    firstAttendeeId,
    services,
    slotIsAllowedByRules,
  ]);

  useEffect(() => {
    const controller = new AbortController();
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
                lineQuotes[`${guest.id}:${serviceId}`]?.selectedDurationMinutes,
              expectedQuoteVersion:
                lineQuotes[`${guest.id}:${serviceId}`]?.quoteVersion ??
                services.find((service) => service.id === serviceId)?.quoteVersion,
            })),
            date,
            time,
            excludeBookingId: rescheduleBookingId || undefined,
            bookingMode: mode,
            deliveryType: isHomeService ? "home_service" : "in_spa",
            allowPastStartTime: !rescheduleBookingId && allowPastStartTime,
            signal: controller.signal,
          });
          return [guest.id, result.providers ?? []] as const;
        })
      )
        .then((results) => {
          if (!controller.signal.aborted) setGuestProviderAvailability(Object.fromEntries(results));
        })
        .catch(() => {
          if (!controller.signal.aborted) setGuestProviderAvailability({});
        })
        .finally(() => {
          if (!controller.signal.aborted) setGuestAvailabilityPending(false);
        });
    }, 250);
    return () => {
      window.clearTimeout(id);
      controller.abort();
    };
  }, [
    additionalGuests,
    activeGuestId,
    allowPastStartTime,
    branchId,
    date,
    time,
    mode,
    isHomeService,
    lineQuotes,
    rescheduleBookingId,
    services,
    groupBooking,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    const id = window.setTimeout(() => {
      if (!branchId || !date || controller.signal.aborted) return;
      if (mode !== "walkin" || date !== todayYmd()) {
        setAttendanceHint(null);
        setLoadingAttendanceHint(false);
        return;
      }
      setLoadingAttendanceHint(true);
      getAttendanceQueueSuggestionAction({
        branchId,
        date,
        serviceIds: selectedServiceIds,
        serviceId: selectedServiceIds[0] ?? null,
      })
        .then((result) => {
          if (controller.signal.aborted) return;
          setAttendanceHint(result.success ? result.suggestion : null);
        })
        .catch(() => {
          if (!controller.signal.aborted) setAttendanceHint(null);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoadingAttendanceHint(false);
        });
    }, 250);

    return () => {
      window.clearTimeout(id);
      controller.abort();
    };
  }, [branchId, date, mode, selectedServiceIds]);

  useEffect(() => {
    const query = customerQuery.trim();
    if (query.length < 2 || customerName(selectedCustomer) === query) {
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

  useEffect(() => {
    if (!isHomeService || !homeServicePlace) return;

    const controller = new AbortController();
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
          setHomeServiceDistanceQuote(data as HomeServiceDistanceQuote);
          setHomeServiceDistanceStatus("ready");
        })
        .catch((error: unknown) => {
          if (error instanceof DOMException && error.name === "AbortError") return;
          setHomeServiceDistanceQuote(null);
          setHomeServiceDistanceStatus("error");
          setHomeServiceDistanceError(
            error instanceof Error ? error.message : "Could not calculate home-service distance."
          );
        });
    }, 0);

    return () => {
      window.clearTimeout(id);
      controller.abort();
    };
  }, [branchId, homeServicePlace, isHomeService]);

  function changeMode(nextMode: QuickBookingMode) {
    if (nextMode === mode) return;
    const validServiceIds = selectedServiceIds.filter((id) => {
      const service = services.find((item) => item.id === id);
      return service ? serviceAvailableForMode(service, nextMode) : false;
    });
    const removedCount = selectedServiceIds.length - validServiceIds.length;
    setMode(nextMode);
    setLineQuotes({});
    setFieldErrors({});
    setFormError("");
    setSelectedServiceIds(validServiceIds);
    setAdditionalGuests((current) =>
      current.map((guest) => ({
        ...guest,
        serviceIds: guest.serviceIds.filter((id) => {
          const service = services.find((item) => item.id === id);
          return service ? serviceAvailableForMode(service, nextMode) : false;
        }),
      }))
    );
    if (removedCount > 0) {
      setServiceModeNotice(
        validServiceIds.length === 0
          ? `Services were cleared because they are not available for ${nextMode === "home_service" ? "Home Service" : "in-spa"} bookings.`
          : `${removedCount} service${removedCount === 1 ? "" : "s"} removed because ${removedCount === 1 ? "it is" : "they are"} not available for ${nextMode === "home_service" ? "Home Service" : "in-spa"} bookings.`
      );
    } else {
      setServiceModeNotice("");
    }
    if (nextMode === "walkin") {
      setDate(todayYmd());
      setTime(nextQuarterTime());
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

  function addGuest() {
    const id = crypto.randomUUID();
    setAdditionalGuests((current) => [
      ...current,
      {
        id,
        name: "",
        isOrganizer: false,
        serviceIds: [],
      },
    ]);
    setActiveGuestId(customerRequestedTherapist ? firstAttendeeId : id);
    setResourceId("");
    setFieldErrors((current) => ({ ...current, service: undefined, staffId: undefined }));
  }

  function removeGuest(id: string) {
    if (activeGuestId === id) setActiveGuestId(firstAttendeeId);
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

  async function selectCustomer(customer: CustomerSuggestion) {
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
      if (identity.email) setMoreOpen(true);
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
      if (result)
        setFieldErrors((current) => ({
          ...current,
          homeServiceAddress: CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE,
        }));
      return;
    }

    setHomeServiceAddress(verified.formattedAddress);
    setHomeServiceBarangay(getBarangayFromGooglePlace(verified));
    setHomeServiceCity(getCityFromGooglePlace(verified));
    setFieldErrors((current) => ({
      ...current,
      homeServiceAddress: undefined,
    }));
  }

  function validate(): FieldErrors {
    const nextErrors: FieldErrors = {};
    if (!fullName.trim()) nextErrors.fullName = "Enter the customer's name.";
    const isWalkIn = mode === "walkin";
    if (isWalkIn) {
      if (phone.trim() && phone.trim().length < 7) {
        nextErrors.phone = "Enter a valid phone number (at least 7 digits).";
      }
    } else {
      if (!phone.trim()) {
        nextErrors.phone = isHomeService
          ? "Enter the customer's phone number for home service."
          : "Enter the customer's phone number.";
      } else if (phone.trim().length < 7) {
        nextErrors.phone = "Enter a valid phone number (at least 7 digits).";
      }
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
    if (groupBooking && customerRequestedTherapist) {
      nextErrors.staffId =
        "Exact therapist allocation is unsupported for group bookings. Proceed with a non-guaranteed preference after customer agreement, or return to single booking.";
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

      setFieldErrors((current) => ({
        ...current,
        time: NO_SCHEDULED_THERAPIST_MESSAGE,
      }));
    } catch {
      setFormError("Unable to find the next available time. Choose a valid date and time.");
    } finally {
      setLoadingNextSlot(false);
    }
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
          lineQuotes[`${firstAttendeeId}:${serviceId}`]?.selectedDurationMinutes,
        expectedQuoteVersion:
          lineQuotes[`${firstAttendeeId}:${serviceId}`]?.quoteVersion ??
          services.find((service) => service.id === serviceId)?.quoteVersion,
      })),
      date: availabilityDate,
      time: availabilityTime,
      staffId: candidateStaffId || undefined,
      excludeBookingId: rescheduleBookingId || undefined,
      bookingMode: mode,
      deliveryType: isHomeService ? "home_service" : "in_spa",
      allowPastStartTime: !rescheduleBookingId && allowPastStartTime,
    });
  }

  const toggleAlreadyStartedBooking = useCallback(
    (enabled: boolean, prefillPastTime?: string) => {
      if (enabled) {
        if (!allowPastStartTime) {
          scheduledTimeBeforeRetroactiveRef.current = time;
        }
        const candidate = prefillPastTime?.trim() || time;
        const alreadyInPast =
          Boolean(candidate) &&
          date === todayYmd() &&
          Boolean(
            computeManilaSessionTimestamps({
              date,
              startTime: normalizeTime(candidate),
              durationMinutes: 60,
            })?.hasStarted
          );
        const nextTime = prefillPastTime?.trim()
          ? prefillPastTime.trim()
          : alreadyInPast
            ? candidate
            : getBranchRecentPastStartTime(15);
        setDate(todayYmd());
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
    if (rescheduleBookingId || !allowPastStartTime || date !== todayYmd() || !time) {
      return null;
    }
    return computeManilaSessionTimestamps({
      date,
      startTime: normalizeTime(time),
      durationMinutes: Math.max(1, totalDurationMinutes || 60),
    });
  }, [allowPastStartTime, date, rescheduleBookingId, time, totalDurationMinutes]);

  function buildBookingInputDraft() {
    return {
      branchId,
      customerId: selectedCustomer?.id,
      serviceIds: groupBooking ? allSelectedServiceIds : selectedServiceIds,
      ...(!groupBooking && {
        serviceLines: selectedServiceIds.map((serviceId) => ({
          serviceId,
          requestedDurationMinutes:
            lineQuotes[`${firstAttendeeId}:${serviceId}`]?.selectedDurationMinutes,
          expectedQuoteVersion:
            lineQuotes[`${firstAttendeeId}:${serviceId}`]?.quoteVersion ??
            services.find((service) => service.id === serviceId)?.quoteVersion,
        })),
      }),
      ...(groupBooking && {
        bookingFor: "me_and_others" as const,
        attendees: attendeeDrafts.map((attendee) => ({
          id: attendee.id,
          name: attendee.name?.trim() ?? "",
          isOrganizer: attendee.isOrganizer ?? false,
          serviceIds: attendee.serviceIds,
          serviceLines: attendee.serviceIds.map((serviceId) => ({
            serviceId,
            requestedDurationMinutes:
              lineQuotes[`${attendee.id}:${serviceId}`]?.selectedDurationMinutes,
            expectedQuoteVersion:
              lineQuotes[`${attendee.id}:${serviceId}`]?.quoteVersion ??
              services.find((service) => service.id === serviceId)?.quoteVersion,
          })),
        })),
      }),
      staffId: staffId || undefined,
      ...(isHomeService ? { driverId: driverId || null } : {}),
      customerRequestedTherapist: groupBooking
        ? false
        : Boolean(staffId && customerRequestedTherapist),
      resourceId: isHomeService || groupBooking ? undefined : resourceId || undefined,
      resourceBedId:
        isHomeService || groupBooking || !resourceId ? undefined : resourceBedId || undefined,
      date,
      startTime: normalizeTime(time),
      type: isHomeService ? "home_service" : "walkin",
      deliveryType: isHomeService ? "home_service" : "in_spa",
      crmBookingMode: mode,
      markArrived: mode === "walkin",
      ...(!rescheduleBookingId && allowPastStartTime && date === todayYmd()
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

  function captureSubmissionSnapshot() {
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

  async function submit() {
    if (isSaving || slotChecking || loadingCustomerIdentity || isDraftModifiedSinceSubmission)
      return;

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
      return;
    }
    setFormDiagnostic(null);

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
          attendeeDrafts.map(async (attendee, idx) => {
            const attendeeStaffId =
              idx === 0 ? staffId || undefined : guestSelectedStaffIds[attendee.id] || undefined;
            const res = await requestCrmAvailability({
              branchId,
              serviceIds: attendee.serviceIds,
              serviceLines: attendee.serviceIds.map((serviceId) => ({
                serviceId,
                requestedDurationMinutes:
                  lineQuotes[`${attendee.id}:${serviceId}`]?.selectedDurationMinutes,
                expectedQuoteVersion:
                  lineQuotes[`${attendee.id}:${serviceId}`]?.quoteVersion ??
                  services.find((service) => service.id === serviceId)?.quoteVersion,
              })),
              date,
              time,
              staffId: attendeeStaffId,
              excludeBookingId: rescheduleBookingId || undefined,
              bookingMode: mode,
              deliveryType: isHomeService ? "home_service" : "in_spa",
              allowPastStartTime: !rescheduleBookingId && allowPastStartTime,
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
        const normalizedTime = normalizeTime(time);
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

        if (scheduleOrAssignmentChanged || !noteChanged) {
          const rescheduleResult = await rescheduleBookingAction({
            bookingId: rescheduleBookingId,
            date,
            startTime: normalizedTime,
            note: trimmedNotes || undefined,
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
        }

        if (noteChanged) {
          const notesRes = await updateBookingNotesAction({
            bookingId: rescheduleBookingId,
            notes: trimmedNotes,
          });
          if (!notesRes.success) {
            if (scheduleOrAssignmentChanged) {
              notifyBookingsChanged();
            }
            const message = notesRes.error || "Could not save booking notes.";
            setFormError(message);
            toast.error("Notes update failed", { description: message });
            return;
          }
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
            const params = new URLSearchParams({
              date,
              bookingId: rescheduleBookingId,
            });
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
      });

      if (!result.ok) {
        const message = result.message || "Could not save booking. Please try again.";
        const fallbackErrors = mapServerErrorToFields(message);
        const nextFieldErrors = { ...fallbackErrors };
        if (result.field && result.field !== "general") {
          nextFieldErrors[result.field as keyof FieldErrors] = message;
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
          const params = new URLSearchParams({
            date,
            bookingId: result.bookingId,
          });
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

  function renderBookingGuest(attendee: BookingOrderAttendeeInput, index: number) {
    const guestServices = attendee.serviceIds
      .map((id) => services.find((service) => service.id === id))
      .filter((service): service is QuickBookingServiceOption => Boolean(service))
      .map((service) => quotedService(attendee.id, service));
    const guestMinutes = guestServices.reduce((sum, service) => sum + service.durationMinutes, 0);
    const editingService =
      guestServices.find((service) => service.id === durationEditorServiceByGuest[attendee.id]) ??
      guestServices[0];
    const isOrganizer = index === 0;
    const showDriverError =
      driverFetchError && !driverFetchError.toLowerCase().includes("uuid");

    return (
      <div
        key={attendee.id}
        aria-label={`Guest ${index + 1} booking details`}
        className="min-w-0 space-y-4"
      >
        {/* Sub-header only when managing >1 guest */}
        {!isOrganizer || attendeeDrafts.length > 1 ? (
          <div className="flex flex-wrap items-center gap-2.5 rounded-xl bg-stone-50 px-3 py-2">
            <span
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold text-white",
                isOrganizer ? "bg-[#006044]" : "bg-stone-700"
              )}
            >
              {index + 1}
            </span>
            <span className="text-xs font-semibold text-stone-900">
              {isOrganizer ? fullName.trim() || "Primary Client" : `Guest ${index + 1}`}
            </span>
            {!isOrganizer ? (
              <input
                aria-label={`Guest ${index + 1} name`}
                value={attendee.name ?? ""}
                onChange={(event) =>
                  setAdditionalGuests((current) =>
                    current.map((guest) =>
                      guest.id === attendee.id ? { ...guest, name: event.target.value } : guest
                    )
                  )
                }
                disabled={isSaving}
                placeholder={`Enter guest ${index + 1} name`}
                maxLength={100}
                className="h-8 min-w-0 flex-1 max-w-60 rounded-lg border border-stone-200 bg-white px-2.5 text-xs outline-none focus:border-[#006044]"
              />
            ) : (
              <span className="rounded-full bg-[#e0f3e9] px-2 py-0.5 text-[11px] font-medium text-[#006044]">
                Main client
              </span>
            )}
            <div className="ml-auto flex items-center gap-2">
              {attendeeDrafts.length > 2 && index < attendeeDrafts.length - 1 ? (
                <button
                  type="button"
                  onClick={() => copyServicesToNextGuest(attendee.id)}
                  disabled={
                    isSaving || Boolean(rescheduleBookingId) || attendee.serviceIds.length === 0
                  }
                  className="h-7.5 rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-45"
                >
                  Copy to Guest {index + 2}
                </button>
              ) : null}
              {!isOrganizer ? (
                <button
                  type="button"
                  onClick={() => removeGuest(attendee.id)}
                  disabled={isSaving || Boolean(rescheduleBookingId)}
                  className="inline-flex h-7.5 items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 text-xs font-medium text-red-600 hover:bg-red-50"
                >
                  <Trash2 size={12} /> Remove
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Service Selector */}
        <QuickBookingServiceSelector
          services={eligibleServices.map((service) => quotedService(attendee.id, service))}
          selectedServiceIds={attendee.serviceIds}
          branchId={branchId}
          durationPresentation="guest-buttons"
          onSelectQuote={(service, quote) => handleDurationChange(attendee.id, service, quote)}
          onChange={(ids) => setGuestServiceIds(attendee.id, ids)}
          isHomeService={isHomeService}
          disabled={isSaving || Boolean(rescheduleBookingId)}
          error={
            fieldErrors.service && attendee.serviceIds.length === 0
              ? fieldErrors.service
              : undefined
          }
        />

        {/* Clean 3-Column Scheduling & Assignment Bar */}
        <div className="grid gap-4 border-t border-stone-100 pt-4 sm:grid-cols-12">
          {/* Date & Time (5 cols) */}
          <div className="min-w-0 sm:col-span-5">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <FieldLabel label="Date & Time" />
              {!allowPastStartTime && isPhoneFuture ? (
                <button
                  type="button"
                  onClick={chooseNextAvailable}
                  disabled={isSaving || loadingNextSlot}
                  aria-label="Choose next available time"
                  className="text-xs font-semibold text-[#006044] hover:underline disabled:opacity-50"
                >
                  {loadingNextSlot ? "Searching…" : "Next available →"}
                </button>
              ) : null}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="date"
                value={date}
                onChange={(event) => {
                  const nextDate = event.target.value;
                  setDate(nextDate);
                  if (nextDate !== todayYmd()) setAllowPastStartTime(false);
                }}
                disabled={isSaving}
                aria-label={`Guest ${index + 1} shared date`}
                className={inputClassName(Boolean(fieldErrors.date))}
              />
              {allowPastStartTime ? (
                <div className="flex h-10 items-center rounded-lg border border-emerald-300 bg-emerald-50/70 px-2.5 text-xs font-semibold text-emerald-950">
                  Already active below
                </div>
              ) : (
                <input
                  type="time"
                  value={time}
                  onChange={(event) => setTime(event.target.value)}
                  disabled={isSaving}
                  aria-label={`Guest ${index + 1} shared start time`}
                  className={inputClassName(Boolean(fieldErrors.time))}
                />
              )}
            </div>
            {!rescheduleBookingId && date === todayYmd() ? (
              <div className="mt-2 space-y-1.5 rounded-lg border border-stone-200 bg-stone-50/75 p-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <div
                    role="group"
                    aria-label="Session start timing option"
                    className="inline-flex rounded-md border border-stone-200 bg-white p-0.5"
                  >
                    <button
                      type="button"
                      aria-pressed={!allowPastStartTime}
                      disabled={isSaving}
                      onClick={() => toggleAlreadyStartedBooking(false)}
                      className={cn(
                        "rounded px-2 py-0.5 text-[11px] font-semibold transition",
                        !allowPastStartTime
                          ? "bg-[#006044] text-white"
                          : "text-stone-600 hover:bg-stone-100"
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
                        "rounded px-2 py-0.5 text-[11px] font-semibold transition",
                        allowPastStartTime
                          ? "bg-[#006044] text-white"
                          : "text-stone-600 hover:bg-stone-100"
                      )}
                    >
                      Already started
                    </button>
                  </div>
                  {allowPastStartTime ? (
                    <label className="flex items-center gap-1.5 text-[11px] font-semibold text-[#006044]">
                      <span>Started at</span>
                      <input
                        type="time"
                        aria-label="Actual service start time"
                        value={time}
                        disabled={isSaving}
                        onChange={(event) => {
                          setTime(event.target.value);
                          setFieldErrors((current) => ({ ...current, time: undefined }));
                        }}
                        className="h-7 w-28 rounded border border-[#006044]/40 bg-white px-2 text-xs font-semibold text-stone-900"
                      />
                    </label>
                  ) : null}
                </div>
                {retroactivePreview ? (
                  <p
                    className={cn(
                      "rounded-md px-2 py-1 text-[11px] font-medium",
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
            {!allowPastStartTime && isPhoneFuture && availableTimeSlots.length > 0 ? (
              <div
                role="group"
                aria-label={`Available booking slots for Guest ${index + 1}`}
                className="mt-2 flex flex-wrap gap-1.5"
              >
                {availableTimeSlots.map((slot) => (
                  <button
                    key={slot}
                    type="button"
                    onClick={() => setTime(slot)}
                    disabled={isSaving}
                    aria-pressed={time === slot}
                    className={cn(
                      "rounded-md border px-2 py-1 text-[11px] font-medium transition",
                      time === slot
                        ? "border-[#006044] bg-[#006044] text-white"
                        : "border-stone-200 bg-stone-50 text-stone-700 hover:border-[#006044]"
                    )}
                  >
                    {formatBookingClock(slot)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {/* Therapist (4 cols) */}
          <div className="min-w-0 sm:col-span-4">
            <FieldLabel
              label={
                isOrganizer && hasConsultationService
                  ? "Coordinating Provider"
                  : isOrganizer && groupBooking
                    ? "Preferred Therapist"
                    : "Therapist"
              }
            />
            {(() => {
              if (groupBooking && !isOrganizer) {
                const waiting = guestAvailabilityPending;
                const suggested = provisionalGuestStaff.get(attendee.id);
                const statusText = waiting
                  ? "Checking therapists…"
                  : suggested
                    ? `${suggested.nickname || suggested.fullName} · Automatic`
                    : attendee.serviceIds.length === 0
                      ? "Select service first"
                      : "Assigned on Save";
                return (
                  <div
                    aria-label={`Guest ${index + 1} therapist`}
                    className={cn(
                      selectClassName(false),
                      "flex cursor-default items-center bg-stone-50 text-stone-500"
                    )}
                  >
                    <span className="truncate">{statusText}</span>
                  </div>
                );
              }

              const providers = providerAvailability;
              const selectedId = staffId;
              const suggested = provisionalGuestStaff.get(attendee.id);
              const waiting =
                therapistAvailabilityStatus === "loading" ||
                (therapistPrerequisitesReady && therapistAvailabilityStatus === "idle");
              return (
                <>
                  <select
                    value={selectedId}
                    onChange={(event) => {
                      const nextStaffId = event.target.value;
                      setStaffId(nextStaffId);
                      setTherapistSelectionMode(nextStaffId ? "manual" : "automatic");
                      if (!nextStaffId) {
                        setCustomerRequestedTherapist(false);
                      }
                      setFieldErrors((current) => ({ ...current, staffId: undefined }));
                    }}
                    disabled={
                      isSaving || waiting || attendee.serviceIds.length === 0 || !date || !time
                    }
                    aria-label={`Guest ${index + 1} therapist`}
                    className={selectClassName(Boolean(fieldErrors.staffId))}
                  >
                    <option value="">
                      {waiting
                        ? "Checking availability…"
                        : hasConsultationService
                          ? "Select coordinating provider…"
                          : suggested
                            ? `Auto (${suggested.nickname || suggested.fullName})`
                            : attendee.serviceIds.length === 0
                              ? "Select service first"
                              : "Automatic · First available"}
                    </option>
                    {selectedId &&
                    !providers.some((provider) => provider.staffId === selectedId) ? (
                      <option value={selectedId} disabled>
                        {staff.find((member) => member.id === selectedId)?.name ||
                          "Selected therapist"}{" "}
                        · Unavailable
                      </option>
                    ) : null}
                    {providers.map((provider) => (
                      <option
                        key={provider.staffId}
                        value={provider.staffId}
                        disabled={!allowPastStartTime && !provider.selectable}
                      >
                        {provider.nickname || provider.fullName} · {provider.statusLabel}
                      </option>
                    ))}
                  </select>
                  {selectedId &&
                  !providers.some(
                    (provider) => provider.staffId === selectedId && provider.selectable
                  ) &&
                  !waiting ? (
                    <p role="alert" className="mt-1 text-xs text-red-600">
                      Selected therapist is unavailable for this time.
                    </p>
                  ) : null}
                  {hasConsultationService ? (
                    <span className="mt-1 block text-[11px] text-stone-500">
                      Treatment staff assigned automatically.
                    </span>
                  ) : groupBooking ? (
                    <span className="mt-1 block text-[11px] text-stone-500">
                      Soft preference for Organizer.
                    </span>
                  ) : null}
                </>
              );
            })()}
            {isOrganizer ? <FieldError message={fieldErrors.staffId} /> : null}
            {isOrganizer && !groupBooking && !hasConsultationService && staffId ? (
              <label className="mt-1.5 flex cursor-pointer items-center gap-1.5 text-xs text-stone-600">
                <input
                  type="checkbox"
                  checked={customerRequestedTherapist}
                  onChange={(event) => setCustomerRequestedTherapist(event.target.checked)}
                  disabled={isSaving}
                  className="rounded border-stone-300 text-[#006044]"
                />
                Requested by client
              </label>
            ) : null}
            {isOrganizer && eligibleAttendanceHint ? (
              <p className="mt-1 text-[11px] text-stone-500">
                Queue next:{" "}
                <strong className="text-stone-700">
                  {eligibleAttendanceHint.nickname || eligibleAttendanceHint.fullName}
                </strong>
                {eligibleAttendanceHint.checkedInAt
                  ? ` (${formatAttendanceTime(eligibleAttendanceHint.checkedInAt)})`
                  : ""}
              </p>
            ) : null}
          </div>

          {/* Treatment Room OR Home Service Driver (3 cols) */}
          <div className="min-w-0 sm:col-span-3">
            {!isHomeService ? (
              <div>
                <FieldLabel label="Room" />
                {!groupBooking ? (
                  <>
                    <select
                      value={encodeRoomBedValue(resourceId, resourceBedId)}
                      onChange={(event) => {
                        const next = decodeRoomBedValue(event.target.value);
                        setResourceId(next.resourceId);
                        setResourceBedId(next.resourceBedId);
                      }}
                      disabled={isSaving}
                      className={selectClassName(false)}
                    >
                      <option value="">First available</option>
                      {resources.map((resource) => {
                        const physical = ["room", "bed", "chair"].includes(resource.type ?? "");
                        const compatible =
                          physical &&
                          selectedServiceIds.length > 0 &&
                          selectedServiceIds.every(
                            (id) => resource.eligibleServiceIds?.includes(id) ?? true
                          );
                        const disabledSuffix = !physical
                          ? " (not treatment space)"
                          : selectedServiceIds.length === 0
                            ? ""
                            : !compatible
                              ? " (incompatible)"
                              : "";
                        if (compatible && supportsPerBedSelection(resource)) {
                          return (
                            <optgroup key={resource.id} label={resource.name}>
                              <option value={resource.id}>{resource.name} (Auto bed)</option>
                              {resource.beds!.map((bed) => (
                                <option
                                  key={bed.id}
                                  value={encodeRoomBedValue(resource.id, bed.id)}
                                >
                                  {resource.name} · Bed {bed.bedNumber}
                                </option>
                              ))}
                            </optgroup>
                          );
                        }
                        return (
                          <option key={resource.id} value={resource.id} disabled={!compatible}>
                            {resource.name}
                            {disabledSuffix}
                          </option>
                        );
                      })}
                    </select>
                    {selectedServiceIds.length > 0 &&
                    !resources.some(
                      (resource) =>
                        ["room", "bed", "chair"].includes(resource.type ?? "") &&
                        selectedServiceIds.every(
                          (id) => resource.eligibleServiceIds?.includes(id) ?? true
                        )
                    ) ? (
                      <p role="alert" className="mt-1 text-[11px] text-amber-700">
                        No compatible room configured.
                      </p>
                    ) : null}
                  </>
                ) : (
                  <div
                    className={cn(
                      selectClassName(false),
                      "flex cursor-default items-center bg-stone-50 text-stone-500"
                    )}
                  >
                    Auto on Save
                  </div>
                )}
              </div>
            ) : !rescheduleBookingId ? (
              <div data-testid="quick-booking-driver-section">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <FieldLabel label="Driver" optional />
                  {driverId ? (
                    <button
                      type="button"
                      onClick={() => {
                        setDriverId("");
                        setFieldErrors((current) => ({ ...current, driverId: undefined }));
                      }}
                      disabled={isSaving || Boolean(pendingDriverRetry?.retrying)}
                      className="text-[11px] font-medium text-stone-500 hover:text-stone-800 hover:underline"
                      aria-label="Clear driver selection"
                    >
                      Clear
                    </button>
                  ) : null}
                </div>
                <select
                  value={driverId}
                  onChange={(event) => {
                    setDriverId(event.target.value);
                    setFieldErrors((current) => ({ ...current, driverId: undefined }));
                  }}
                  disabled={isSaving || Boolean(pendingDriverRetry?.retrying)}
                  aria-label="Home-service driver"
                  className={selectClassName(Boolean(fieldErrors.driverId))}
                >
                  <option value="">Assign later</option>
                  {driverId &&
                  !driverRecommendations.some((candidate) => candidate.staffId === driverId) ? (
                    <option value={driverId}>
                      {staff.find((member) => member.id === driverId)?.name || "Selected driver"}
                    </option>
                  ) : null}
                  {driverRecommendations.map((candidate) => {
                    const statusText =
                      candidate.eligibilityStatusLabel ??
                      (candidate.status === "unavailable" ? "Unavailable" : "Available");
                    return (
                      <option
                        key={candidate.staffId}
                        value={candidate.staffId}
                        disabled={candidate.status === "unavailable"}
                      >
                        {candidate.displayName} · {statusText}
                      </option>
                    );
                  })}
                </select>
                {driverLoading ? (
                  <p className="mt-1 text-[11px] text-stone-400">Checking drivers…</p>
                ) : showDriverError ? (
                  <p className="mt-1 text-[11px] text-amber-700">{driverFetchError}</p>
                ) : selectedDriverUnavailable ? (
                  <p role="alert" className="mt-1 text-[11px] font-medium text-red-600">
                    {selectedDriverRec?.warnings[0] ?? "Driver unavailable for this window."}
                  </p>
                ) : selectedDriverRec ? (
                  <p className="mt-1 text-[11px] font-medium text-[#006044]">
                    {selectedDriverRec.eligibilityStatusLabel ?? "Available"}
                  </p>
                ) : null}
                <FieldError message={fieldErrors.driverId} />
              </div>
            ) : null}
          </div>
        </div>

        {/* Group Therapist Warning Banner (when triggered) */}
        {isOrganizer && groupBooking && customerRequestedTherapist ? (
          <div
            role="alert"
            aria-label="Exact therapist unsupported"
            className="rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-950"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">
                  Exact therapist allocation is unsupported for group bookings.
                </p>
                <p className="mt-0.5 text-[11px] text-amber-900">
                  Final assignments depend on joint availability across all guests.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCustomerRequestedTherapist(false);
                      setFieldErrors((current) => ({ ...current, staffId: undefined }));
                    }}
                    disabled={isSaving}
                    className="rounded-lg bg-amber-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-950"
                  >
                    Use soft preference
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveGuestId(firstAttendeeId);
                      setSummaryGuestPage(0);
                      setAdditionalGuests([]);
                      setGuestSelectedStaffIds({});
                      setLineQuotes((current) =>
                        Object.fromEntries(
                          Object.entries(current).filter(([key]) =>
                            key.startsWith(`${firstAttendeeId}:`)
                          )
                        )
                      );
                      setFieldErrors((current) => ({
                        ...current,
                        staffId: undefined,
                        service: undefined,
                      }));
                    }}
                    disabled={isSaving}
                    className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                  >
                    Return to single guest
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* Extendable Duration Bar (only appears when service is selected) */}
        {editingService ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200/80 bg-stone-50/60 px-3.5 py-2.5">
            <div className="flex items-center gap-2 text-xs font-medium text-stone-700">
              <Clock size={14} className="text-stone-400" />
              <span>Duration</span>
              {guestServices.length > 1 ? (
                <select
                  aria-label={`Service to adjust for Guest ${index + 1}`}
                  value={editingService.id}
                  onChange={(event) =>
                    setDurationEditorServiceByGuest((current) => ({
                      ...current,
                      [attendee.id]: event.target.value,
                    }))
                  }
                  className="h-7 rounded-md border border-stone-200 bg-white px-2 text-xs font-semibold"
                >
                  {guestServices.map((service) => (
                    <option key={service.id} value={service.id}>
                      {service.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="font-semibold text-stone-900">· {editingService.name}</span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <InlineServiceDurationButtons
                key={`${attendee.id}:${editingService.id}`}
                branchId={branchId}
                service={editingService}
                deliveryMode={isHomeService ? "home_service" : "in_spa"}
                disabled={isSaving || Boolean(rescheduleBookingId)}
                onSelectQuote={(quote) =>
                  handleDurationChange(attendee.id, editingService, quote)
                }
              />
              <span className="text-xs font-semibold text-stone-500 tabular-nums">
                Total {formatServiceDuration(guestMinutes)}
              </span>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  function guestFinishClock(attendee: BookingOrderAttendeeInput): string {
    const start = timeToMinutes(time);
    if (start === null || attendee.serviceIds.length === 0) return "Choose service";
    const duration = attendee.serviceIds.reduce(
      (sum, id) =>
        sum +
        (lineQuotes[`${attendee.id}:${id}`]?.selectedDurationMinutes ??
          services.find((service) => service.id === id)?.durationMinutes ??
          0),
      0
    );
    const end = start + duration;
    const endValue = `${String(Math.floor(end / 60) % 24).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`;
    return `${formatBookingClock(time)}–${formatBookingClock(endValue)}`;
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-white text-stone-900">
      {/* Unified Top Header with Built-In Segmented Mode Switcher */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-stone-200/80 bg-white px-5 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Image
            src="/images/brand/cradle-logo-mark.svg"
            alt=""
            width={34}
            height={34}
            className="size-8.5 shrink-0"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h1 className="font-display truncate text-lg font-bold tracking-tight text-stone-900 sm:text-xl">
                {rescheduleBookingId ? "Reschedule Booking" : "New Booking"}
              </h1>
              <span className="hidden rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-600 md:inline-block">
                {branchName}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {/* Segmented Mode Control */}
          <div
            role="group"
            aria-label="Booking type"
            className="inline-flex rounded-xl bg-stone-100/90 p-1"
          >
            {MODES.map((item) => {
              const ModeIcon =
                item.value === "walkin" ? User : item.value === "phone" ? Phone : Home;
              const isSelected = item.value === "phone" ? isPhoneFuture : mode === item.value;

              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() =>
                    changeMode(
                      item.value === "phone" && initialMode === "standard_future"
                        ? "standard_future"
                        : item.value
                    )
                  }
                  disabled={isSaving || Boolean(rescheduleBookingId)}
                  aria-pressed={isSelected}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition",
                    isSelected
                      ? "bg-[#006044] text-white shadow-xs"
                      : "text-stone-600 hover:text-stone-900"
                  )}
                >
                  <ModeIcon size={14} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="grid size-9 shrink-0 place-items-center rounded-xl border border-stone-200 text-stone-500 transition hover:bg-stone-100 hover:text-stone-900"
              aria-label="Close dialog"
            >
              <X size={18} />
            </button>
          ) : null}
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex min-h-0 flex-1 flex-col overflow-visible lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:overflow-visible xl:grid-cols-[minmax(0,1fr)_340px]">
        {/* Left Main Form Canvas */}
        <div className="min-w-0 divide-y divide-stone-100 px-5 py-3.5 sm:px-6 sm:py-4">
          {/* Section 1: Client & Destination */}
          <section className="pb-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-stone-400">
                Client Details
              </h2>
              <button
                type="button"
                onClick={() => setMoreOpen((current) => !current)}
                aria-expanded={moreOpen}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#006044] hover:underline"
              >
                <Mail size={13} />
                {moreOpen ? "Hide email" : "+ Add email"}
              </button>
            </div>

            <div className="grid min-w-0 gap-3.5 sm:grid-cols-12">
              {/* Client Search / Name */}
              <div className="relative min-w-0 sm:col-span-5">
                <FieldLabel label="Client Name" />
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
                  <input
                    id={`${formId}-customer`}
                    type="text"
                    role="combobox"
                    aria-label="Customer name"
                    aria-autocomplete="list"
                    aria-expanded={
                      customerSearchOpen && customerQuery.trim().length >= 2 && !selectedCustomer
                    }
                    aria-controls={`${formId}-customer-options`}
                    aria-activedescendant={
                      activeCustomerIndex >= 0
                        ? `${formId}-customer-option-${activeCustomerIndex}`
                        : undefined
                    }
                    value={customerQuery}
                    onChange={(event) => {
                      const nextQuery = event.target.value;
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
                    }}
                    onFocus={() => {
                      if (!selectedCustomer && customerQuery.trim().length >= 2)
                        setCustomerSearchOpen(true);
                    }}
                    onBlur={() => {
                      setCustomerSearchOpen(false);
                      setActiveCustomerIndex(-1);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        setCustomerSearchOpen(false);
                        setActiveCustomerIndex(-1);
                      } else if (
                        customerSearchOpen &&
                        (event.key === "ArrowDown" || event.key === "ArrowUp")
                      ) {
                        event.preventDefault();
                        const count = customerResults.length + 1;
                        setActiveCustomerIndex((current) => {
                          if (current < 0 || current >= count) {
                            return event.key === "ArrowDown" ? 0 : count - 1;
                          }
                          return event.key === "ArrowDown"
                            ? (current + 1) % count
                            : (current - 1 + count) % count;
                        });
                      } else if (
                        customerSearchOpen &&
                        event.key === "Enter" &&
                        activeCustomerIndex >= 0
                      ) {
                        event.preventDefault();
                        if (activeCustomerIndex < customerResults.length) {
                          const highlighted = customerResults[activeCustomerIndex];
                          if (highlighted) void selectCustomer(highlighted);
                        } else {
                          chooseNewCustomerName();
                        }
                      }
                    }}
                    disabled={isSaving || loadingCustomerIdentity || Boolean(rescheduleBookingId)}
                    placeholder="Search existing or type full name"
                    className={cn(inputClassName(Boolean(fieldErrors.fullName)), "pl-9")}
                  />
                  {searchingCustomers || loadingCustomerIdentity ? (
                    <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-stone-400" />
                  ) : null}
                </div>
                <FieldError message={fieldErrors.fullName ?? fieldErrors.customer} />

                {selectedCustomer ? (
                  <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-[#f2f9f5] px-2.5 py-1.5 text-xs">
                    <span className="truncate font-medium text-[#006044]">
                      Existing profile selected
                    </span>
                    <button
                      type="button"
                      onClick={clearSelectedCustomer}
                      disabled={isSaving || Boolean(rescheduleBookingId)}
                      className="shrink-0 font-semibold text-[#006044] underline"
                    >
                      Change
                    </button>
                  </div>
                ) : customerSearchOpen && customerQuery.trim().length >= 2 ? (
                  <div
                    id={`${formId}-customer-options`}
                    role="listbox"
                    aria-label="Possible customers"
                    onMouseDown={(event) => event.preventDefault()}
                    className="absolute left-0 right-0 z-40 mt-1.5 max-h-52 overflow-visible rounded-xl border border-stone-200 bg-white p-1.5 shadow-xl"
                  >
                    <p className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-stone-400">
                      Matching Clients
                    </p>
                    {searchingCustomers ? (
                      <p className="px-2.5 py-2 text-xs text-stone-500">Searching…</p>
                    ) : null}
                    {customerSearchError ? (
                      <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-xs text-red-600">
                        <span role="alert">{customerSearchError}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setCustomerSearchError("");
                            setSearchingCustomers(true);
                            setCustomerSearchRetry((current) => current + 1);
                          }}
                          className="font-semibold underline"
                        >
                          Retry
                        </button>
                      </div>
                    ) : null}
                    {!searchingCustomers &&
                    !customerSearchError &&
                    customerResults.length === 0 ? (
                      <p className="px-2.5 py-1.5 text-xs text-stone-500">
                        No existing client found.
                      </p>
                    ) : null}
                    {customerResults.map((customer, index) => (
                      <button
                        key={customer.id}
                        id={`${formId}-customer-option-${index}`}
                        role="option"
                        aria-selected={activeCustomerIndex === index}
                        type="button"
                        onClick={() => void selectCustomer(customer)}
                        className={cn(
                          "flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-stone-50",
                          activeCustomerIndex === index && "bg-stone-50"
                        )}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold text-stone-900">
                            {customer.fullName}
                          </span>
                          <span className="block truncate text-[11px] text-stone-500">
                            {customer.phoneSuffix
                              ? `•••• ${customer.phoneSuffix}`
                              : "No phone on file"}
                          </span>
                        </span>
                        <span className="text-xs font-semibold text-[#006044]">Select</span>
                      </button>
                    ))}
                    <button
                      id={`${formId}-customer-option-${customerResults.length}`}
                      role="option"
                      aria-selected={activeCustomerIndex === customerResults.length}
                      type="button"
                      onClick={chooseNewCustomerName}
                      className={cn(
                        "mt-0.5 w-full rounded-lg border-t border-stone-100 px-2.5 py-2 text-left text-xs font-semibold text-[#006044] hover:bg-stone-50",
                        activeCustomerIndex === customerResults.length && "bg-stone-50"
                      )}
                    >
                      + Create new client “{customerQuery.trim()}”
                    </button>
                  </div>
                ) : null}
              </div>

              {/* Phone */}
              <div className="min-w-0 sm:col-span-3">
                <FieldLabel label="Phone" optional={mode === "walkin"} />
                <input
                  id={`${formId}-phone`}
                  type="tel"
                  aria-label="Phone"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  disabled={
                    isSaving || Boolean(selectedCustomer) || Boolean(rescheduleBookingId)
                  }
                  placeholder={mode === "walkin" ? "Optional" : "09XX XXX XXXX"}
                  className={cn(
                    inputClassName(Boolean(fieldErrors.phone)),
                    selectedCustomer && "cursor-not-allowed bg-stone-50 text-stone-500"
                  )}
                />
                <FieldError message={fieldErrors.phone} />
              </div>

              {/* Notes */}
              <div className="min-w-0 sm:col-span-4">
                <FieldLabel label="Booking Notes" optional />
                <input
                  type="text"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  disabled={isSaving}
                  placeholder="Allergies, pressure preference, etc."
                  className={inputClassName(false)}
                />
              </div>

              {/* Collapsible Email */}
              {moreOpen ? (
                <div className="min-w-0 sm:col-span-5">
                  <FieldLabel label="Email Address" optional />
                  <input
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="client@email.com"
                    disabled={isSaving || Boolean(rescheduleBookingId)}
                    className={inputClassName(false)}
                  />
                </div>
              ) : null}
            </div>

            {/* Home Service Address Block */}
            {isHomeService ? (
              <div className="mt-3.5 space-y-2 rounded-xl border border-stone-200/80 bg-white p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-stone-800">
                    <MapPin size={14} className="text-[#006044]" />
                    Home Service Destination
                  </span>
                  {savedCustomerPlaces.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setHomeServiceAddress("");
                        setHomeServicePlace(null);
                        setHomeServiceAccessNote("");
                        setFieldErrors((current) => ({
                          ...current,
                          homeServiceAddress: undefined,
                        }));
                      }}
                      className="text-xs font-semibold text-[#006044] hover:underline"
                    >
                      + Enter new address
                    </button>
                  ) : null}
                </div>

                {savedCustomerPlaces.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-stone-500">Saved:</span>
                    {savedCustomerPlaces.map((saved) => {
                      const isActive =
                        homeServicePlace?.formattedAddress.toLowerCase() ===
                        saved.formattedAddress.toLowerCase();
                      return (
                        <button
                          key={saved.key}
                          type="button"
                          onClick={() => {
                            setHomeServiceAddress(saved.formattedAddress);
                            setHomeServiceAccessNote(saved.accessNote);
                            setHomeServicePlace({
                              placeId: saved.placeId,
                              formattedAddress: saved.formattedAddress,
                              lat: saved.lat,
                              lng: saved.lng,
                              mapUrl: saved.mapUrl,
                              addressComponents: saved.addressComponents,
                              source: "google_places",
                            });
                            setFieldErrors((current) => ({
                              ...current,
                              homeServiceAddress: undefined,
                            }));
                          }}
                          className={cn(
                            "max-w-[280px] truncate rounded-full border px-3 py-1 text-xs font-medium transition",
                            isActive
                              ? "border-[#006044] bg-[#eef8f3] text-[#006044]"
                              : "border-stone-200 bg-white text-stone-700 hover:border-stone-300"
                          )}
                          title={saved.formattedAddress}
                        >
                          {saved.formattedAddress}
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                <div className="grid gap-3 sm:grid-cols-12">
                  <div className="min-w-0 sm:col-span-7">
                    <div data-cradle-location-box="true"><PlacesAutocomplete
                      value={homeServiceAddress}
                      onChange={setHomeServiceAddress}
                      onPlaceSelect={handleHomeServicePlaceSelect}
                      onStatusChange={setPlacesStatus}
                      placeholder="Search street, building, or barangay…"
                      theme="default"
                    /></div>
                  </div>
                  <div className="min-w-0 sm:col-span-5">
                    <input
                      type="text"
                      value={homeServiceAccessNote}
                      onChange={(event) => setHomeServiceAccessNote(event.target.value)}
                      disabled={isSaving}
                      aria-label="Home Service access instructions"
                      placeholder="Gate code, floor, or landmark (optional)"
                      maxLength={300}
                      className={inputClassName(false)}
                    />
                  </div>
                </div>

                <FieldError message={fieldErrors.homeServiceAddress} />
                {homeServicePlace ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#006044]">
                    <span className="font-medium">
                      ✓ Verified: {homeServicePlace.formattedAddress}
                    </span>
                    <a
                      href={homeServicePlace.mapUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold underline"
                    >
                      Open map
                    </a>
                  </div>
                ) : placesStatus === "missing_key" ? (
                  <p className="text-xs font-medium text-red-600">
                    Google address search is not configured.
                  </p>
                ) : placesStatus === "failed" || placesStatus === "place_missing_coordinates" ? (
                  <p className="text-xs font-medium text-red-600">
                    Address coordinates could not be loaded. Select another result.
                  </p>
                ) : homeServiceAddress && !homeServicePlace ? (
                  <p className="text-xs text-stone-500">
                    {CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE}
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>

          {/* Section 2: Services & Scheduling */}
          <section className="pt-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <h2 className="text-xs font-bold uppercase tracking-wider text-stone-400">
                  Services &amp; Schedule
                </h2>
                {attendeeDrafts.length > 1 ? (
                  <div className="flex flex-wrap gap-1.5" aria-label="Guest list">
                    {attendeeDrafts.map((attendee, index) => (
                      <button
                        key={attendee.id}
                        type="button"
                        onClick={() => setActiveGuestId(attendee.id)}
                        aria-pressed={activeGuestId === attendee.id}
                        className={cn(
                          "h-7 rounded-full px-3 text-xs font-semibold transition",
                          activeGuestId === attendee.id
                            ? "bg-[#006044] text-white"
                            : "bg-stone-100 text-stone-600 hover:bg-stone-200"
                        )}
                      >
                        {index + 1}. {attendee.name || `Guest ${index + 1}`} ({attendee.serviceIds.length})
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={addGuest}
                  disabled={isSaving || Boolean(rescheduleBookingId)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-700 transition hover:border-[#006044] hover:text-[#006044] disabled:opacity-45"
                >
                  <Plus size={13} /> Add Guest
                </button>
                {additionalGuests.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => copyServicesToNextGuest(firstAttendeeId)}
                    disabled={
                      isSaving ||
                      Boolean(rescheduleBookingId) ||
                      selectedServiceIds.length === 0
                    }
                    className="inline-flex h-8 items-center rounded-lg border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-45"
                  >
                    Copy to Guest 2
                  </button>
                ) : null}
                {selectedServiceIds.length > 0 || additionalGuests.length > 0 ? (
                  <button
                    type="button"
                    onClick={clearBookingGuests}
                    disabled={isSaving || Boolean(rescheduleBookingId)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-stone-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-45"
                  >
                    <Trash2 size={13} /> Clear
                  </button>
                ) : null}
              </div>
            </div>

            <div
              ref={guestScrollRef}
              className="min-w-0 space-y-3"
              aria-label="Expanded guest booking cards"
            >
              {serviceModeNotice ? (
                <p
                  role="status"
                  className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900"
                >
                  {serviceModeNotice}
                </p>
              ) : null}
              {(therapistAvailabilityStatus === "empty" ||
                therapistAvailabilityStatus === "error") &&
              therapistAvailabilityMessage ? (
                <div
                  role="status"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900"
                >
                  <span>{therapistAvailabilityMessage}</span>
                  {!rescheduleBookingId &&
                  !allowPastStartTime &&
                  date === todayYmd() &&
                  therapistAvailabilityMessage.toLowerCase().includes("already passed") ? (
                    <button
                      type="button"
                      onClick={() => toggleAlreadyStartedBooking(true, time)}
                      className="rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#006044] hover:bg-amber-100"
                    >
                      Log as already started
                    </button>
                  ) : null}
                </div>
              ) : null}

              {attendeeDrafts.map((attendee, index) =>
                activeGuestId === attendee.id ? renderBookingGuest(attendee, index) : null
              )}
            </div>

            {groupBooking ? (
              <p className="mt-3 text-xs text-stone-500">
                Group therapist suggestions are provisional and finalized on Save.{" "}
                {isHomeService
                  ? "Home Service does not require treatment rooms."
                  : "Rooms are assigned automatically for CSR review."}
              </p>
            ) : null}

            {formError ? (
              <WorkspaceNotice tone="error" className="mt-3">
                {formError}
              </WorkspaceNotice>
            ) : null}
          </section>
        </div>

        {/* Right Receipt-Style Summary Rail */}
        <aside className="flex min-w-0 flex-col border-t border-stone-200/80 bg-[#FAF9F6] lg:min-h-0 lg:border-l lg:border-t-0">
          <div className="min-h-0 flex-1 overflow-visible p-4 sm:p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-stone-400">
                Booking Summary
              </h2>
              <span className="rounded-full bg-[#eef8f3] px-2.5 py-0.5 text-xs font-semibold text-[#006044]">
                {MODES.find((item) => item.value === mode)?.label}
              </span>
            </div>

            {/* Client & Timing Highlight */}
            <div className="mt-3 rounded-xl border border-stone-200/80 bg-white p-3.5 shadow-2xs">
              <p className="truncate text-sm font-bold text-stone-900">
                {fullName.trim() || "Walk-in / Unselected Client"}
              </p>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-stone-500">
                <CalendarDays size={13} className="shrink-0 text-stone-400" />
                <span>
                  {date || "Select date"} · {formatBookingClock(time)} · {attendeeDrafts.length}{" "}
                  guest{attendeeDrafts.length === 1 ? "" : "s"}
                </span>
              </p>
            </div>

            {/* Receipt Details */}
            <div className="mt-4 space-y-3 text-xs">
              {groupBooking ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-stone-500">
                      Guests ({attendeeDrafts.length})
                    </span>
                    {attendeeDrafts.length > 2 ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setSummaryGuestPage((page) => Math.max(0, page - 1))}
                          disabled={visibleSummaryPage === 0}
                          aria-label="Previous summary guests"
                          className="grid size-6 place-items-center rounded-md border border-stone-200 bg-white text-stone-600 disabled:opacity-40"
                        >
                          <ChevronLeft size={13} />
                        </button>
                        <span className="px-1 text-[11px] text-stone-500 tabular-nums">
                          {visibleSummaryPage * 2 + 1}–
                          {Math.min(attendeeDrafts.length, visibleSummaryPage * 2 + 2)}/
                          {attendeeDrafts.length}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setSummaryGuestPage((page) =>
                              Math.min(Math.ceil(attendeeDrafts.length / 2) - 1, page + 1)
                            )
                          }
                          disabled={
                            visibleSummaryPage >= Math.ceil(attendeeDrafts.length / 2) - 1
                          }
                          aria-label="Next summary guests"
                          className="grid size-6 place-items-center rounded-md border border-stone-200 bg-white text-stone-600 disabled:opacity-40"
                        >
                          <ChevronRight size={13} />
                        </button>
                      </div>
                    ) : null}
                  </div>

                  <div className="space-y-2">
                    {attendeeDrafts
                      .slice(visibleSummaryPage * 2, visibleSummaryPage * 2 + 2)
                      .map((attendee, localIndex) => {
                        const index = visibleSummaryPage * 2 + localIndex;
                        return (
                          <div
                            key={attendee.id}
                            className="rounded-xl border border-stone-200/80 bg-white p-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <strong className="truncate text-stone-900">
                                {index + 1}. {attendee.name?.trim() || `Guest ${index + 1}`}
                              </strong>
                              <strong className="shrink-0 text-stone-900 tabular-nums">
                                {formatCurrency(
                                  attendee.serviceIds.reduce(
                                    (sum, id) =>
                                      sum +
                                      (lineQuotes[`${attendee.id}:${id}`]?.calculatedPrice ??
                                        services.find((service) => service.id === id)?.price ??
                                        0),
                                    0
                                  )
                                )}
                              </strong>
                            </div>
                            <p className="mt-1 truncate text-stone-600">
                              {attendee.serviceIds.length
                                ? attendee.serviceIds
                                    .map(
                                      (id) =>
                                        services.find((item) => item.id === id)?.name || "Service"
                                    )
                                    .join(", ")
                                : "No service selected"}
                            </p>
                            <p className="mt-0.5 text-[11px] text-stone-400">
                              {(attendee.id === firstAttendeeId && staffId) ||
                              guestSelectedStaffIds[attendee.id]
                                ? staff.find(
                                    (member) =>
                                      member.id ===
                                      (attendee.id === firstAttendeeId
                                        ? staffId
                                        : guestSelectedStaffIds[attendee.id])
                                  )?.name || "Selected therapist"
                                : provisionalGuestStaff.get(attendee.id)?.fullName ||
                                  "Auto therapist"}{" "}
                              · {guestFinishClock(attendee)}
                            </p>
                          </div>
                        );
                      })}
                  </div>
                  <ReceiptRow label="Services Subtotal" value={formatCurrency(groupTotalPrice)} />
                </div>
              ) : (
                <>
                  <SummaryServices services={selectedQuotedServices} />
                  {selectedServiceCount > 0 ? (
                    <ReceiptRow label="Subtotal" value={serviceSummaryLabel} />
                  ) : null}
                </>
              )}

              {!groupBooking && effectiveProviderAvailability?.serviceEndTime ? (
                <ReceiptRow
                  label="Session Window"
                  value={`${formatBookingClock(time)} – ${formatBookingClock(
                    effectiveProviderAvailability.serviceEndTime
                  )}`}
                />
              ) : null}

              <ReceiptRow
                label="Therapist"
                value={
                  groupBooking
                    ? "Auto per guest"
                    : selectedStaff
                      ? selectedStaff.nickname || selectedStaff.name
                      : effectiveProviderAvailability
                        ? `Auto · ${
                            effectiveProviderAvailability.nickname ||
                            effectiveProviderAvailability.fullName
                          }`
                        : "First available"
                }
              />

              {!groupBooking &&
              effectiveProviderAvailability?.scheduleStartTime &&
              effectiveProviderAvailability.scheduleEndTime ? (
                <ReceiptRow
                  label="Shift Hours"
                  value={`${formatBookingClock(
                    effectiveProviderAvailability.scheduleStartTime
                  )}–${formatBookingClock(effectiveProviderAvailability.scheduleEndTime)}`}
                />
              ) : null}

              {!groupBooking && (effectiveProviderAvailability?.overtimeMinutes ?? 0) > 0 ? (
                <div className="rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                  Ends {formatServiceDuration(effectiveProviderAvailability?.overtimeMinutes ?? 0)}{" "}
                  after shift — allowed because booking starts during scheduled shift.
                </div>
              ) : null}

              {!groupBooking &&
              isHomeService &&
              effectiveProviderAvailability?.operationalStartTime &&
              effectiveProviderAvailability.operationalEndTime ? (
                <ReceiptRow
                  label="Operational Block"
                  value={`${formatBookingClock(
                    effectiveProviderAvailability.operationalStartTime
                  )}–${formatBookingClock(effectiveProviderAvailability.operationalEndTime)}`}
                />
              ) : null}

              {!isHomeService ? (
                <ReceiptRow
                  label="Room"
                  value={
                    groupBooking
                      ? "Auto per guest"
                      : selectedResource
                        ? selectedResource.name
                        : "First available"
                  }
                />
              ) : (
                <>
                  <ReceiptRow
                    label="Destination"
                    value={homeServicePlace?.formattedAddress || homeServiceAddress || "Required"}
                  />
                  {homeServicePlace &&
                  (homeServiceDistanceStatus === "loading" ||
                    homeServiceDistanceStatus === "idle") ? (
                    <ReceiptRow label="Travel Fee" value="Calculating…" />
                  ) : homeServiceDistanceStatus === "error" ? (
                    <ReceiptRow
                      label="Travel Fee"
                      value={homeServiceDistanceError || "Unavailable"}
                    />
                  ) : homeServiceDistanceQuote ? (
                    <>
                      <ReceiptRow
                        label="Distance"
                        value={formatDistanceKm(homeServiceDistanceQuote.distanceKm)}
                      />
                      <ReceiptRow
                        label="Travel Fee"
                        value={formatCurrency(homeServiceDistanceQuote.travelFee)}
                      />
                    </>
                  ) : null}
                </>
              )}

              {rescheduleOrderId ? (
                <ReceiptRow label="Order Ref" value={rescheduleOrderId} />
              ) : null}
              {notes ? <ReceiptRow label="Notes" value={notes} /> : null}
            </div>
          </div>

          {/* Pinned Bottom Total & Payment Card */}
          <div className="shrink-0 border-t border-stone-200/90 bg-white p-4 sm:px-5">
            <div className="mb-3 flex items-baseline justify-between">
              <div>
                <span className="block text-xs font-bold uppercase tracking-wider text-stone-500">
                  Total Amount
                </span>
                <span className="text-[11px] text-stone-400">Provisional until saved</span>
              </div>
              <strong className="text-2xl font-bold tracking-tight text-stone-900 tabular-nums">
                {formatCurrency(
                  (groupBooking ? groupTotalPrice : totalPrice) +
                    (isHomeService ? (homeServiceDistanceQuote?.travelFee ?? 0) : 0)
                )}
              </strong>
            </div>

            {rescheduleBookingId ? (
              <div className="mb-3 flex items-center gap-2 rounded-xl bg-stone-50 px-3 py-2 text-xs font-medium text-stone-600">
                <CreditCard size={14} className="text-stone-400" />
                <span>Payment</span>
                <span className="ml-auto text-stone-500">Preserved from order</span>
              </div>
            ) : (
              <div className="mb-3.5 rounded-xl border border-stone-200/80 bg-stone-50/70 p-3">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="flex items-center gap-1.5 text-stone-700">
                    <CreditCard size={14} className="text-stone-400" />
                    Payment Status
                  </span>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                      paymentReceived
                        ? "bg-[#e0f3e9] text-[#006044]"
                        : "bg-amber-100/80 text-amber-900"
                    )}
                  >
                    {paymentReceived ? "Paid in advance" : "Unpaid"}
                  </span>
                </div>
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-stone-700">
                  <input
                    type="checkbox"
                    checked={paymentReceived}
                    onChange={(event) => {
                      setPaymentReceived(event.target.checked);
                      setPaymentMethod("");
                    }}
                    disabled={isSaving || Boolean(rescheduleBookingId)}
                    className="rounded border-stone-300 text-[#006044]"
                  />
                  Full advance payment received
                </label>
                {paymentReceived ? (
                  <select
                    value={paymentMethod}
                    onChange={(event) =>
                      setPaymentMethod(event.target.value as typeof paymentMethod)
                    }
                    disabled={isSaving || Boolean(rescheduleBookingId)}
                    aria-label="Payment method"
                    className={cn(selectClassName(Boolean(fieldErrors.paymentMethod)), "mt-2 bg-white")}
                  >
                    <option value="">Select payment method…</option>
                    <option value="cash">Cash</option>
                    <option value="gcash">GCash</option>
                    <option value="maya">Maya</option>
                    <option value="card">Card</option>
                  </select>
                ) : null}
                <FieldError message={fieldErrors.paymentMethod} />
              </div>
            )}

            {pendingDriverRetry ? (
              <div
                role="alert"
                data-testid="driver-assignment-attention-card"
                className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="font-semibold">
                      Booking created. Driver assignment requires attention.
                    </div>
                    <p className="leading-snug text-amber-900">{pendingDriverRetry.errorMessage}</p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        disabled={
                          pendingDriverRetry.retrying || !driverId || selectedDriverUnavailable
                        }
                        onClick={async () => {
                          if (!pendingDriverRetry || pendingDriverRetry.retrying || !driverId)
                            return;
                          setPendingDriverRetry((prev) =>
                            prev ? { ...prev, retrying: true } : prev
                          );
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
                              const msg =
                                assignRes.error ?? "Driver assignment could not be completed.";
                              setPendingDriverRetry((prev) =>
                                prev ? { ...prev, retrying: false, errorMessage: msg } : prev
                              );
                              toast.error("Driver assignment still needs attention", {
                                description: msg,
                              });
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
                                description:
                                  "Booking and home-service driver dispatch are confirmed.",
                              });
                              if (successBehavior === "redirect") {
                                const params = new URLSearchParams({
                                  date,
                                  bookingId: savedBookingId,
                                });
                                router.push(`/crm/bookings?${params.toString()}`);
                              }
                            }
                          } catch (retryErr) {
                            setPendingDriverRetry((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    retrying: false,
                                    errorMessage:
                                      retryErr instanceof Error
                                        ? retryErr.message
                                        : "Driver retry failed.",
                                  }
                                : prev
                            );
                          }
                        }}
                        className="rounded-lg bg-amber-800 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-900 disabled:opacity-50"
                      >
                        {pendingDriverRetry.retrying
                          ? "Retrying Driver…"
                          : "Retry Driver Assignment"}
                      </button>
                      <button
                        type="button"
                        disabled={pendingDriverRetry.retrying}
                        onClick={() => {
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
                            const params = new URLSearchParams({
                              date,
                              bookingId: savedBookingId,
                            });
                            router.push(`/crm/bookings?${params.toString()}`);
                          }
                        }}
                        className="rounded-lg border border-amber-700/40 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                      >
                        Assign Later &amp; Finish
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {formDiagnostic ? (
              <div
                role="alert"
                aria-live="polite"
                data-testid="crm-booking-failure-card"
                className={cn(
                  "mb-3 rounded-xl border p-3 text-xs",
                  unresolvedSubmission || formDiagnostic.retrySafety === "verify_first"
                    ? "border-amber-300 bg-amber-50 text-amber-950"
                    : "border-red-200 bg-red-50 text-red-950"
                )}
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle
                    className={cn(
                      "mt-0.5 h-4 w-4 shrink-0",
                      unresolvedSubmission || formDiagnostic.retrySafety === "verify_first"
                        ? "text-amber-600"
                        : "text-red-600"
                    )}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-semibold">{formDiagnostic.title}</div>
                    {formDiagnostic.target ? (
                      <div className="inline-block rounded bg-white/80 px-1.5 py-0.5 text-[11px] font-medium">
                        {formDiagnostic.target}
                      </div>
                    ) : null}
                    <p className="leading-snug">{formDiagnostic.message}</p>
                    {formDiagnostic.correctiveAction ? (
                      <p className="pt-1 text-[11px] opacity-85">
                        <strong>Next step:</strong> {formDiagnostic.correctiveAction}
                      </p>
                    ) : null}
                    {unresolvedSubmission ? (
                      isDraftModifiedSinceSubmission ? (
                        <div className="mt-2 rounded-lg border border-amber-300 bg-amber-100 p-2 text-[11px]">
                          <div className="font-semibold">
                            Draft modified during unresolved submission
                          </div>
                          <div className="mt-1.5 flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={restoreSubmittedDraft}
                              className="rounded bg-amber-800 px-2 py-1 font-medium text-white"
                            >
                              Restore Submitted Draft
                            </button>
                            <button
                              type="button"
                              onClick={clearUnresolvedSubmissionState}
                              className="rounded border border-amber-800/40 bg-white px-2 py-1 text-amber-900"
                            >
                              I Verified: Not Created
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-1 text-[11px] font-semibold text-amber-800">
                          Use &ldquo;Verify &amp; Replay Booking&rdquo; to safely check if it was saved.
                        </div>
                      )
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => (onCancel ? onCancel() : router.push("/crm/bookings"))}
                disabled={isSaving}
                className="h-10.5 flex-1 rounded-xl border border-stone-200 bg-white text-xs font-semibold text-stone-700 transition hover:bg-stone-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={
                  isSaving ||
                  slotChecking ||
                  loadingCustomerIdentity ||
                  isDraftModifiedSinceSubmission ||
                  Boolean(pendingDriverRetry)
                }
                className="h-10.5 flex-[1.5] rounded-xl bg-[#006044] text-xs font-bold text-white shadow-xs transition hover:bg-[#004d37] disabled:opacity-55"
              >
                {isSaving
                  ? unresolvedSubmission
                    ? "Verifying…"
                    : "Saving…"
                  : slotChecking
                    ? "Checking…"
                    : isDraftModifiedSinceSubmission
                      ? "Pending Submission Unresolved"
                      : unresolvedSubmission
                        ? rescheduleBookingId
                          ? "Verify & Replay Changes"
                          : "Verify & Replay Booking"
                        : rescheduleBookingId
                          ? "Save Changes"
                          : "Save Booking"}
              </button>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

function FieldLabel({
  label,
  optional = false,
}: {
  label: string;
  optional?: boolean;
}) {
  return (
    <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-stone-700">
      <span>{label}</span>
      {optional ? <span className="font-normal text-stone-400">(optional)</span> : null}
    </label>
  );
}

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="mt-1 text-xs font-medium text-red-600">{message}</p>;
}

function ReceiptRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 border-t border-stone-200/70 pt-2.5">
      <span className="shrink-0 text-stone-500">{label}</span>
      <span className="min-w-0 text-right font-semibold text-stone-900 break-words">{value}</span>
    </div>
  );
}

function SummaryServices({ services }: { services: QuickBookingServiceOption[] }) {
  return (
    <div className="space-y-1.5">
      <div className="font-semibold text-stone-500">Services</div>
      {services.length > 0 ? (
        <ol className="space-y-1.5 rounded-xl border border-stone-200/80 bg-white p-2.5">
          {services.map((service, index) => (
            <li key={service.id} className="flex min-w-0 items-center justify-between gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate font-medium text-stone-900" title={service.name}>
                {index + 1}. {service.name}
              </span>
              <span className="shrink-0 text-stone-500 tabular-nums">
                {formatServiceDuration(service.durationMinutes)} · {formatCurrency(service.price)}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-stone-400">No service selected yet</p>
      )}
    </div>
  );
}

function inputClassName(hasError: boolean): string {
  return cn(
    "h-9.5 w-full rounded-xl border bg-white px-3 text-xs text-stone-900 outline-none transition placeholder:text-stone-400 focus:border-[#006044] focus:ring-2 focus:ring-[#006044]/10 disabled:cursor-not-allowed disabled:opacity-60",
    hasError ? "border-red-400" : "border-stone-200"
  );
}

function selectClassName(hasError: boolean): string {
  return cn(inputClassName(hasError), "appearance-auto");
}
