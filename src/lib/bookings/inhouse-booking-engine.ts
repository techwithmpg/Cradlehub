import "server-only";
import { captureBookingSmsConsent, capturePromotionalSmsConsent } from "@/lib/sms/consent";
import { createHash } from "node:crypto";
import {
  parsePendingBookingInput,
  pendingRequestErrorMessage,
} from "@/lib/bookings/pending-request-contract";

import { createAdminClient } from "@/lib/supabase/admin";
import { withSharedReads } from "@/lib/supabase/shared-reads";
import type { Json } from "@/types/supabase";
import {
  CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE,
  createInhouseBookingMultiSchema,
  type CreateInhouseBookingMultiInput,
} from "@/lib/validations/booking";
import { resolveExactCrmBookingTime } from "@/lib/engine/exact-crm-booking-time";
import { getBranchBusinessDate } from "@/lib/engine/slot-time";
import {
  computeManilaSessionTimestamps,
  parseBookingTime,
  getCrmReservationClockPolicy,
} from "@/lib/bookings/booking-clock-time";
import { isVipRoomName } from "@/lib/bookings/booking-room-beds";
import { validateBookingAgainstBranchRules } from "@/lib/queries/branch-booking-rules";
import { checkHomeServiceDispatchConflict } from "@/lib/bookings/dispatch-conflict";
import {
  buildHomeServicePricingBreakdown,
  calculateHomeServiceDistanceQuote,
  type HomeServiceDistanceQuote,
} from "@/lib/home-service/distance-service";
import { buildGoogleMapsSearchUrl } from "@/lib/maps/google-maps";
import {
  isResourceAvailable,
  autoAssignBookingResource,
  allocateResourcesForAttendees,
} from "@/lib/engine/resource-availability";
import {
  getServiceResourceEligibility,
  isEligibleTreatmentResource,
} from "@/lib/engine/service-resource-eligibility";
import { assignTherapistsForOrder } from "@/lib/engine/availability";
import { AppError, GroupTherapistAllocationError, SlotUnavailableError } from "@/types/errors";
import { createNotification } from "@/lib/notifications/create";
import { logError, logBusinessEvent } from "@/lib/logger";
import { revalidateOperationalBookingSurfaces } from "@/lib/bookings/revalidate-booking-surfaces";
import { scheduleBranchOptimizationReevaluation } from "@/lib/optimization/auto-reevaluate";
import { canAccessCrmWorkspace } from "@/lib/auth/crm-permissions";
import { isConsultationOnlyService } from "@/lib/bookings/consultation-only-service";
import { bookingCreationProvenance } from "@/lib/bookings/therapist-provenance";
import { resolveBookingLineQuotesForAttendees } from "@/lib/services/resolve-booking-line-quotes";
import {
  ServiceLineQuoteError,
  toServiceLineCommercialSnapshot,
} from "@/lib/services/service-line-quote";
import { saveDespiteConflict } from "@/lib/bookings/despite-conflict";
import { assignHomeServiceDriver } from "@/lib/home-service/dispatch-operations";
import {
  evaluateDriverEligibilityForWindow,
  type DriverBlockedTimeRow,
  type DriverOverrideRow,
  type DriverScheduleRow,
  type DriverTripForConflictCheck,
} from "@/lib/home-service/driver-eligibility";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";

export type BookingFailureDiagnostics = {
  ok: false;
  code: string;
  message: string;
  title?: string;
  field?:
    | "fullName"
    | "phone"
    | "date"
    | "time"
    | "staffId"
    | "driverId"
    | "service"
    | "resourceId"
    | "homeServiceAddress"
    | "paymentMethod"
    | "general";
  guestIndex?: number;
  guestName?: string;
  serviceId?: string;
  serviceName?: string;
  correctiveAction?: string;
  retrySafety?: "safe" | "verify_first" | "do_not_retry";
  diagnosticId?: string;
};

export type CreateInhouseBookingResult =
  | {
      ok: true;
      bookingId: string;
      orderId?: string;
      orderNumber?: string;
      serviceLineIds?: string[];
      attendeeIds?: string[];
      serviceCount?: number;
      attendeeCount?: number;
      warning?: string;
      driverId?: string | null;
      driverAssignmentStatus?: "assigned" | "attention_required" | "unassigned";
      driverAssignmentError?: string | null;
      remainingAttendeeIds?: string[];
      requestRevision?: number;
    }
  | BookingFailureDiagnostics;

export type InhouseBookingOperator = {
  authUserId: string;
  staff: {
    id: string;
    branch_id: string | null;
    system_role: string;
  } | null;
  staffRole: string | null;
  isDevBypass: boolean;
  supabase?: SupabaseClient<Database>;
};

type ServiceRow = {
  id: string;
  name: string;
  price: number;
  duration_minutes: number;
  buffer_before: number;
  buffer_after: number;
};

function timeToMinutes(t: string): number {
  const parts = t.split(":");
  const h = Number(parts[0] ?? "0");
  const m = Number(parts[1] ?? "0");
  return h * 60 + m;
}

