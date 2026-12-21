import type {
  GoogleAddressComponent,
  PlaceSelectResult,
} from "@/components/public/places-autocomplete";
import type { ScoredStaff } from "@/lib/assignments/recommendation-engine";
import type { BookingResourceBed } from "@/lib/bookings/booking-room-beds";
import { getBranchWalkInDefaults, parseBookingTime } from "@/lib/bookings/booking-clock-time";
import type { BookingOrderAttendeeInput } from "@/lib/bookings/booking-order-contract";
import type {
  CrmNextBestAlternative,
  CrmRoomCapacitySummary,
} from "@/lib/optimization/onsite-availability-adapter";
import type { ServiceLineQuote } from "@/lib/services/service-line-quote";
import type { BranchBookingRules } from "@/lib/validations/booking-rules";
import type { PendingBookingRequest } from "@/lib/bookings/pending-request-contract";

export type CrmBookingMode = "walkin" | "phone" | "standard_future" | "home_service";

export type AdministrativeBookingMode =
  | "standard"
  | "standard_future"
  | "walk_in"
  | "walkin"
  | "phone"
  | "home_service";

export type BookingServiceOption = {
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

export type BookingStaffOption = {
  id: string;
  name: string;
  nickname?: string | null;
  serviceIds: string[];
};

export type BookingResourceOption = {
  id: string;
  name: string;
  type?: string | null;
  capacity?: number | null;
  eligibleServiceIds?: string[];
  beds?: BookingResourceBed[];
};

export type BookingCustomerOption = {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
};

export type BookingRulesSummary = Pick<
  BranchBookingRules,
  | "inSpaStartTime"
  | "inSpaEndTime"
  | "homeServiceEnabled"
  | "homeServiceStartTime"
  | "homeServiceEndTime"
  | "maxAdvanceBookingDays"
>;

export type BookingModalRequest = {
  pendingRequest?: PendingBookingRequest;
  mode?: AdministrativeBookingMode;
  customerId?: string;
  branchId?: string;
  serviceId?: string;
  staffId?: string;
  resourceId?: string;
  date?: string;
  time?: string;
  name?: string;
  phone?: string;
  notes?: string;
  rescheduleBookingId?: string;
  rescheduleOrderId?: string | null;
  rebookedFromBookingId?: string;
  rebookedGuestName?: string;
  homeServiceAddress?: string;
  homeServiceAccessNote?: string;
};

export type BookingSuccessResult = {
  bookingId: string;
  date: string;
  mode: CrmBookingMode;
  customerId?: string;
  isHomeService: boolean;
  warning?: string;
  driverId?: string | null;
  driverAssignmentStatus?: "assigned" | "attention_required" | "unassigned";
  driverAssignmentError?: string | null;
};

export type CrmBookingWorkspaceProps = {
  pendingRequest?: PendingBookingRequest;
  branchId: string;
  branchName: string;
  bookingRules: BookingRulesSummary;
  initialMode: CrmBookingMode;
  initialCustomer?: BookingCustomerOption | null;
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
  rebookedFromBookingId?: string;
  rebookedGuestName?: string;
  services: BookingServiceOption[];
  staff: BookingStaffOption[];
  resources: BookingResourceOption[];
  successBehavior?: "redirect" | "stay";
  onCancel?: () => void;
  onRequestSaved?: () => void;
  onSuccess?: (result: BookingSuccessResult) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onGroupBookingChange?: (groupBooking: boolean) => void;
};

export type CustomerSearchSuggestion = {
  id: string;
  fullName: string;
  phoneSuffix: string;
};

export type AvailabilitySlotRow = {
  staff_id: string;
  slot_time: string;
  available: boolean;
};

export type CrmProviderAvailability = {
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

export type CrmAvailabilityResponse = {
  available: boolean;
  message?: string | null;
  warning?: string | null;
  reasonCode?: string | null;
  slots?: AvailabilitySlotRow[];
  availableStaffIds?: string[];
  providers?: CrmProviderAvailability[];
  roomSummary?: CrmRoomCapacitySummary | null;
  nextBestAlternatives?: CrmNextBestAlternative[];
};

export type TherapistAvailabilityStatus = "idle" | "loading" | "ready" | "empty" | "error";

export type HomeServiceDistanceQuote = {
  distanceKm: number;
  distanceSource: "google_driving" | "haversine_estimate";
  freeKm: number;
  extraKm: number;
  feePerExtraKm: number;
  travelFee: number;
  warning?: string;
};

export type SavedCustomerPlace = {
  key: string;
  formattedAddress: string;
  lat: number;
  lng: number;
  placeId: string;
  accessNote: string;
  addressComponents: GoogleAddressComponent[];
  mapUrl: string;
};

export type BookingFieldKey =
  | "customer"
  | "fullName"
  | "phone"
  | "service"
  | "staffId"
  | "driverId"
  | "date"
  | "time"
  | "homeServiceAddress"
  | "paymentMethod";

export type BookingFieldErrors = Partial<Record<BookingFieldKey, string>>;

export type BookingFailureDiagnostic = {
  title: string;
  message: string;
  correctiveAction?: string;
  field?: string;
  guestIndex?: number;
  guestName?: string;
  serviceName?: string;
  target?: string;
  retrySafety?: "safe" | "verify_first" | "do_not_retry";
};

export type PaymentMethod = "cash" | "gcash" | "maya" | "card" | "";

export type BookingDraftSnapshot = {
  mode: CrmBookingMode;
  selectedCustomer: BookingCustomerOption | null;
  fullName: string;
  phone: string;
  email: string;
  notes: string;
  date: string;
  time: string;
  staffId: string;
  customerRequestedTherapist: boolean;
  resourceId: string;
  paymentMethod: PaymentMethod;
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

export type UnresolvedSubmissionState = {
  key: string;
  fingerprint: string;
  snapshot: BookingDraftSnapshot;
};

export type PendingDriverRetryState = {
  bookingId: string;
  orderId: string | null;
  serviceLineIds: string[];
  errorMessage: string;
  retrying: boolean;
};

export type AttendanceQueueHint = {
  staffId: string;
  fullName: string;
  nickname: string | null;
  queuePosition: number;
  checkedInAt: string | null;
};

export type DriverRecommendationState = {
  drivers: ScoredStaff[];
  loading: boolean;
  error: string;
};

export const BOOKING_MODES: Array<{
  value: CrmBookingMode;
  label: string;
  shortHint: string;
}> = [
  { value: "walkin", label: "Walk-in", shortHint: "Now · In branch" },
  { value: "phone", label: "Phone / Future", shortHint: "Scheduled visit" },
  { value: "home_service", label: "Home Service", shortHint: "At customer address" },
];

export const CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE =
  "Please select a valid address from the search results so distance can be calculated.";

export const NO_SCHEDULED_THERAPIST_MESSAGE =
  "No qualified therapist can start at this exact time. Try another time or review staff schedules.";

export function toCrmBookingMode(mode: AdministrativeBookingMode | undefined): CrmBookingMode {
  if (mode === "phone") return "phone";
  if (mode === "home_service") return "home_service";
  if (mode === "standard" || mode === "standard_future") return "standard_future";
  return "walkin";
}

export function todayBranchYmd(): string {
  return getBranchWalkInDefaults().date;
}

export function nextQuarterBranchTime(): string {
  return getBranchWalkInDefaults().time.slice(0, 5);
}

export function normalizeClockTime(time: string): string {
  const parsed = parseBookingTime(time);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value.canonicalTime;
}

export function addDaysYmd(value: string, days: number): string {
  const [year = 0, month = 1, day = 1] = value.split("-").map(Number);
  const next = new Date(year, month - 1, day + days);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(
    next.getDate()
  ).padStart(2, "0")}`;
}

export function timeToMinutes(time: string): number | null {
  const [hourRaw, minuteRaw] = time.split(":");
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  return hour * 60 + minute;
}

export function formatDurationLabel(minutes: number): string {
  if (minutes <= 0) return "0 min";
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours === 0) return `${mins} min`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

export function formatBookingClock(value: string | null | undefined): string {
  if (!value) return "--";
  const parsed = parseBookingTime(value);
  return parsed.ok ? parsed.value.displayTime : value.slice(0, 5);
}

export function formatAttendanceTime(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDistanceKm(distanceKm: number): string {
  return `${distanceKm.toFixed(1)} km`;
}

export function serviceAvailableForMode(
  service: BookingServiceOption,
  mode: CrmBookingMode
): boolean {
  return mode === "home_service" ? service.availableHomeService : service.availableInSpa;
}

export function customerDisplayName(customer: BookingCustomerOption | null): string {
  return customer?.fullName.trim() || "";
}

export function mapServerErrorToFieldErrors(message: string): BookingFieldErrors {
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