function minutesToTime(mins: number): string {
  const hh = Math.floor(mins / 60);
  const mm = mins % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00`;
}

function phpCents(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

function computeEndTimeLocal(startTime: string, totalMinutes: number): string | null {
  const start = timeToMinutes(startTime);
  const end = start + totalMinutes;
  if (end >= 24 * 60) return null;
  return minutesToTime(end);
}

function formatBookingEngineError(error: unknown): unknown {
  if (error instanceof Error) return error;
  if (error && typeof error === "object") {
    const record = error as {
      code?: unknown;
      message?: unknown;
      details?: unknown;
      hint?: unknown;
    };
    const parts = [record.code, record.message, record.details, record.hint]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0);
    if (parts.length > 0) {
      return new Error(parts.join(" | "));
    }
  }
  return error;
}

function logBookingError(context: Record<string, unknown>, error: unknown) {
  logError("booking.crm.failed", {
    action: "booking.crm.create",
    ...context,
    error: formatBookingEngineError(error),
  });
}

export function normalizeCrmBookingInput(rawInput: unknown): unknown {
  if (!rawInput || typeof rawInput !== "object") return rawInput;
  const obj = rawInput as Record<string, unknown>;
  if (typeof obj.startTime === "string") {
    const parsed = parseBookingTime(obj.startTime);
    if (parsed.ok) {
      return {
        ...obj,
        startTime: parsed.value.canonicalTime,
      };
    }
  }
  return rawInput;
}

/** The checks before a save read the same rows many times; each is read once. */
export function executeInhouseBookingCreation(
  rawInput: unknown,
  operator: InhouseBookingOperator
): Promise<CreateInhouseBookingResult> {
  return withSharedReads(() => createInhouseBooking(rawInput, operator));
}

async function createInhouseBooking(
  rawInput: unknown,
  operator: InhouseBookingOperator
): Promise<CreateInhouseBookingResult> {
  const normalizedInput = normalizeCrmBookingInput(rawInput);
  const parsed = createInhouseBookingMultiSchema.safeParse(normalizedInput);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const fieldName = firstIssue?.path[0];
    let guestIndex: number | undefined = undefined;
    let field: BookingFailureDiagnostics["field"] = undefined;
    if (fieldName === "attendees" && typeof firstIssue?.path[1] === "number") {
      guestIndex = firstIssue.path[1];
      const subField = firstIssue.path[2];
      if (subField === "serviceIds") field = "service";
      else if (subField === "name") field = "fullName";
    } else if (fieldName === "fullName") field = "fullName";
    else if (fieldName === "phone") field = "phone";
    else if (fieldName === "serviceIds") field = "service";
    else if (fieldName === "date") field = "date";
    else if (fieldName === "startTime") field = "time";
    else if (fieldName === "staffId") field = "staffId";
    else if (fieldName === "resourceId") field = "resourceId";
    else if (fieldName === "paymentMethod") field = "paymentMethod";
    else if (typeof fieldName === "string" && fieldName.startsWith("homeService"))
      field = "homeServiceAddress";

    console.error("[CRM_BOOKING] validation failed", parsed.error.flatten());
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      title: "Please check your booking details",
      message: firstIssue?.message ?? "Please check your input and try again.",
      field,
      guestIndex,
      correctiveAction: "Review and correct the highlighted fields.",
      retrySafety: "safe",
    };
  }

  const fullRequestInput=structuredClone(parsed.data);
  const originalGroupBooking=(parsed.data.attendees?.length??0)>1;
  const d: CreateInhouseBookingMultiInput = parsed.data;
  if (d.confirmAttendeeIds && d.attendees) {
    d.attendees=d.attendees.filter((guest)=>d.confirmAttendeeIds!.includes(guest.id));
    d.serviceIds=[...new Set(d.attendees.flatMap((guest)=>guest.serviceIds))];
    if (!d.attendees.some((guest)=>guest.isOrganizer)) { d.staffId=undefined; d.customerRequestedTherapist=false; }
    d.startTime=d.attendees.map((guest)=>guest.startTime??d.startTime).sort()[0]??d.startTime;
  }
  if (d.customerRequestedTherapist && !d.staffId) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      title: "Therapist selection required",
      message: "Select a therapist requested by the customer.",
      field: "staffId",
      correctiveAction: "Select a therapist or uncheck the customer request.",
      retrySafety: "safe",
    };
  }
  const attendees = d.attendees ?? [
    {
      id: crypto.randomUUID(),
      name: d.fullName,
      isOrganizer: true,
      serviceIds: d.serviceIds,
    },
  ];
  const groupBooking = originalGroupBooking || attendees.length > 1;
  if (attendees.length > 1 && d.customerRequestedTherapist) {
    return {
      ok: false,
      code: "EXACT_THERAPIST_UNSUPPORTED_FOR_GROUP",
      title: "Exact therapist unsupported for group",
      message:
        "Exact therapist allocation is unsupported for group bookings. Proceed with a non-guaranteed preference after customer agreement, or return to single booking.",
      field: "staffId",
      correctiveAction:
        "Proceed with a non-guaranteed preference after customer agreement, or return to single booking.",
      retrySafety: "safe",
    };
  }
  const groupInputHash = groupBooking
    ? createHash("sha256").update(JSON.stringify(fullRequestInput)).digest("hex")
    : null;
  const allServiceIds = [...new Set(attendees.flatMap((attendee) => attendee.serviceIds))];
  const orderedServiceIds = attendees.flatMap((attendee) => attendee.serviceIds);
  const deliveryType = d.deliveryType ?? (d.type === "home_service" ? "home_service" : "in_spa");
  const crmBookingMode =
    d.crmBookingMode ?? (deliveryType === "home_service" ? "home_service" : "walkin");
  const parsedStartTime = parseBookingTime(d.startTime);
  if (!parsedStartTime.ok) {
    return {
      ok: false,
      code: "INVALID_BOOKING_TIME",
      title: "Invalid booking time",
      message: parsedStartTime.error,
      field: "time",
      correctiveAction: "Select a valid time format (HH:MM).",
      retrySafety: "safe",
    };
  }
  const startTime = parsedStartTime.value.canonicalTime;
  const paymentReceived = d.paymentReceived ?? false;
  const cleanPhone = d.phone?.trim() ? d.phone.replace(/\s/g, "") : null;

  const { staff, staffRole, isDevBypass } = operator;

  if (isDevBypass) {
    // Dev bypass: allow booking creation with explicit branchId
    if (!d.branchId) {
      return {
        ok: false,
        code: "BRANCH_MISSING",
        title: "Branch missing",
        message: "Dev bypass active — please provide an explicit branchId in the booking form.",
        field: "general",
        correctiveAction: "Select a branch before saving.",
        retrySafety: "safe",
      };
    }
  } else if (!staff || !staffRole || !canAccessCrmWorkspace(staffRole)) {
    return {
      ok: false,
      code: "UNAUTHORIZED",
      title: "Access restricted",
      message: "You do not have permission to create bookings.",
      field: "general",
      correctiveAction: "Sign in with an account authorized to create bookings.",
      retrySafety: "do_not_retry",
    };
  }

  const resolvedBranchId = d.branchId ?? staff?.branch_id;
  if (!resolvedBranchId) {
    return {
      ok: false,
      code: "BRANCH_MISSING",
      title: "Branch missing",
      message: "You are not assigned to a branch. Please contact an administrator.",
      field: "general",
      correctiveAction: "Contact an administrator to assign a branch.",
      retrySafety: "do_not_retry",
    };
  }

  if (!isDevBypass && staff && staffRole !== "owner" && staff.branch_id !== resolvedBranchId) {
    return {
      ok: false,
      code: "CRM_BRANCH_FORBIDDEN",
      title: "Branch forbidden",
      message: "You can only create bookings for your assigned branch.",
      field: "general",
      correctiveAction: "Switch to your assigned branch before creating bookings.",
      retrySafety: "do_not_retry",
    };
  }

  // Home service requires address details
  if (deliveryType === "home_service") {
    if (!d.homeServiceAddress?.trim() && !d.homeServiceFormattedAddress?.trim()) {
      return {
        ok: false,
        code: "HS_ADDRESS_MISSING",
        title: "Home service address required",
        message: "Enter the complete home-service address.",
        field: "homeServiceAddress",
        correctiveAction: "Select a complete address using Google Places search.",
        retrySafety: "safe",
      };
    }
    if (
      !d.homeServicePlaceId?.trim() ||
      typeof d.homeServiceLat !== "number" ||
      typeof d.homeServiceLng !== "number"
    ) {
      return {
        ok: false,
        code: "HS_LOCATION_MISSING",
        title: "Precise location required",
        message: CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE,
        field: "homeServiceAddress",
        correctiveAction: "Select an address with verified coordinates from the dropdown.",
        retrySafety: "safe",
      };
    }
  }

  const logContext = {
    branchId: resolvedBranchId,
    staffId: d.staffId ?? "auto",
    serviceIds: allServiceIds,
    bookingDate: d.date,
    startTime,
    operatorId: staff?.id ?? (isDevBypass ? "dev-bypass" : operator.authUserId),
    operatorRole: staff?.system_role ?? (isDevBypass ? "dev-bypass" : (staffRole ?? "unknown")),
  };
  const pendingRequestPayload = d.pendingRequestId ? parsePendingBookingInput(fullRequestInput,resolvedBranchId).data : undefined;

  let rebookedFromOrderId: string | null = null;
  if (d.rebookedFromBookingId) {
    if (isDevBypass) {
      return {
        ok: false,
        code: "REQUEST_FORBIDDEN",
        message: "An authorized staff session is required.",
        retrySafety: "do_not_retry",
      };
    }
    const { data: sourceRow, error: sourceError } = await createAdminClient()
      .from("bookings")
      .select("id, branch_id, order_id, status")
      .eq("id", d.rebookedFromBookingId)
      .maybeSingle();
    if (sourceError) throw sourceError;
    if (
      !sourceRow ||
      sourceRow.branch_id !== resolvedBranchId ||
      sourceRow.status !== "cancelled"
    ) {
      return {
        ok: false,
        code: "REBOOK_SOURCE_INVALID",
        title: "Cancelled booking unavailable",
        message:
          "Only cancelled appointments from this branch can be rebooked with provenance.",
        field: "general",
        correctiveAction:
          "Create a standard new booking or reopen a valid cancelled appointment.",
        retrySafety: "do_not_retry",
      };
    }
    rebookedFromOrderId = sourceRow.order_id ?? null;
  }

  try {
    if (d.pendingRequestId) {
      if (isDevBypass)
        return {
          ok: false,
          code: "REQUEST_FORBIDDEN",
          message: "An authorized staff session is required.",
          retrySafety: "do_not_retry",
        };
      const client = createAdminClient();
      const { data: request, error } = await (
        client as unknown as {
          from: (table: string) => {
            select: (columns: string) => {
              eq: (
                key: string,
                value: string
              ) => {
                eq: (
                  key: string,
                  value: string
                ) => {
                  maybeSingle: () => Promise<{
                    data: {
                      status: string;
                      revision: number;
                      confirmation_key: string | null;
                      confirmed_segments: Array<{ key:string; attendee_ids:string[]; result:{service_line_ids?:string[];order_id?:string;order_number?:string;remaining_attendee_ids?:string[];request_revision?:number} }>;
                      confirmation_result: {
                        service_line_ids?: string[];
                        order_id?: string;
                        order_number?: string;
                      } | null;
                    } | null;
                    error: { code: string } | null;
                  }>;
                };
              };
            };
          };
        }
      )
        .from("crm_booking_requests")
        .select("status,revision,confirmation_key,confirmation_result,confirmed_segments")
        .eq("id", d.pendingRequestId)
        .eq("branch_id", resolvedBranchId)
        .maybeSingle();
      if (error || !request)
        return {
          ok: false,
          code: "REQUEST_UNAVAILABLE",
          message: pendingRequestErrorMessage(error?.code ?? ""),
          retrySafety: "do_not_retry",
        };
      const previousSegment=request.confirmed_segments?.find((segment)=>segment.key===d.idempotencyKey)?.result;
      if (previousSegment?.service_line_ids?.[0]) return {ok:true,bookingId:previousSegment.service_line_ids[0],orderId:previousSegment.order_id,
        orderNumber:previousSegment.order_number,serviceLineIds:previousSegment.service_line_ids,
        remainingAttendeeIds:fullRequestInput.attendees?.map((guest)=>guest.id).filter((id)=>!request.confirmed_segments.some((segment)=>segment.attendee_ids.includes(id)))??[],requestRevision:request.revision,
        warning:"This guest selection was already confirmed. Reopen the request to review the latest remaining arrangements."};
      if (request.status === "confirmed") {
        const receipt = request.confirmation_result;
        if (request.confirmation_key === d.idempotencyKey && receipt?.service_line_ids?.[0]) {
          return {
            ok: true,
            bookingId: receipt.service_line_ids[0],
            orderId: receipt.order_id,
            orderNumber: receipt.order_number,
            serviceLineIds: receipt.service_line_ids,
            warning:
              "This saved request was already confirmed. Open the existing booking to review its current arrangements.",
          };
        }
        return {
          ok: false,
          code: "REQUEST_ALREADY_CONFIRMED",
          message: pendingRequestErrorMessage("REQUEST_ALREADY_CONFIRMED"),
          retrySafety: "do_not_retry",
        };
      }
      if (request.status !== "pending" || request.revision !== d.pendingRequestRevision) {
        return {
          ok: false,
          code: "REQUEST_REVISION_CONFLICT",
          message: pendingRequestErrorMessage("REQUEST_REVISION_CONFLICT"),
          retrySafety: "do_not_retry",
        };
      }
      const targetAttendeeIds =
        d.confirmAttendeeIds ?? fullRequestInput.attendees?.map((guest) => guest.id) ?? [];
      if (
        targetAttendeeIds.some((id) =>
          request.confirmed_segments?.some((segment) => segment.attendee_ids.includes(id))
        )
      ) {
        return {
          ok: false,
          code: "REQUEST_ALREADY_CONFIRMED",
          message:
            "Some selected guests are already confirmed. Reopen the request to arrange the remaining guests.",
          retrySafety: "do_not_retry",
        };
      }
    }
    if (groupBooking && d.idempotencyKey) {
      const replayClient = createAdminClient();
      const { data: existingOrder, error: replayError } = await replayClient
        .from("booking_orders")
        .select("id, order_number, metadata")
        .eq("idempotency_key", d.idempotencyKey)
        .eq("branch_id", resolvedBranchId)
        .maybeSingle();
      if (replayError) throw replayError;
      if (existingOrder) {
        const metadata = existingOrder.metadata as Record<string, unknown> | null;
        if (metadata?.crm_input_hash !== groupInputHash) {
          return {
            ok: false,
            code: "IDEMPOTENCY_CONFLICT",
            title: "Conflicting booking submission",
            message: "This booking request key was already used for different details.",
            field: "general",
            correctiveAction:
              "Check existing bookings to confirm whether the order was already saved.",
            retrySafety: "verify_first",
          };
        }
        const [attendeeRows, bookingRows] = await Promise.all([
          replayClient
            .from("booking_attendees")
            .select("id, sequence")
            .eq("booking_order_id", existingOrder.id),
          replayClient
            .from("bookings")
            .select("id, attendee_id, line_sequence, driver_id")
            .eq("order_id", existingOrder.id),
        ]);
        if (attendeeRows.error || bookingRows.error) throw attendeeRows.error ?? bookingRows.error;
        const sortedAttendees = [...(attendeeRows.data ?? [])].sort(
          (a, b) => a.sequence - b.sequence
        );
        const sequenceById = new Map(sortedAttendees.map((row) => [row.id, row.sequence]));
        const sortedBookings = [...(bookingRows.data ?? [])].sort(
          (a, b) =>
            (sequenceById.get(a.attendee_id ?? "") ?? 0) -
              (sequenceById.get(b.attendee_id ?? "") ?? 0) ||
            (a.line_sequence ?? 0) - (b.line_sequence ?? 0)
        );
        const serviceLineIds = sortedBookings.map((row) => row.id);
        if (
          serviceLineIds.length !== orderedServiceIds.length ||
          sortedAttendees.length !== attendees.length
        ) {
          throw new Error("Group booking replay rows are incomplete");
        }
        const replayDriverIds = sortedBookings
          .map((row) => row.driver_id)
          .filter((id): id is string => Boolean(id));
        const allLinesHaveDriver =
          sortedBookings.length > 0 && sortedBookings.every((row) => Boolean(row.driver_id));
        const replayDriverId: string | null = replayDriverIds[0] ?? null;
        const replayDriverStatus: "assigned" | "attention_required" | "unassigned" | undefined =
          deliveryType === "home_service"
            ? allLinesHaveDriver
              ? "assigned"
              : d.driverId
                ? "attention_required"
                : "unassigned"
            : undefined;
        const replayDriverError: string | null =
          replayDriverStatus === "attention_required"
            ? "Booking already exists without a confirmed driver. Retry driver assignment separately without recreating the booking."
            : null;

        return {
          ok: true,
          bookingId: serviceLineIds[0]!,
          orderId: existingOrder.id,
          orderNumber: existingOrder.order_number,
          serviceLineIds,
          attendeeIds: sortedAttendees.map((row) => row.id),
          serviceCount: serviceLineIds.length,
          attendeeCount: sortedAttendees.length,
          driverId: replayDriverId,
          driverAssignmentStatus: replayDriverStatus,
          driverAssignmentError: replayDriverError,
        };
      }
    }
    if (d.allowPastStartTime && d.date !== getBranchBusinessDate()) {
      return {
        ok: false,
        code: "PAST_TIME_PROHIBITED",
        title: "Today's date required",
        message: "Already-started bookings can only be recorded for today's business date.",
        field: "date",
        correctiveAction: "Select today's date to record a session that has already started.",
        retrySafety: "safe",
      };
    }

    const rulesCheck = await validateBookingAgainstBranchRules({
      branchId: resolvedBranchId,
      bookingType: d.type,
      date: d.date,
      startTime,
    });

    // CRM intake takes any booking. A contradicted rule is reported, not enforced;
    // only a date that has already passed is refused, because it is almost always a typo.
    const intakeWarnings: string[] = [];
    if (!rulesCheck.ok && rulesCheck.code !== "PAST_DATE") {
      if (!d.allowPastStartTime) {
        intakeWarnings.push(
          rulesCheck.code === "OPERATING_HOURS_VIOLATION"
            ? "This time is outside the branch's booking hours."
            : rulesCheck.code === "ADVANCE_LIMIT_EXCEEDED"
              ? "This date is further ahead than the branch normally accepts."
              : rulesCheck.message
        );
      }
    } else if (!rulesCheck.ok) {
      console.error("[CRM_BOOKING] branch rules failed", { ...logContext, rulesCheck });
      const isPast = rulesCheck.code === "PAST_DATE" || rulesCheck.message.includes("passed");
      return {
        ok: false,
        code: rulesCheck.code ?? "BOOKING_RULES_ERROR",
        title: isPast ? "Selected date has passed" : "Branch booking rule limit",
        message: rulesCheck.message,
        field:
          rulesCheck.field ?? (isPast || rulesCheck.message.includes("advance") ? "date" : "time"),
        correctiveAction:
          rulesCheck.correctiveAction ??
          "Select a valid booking date and time within branch hours.",
        retrySafety: "safe",
      };
    }

    const admin = createAdminClient();

    // Share commercial-term reads across all guests while independently loading
    // the timing and consultation fields required by CRM booking creation.
    const [catalogServicesResult, branchOverridesResult, attendeeQuotes] =
      await Promise.all([
        admin
          .from("services")
          .select(
            "id, name, price, duration_minutes, buffer_before, buffer_after, metadata, is_active, service_categories(name)"
          )
          .in("id", allServiceIds),
        admin
          .from("branch_services")
          .select("service_id, custom_price, custom_duration_minutes")
          .eq("branch_id", resolvedBranchId)
          .in("service_id", allServiceIds)
          .eq("is_active", true),
        resolveBookingLineQuotesForAttendees({
          branchId: resolvedBranchId,
          attendees: attendees.map((attendee, index) => ({
            serviceIds: attendee.serviceIds,
            serviceLines:
              d.attendees?.[index]?.serviceLines ?? (d.attendees ? undefined : d.serviceLines),
          })),
          audience: "crm",
          deliveryMode: deliveryType,
        }),
      ]);

    if (catalogServicesResult.error) throw catalogServicesResult.error;
    const consultationServices = catalogServicesResult.data ?? [];
    const requiresManualArrangement = consultationServices.some((service) => {
      const categoryValue = service.service_categories;
      const category = Array.isArray(categoryValue) ? categoryValue[0] : categoryValue;
      return isConsultationOnlyService({
        name: service.name,
        categoryName: category?.name ?? null,
        metadata: service.metadata,
      });
    });
    if (requiresManualArrangement && !d.staffId && !d.attendees?.every((guest)=>guest.staffId)) {
      return {
        ok: false,
        code: "MANUAL_ARRANGEMENT_REQUIRED",
        title: "Coordinating provider required",
        message:
          "Select a coordinating provider and confirm the full participant and staffing arrangement manually.",
        field: "staffId",
        correctiveAction:
          "Select an available staff member to coordinate this consultation package.",
        retrySafety: "safe",
      };
    }

    let attendeeStaffIds: string[];
    let selectedExactProvider:
      | Awaited<ReturnType<typeof resolveExactCrmBookingTime>>["providers"][number]
      | undefined;
    let availabilityWarning: string | undefined;
    const attendeeStartTimes = attendees.map(
      (_, index) => d.attendees?.[index]?.startTime ?? startTime
    );
    if (groupBooking) {
      try {
        const assignments = await assignTherapistsForOrder({
          branchId: resolvedBranchId,
          date: d.date,
          startTime,
          deliveryMode: deliveryType,
          preferredStaffId: d.staffId,
          crmBookingMode,
          allowPastStartTime: Boolean(d.allowPastStartTime),
          requireStaffServiceAssignment: true,
          requireCurrentCheckIn: getCrmReservationClockPolicy({
            date: d.date,
            startTime,
            bookingMode: crmBookingMode,
            openingTime: rulesCheck.rules.inSpaStartTime ?? "00:00:00",
            allowPastStartTime: Boolean(d.allowPastStartTime),
          }).requireCurrentCheckIn,
          travelBufferMins:
            deliveryType === "home_service"
              ? (d.travelBufferMins ?? rulesCheck.rules.travelBufferMins)
              : 0,
          attendees: attendees.map((attendee, index) => ({
            id: attendee.id,
            serviceIds: attendee.serviceIds,
            selectedDurationMinutes: attendeeQuotes[index]!.map(
              (quote) => quote.selectedDurationMinutes
            ),
            startTime: attendeeStartTimes[index],
            staffId: d.attendees?.[index]?.staffId,
          })),
        });
        attendeeStaffIds = attendees.map((attendee) => {
          const assignment = assignments.find((item) => item.attendeeId === attendee.id);
          if (!assignment) throw new SlotUnavailableError();
          return assignment.staffId;
        });
      } catch (groupAllocErr) {
        if (!d.allowPastStartTime) {
          // Nobody fits every rule, so give each guest the best remaining therapist.
          const used = new Set<string>();
          attendeeStaffIds = [];
          for (const [index, attendee] of attendees.entries()) {
            const requested = d.attendees?.[index]?.staffId ?? (index === 0 ? d.staffId : undefined);
            const { providers } = await resolveExactCrmBookingTime({
              branchId: resolvedBranchId,
              serviceIds: attendee.serviceIds,
              selectedDurationMinutes: attendeeQuotes[index]!.map(
                (quote) => quote.selectedDurationMinutes
              ),
              date: d.date,
              startTime: attendeeStartTimes[index]!,
              bookingMode: crmBookingMode,
              deliveryType,
              openIntake: true,
            });
            const chosen =
              providers.find((provider) => provider.staffId === requested) ??
              providers.find((provider) => !used.has(provider.staffId)) ??
              providers[0];
            if (!chosen) throw groupAllocErr;
            if (used.has(chosen.staffId)) {
              intakeWarnings.push(`${chosen.nickname || chosen.fullName} is assigned to more than one guest.`);
            }
            if (chosen.intakeIssue && chosen.warning) intakeWarnings.push(chosen.warning);
            used.add(chosen.staffId);
            attendeeStaffIds.push(chosen.staffId);
          }
        } else {
        const { data: branchStaffRows } = await admin
          .from("staff")
          .select("id")
          .eq("branch_id", resolvedBranchId)
          .eq("is_active", true)
          .limit(20);
        const fallbackPool = (branchStaffRows ?? []).map((row) => row.id);
        attendeeStaffIds = attendees.map((attendee, index) => {
          const explicit =
            d.attendees?.[index]?.staffId ?? (index === 0 ? d.staffId : undefined);
          return explicit ?? fallbackPool[index % Math.max(1, fallbackPool.length)] ?? "";
        });
        if (attendeeStaffIds.some((id) => !id)) throw groupAllocErr;
        }
      }
      availabilityWarning = requiresManualArrangement
        ? "Manual arrangement required: confirm every participant, provider, room, and time before finalizing."
        : undefined;
    } else {
      const exactAvailability = await resolveExactCrmBookingTime({
        branchId: resolvedBranchId,
        serviceIds: d.serviceIds,
        selectedDurationMinutes: attendeeQuotes[0]!.map((quote) => quote.selectedDurationMinutes),
        date: d.date,
        startTime,
        bookingMode: crmBookingMode,
        deliveryType,
        staffId: d.staffId,
        allowPastStartTime: Boolean(d.allowPastStartTime),
        openIntake: !d.allowPastStartTime,
        travelBufferMins:
          deliveryType === "home_service"
            ? (d.travelBufferMins ?? rulesCheck.rules.travelBufferMins)
            : 0,
      });
      if (!exactAvailability.available) {
        if (d.allowPastStartTime) {
          const fallbackProvider =
            (d.staffId
              ? exactAvailability.providers.find((provider) => provider.staffId === d.staffId)
              : exactAvailability.providers.find((provider) => provider.selectable)) ??
            exactAvailability.providers[0];
          let resolvedFallbackStaffId = d.staffId ?? fallbackProvider?.staffId;
          if (!resolvedFallbackStaffId) {
            const { data: anyActiveStaff } = await admin
              .from("staff")
              .select("id")
              .eq("branch_id", resolvedBranchId)
              .eq("is_active", true)
              .limit(1)
              .maybeSingle();
            resolvedFallbackStaffId = anyActiveStaff?.id;
          }
          if (!resolvedFallbackStaffId) {
            return {
              ok: false,
              code: "NO_STAFF_CONFIGURED",
              title: "No staff available",
              message: "Select an active therapist to record this booking.",
              field: "staffId",
              correctiveAction: "Select an active staff member at this branch.",
              retrySafety: "safe",
            };
          }
          selectedExactProvider = fallbackProvider;
          attendeeStaffIds = [resolvedFallbackStaffId];
        } else {
          let code = "EXACT_TIME_UNAVAILABLE";
          let title = "Time unavailable";
          let field: BookingFailureDiagnostics["field"] = "time";
          let correctiveAction = "Choose another available start time.";

          if (exactAvailability.reasonCode === "outside_in_spa_hours") {
            code = "OPERATING_HOURS_VIOLATION";
            title = "Outside operating hours";
            correctiveAction = "Select a start time within branch in-spa operating hours.";
          } else if (exactAvailability.reasonCode === "outside_home_service_hours") {
            code = "OPERATING_HOURS_VIOLATION";
            title = "Outside home service hours";
            correctiveAction = "Select a start time within home service dispatch hours.";
          } else if (exactAvailability.reasonCode === "past_time") {
            code = "PAST_TIME_PROHIBITED";
            title = "Selected time has passed";
            correctiveAction = "Choose a future time.";
          } else if (exactAvailability.reasonCode === "missing_service_capability") {
            code = "MISSING_SERVICE_CAPABILITY";
            title = "Therapist qualification mismatch";
            field = "staffId";
            correctiveAction = "Choose an available qualified therapist or select Automatic.";
          } else if (exactAvailability.reasonCode === "blocked_by_booking") {
            code = "THERAPIST_BOOKING_CONFLICT";
            title = "Therapist already booked";
            field = "staffId";
            correctiveAction = "Choose another therapist or select a different start time.";
          } else if (exactAvailability.reasonCode === "attendance_required_for_walkin") {
            code = "THERAPIST_CLOCK_IN_REQUIRED";
            title = "Therapist not clocked in";
            field = "staffId";
            correctiveAction =
              "Ask a qualified scheduled therapist to clock in, then retry the immediate walk-in.";
          } else if (exactAvailability.reasonCode === "no_schedule_for_time") {
            code = "NO_SCHEDULE_AT_START";
            title = "Therapist not scheduled";
            correctiveAction = "Choose a time during scheduled staff shifts.";
          }

          return {
            ok: false,
            code,
            title,
            message:
              exactAvailability.message ??
              "No qualified therapist can start at the selected exact time.",
            field,
            correctiveAction,
            retrySafety: "safe",
          };
        }
      } else {
        selectedExactProvider = d.staffId
          ? exactAvailability.providers.find(
              (provider) => provider.staffId === d.staffId && provider.selectable
            )
          : exactAvailability.providers.find((provider) => provider.selectable);
        if (!selectedExactProvider) {
          return {
            ok: false,
            code: "EXACT_TIME_UNAVAILABLE",
            title: "Therapist unavailable",
            message: "No qualified therapist can start at the selected exact time.",
            field: "staffId",
            correctiveAction: "Choose another available therapist or select another time.",
            retrySafety: "safe",
          };
        }
        attendeeStaffIds = [selectedExactProvider.staffId];
        if (selectedExactProvider.intakeIssue && selectedExactProvider.warning) {
          intakeWarnings.push(selectedExactProvider.warning);
        }
      }
      availabilityWarning =
        Array.from(
          new Set(
            [
              requiresManualArrangement
                ? "Manual arrangement required: the selected provider is only the coordinator; confirm every participant, provider, room, and time before finalizing."
                : null,
              exactAvailability.warning,
              selectedExactProvider?.warning,
            ].filter((warning): warning is string => Boolean(warning))
          )
        ).join(" ") || undefined;
    }
    const resolvedStaffId = attendeeStaffIds[0]!;

    let resolvedResourceId = d.resourceId ?? null;
    let resolvedResourceBedId =
      deliveryType === "home_service" || groupBooking || !resolvedResourceId
        ? null
        : (d.resourceBedId ?? null);

    // ── Reuse pre-fetched catalog & branch_services rows (zero extra DB round-trip!) ──
    const combinedServicesResult = catalogServicesResult;
    const combinedOverridesResult = branchOverridesResult;

    if (combinedServicesResult.error || combinedOverridesResult.error) {
      return {
        ok: false,
        code: "SERVICE_TIMING_ERROR",
        title: "Service timing error",
        message: "Could not calculate the service duration. Please refresh and try again.",
        field: "general",
        correctiveAction: "Refresh the page and reselect your services.",
        retrySafety: "safe",
      };
    }

    const durationServiceById = new Map(
      (combinedServicesResult.data ?? []).map((service) => [service.id, service])
    );
    const attendeeDurations = attendees.map((attendee, attendeeIndex) =>
      attendee.serviceIds.reduce((sum, id, lineIndex) => {
        const service = durationServiceById.get(id);
        return (
          sum +
          (service
            ? attendeeQuotes[attendeeIndex]![lineIndex]!.selectedDurationMinutes +
              Number(service.buffer_before) +
              Number(service.buffer_after)
            : 0)
        );
      }, 0)
    );
    const combinedEndTime = computeEndTimeLocal(
      startTime,
      Math.max(
        ...attendeeDurations.map(
          (minutes, index) =>
            timeToMinutes(attendeeStartTimes[index]!) - timeToMinutes(startTime) + minutes
        )
      )
    );
    const attendeeEndTimes = attendeeDurations.map((minutes, index) =>
      computeEndTimeLocal(attendeeStartTimes[index]!, minutes)
    );
    if (!combinedEndTime) {
      return {
        ok: false,
        code: "TIME_TOO_LATE",
        title: "Booking crosses midnight",
        message:
          "This booking crosses midnight. Choose an earlier start time until overnight booking is supported.",
        field: "time",
        correctiveAction: "Select an earlier start time so the service finishes before midnight.",
        retrySafety: "safe",
      };
    }

    let automaticDriverQueue: string[] = [];
    let automaticDriverWarning: string | null = null;
    if (deliveryType === "home_service" && d.driverArrangement !== "later" && !d.driverId) {
      try {
        const [{buildProspectiveDriverRecommendationContext},{scoreDriverCandidates}]=await Promise.all([
          import("@/lib/queries/assignment-recommendations"),import("@/lib/assignments/recommendation-engine")]);
        const context=await buildProspectiveDriverRecommendationContext({branchId:resolvedBranchId,bookingDate:d.date,
          startTime,endTime:combinedEndTime,attendeeCount:attendees.length,travelBufferMins:d.travelBufferMins ?? rulesCheck.rules.travelBufferMins},{supabase:admin,throwOnError:true,branchId:resolvedBranchId});
        const eligible = scoreDriverCandidates(context).filter((candidate) => candidate.status !== "unavailable");
        automaticDriverQueue = [
          ...eligible.filter((c) => c.status === "recommended").map((c) => c.staffId),
          ...eligible.filter((c) => c.status !== "recommended").map((c) => c.staffId),
        ];
        d.driverId = automaticDriverQueue[0] ?? null;
      } catch {
        automaticDriverWarning =
          "Driver availability could not be verified automatically. Assign or confirm driver in Dispatch.";
      }
      if (!d.driverId && !automaticDriverWarning) {
        automaticDriverWarning =
          "No scheduled driver is currently free for this window. Booking is confirmed and flagged in Dispatch.";
      }
    }
    if (deliveryType === "home_service" && d.driverId) {
      const { data: driverRowRaw, error: driverRowError } = await admin
        .from("staff")
        .select(
          "id, branch_id, system_role, staff_type, is_active, archived_at, merged_into_staff_id, metadata"
        )
        .eq("id", d.driverId)
        .maybeSingle();

      const driverRow = driverRowRaw as {
        id: string;
        branch_id: string | null;
        system_role: string | null;
        staff_type: string | null;
        is_active: boolean | null;
        archived_at?: string | null;
        merged_into_staff_id?: string | null;
        metadata?: unknown;
      } | null;

      if (driverRowError || !driverRow) {
        return {
          ok: false,
          code: "DRIVER_NOT_FOUND",
          title: "Driver not found",
          message: "The selected driver could not be found.",
          field: "driverId",
          correctiveAction: "Select another eligible driver or choose 'Assign driver later'.",
          retrySafety: "safe",
        };
      }

      const [driverSchedulesRes, driverOverridesRes, driverBlockedRes, driverTripsRes] =
        await Promise.all([
          admin
            .from("staff_schedules")
            .select(
              "id, staff_id, day_of_week, shift_type, start_time, end_time, is_active, window_order, ends_next_day"
            )
            .eq("staff_id", d.driverId),
          admin
            .from("schedule_overrides")
            .select(
              "id, staff_id, override_date, shift_type, is_day_off, start_time, end_time, ends_next_day"
            )
            .eq("staff_id", d.driverId)
            .eq("override_date", d.date),
          admin
            .from("blocked_times")
            .select("staff_id, block_date, start_time, end_time")
            .eq("staff_id", d.driverId)
            .eq("block_date", d.date),
          admin
            .from("bookings")
            .select(
              "id, order_id, attendee_id, customer_id, driver_id, booking_date, start_time, end_time, travel_buffer_mins, status, booking_progress_status, metadata"
            )
            .eq("branch_id", resolvedBranchId)
            .eq("booking_date", d.date)
            .eq("driver_id", d.driverId),
        ]);

      const existingTrips: DriverTripForConflictCheck[] = (driverTripsRes?.data ?? [])
        .filter((row) => Boolean(row.driver_id) && Boolean(row.end_time))
        .map((row) => {
          const meta = row.metadata as Record<string, unknown> | null;
          const dc = meta?.driver_collection as Record<string, unknown> | undefined;
          const o4Plan = meta?.o4_plan as Record<string, unknown> | undefined;
          return {
            bookingId: row.id,
            orderId: row.order_id ?? null,
            attendeeId: row.attendee_id ?? null,
            customerId: row.customer_id ?? null,
            driverId: row.driver_id as string,
            vehicleJourneyId:
              typeof o4Plan?.vehicleJourneyId === "string" ? o4Plan.vehicleJourneyId : null,
            startTime: row.start_time,
            endTime: row.end_time as string,
            travelBufferMins: row.travel_buffer_mins ?? null,
            status: row.status,
            bookingProgressStatus: row.booking_progress_status ?? null,
            collectionDecision: typeof dc?.decision === "string" ? dc.decision : null,
          };
        });

      const driverEligibility = evaluateDriverEligibilityForWindow({
        driver: driverRow,
        targetBranchId: resolvedBranchId,
        bookingDate: d.date,
        businessDate: getBranchBusinessDate(),
        startTime,
        endTime: combinedEndTime,
        targetBookingIds: [],
        requestedPassengerCount: attendees.length,
        schedules: (driverSchedulesRes?.data ?? []) as DriverScheduleRow[],
        overrides: (driverOverridesRes?.data ?? []) as DriverOverrideRow[],
        blockedTimes: (driverBlockedRes?.data ?? []) as DriverBlockedTimeRow[],
        existingTrips,
      });

      if (!driverEligibility.eligible) {
        // Save without a driver and raise the usual "driver needed" alert in Dispatch.
        d.driverId = null;
        automaticDriverQueue = [];
        automaticDriverWarning =
          driverEligibility.reason ?? "The selected driver is not free for this booking.";
      }
    }

    const attendeeResourceEligibility =
      deliveryType === "home_service"
        ? []
        : await Promise.all(
            attendees.map((attendee) =>
              getServiceResourceEligibility(resolvedBranchId, attendee.serviceIds)
            )
          );
    const unconfiguredGuestIndex = attendeeResourceEligibility.findIndex(
      (eligibility) =>
        eligibility !== null &&
        (eligibility.unconfiguredServiceIds.length > 0 || eligibility.resourceIds.length === 0)
    );
    if (unconfiguredGuestIndex !== -1) {
      const attendee = attendees[unconfiguredGuestIndex]!;
      const eligibility = attendeeResourceEligibility[unconfiguredGuestIndex]!;
      const unconfiguredServiceId = eligibility.unconfiguredServiceIds[0];
      const serviceName = unconfiguredServiceId
        ? (durationServiceById.get(unconfiguredServiceId)?.name ?? "Selected service")
        : attendee.serviceIds
            .map((id) => durationServiceById.get(id)?.name ?? "service")
            .join(" and ");
      intakeWarnings.push(
        unconfiguredServiceId
          ? `No room is set up for ${serviceName} (${attendee.name}).`
          : `No single room supports every service for ${attendee.name}.`
      );
    }

    // The single-person room path remains unchanged; groups reserve capacity per attendee.
    let attendeeResourceIds: Array<string | null> = attendees.map(() => null);
    let attendeeResourceBedIds: Array<string | null> = attendees.map(() => null);
    if (groupBooking && deliveryType !== "home_service") {
      if (d.resourceId) {
        return {
          ok: false,
          code: "RESOURCE_INVALID",
          title: "Automatic room allocation required",
          message: "Use automatic room assignment when booking multiple guests.",
          field: "resourceId",
          correctiveAction: "Clear manual room selection and use Automatic for groups.",
          retrySafety: "safe",
        };
      }
      const allocated = await allocateResourcesForAttendees({
        branchId: resolvedBranchId,
        date: d.date,
        windows: attendeeEndTimes.map((endTime, index) => ({
          startTime: attendeeStartTimes[index]!,
          endTime: endTime ?? startTime,
        })),
        eligibleResourceIdsByWindow: attendeeResourceEligibility.map((entry) => entry?.resourceIds),
        preferredResourceIdsByWindow: attendees.map((_, index) => d.attendees?.[index]?.resourceId),
      });
      if (!allocated) {
        // Not enough space for everyone: save the group and leave rooms to be arranged.
        attendeeResourceIds = attendees.map((_, index) =>
          d.allowPastStartTime
            ? (d.attendees?.[index]?.resourceId ??
              attendeeResourceEligibility[index]?.resourceIds[0] ??
              null)
            : null
        );
        if (!d.allowPastStartTime) {
          intakeWarnings.push("There are not enough free rooms for this group at this time.");
        }
      } else {
        attendeeResourceIds = allocated;
      }
      attendeeResourceBedIds = attendees.map((_, index) => {
        const chosenRes = d.attendees?.[index]?.resourceId;
        const allocatedRes = attendeeResourceIds[index];
        if (!chosenRes || allocatedRes !== chosenRes) return null;
        return d.attendees?.[index]?.resourceBedId ?? null;
      });
    }
    if (
      !groupBooking &&
      deliveryType !== "home_service" &&
      !resolvedResourceId &&
      combinedEndTime
    ) {
      resolvedResourceId = await autoAssignBookingResource({
        branchId: resolvedBranchId,
        date: d.date,
        startTime,
        endTime: combinedEndTime,
        eligibleResourceIds: attendeeResourceEligibility[0]?.resourceIds,
      });

      if (!resolvedResourceId) {
        // Automatic room allocation leaves resource_id unassigned if all compatible rooms are
        // currently occupied so booking intake is never blocked; CRM/optimizer assigns room before start.
        resolvedResourceId = d.allowPastStartTime
          ? (attendeeResourceEligibility[0]?.resourceIds[0] ?? null)
          : null;
        if (!resolvedResourceId && unconfiguredGuestIndex === -1) {
          intakeWarnings.push("No room is free at this time, so no room is assigned yet.");
        }
      }
    }

    // Verify a manually selected room belongs to this branch and is active.
    if (!groupBooking && d.resourceId) {
      const { data: selectedResource, error: selectedResourceError } = await admin
        .from("branch_resources")
        .select("id, name, type, capacity, is_active")
        .eq("id", d.resourceId)
        .eq("branch_id", resolvedBranchId)
        .eq("is_active", true)
        .maybeSingle();

      if (selectedResourceError || !selectedResource) {
        return {
          ok: false,
          code: "RESOURCE_INVALID",
          title: "Invalid room selected",
          message: "The selected room does not belong to this branch or is inactive.",
          field: "resourceId",
          correctiveAction: "Select Automatic room assignment or choose an active room.",
          retrySafety: "safe",
        };
      }
      if (isVipRoomName(selectedResource.name)) {
        resolvedResourceBedId = null;
      } else if (resolvedResourceBedId) {
        const bedsClient = admin as unknown as {
          from: (relation: "branch_resource_beds") => {
            select: (columns: string) => {
              eq: (
                column: string,
                value: string
              ) => {
                eq: (
                  column: string,
                  value: string
                ) => {
                  maybeSingle: () => Promise<{
                    data: { id: string; resource_id: string; bed_number: number } | null;
                  }>;
                };
              };
            };
          };
        };
        const { data: bedRow } = await bedsClient
          .from("branch_resource_beds")
          .select("id, resource_id, bed_number")
          .eq("id", resolvedResourceBedId)
          .eq("resource_id", selectedResource.id)
          .maybeSingle();
        const maxCap = Math.max(1, Number(selectedResource.capacity ?? 1));
        if (!bedRow || bedRow.bed_number > maxCap) {
          return {
            ok: false,
            code: "BOOKING_BED_INVALID_FOR_RESOURCE",
            title: "Invalid bed selected",
            message: "The selected bed does not belong to this treatment room.",
            field: "resourceId",
            correctiveAction: "Choose an active bed inside the selected room.",
            retrySafety: "safe",
          };
        }
      }
      const eligibility = attendeeResourceEligibility[0];
      if (eligibility && !isEligibleTreatmentResource(selectedResource, eligibility)) {
        intakeWarnings.push(`${selectedResource.name} is not set up for this service.`);
      }
    }

    // Verify resource availability if provided manually
    if (!groupBooking && d.resourceId && combinedEndTime) {
      const isAvailable = await isResourceAvailable({
        resourceId: d.resourceId,
        date: d.date,
        startTime,
        endTime: combinedEndTime,
      });
      if (!isAvailable && !d.allowPastStartTime) {
        resolvedResourceId = null;
        resolvedResourceBedId = null;
        intakeWarnings.push("The selected room is taken at this time, so no room is assigned yet.");
      }
    }
    if (!groupBooking) attendeeResourceIds = [resolvedResourceId];

    let resolvedCustomerId = d.customerId ?? null;
    if (resolvedCustomerId) {
      const { data: existingCustomer, error: existingCustomerError } = await admin
        .from("customers")
        .select("id")
        .eq("id", resolvedCustomerId)
        .maybeSingle();

      if (existingCustomerError || !existingCustomer) {
        logBookingError(
          logContext,
          existingCustomerError ?? new Error("selected customer not found")
        );
        return {
          ok: false,
          code: "CUSTOMER_ERROR",
          title: "Customer not found",
          message: "Select a customer.",
          field: "fullName",
          correctiveAction:
            "Search for a registered customer or enter complete new customer details.",
          retrySafety: "safe",
        };
      }
    } else {
      const { data: customerId, error: customerError } = await admin.rpc("upsert_customer", {
        p_phone: cleanPhone || null,
        p_full_name: d.fullName,
        p_email: d.email || undefined,
      });

      if (customerError || !customerId) {
        console.error("[CRM_BOOKING] upsert_customer failed", {
          ...logContext,
          customerError,
          customerId,
        });
        logBookingError(logContext, customerError ?? new Error("upsert_customer returned no ID"));
        return {
          ok: false,
          code: "CUSTOMER_ERROR",
          title: "Customer details error",
          message: cleanPhone
            ? "Could not save customer details. Please check the phone number."
            : "Could not save customer details.",
          field: cleanPhone ? "phone" : "fullName",
          correctiveAction: cleanPhone
            ? "Ensure the customer phone number is valid and contains at least 7 digits."
            : "Please verify customer information and try again.",
          retrySafety: "safe",
        };
      }
      resolvedCustomerId = String(customerId);
    }
    if (!resolvedCustomerId) {
      return {
        ok: false,
        code: "CUSTOMER_ERROR",
        title: "Customer not selected",
        message: "Select a customer.",
        field: "fullName",
        correctiveAction: "Enter customer name and contact details.",
        retrySafety: "safe",
      };
    }

    const services = (catalogServicesResult.data ?? []).filter(
      (s) => s.is_active !== false
    ) as unknown as ServiceRow[];
    const servicesById = new Map(services.map((s) => [s.id, s]));
    if (servicesById.size !== allServiceIds.length) {
      return {
        ok: false,
        code: "SERVICE_UNAVAILABLE",
        title: "Service inactive",
        message: "One or more selected services are unavailable. Please choose different services.",
        field: "service",
        correctiveAction: "Choose active services from the catalog.",
        retrySafety: "safe",
      };
    }

    const branchOverrides = branchOverridesResult.data;
    const branchOverridesError = branchOverridesResult.error;

    if (branchOverridesError) {
      console.error("[CRM_BOOKING] branch_services load failed", {
        ...logContext,
        branchOverridesError,
      });
      logBookingError(logContext, branchOverridesError);
      return {
        ok: false,
        code: "PRICING_LOAD_ERROR",
        title: "Pricing load error",
        message: "Could not load branch pricing. Please refresh and try again.",
        field: "service",
        correctiveAction: "Refresh the page and reselect your services.",
        retrySafety: "safe",
      };
    }

    const overrideByServiceId = new Map(
      (branchOverrides ?? []).map((row) => [row.service_id, row])
    );

    if (overrideByServiceId.size !== allServiceIds.length) {
      return {
        ok: false,
        code: "SERVICE_NOT_CONFIGURED_FOR_BRANCH",
        title: "Service not configured for branch",
        message: "One or more selected services are not configured for this branch.",
        field: "service",
        correctiveAction: "Choose services that are offered at this branch.",
        retrySafety: "safe",
      };
    }

    const serviceSubtotal = phpCents(
      attendeeQuotes.flat().reduce((sum, quote) => sum + quote.calculatedPrice, 0)
    );

    // Build home service address data from the selected Google place.
    let hsAddressData: { [key: string]: Json | undefined } | null = null;
    let homeServiceQuote: HomeServiceDistanceQuote | null = null;
    let dispatchData: { [key: string]: Json | undefined } = {
      needs_location_review: false,
      travel_minutes_estimate: null,
      driver_capacity_checked: false,
      dispatch_warning: null,
    };

    if (
      deliveryType === "home_service" &&
      (d.homeServiceAddress || d.homeServiceFormattedAddress)
    ) {
      if (typeof d.homeServiceLat !== "number" || typeof d.homeServiceLng !== "number") {
        return {
          ok: false,
          code: "HS_LOCATION_MISSING",
          title: "Precise location required",
          message: CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE,
          field: "homeServiceAddress",
          correctiveAction: "Select an address from the dropdown suggestions.",
          retrySafety: "safe",
        };
      }

      const distanceResult = await calculateHomeServiceDistanceQuote({
        branchId: resolvedBranchId,
        destination: { lat: d.homeServiceLat, lng: d.homeServiceLng },
      });

      if (!distanceResult.ok) {
        return {
          ok: false,
          code: distanceResult.code,
          title: "Address out of range",
          message: distanceResult.message,
          field: "homeServiceAddress",
          correctiveAction: "Verify the address or choose an In-Spa appointment.",
          retrySafety: "safe",
        };
      }

      homeServiceQuote = distanceResult.quote;
      const formattedAddress = d.homeServiceFormattedAddress ?? d.homeServiceAddress;
      const mapUrl =
        d.homeServiceMapUrl ?? buildGoogleMapsSearchUrl(d.homeServiceLat, d.homeServiceLng);

      const accessNote = d.homeServiceAccessNote?.trim() || undefined;

      hsAddressData = {
        full_address: formattedAddress,
        address_details: d.homeServiceAddressDetails ?? null,
        barangay: d.homeServiceBarangay ?? null,
        city: d.homeServiceCity ?? null,
        landmark: d.homeServiceLandmark ?? null,
        parking_notes: d.homeServiceParkingNotes ?? null,
        access_note: accessNote ?? null,
        delivery_notes:
          accessNote ?? d.homeServiceCustomerNotes ?? d.homeServiceParkingNotes ?? null,
        customer_notes:
          accessNote ?? d.homeServiceCustomerNotes ?? d.homeServiceParkingNotes ?? null,
        zone: d.homeServiceZone ?? "unknown",
        formatted_address: formattedAddress,
        place_id: d.homeServicePlaceId ?? null,
        lat: d.homeServiceLat,
        lng: d.homeServiceLng,
        address_components: d.homeServiceAddressComponents ?? null,
        distance_km: homeServiceQuote.distanceKm,
        distance_source: homeServiceQuote.distanceSource,
        travel_fee: homeServiceQuote.travelFee,
        map_url: mapUrl,
        source: "google_places",
      } satisfies { [key: string]: Json | undefined };

      const branchRules = rulesCheck.rules;
      const dispatchResult = await checkHomeServiceDispatchConflict({
        branchId: resolvedBranchId,
        bookingDate: d.date,
        startTime,
        endTime: combinedEndTime ?? startTime,
        selectedZone: d.homeServiceZone ?? "unknown",
        selectedLat: d.homeServiceLat,
        selectedLng: d.homeServiceLng,
        driverCapacity: branchRules.homeServiceDriverCapacity,
      });

      const dispatchConflict = dispatchResult.conflict !== "none";
      if (dispatchResult.conflict === "hard") intakeWarnings.push(dispatchResult.message);

      dispatchData = {
        needs_location_review:
          dispatchResult.conflict === "warning" ? dispatchResult.needs_location_review : false,
        travel_minutes_estimate: null,
        driver_capacity_checked: true,
        dispatch_warning: dispatchConflict ? dispatchResult.message : null,
      } satisfies { [key: string]: Json | undefined };
    }

    const serviceLines: Array<Record<string, unknown>> = [];
    for (const [attendeeIndex, attendee] of attendees.entries()) {
      let currentStart = attendeeStartTimes[attendeeIndex]!;
      for (const [serviceIndex, serviceId] of attendee.serviceIds.entries()) {
        const service = servicesById.get(serviceId);
        if (!service) {
          // Should never happen due to earlier check
          logBookingError(logContext, new Error(`Service not found mid-insert: ${serviceId}`));
          return {
            ok: false,
            code: "SERVICE_NOT_FOUND",
            message: "A selected service could not be found. Please try again.",
          };
        }

        const quote = attendeeQuotes[attendeeIndex]![serviceIndex]!;
        const effectiveDurationMinutes = quote.selectedDurationMinutes;
        const totalMinutes =
          effectiveDurationMinutes + Number(service.buffer_before) + Number(service.buffer_after);
        const endTime = computeEndTimeLocal(currentStart, totalMinutes);
        if (!endTime) {
          return {
            ok: false,
            code: "TIME_TOO_LATE",
            message: `Selected time is too late for ${service.name}. Please choose an earlier slot.`,
          };
        }

        const servicePrice = quote.calculatedPrice;
        const pricingBreakdown = homeServiceQuote
          ? buildHomeServicePricingBreakdown({
              serviceSubtotal,
              serviceLinePrice: servicePrice,
              quote: homeServiceQuote,
              travelFeeAppliedToBooking: attendeeIndex === 0 && serviceIndex === 0,
            })
          : null;
        const metadata = {
          price_paid: phpCents(servicePrice),
          service_name: service.name,
          duration_minutes: effectiveDurationMinutes,
          commercial_snapshot: toServiceLineCommercialSnapshot(quote),
          customer_notes: d.notes ?? null,
          crm_booking_mode: crmBookingMode,
          source: "crm_quick_booking",
          ...(selectedExactProvider && {
            exact_time_resolution: {
              schedule_start_time: selectedExactProvider.scheduleStartTime,
              schedule_end_time: selectedExactProvider.scheduleEndTime,
              service_end_time: selectedExactProvider.serviceEndTime,
              operational_start_time: selectedExactProvider.operationalStartTime,
              operational_end_time: selectedExactProvider.operationalEndTime,
              overtime_minutes: selectedExactProvider.overtimeMinutes,
              operational_overtime_minutes: selectedExactProvider.operationalOvertimeMinutes,
              operational_starts_before_shift: selectedExactProvider.operationalStartsBeforeShift,
              policy: "authorized_schedule_window",
            },
          }),
          payment_received: false,
          ...(d.rebookedFromBookingId
            ? {
                rebooked_from_booking_id: d.rebookedFromBookingId,
                ...(rebookedFromOrderId ? { rebooked_from_order_id: rebookedFromOrderId } : {}),
                ...(d.rebookedRecipientName
                  ? { rebooked_recipient_name: d.rebookedRecipientName }
                  : {}),
              }
            : {}),
          ...(hsAddressData && { home_service_address: hsAddressData }),
          ...(homeServiceQuote && {
            home_service_distance_km: homeServiceQuote.distanceKm,
            home_service_distance_source: homeServiceQuote.distanceSource,
            home_service_free_km: homeServiceQuote.freeKm,
            home_service_extra_km: homeServiceQuote.extraKm,
            home_service_extra_km_fee: homeServiceQuote.feePerExtraKm,
            home_service_travel_fee: homeServiceQuote.travelFee,
            home_service_address_text: d.homeServiceAddress ?? null,
            home_service_latitude: d.homeServiceLat ?? null,
            home_service_longitude: d.homeServiceLng ?? null,
            home_service_place_id: d.homeServicePlaceId ?? null,
            home_service_address_components: d.homeServiceAddressComponents ?? null,
            home_service_access_note: d.homeServiceAccessNote?.trim() || null,
            home_service_transport: homeServiceQuote.transportSnapshot,
            pricing_breakdown: pricingBreakdown,
          }),
          ...(hsAddressData && { dispatch: dispatchData }),
        };

        serviceLines.push({
          attendee_sequence: attendeeIndex + 1,
          line_sequence: serviceIndex + 1,
          service_id: serviceId,
          staff_id: attendeeStaffIds[attendeeIndex],
          ...(groupBooking && {
            resource_id: attendeeResourceIds[attendeeIndex],
            ...(attendeeResourceBedIds[attendeeIndex]
              ? { resource_bed_id: attendeeResourceBedIds[attendeeIndex] }
              : {}),
          }),
          start_time: currentStart,
          end_time: endTime,
          travel_buffer_mins:
            deliveryType === "home_service"
              ? (d.travelBufferMins ?? rulesCheck.rules.travelBufferMins)
              : null,
          metadata: {
            ...metadata,
            _therapist_provenance: bookingCreationProvenance({
              selectedStaffId: attendeeIndex === 0 ? d.staffId : null,
              assignedStaffId: attendeeStaffIds[attendeeIndex]!,
              selectedBy: d.customerRequestedTherapist ? "customer" : "front_desk",
            }),
          },
        });

        currentStart = endTime;
      }
    }

    const orderMetadata = {
      total_amount: phpCents(serviceSubtotal + (homeServiceQuote?.travelFee ?? 0)),
      subtotal_amount: serviceSubtotal,
      home_service_fee: phpCents(homeServiceQuote?.travelFee ?? 0),
      ...(homeServiceQuote ? { home_service_transport: homeServiceQuote.transportSnapshot } : {}),
      crm_booking_mode: crmBookingMode,
      source: "crm_quick_booking",
      payment_received: paymentReceived,
      ...(d.rebookedFromBookingId
        ? {
            rebooked_from_booking_id: d.rebookedFromBookingId,
            ...(rebookedFromOrderId ? { rebooked_from_order_id: rebookedFromOrderId } : {}),
            ...(d.rebookedRecipientName
              ? { rebooked_recipient_name: d.rebookedRecipientName }
              : {}),
          }
        : {}),
      ...(groupBooking && {
        booking_for: d.bookingFor,
        total_attendees: attendees.length,
        total_services: serviceLines.length,
        total_duration_minutes: Math.max(...attendeeDurations),
        crm_input_hash: groupInputHash,
      }),
    };
    const rpcArgs = {
      p_actor_auth_user_id: operator.authUserId,
      p_idempotency_key: d.idempotencyKey ?? crypto.randomUUID(),
      p_order: {
        branch_id: resolvedBranchId,
        organizer_customer_id: resolvedCustomerId,
        delivery_type: deliveryType,
        booking_date: d.date,
        currency: "PHP",
        payment_preference: "pay_at_spa",
        metadata: orderMetadata,
      },
      p_attendees: attendees.map((attendee, index) => ({
        sequence: index + 1,
        display_name: attendee.name,
        customer_id: attendee.isOrganizer ? resolvedCustomerId : null,
      })),
      p_service_lines: serviceLines,
      p_options: {
        type: d.type,
        resource_id: groupBooking ? null : resolvedResourceId,
        resource_bed_id: groupBooking ? null : resolvedResourceBedId,
        mark_arrived: d.markArrived ?? false,
        retroactive_execution: Boolean(d.allowPastStartTime),
        payment_received: paymentReceived,
        payment_method: paymentReceived ? d.paymentMethod : null,
        payment_reference: d.paymentReference ?? null,
        payment_note: d.paymentNote ?? null,
        financial_account_id: d.financialAccountId ?? null,
        payments:
          d.payments?.map((part) => ({
            amount: part.amount,
            payment_method: part.paymentMethod,
            financial_account_id: part.financialAccountId ?? null,
            external_reference: part.externalReference ?? null,
          })) ?? null,
      },
    };
    const {
      data: atomicData,
      error: atomicError,
      overrodeConflict,
    } = await saveDespiteConflict<{
      service_line_ids?: string[];
      attendee_ids?: string[];
      order_id?: string;
      order_number?: string;
      idempotency_status?: string;
      remaining_attendee_ids?: string[];
      request_revision?: number;
    }>(
      d.pendingRequestId
        ? "confirm_crm_booking_request_atomic"
        : "create_inhouse_order_with_payment_atomic",
      {
        ...rpcArgs,
        ...(d.pendingRequestId
          ? {
              p_request_id: d.pendingRequestId,
              p_request_revision: d.pendingRequestRevision,
              p_request_payload: pendingRequestPayload,
              p_confirm_attendee_ids: d.confirmAttendeeIds ?? null,
            }
          : {}),
      }
    );
    if (overrodeConflict) {
      logBusinessEvent("booking.crm.saved_despite_conflict", {
        branchId: resolvedBranchId,
        bookingIds: atomicData?.service_line_ids,
        actorId: staff?.id ?? operator.authUserId,
      });
    }
    if (atomicError || !atomicData?.service_line_ids?.length) {
      const message = atomicError?.message ?? "Atomic booking creation returned no service lines";
      if (/REQUEST_(REVISION_CONFLICT|ALREADY_CONFIRMED|CANCELLED|FORBIDDEN)/.test(message)) {
        return {
          ok: false,
          code: "REQUEST_CONFLICT",
          message: pendingRequestErrorMessage(message),
          retrySafety: "do_not_retry",
          correctiveAction: "Reopen the saved request and review its current state.",
        };
      }
      const knownCodes = [
        "ACCOUNT_SELECTION_REQUIRED",
        "ACCOUNT_NOT_CONFIGURED",
        "ACCOUNT_BRANCH_OR_RAIL_MISMATCH",
        "PAYMENT_DELTA_MISMATCH",
        "IDEMPOTENCY_CONFLICT",
        "BOOKING_STAFF_TIME_CONFLICT",
        "BOOKING_RESOURCE_TIME_CONFLICT",
        "BOOKING_BED_TIME_CONFLICT",
        "BOOKING_BED_NO_VERIFIED_SPACE",
        "BOOKING_BED_INVALID_FOR_RESOURCE",
        "BOOKING_RESOURCE_INVALID_FOR_BRANCH",
        "BOOKING_END_TIME_MUST_BE_AFTER_START_TIME",
        "CASH_DRAWER_SESSION_REQUIRED",
        "INVALID_RETROACTIVE_DATE",
        "BRANCH_UNAUTHORIZED",
        "CREATION_ROLE_UNAUTHORIZED",
      ];
      const code =
        knownCodes.find((known) => message.includes(known)) ?? "BOOKING_ATOMIC_PERSISTENCE_FAILED";
      logBookingError(logContext, atomicError ?? new Error(message));

      let title = "Booking submission unresolved";
      let displayMessage =
        "Could not verify whether the booking was created. Please check existing bookings before trying again.";
      let field: BookingFailureDiagnostics["field"] = "general";
      let correctiveAction =
        "Check existing bookings to confirm whether the appointment was already created before resubmitting.";
      let retrySafety: BookingFailureDiagnostics["retrySafety"] = "verify_first";

      if (code === "BOOKING_STAFF_TIME_CONFLICT") {
        title = "Therapist already booked";
        displayMessage = "This therapist already has a booking at that time.";
        field = "staffId";
        correctiveAction = "Choose another therapist or select a different start time.";
        retrySafety = "safe";
      } else if (
        code === "BOOKING_RESOURCE_TIME_CONFLICT" ||
        code === "BOOKING_BED_TIME_CONFLICT" ||
        code === "BOOKING_BED_NO_VERIFIED_SPACE" ||
        code === "BOOKING_BED_INVALID_FOR_RESOURCE" ||
        code === "BOOKING_RESOURCE_INVALID_FOR_BRANCH"
      ) {
        title = "Treatment room conflict";
        displayMessage = "The treatment room or bed is unavailable for the selected session window.";
        field = "resourceId";
        correctiveAction = "Choose Automatic room assignment or select another room.";
        retrySafety = "safe";
      } else if (code === "BOOKING_END_TIME_MUST_BE_AFTER_START_TIME") {
        title = "Invalid service window";
        displayMessage = "The computed service end time must stay on the same day after start time.";
        field = "time";
        correctiveAction = "Adjust the start time so the service ends within the same day.";
        retrySafety = "safe";
      } else if (code === "CASH_DRAWER_SESSION_REQUIRED") {
        title = "Cash drawer session required";
        displayMessage = "A cash drawer session must be open before recording a cash payment.";
        field = "paymentMethod";
        correctiveAction =
          "Open a cash drawer session in Cash Flow, or choose an electronic payment method.";
        retrySafety = "safe";
      } else if (code === "IDEMPOTENCY_CONFLICT") {
        title = "Conflicting booking submission";
        displayMessage = "This booking request conflicts with an existing submitted booking.";
        field = "general";
        correctiveAction =
          "Check existing bookings to confirm whether the appointment was already created before resubmitting.";
        retrySafety = "verify_first";
      } else if (code === "ACCOUNT_SELECTION_REQUIRED") {
        title = "Payment account selection required";
        displayMessage = "Select the payment account before collecting this payment.";
        field = "paymentMethod";
        correctiveAction =
          "Select the payment account in Cash Flow or collect payment at checkout.";
        retrySafety = "safe";
      } else if (code === "ACCOUNT_NOT_CONFIGURED") {
        title = "Payment account not configured";
        displayMessage = "No compatible payment account is configured for this branch.";
        field = "paymentMethod";
        correctiveAction =
          "Uncheck advance payment to save as Unpaid, or configure branch payment accounts.";
        retrySafety = "safe";
      } else if (code === "BRANCH_UNAUTHORIZED" || code === "CREATION_ROLE_UNAUTHORIZED") {
        title = "Permission denied";
        displayMessage = "You are not authorized to create bookings for this branch.";
        field = "general";
        correctiveAction = "Switch to your assigned branch or contact your administrator.";
        retrySafety = "do_not_retry";
      } else if (code === "INVALID_RETROACTIVE_DATE") {
        title = "Today's date required";
        displayMessage = "Already-started bookings can only be recorded for today's business date.";
        field = "date";
        correctiveAction = "Select today's date and resubmit.";
        retrySafety = "safe";
      }

      return {
        ok: false,
        code,
        title,
        message: displayMessage,
        field,
        correctiveAction,
        retrySafety,
      };
    }
    const insertedIds = atomicData.service_line_ids;
    if (
      insertedIds.length !== serviceLines.length ||
      atomicData.attendee_ids?.length !== attendees.length
    ) {
      return {
        ok: false,
        code: "BOOKING_SUBMISSION_UNVERIFIED",
        title: "Booking submission unresolved",
        message:
          "Could not verify that every guest and service was saved. Check the booking order before retrying.",
        field: "general",
        correctiveAction: "Check the booking order and guest sessions before resubmitting.",
        retrySafety: "verify_first",
      };
    }
    const isReplay = atomicData.idempotency_status === "replayed";

    if (d.allowPastStartTime && !isReplay && insertedIds.length > 0) {
      try {
        const { data: createdRows } = await admin
          .from("bookings")
          .select("id, session_started_at, start_time, session_duration_minutes_snapshot")
          .in("id", insertedIds);
        const actorStaffId = staff?.id ?? null;
        for (const [lineIdx, insertedId] of insertedIds.entries()) {
          const existingRow = (createdRows ?? []).find((row) => row.id === insertedId);
          if (!existingRow || existingRow.session_started_at) continue;
          const lineMetadata = serviceLines[lineIdx]?.metadata as Record<string, unknown> | undefined;
          const lineDuration =
            Number(lineMetadata?.duration_minutes ?? 0) ||
            existingRow.session_duration_minutes_snapshot ||
            60;
          const timing = computeManilaSessionTimestamps({
            date: d.date,
            startTime: existingRow.start_time ?? String(serviceLines[lineIdx]?.start_time ?? startTime),
            durationMinutes: lineDuration,
          });
          if (!timing?.hasStarted) continue;
          await admin
            .from("bookings")
            .update({
              status: timing.shouldMarkCompleted ? "completed" : "in_progress",
              booking_progress_status: timing.shouldMarkCompleted ? "completed" : "session_started",
              ...(deliveryType === "home_service"
                ? {
                    home_service_tracking_status: timing.shouldMarkCompleted
                      ? "completed"
                      : "session_started",
                  }
                : {}),
              checked_in_at: timing.startedAtIso,
              session_started_at: timing.startedAtIso,
              session_started_by: actorStaffId,
              session_start_source: "crm",
              session_due_at: timing.dueAtIso,
              session_extension_minutes_total: 0,
              ...(timing.shouldMarkCompleted
                ? {
                    session_completed_at: timing.dueAtIso,
                    completed_at: timing.dueAtIso,
                    session_completed_by: actorStaffId,
                    session_completion_source: "manager_manual",
                  }
                : {}),
            })
            .eq("id", insertedId)
            .is("session_started_at", null);
        }
      } catch (retroFallbackErr) {
        logBookingError(
          logContext,
          retroFallbackErr instanceof Error ? retroFallbackErr : new Error(String(retroFallbackErr))
        );
      }
    }

    const isHomeService = deliveryType === "home_service";
    const serviceNames = orderedServiceIds
      .map((id) => servicesById.get(id)?.name ?? "")
      .filter(Boolean)
      .join(", ");
    const notificationJobs: Promise<void>[] = isReplay
      ? []
      : [
          createNotification({
            branchId: resolvedBranchId,
            targetWorkspace: "staff",
            recipientStaffId: resolvedStaffId,
            type: isHomeService ? "home_service_assigned" : "booking_assigned",
            title: isHomeService
              ? `Home Service booking — ${d.fullName}`
              : `New booking — ${d.fullName}`,
            body: `${d.fullName} has a confirmed ${isHomeService ? "Home Service " : ""}booking for ${serviceNames} on ${d.date} at ${startTime}.`,
            entityType: "booking",
            entityId: insertedIds[0],
            actionHref: "/staff-portal/schedule",
            priority: isHomeService ? "high" : "normal",
            requiresAction: isHomeService,
            metadata: insertedIds.length > 1 ? { group_booking_ids: insertedIds } : {},
            dedupeKey: `booking:${insertedIds[0]}:staff_assignment`,
          }),
          // No CRM payment_pending notification for in-house bookings — payment is already recorded.
        ];

    if (!isReplay && groupBooking) {
      let firstLineIndex = attendees[0]!.serviceIds.length;
      for (let index = 1; index < attendees.length; index += 1) {
        const attendee = attendees[index]!;
        const attendeeBookingId = insertedIds[firstLineIndex]!;
        notificationJobs.push(
          createNotification({
            branchId: resolvedBranchId,
            targetWorkspace: "staff",
            recipientStaffId: attendeeStaffIds[index],
            type: isHomeService ? "home_service_assigned" : "booking_assigned",
            title: isHomeService
              ? `Home Service booking — ${attendee.name}`
              : `New booking — ${attendee.name}`,
            body: `${attendee.name} has a confirmed ${isHomeService ? "Home Service " : ""}booking on ${d.date} at ${startTime}.`,
            entityType: "booking",
            entityId: attendeeBookingId,
            actionHref: "/staff-portal/schedule",
            priority: isHomeService ? "high" : "normal",
            requiresAction: isHomeService,
            dedupeKey: `booking:${attendeeBookingId}:staff_assignment`,
          })
        );
        firstLineIndex += attendee.serviceIds.length;
      }
    }

    if (!isReplay && isHomeService && dispatchData.needs_location_review === true) {
      notificationJobs.push(
        createNotification({
          branchId: resolvedBranchId,
          targetWorkspace: "crm",
          type: "home_service_location_review",
          title: `Home Service location review needed — ${d.fullName}`,
          body: `${d.fullName}'s Home Service booking on ${d.date} at ${startTime} needs location or driver review.`,
          entityType: "booking",
          entityId: insertedIds[0],
          actionHref: "/crm/today",
          priority: "high",
          requiresAction: true,
          dedupeKey: `booking:${insertedIds[0]}:location_review`,
        })
      );
    }

    if (!isReplay && isHomeService && typeof dispatchData.dispatch_warning === "string") {
      notificationJobs.push(
        createNotification({
          branchId: resolvedBranchId,
          targetWorkspace: "crm",
          type: "home_service_dispatch_conflict",
          title: `Home Service dispatch conflict — ${d.fullName}`,
          body: `${d.fullName}'s Home Service booking on ${d.date} at ${startTime} may clash with another location or driver capacity.`,
          entityType: "booking",
          entityId: insertedIds[0],
          actionHref: "/crm/today",
          priority: "high",
          requiresAction: true,
          dedupeKey: `booking:${insertedIds[0]}:dispatch_conflict`,
        })
      );
    }

    const savedWarning =
      [
        availabilityWarning,
        ...new Set(intakeWarnings.filter((text) => !availabilityWarning?.includes(text))),
      ]
        .filter(Boolean)
        .join(" ") || undefined;
    if (!isReplay && intakeWarnings.length > 0) {
      notificationJobs.push(
        createNotification({
          branchId: resolvedBranchId,
          targetWorkspace: "crm",
          type: "staff_availability_conflict",
          title: `Booking saved, needs checking — ${d.fullName}`,
          body: `${d.date} at ${startTime.slice(0, 5)}: ${[...new Set(intakeWarnings)].join(" ")}`,
          entityType: "booking",
          entityId: insertedIds[0],
          actionHref: `/crm/bookings?bookingId=${encodeURIComponent(insertedIds[0]!)}`,
          priority: "high",
          requiresAction: true,
          dedupeKey: `booking:${insertedIds[0]}:intake_review`,
        })
      );
    }

    // Notifications are best-effort and non-blocking; do not delay booking confirmation response
    if (notificationJobs.length > 0) {
      void Promise.all(notificationJobs).catch((notifyErr) => {
        logBookingError(
          logContext,
          notifyErr instanceof Error ? notifyErr : new Error(String(notifyErr))
        );
      });
    }

    logBusinessEvent(isReplay ? "booking.crm.replayed" : "booking.crm.created", {
      branchId: resolvedBranchId,
      bookingIds: insertedIds,
      bookingId: insertedIds[0],
      customerId: resolvedCustomerId,
      staffId: resolvedStaffId,
      serviceIds: orderedServiceIds,
      bookingType: d.type,
      deliveryType,
      actorId: staff?.id ?? (isDevBypass ? "dev-bypass" : operator.authUserId),
      workspace: staff?.system_role ?? (isDevBypass ? "dev" : (staffRole ?? "unknown")),
      serviceCount: insertedIds.length,
    });

    try {
      revalidateOperationalBookingSurfaces(resolvedBranchId);
      scheduleBranchOptimizationReevaluation({
        branchId: resolvedBranchId,
        date: d.date,
        reason: "inhouse_booking_created",
        actorStaffId: staff?.id ?? null,
      });
    } catch (revalidateErr) {
      logBookingError(
        logContext,
        revalidateErr instanceof Error ? revalidateErr : new Error(String(revalidateErr))
      );
    }

    if (d.smsConsentChoice && insertedIds[0] && cleanPhone) {
      await captureBookingSmsConsent({
        bookingId: insertedIds[0],
        orderId: atomicData.order_id ?? null,
        customerId: resolvedCustomerId,
        phone: cleanPhone,
        choice: d.smsConsentChoice,
        source: "crm_booking",
        actorAuthUserId: operator.authUserId,
      });
    }
    if (d.promotionalSmsOptIn === true && insertedIds[0] && cleanPhone) {
      await capturePromotionalSmsConsent({
        bookingId: insertedIds[0],
        orderId: atomicData.order_id ?? null,
        customerId: resolvedCustomerId,
        phone: cleanPhone,
        explicitOptIn: true,
        source: "crm_booking",
      });
    }
    let driverAssignmentStatus: "assigned" | "attention_required" | "unassigned" | undefined =
      deliveryType === "home_service" ? "unassigned" : undefined;
    let driverAssignmentError: string | null = null;
    let assignedDriverId: string | null = null;

    if (isReplay && deliveryType === "home_service" && insertedIds.length > 0) {
      const { data: currentDriverRows } = await admin
        .from("bookings")
        .select("id, driver_id")
        .in("id", insertedIds);
      const currentRows = currentDriverRows ?? [];
      const allAssigned =
        currentRows.length > 0 && currentRows.every((row) => Boolean(row.driver_id));
      assignedDriverId = currentRows.find((row) => Boolean(row.driver_id))?.driver_id ?? null;
      if (allAssigned && assignedDriverId) {
        driverAssignmentStatus = "assigned";
      } else if (d.driverId) {
        driverAssignmentStatus = "attention_required";
        driverAssignmentError =
          "Booking already exists without a confirmed driver. Retry driver assignment separately without recreating the booking.";
      } else {
        driverAssignmentStatus = "unassigned";
      }
    } else if (
      !isReplay &&
      deliveryType === "home_service" &&
      (d.driverId || automaticDriverWarning) &&
      insertedIds.length > 0
    ) {
      if (!d.driverId) {
        driverAssignmentStatus = "attention_required";
        driverAssignmentError = automaticDriverWarning;
        await createNotification({
          branchId: resolvedBranchId,
          targetWorkspace: "crm",
          type: "home_service_dispatch_conflict",
          title: `Home Service driver assignment needed — ${d.fullName}`,
          body: `${d.fullName}'s Home Service booking on ${d.date} at ${startTime} is confirmed (${automaticDriverWarning ?? "no driver assigned"}). Assign a driver in Dispatch.`,
          entityType: "booking",
          entityId: insertedIds[0]!,
          actionHref: "/crm/dispatch",
          priority: "high",
          requiresAction: true,
          dedupeKey: `booking:${insertedIds[0]!}:auto_dispatch_unassigned`,
        }).catch(() => undefined);
      } else {
        try {
          const cookieClient = operator.supabase
            ? null
            : await (await import("@/lib/supabase/server")).createClient().catch(() => null);
          const assignmentClient =
            operator.supabase ?? cookieClient ?? (admin as unknown as SupabaseClient<Database>);
          const candidatePool =
            automaticDriverQueue.length > 0 ? automaticDriverQueue : [d.driverId];
          let committedId: string | null = null;
          let lastError: string | null = null;

          for (const candidateId of candidatePool) {
            const assignRes = await assignHomeServiceDriver(
              assignmentClient,
              {
                staffId: staff?.id ?? operator.authUserId,
                branchId: resolvedBranchId,
                role: staff?.system_role ?? staffRole ?? "crm",
                allowOwnerCrossBranch: true,
              },
              {
                bookingId: insertedIds[0]!,
                bookingIds: insertedIds,
                driverId: candidateId,
                applyToGroupOrder: true,
                expectedDriverId: null,
                requestId: d.idempotencyKey
                  ? `booking-create:${d.idempotencyKey}:${candidateId}`
                  : crypto.randomUUID(),
              },
              { onlyIfUnassigned: false }
            );

            if (assignRes.ok) {
              committedId = candidateId;
              break;
            }
            lastError = assignRes.message;
            if (d.driverArrangement === "manual") break;
          }

          if (committedId) {
            driverAssignmentStatus = "assigned";
            assignedDriverId = committedId;
            await import("@/lib/home-service/auto-dispatch")
              .then(async ({ syncHomeServiceDispatchMetadata }) => {
                for (const id of insertedIds) {
                  await syncHomeServiceDispatchMetadata({
                    admin,
                    bookingId: id,
                    branchId: resolvedBranchId,
                    actorId: staff?.id ?? null,
                    source: "inhouse_auto_dispatch",
                  });
                }
              })
              .catch(() => undefined);
          } else {
            driverAssignmentStatus = "attention_required";
            driverAssignmentError = lastError ?? "Driver assignment could not be completed.";
          }
        } catch (assignErr) {
          driverAssignmentStatus = "attention_required";
          driverAssignmentError =
            assignErr instanceof Error
              ? assignErr.message
              : "Driver assignment could not be completed.";
        }
      }
    }

    return {
      ok: true,
      bookingId: insertedIds[0]!,
      orderId: atomicData.order_id,
      orderNumber: atomicData.order_number,
      serviceLineIds: insertedIds,
      attendeeIds: atomicData.attendee_ids,
      remainingAttendeeIds: atomicData.remaining_attendee_ids,
      requestRevision: atomicData.request_revision,
      serviceCount: insertedIds.length,
      attendeeCount: attendees.length,
      warning: [savedWarning,atomicData.remaining_attendee_ids?.length ? `${atomicData.remaining_attendee_ids.length} guest(s) remain on the pending request. This order and payment cover only the confirmed selection.` : null].filter(Boolean).join(" ")||undefined,
      driverId: assignedDriverId,
      driverAssignmentStatus,
      driverAssignmentError,
    };
  } catch (error) {
    if (error instanceof ServiceLineQuoteError) {
      if (error.code === "SERVICE_INELIGIBLE") {
        return {
          ok: false,
          code: error.code,
          title: "Service unavailable",
          message: "One or more selected services are not available for this booking type at this branch.",
          field: "service",
          correctiveAction: "Review the selected services and choose services offered at this branch.",
          retrySafety: "safe",
        };
      }
      return {
        ok: false,
        code: error.code,
        title: "Service duration configuration error",
        message:
          "Service duration configuration needs review. Refresh and review the selected services.",
        field: "service",
        correctiveAction: "Reselect the service or check service duration options.",
        retrySafety: "safe",
      };
    }
    console.error("[CRM_BOOKING] caught error", { ...logContext, error });

    const isGroupTherapistClass = typeof GroupTherapistAllocationError === "function";
    const groupReason =
      isGroupTherapistClass && error instanceof GroupTherapistAllocationError
        ? error.reason
        : typeof error === "object" && error !== null && "reason" in error
          ? (error as { reason?: unknown }).reason
          : undefined;
    const isGroupTherapistError =
      (isGroupTherapistClass && error instanceof GroupTherapistAllocationError) ||
      (error instanceof Error &&
        (error.name === "GroupTherapistAllocationError" ||
          groupReason === "INDIVIDUAL_THERAPIST_UNAVAILABLE" ||
          groupReason === "GROUP_THERAPIST_CAPACITY_EXCEEDED"));

    if (isGroupTherapistError) {
      const gError = error as GroupTherapistAllocationError;
      if (groupReason === "INDIVIDUAL_THERAPIST_UNAVAILABLE") {
        const attendeeIdx = gError.attendeeIndex ?? 0;
        const attendeeName = attendees[attendeeIdx]?.name || `Guest ${attendeeIdx + 1}`;
        return {
          ok: false,
          code: "INDIVIDUAL_THERAPIST_UNAVAILABLE",
          title: "Therapist unavailable",
          message: `${attendeeName}: No qualified therapist is available at this time.`,
          guestIndex: attendeeIdx,
          guestName: attendeeName,
          serviceId: gError.serviceIds?.[0],
          field: "staffId",
          correctiveAction: "Choose another available start time or review the selected service.",
          retrySafety: "safe",
        };
      }
      return {
        ok: false,
        code: "GROUP_THERAPIST_CAPACITY_EXCEEDED",
        title: "Not enough therapists for this group",
        message:
          "Not enough distinct qualified therapists are available to serve this group at the selected time.",
        field: "staffId",
        correctiveAction: "Choose another start time or adjust the number of concurrent guests.",
        retrySafety: "safe",
      };
    }

    if (
      (typeof SlotUnavailableError === "function" && error instanceof SlotUnavailableError) ||
      (error instanceof AppError && error.code === "SLOT_UNAVAILABLE")
    ) {
      return {
        ok: false,
        code: "SLOT_UNAVAILABLE",
        title: "Therapist unavailable",
        message:
          "No scheduled therapist is available at this time. Try another time or check staff schedules.",
        field: "staffId",
        correctiveAction: "Choose another available start time or check staff schedules.",
        retrySafety: "safe",
      };
    }

    logBookingError(logContext, error);

    if (error instanceof AppError) {
      const errCode = error.code;
      const safeMessages: Record<string, string> = {
        BOOKING_RULES_ERROR: "The selected time is outside branch booking hours.",
        RESOURCE_UNAVAILABLE: "No room is available at the selected time.",
        CUSTOMER_ERROR: "Could not save customer details. Please check the phone number.",
        SERVICE_UNAVAILABLE:
          "One or more selected services are unavailable. Please choose different services.",
        SERVICE_INELIGIBLE:
          "This service is not available for the selected booking type at this branch.",
      };
      if (safeMessages[errCode]) {
        return {
          ok: false,
          code: errCode,
          title: "Booking validation error",
          message: safeMessages[errCode]!,
          field:
            errCode === "CUSTOMER_ERROR"
              ? "fullName"
              : errCode === "RESOURCE_UNAVAILABLE"
                ? "resourceId"
                : "general",
          correctiveAction: "Review booking details and retry saving.",
          retrySafety: "safe",
        };
      }
    }

    if (error instanceof Error) {
      // Categorize known error patterns without exposing raw internals
      const msg = error.message.toLowerCase();
      if (msg.includes("foreign key") || msg.includes("violates foreign key")) {
        return {
          ok: false,
          code: "REFERENCE_ERROR",
          title: "Related record missing",
          message: "A related record could not be found. Please refresh and try again.",
          field: "general",
          correctiveAction: "Refresh the form and verify customer and branch records.",
          retrySafety: "safe",
        };
      }
      if (msg.includes("unique") || msg.includes("duplicate")) {
        return {
          ok: false,
          code: "DUPLICATE_ERROR",
          title: "Duplicate booking detected",
          message: "This booking appears to be a duplicate. Please check existing bookings.",
          field: "general",
          correctiveAction:
            "Check existing bookings to confirm whether this booking was already created.",
          retrySafety: "verify_first",
        };
      }
    }

    return {
      ok: false,
      code: "UNKNOWN_ERROR",
      title: "Booking submission unconfirmed",
      message:
        "An unexpected error occurred while saving. The booking may have been partially or fully processed.",
      field: "general",
      correctiveAction:
        "Check existing bookings or refresh before attempting to submit again to prevent duplicate bookings.",
      retrySafety: "verify_first",
    };
  }
}
