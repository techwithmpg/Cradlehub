import "server-only";
import { isBookingConflict, saveDespiteConflict } from "@/lib/bookings/despite-conflict";
import { serviceStartError } from "./service-start-errors";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";
import { createAdminClient } from "@/lib/supabase/admin";
import { notifyConfirmedHomeServiceDriver } from "@/lib/home-service/confirmed-driver-notification";
import {
  autoAssignAndDispatchConfirmedHomeService,
  computeHomeServiceDispatchScheduleState,
} from "@/lib/home-service/auto-dispatch";
import { processDriverNativePush } from "@/lib/driver/native-push";
import { notifyConfirmedAssignedStaff } from "@/lib/bookings/confirmed-staff-notification";
import { getActiveAssistanceAssignmentForStaffAtBranch } from "@/lib/staff/interbranch-assistance-eligibility";
import { createNotification, resolveNotificationsForEntity } from "@/lib/notifications/create";
import { resolveConfirmedBookingRequestAlerts } from "@/lib/notifications/shared-resolution";
import { publishServiceTransition } from "@/lib/bookings/service-transition-notifications";
import { getNotificationTargetPath } from "@/lib/notifications/notification-targets";
import { isResourceAvailable } from "@/lib/engine/resource-availability";
import {
  getServiceResourceEligibility,
  isEligibleTreatmentResource,
} from "@/lib/engine/service-resource-eligibility";
import { revalidateOperationalBookingSurfaces } from "@/lib/bookings/revalidate-booking-surfaces";
import { scheduleBranchOptimizationReevaluation } from "@/lib/optimization/auto-reevaluate";
import { onlineConfirmationErrorMessage } from "@/lib/bookings/online-confirmation-error";
import { revalidatePath } from "next/cache";
import {
  isResourceInActiveTurnover,
  triggerUtilityRoomTurnoverOnServiceCompletion,
} from "@/lib/staff-pwa/utility-turnover";
import { logError } from "@/lib/logger";
import { z } from "zod";
import { canAccessCrmWorkspace } from "@/lib/auth/crm-permissions";
import { canCancelBooking, canReassignBooking } from "@/lib/permissions";
import { buildRecommendationContext } from "@/lib/queries/assignment-recommendations";
import { scoreTherapistCandidates } from "@/lib/assignments/recommendation-engine";
import { computeEndTime } from "@/lib/engine/booking-time";
import { calculateHomeServiceDistanceQuote } from "@/lib/home-service/distance-service";
import { buildGoogleMapsSearchUrl } from "@/lib/maps/google-maps";
import {
  getOpenStaffScheduleException,
  resolveStaffScheduleExceptionMetadata,
} from "@/lib/bookings/staff-schedule-exception";
import { resolveStaffScheduleExceptionSignals } from "@/lib/bookings/staff-schedule-exception-signals";
import {
  BOOKING_CANCELLATION_REASON_VALUES,
  getBookingCancellationReasonLabel,
} from "@/lib/bookings/cancellation-reasons";

/** Trusted server context. Never construct from renderer authorization fields. */
export type CrmActionContext = {
  supabase: SupabaseClient<Database>;
  authUserId: string;
  me: { id: string; branch_id: string; system_role: string };
  allowOwnerCrossBranch?: boolean;
  homeServiceOnly?: boolean;
};
export type BookingOperationResult = {
  success: boolean;
  startedAt?: string;
  dueAt?: string;
  alreadyStarted?: boolean;
  completedAt?: string;
  alreadyCompleted?: boolean;
  error?: string;
  code?: string;
  bookingId?: string;
  bookingDate?: string;
  deliveryType?: string | null;
  releasedNow?: boolean;
  releaseAt?: string;
  turnoverSyncStatus?: "synced" | "failed" | "skipped";
  turnoverWarning?: string;
  /** Saved, but something about it contradicts a rule. */
  warning?: string;
};

export const DEV_BYPASS_STAFF_ID = "00000000-0000-0000-0000-000000000000";

export const CLOSED_BOOKING_STATUSES = new Set(["completed", "cancelled", "no_show"]);

export const bookingIdSchema = z.object({
  bookingId: z.guid("Invalid booking identifier."),
});

export const recordBookingFollowupSchema = bookingIdSchema.extend({
  result: z.enum(["no_answer", "not_arrived", "reschedule", "confirm_later", "cancel"]),
  note: z.string().max(500).optional(),
  followUpAt: z.string().max(100).optional(),
  cancellationReason: z.enum(BOOKING_CANCELLATION_REASON_VALUES).optional(),
});

export const rescheduleBookingSchema = bookingIdSchema.extend({
  customerNotes: z.string().max(1000).optional(),
  expected: z
    .object({
      date: z.string(),
      startTime: z.string(),
      staffId: z.string().nullable(),
      resourceId: z.string().nullable(),
      notes: z.string(),
    })
    .strict()
    .optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid booking date"),
  startTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, "Invalid start time"),
  note: z.string().max(500).optional(),
  homeServiceAddress: z.string().max(1000).optional(),
  homeServiceAccessNote: z.string().max(500).optional(),
  homeServicePlaceId: z.string().max(300).optional(),
  homeServiceFormattedAddress: z.string().max(500).optional(),
  homeServiceLat: z.number().finite().min(-90).max(90).optional(),
  homeServiceLng: z.number().finite().min(-180).max(180).optional(),
  homeServiceMapUrl: z.url().max(1000).optional(),
  homeServiceAddressComponents: z
    .array(
      z.object({
        long_name: z.string().max(200),
        short_name: z.string().max(100),
        types: z.array(z.string().max(80)).max(12),
      })
    )
    .max(24)
    .optional(),
  therapistId: z.guid("Invalid therapist ID").optional(),
  resourceId: z.guid("Invalid room ID").nullable().optional(),
  overrideReason: z
    .enum([
      "customer_requested",
      "therapist_on_break",
      "manager_decision",
      "skill_or_service_mismatch",
      "workload_balance",
      "other",
    ])
    .optional(),
});

export const assignBookingTherapistSchema = bookingIdSchema.extend({
  staffId: z.guid("Invalid staff ID"),
  overrideReason: z
    .enum([
      "customer_requested",
      "therapist_on_break",
      "manager_decision",
      "skill_or_service_mismatch",
      "workload_balance",
      "other",
    ])
    .optional(),
});

export const updateBookingNotesSchema = bookingIdSchema.extend({
  notes: z.string().max(1000, "Notes must be 1,000 characters or less."),
});

export const prepareHomeServiceDispatchSchema = bookingIdSchema.extend({
  releaseNow: z.boolean().optional(),
  note: z.string().max(500).optional(),
});

export const confirmHomeServiceHandoffSchema = bookingIdSchema;

export type CrmBookingActionRow = {
  id: string;
  order_id?: string | null;
  branch_id: string;
  customer_id: string | null;
  service_id: string | null;
  booking_date: string;
  start_time: string;
  end_time: string | null;
  type: string | null;
  delivery_type: string | null;
  status: string;
  payment_status: string | null;
  booking_progress_status: string | null;
  checked_in_at?: string | null;
  session_started_at?: string | null;
  resource_id: string | null;
  metadata: Database["public"]["Tables"]["bookings"]["Row"]["metadata"] | null;
  staff_id?: string | null;
  driver_id?: string | null;
  customers?: { full_name: string | null } | { full_name: string | null }[] | null;
  services?: { name: string | null } | { name: string | null }[] | null;
  staff?:
    | { id: string; full_name: string | null }
    | { id: string; full_name: string | null }[]
    | null;
  branches?: { name: string | null } | { name: string | null }[] | null;
};

export type CrmBookingLoadFailure = {
  success: false;
  code:
    | "booking_load_failed"
    | "booking_missing"
    | "booking_wrong_branch"
    | "booking_permission_denied";
  error: string;
};

export type CrmBookingLoadResult =
  | { success: true; booking: CrmBookingActionRow }
  | CrmBookingLoadFailure;

export function firstRelation<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export function isHomeServiceBooking(booking: {
  type?: string | null;
  delivery_type?: string | null;
}): boolean {
  return booking.delivery_type === "home_service" || booking.type === "home_service";
}

export function shouldNotifyBookingStaff(booking: {
  type?: string | null;
  delivery_type?: string | null;
  payment_status?: string | null;
  status?: string | null;
  booking_progress_status?: string | null;
}): boolean {
  if (isHomeServiceBooking(booking) || booking.payment_status === "paid") {
    return true;
  }
  return (
    booking.status === "confirmed" ||
    booking.status === "in_progress" ||
    booking.booking_progress_status === "checked_in" ||
    booking.booking_progress_status === "session_started"
  );
}

export function mapBookingConflictError(error: { code?: string; message?: string }): string {
  if (error.code === "23P01") {
    if (error.message?.includes("BOOKING_RESOURCE_TIME_CONFLICT")) {
      return "The selected room was just assigned to another booking for that time.";
    }
    if (error.message?.includes("BOOKING_STAFF_TIME_CONFLICT")) {
      return "The selected therapist was just booked for that time.";
    }
    return "This booking slot conflicts with another active booking.";
  }
  return "Booking update failed. Please try again.";
}

export function canAccessBookingBranch(ctx: CrmActionContext, branchId: string): boolean {
  return (
    (ctx.allowOwnerCrossBranch !== false && ctx.me.system_role === "owner") ||
    ctx.me.branch_id === branchId
  );
}

export function withFollowupMetadata(
  metadata: CrmBookingActionRow["metadata"],
  input: {
    result: string;
    note?: string;
    followUpAt?: string;
    actorId: string | null;
    cancellationReason?: string;
    cancellationNote?: string;
  }
): Database["public"]["Tables"]["bookings"]["Update"]["metadata"] {
  const current =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};

  const updatedAt = new Date().toISOString();

  return {
    ...current,
    crm_followup: {
      result: input.result,
      note: input.note?.trim() || null,
      follow_up_at: input.followUpAt?.trim() || null,
      updated_at: updatedAt,
      updated_by: input.actorId,
    },
    ...(input.result === "cancel"
      ? {
          cancellation: {
            reason: input.cancellationReason ?? input.note?.trim() ?? null,
            note: input.cancellationNote?.trim() || null,
            cancelled_at: updatedAt,
            cancelled_by: input.actorId,
            source: "crm",
          },
        }
      : {}),
  } as Database["public"]["Tables"]["bookings"]["Update"]["metadata"];
}

export function withRescheduleMetadata(
  metadata: CrmBookingActionRow["metadata"],
  input: {
    actorId: string | null;
    fromDate: string;
    fromTime: string;
    note?: string;
    toDate: string;
    toTime: string;
    homeServiceAddress?: string;
    homeServiceAccessNote?: string;
    homeServiceLocation?: {
      formattedAddress: string;
      placeId: string;
      lat: number;
      lng: number;
      mapUrl: string;
      addressComponents: Array<{ long_name: string; short_name: string; types: string[] }>;
      distanceKm: number | null;
      distanceSource: string | null;
      distanceWarning: string | null;
    };
  }
): Database["public"]["Tables"]["bookings"]["Update"]["metadata"] {
  const current =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  const updatedAt = new Date().toISOString();
  const entry = {
    from_date: input.fromDate,
    from_time: input.fromTime,
    to_date: input.toDate,
    to_time: input.toTime,
    note: input.note?.trim() || null,
    home_service_address: input.homeServiceAddress?.trim() || null,
    home_service_access_note: input.homeServiceAccessNote?.trim() || null,
    updated_at: updatedAt,
    updated_by: input.actorId,
  };
  const history = Array.isArray(current.crm_reschedule_history)
    ? current.crm_reschedule_history.slice(-19)
    : [];

  const currentAddressRaw = current.home_service_address;
  const currentAddress =
    currentAddressRaw && typeof currentAddressRaw === "object" && !Array.isArray(currentAddressRaw)
      ? (currentAddressRaw as Record<string, unknown>)
      : {};
  const shouldUpdateHomeAddress =
    input.homeServiceAddress !== undefined || input.homeServiceAccessNote !== undefined;

  return {
    ...current,
    ...(shouldUpdateHomeAddress
      ? {
          home_service_address: {
            ...currentAddress,
            ...(input.homeServiceAddress !== undefined
              ? { full_address: input.homeServiceAddress.trim() }
              : {}),
            ...(input.homeServiceLocation
              ? {
                  formatted_address: input.homeServiceLocation.formattedAddress,
                  place_id: input.homeServiceLocation.placeId,
                  lat: input.homeServiceLocation.lat,
                  lng: input.homeServiceLocation.lng,
                  map_url: input.homeServiceLocation.mapUrl,
                  address_components: input.homeServiceLocation.addressComponents,
                  distance_km: input.homeServiceLocation.distanceKm,
                  distance_source: input.homeServiceLocation.distanceSource,
                  source: "google_places",
                }
              : {}),
            ...(input.homeServiceAccessNote !== undefined
              ? { access_note: input.homeServiceAccessNote.trim() }
              : {}),
            updated_by: input.actorId,
            updated_at: updatedAt,
            correction_source: "crm_reschedule",
          },
        }
      : {}),
    ...(input.homeServiceLocation
      ? {
          home_service_distance_km: input.homeServiceLocation.distanceKm,
          home_service_distance_source: input.homeServiceLocation.distanceSource,
          dispatch: {
            ...(current.dispatch &&
            typeof current.dispatch === "object" &&
            !Array.isArray(current.dispatch)
              ? (current.dispatch as Record<string, unknown>)
              : {}),
            needs_location_review: false,
            dispatch_warning: input.homeServiceLocation.distanceWarning,
            live_eta: null,
            eta_minutes: null,
          },
        }
      : {}),
    crm_reschedule: entry,
    crm_reschedule_history: [...history, entry],
  } as Database["public"]["Tables"]["bookings"]["Update"]["metadata"];
}

export function followupResultLabel(result: string): string {
  if (result === "no_answer") return "No Answer";
  if (result === "not_arrived") return "Customer Not Arrived";
  if (result === "reschedule") return "Reschedule";
  if (result === "confirm_later") return "Confirm Later";
  if (result === "cancel") return "Cancel";
  if (result === "confirmed") return "Confirmed";
  if (result === "rescheduled") return "Rescheduled";
  if (result === "staff_reassigned") return "Staff Reassigned";
  return result;
}

export function auditPrefixForResult(result: string): string {
  return result === "rescheduled" || result === "staff_reassigned" ? "CRM action" : "CRM follow-up";
}

export function normalizeActionTime(value: string): string {
  return value.length === 5 ? `${value}:00` : value;
}

export function shortTime(value: string): string {
  return value.slice(0, 5);
}

function clockMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    return null;
  }
  return hour * 60 + minute;
}

function formatClockMinutes(totalMinutes: number): string {
  const hour = Math.floor(totalMinutes / 60);
  const minute = totalMinutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`;
}

export async function insertBookingAuditEvent(params: {
  actorId: string | null;
  admin: ReturnType<typeof createAdminClient>;
  bookingId: string;
  fromStatus: string | null;
  note?: string;
  result: string;
  toStatus: string;
}) {
  const trimmedNote = params.note?.trim();
  const prefix = auditPrefixForResult(params.result);
  const auditNote = trimmedNote
    ? `${prefix}: ${followupResultLabel(params.result)}. ${trimmedNote}`
    : `${prefix}: ${followupResultLabel(params.result)}.`;

  await params.admin.from("booking_events").insert({
    booking_id: params.bookingId,
    changed_by: params.actorId,
    from_status: params.fromStatus,
    to_status: params.toStatus,
    notes: auditNote,
  });
}

export async function annotateLatestBookingEvent(params: {
  actorId: string | null;
  admin: ReturnType<typeof createAdminClient>;
  bookingId: string;
  note?: string;
  previousStatus: string;
  result: string;
  nextStatus: string;
}) {
  if (params.previousStatus === params.nextStatus) return;

  const { data: eventRow } = await params.admin
    .from("booking_events")
    .select("id")
    .eq("booking_id", params.bookingId)
    .eq("to_status", params.nextStatus)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!eventRow) return;

  const trimmedNote = params.note?.trim();
  const prefix = auditPrefixForResult(params.result);
  await params.admin
    .from("booking_events")
    .update({
      changed_by: params.actorId,
      notes: trimmedNote
        ? `${prefix}: ${followupResultLabel(params.result)}. ${trimmedNote}`
        : `${prefix}: ${followupResultLabel(params.result)}.`,
    })
    .eq("id", eventRow.id);
}

export async function loadCrmBookingForAction(
  ctx: CrmActionContext,
  bookingId: string,
  action: string,
  related: "none" | "room_summary" | "staff_summary" = "none"
): Promise<CrmBookingLoadResult> {
  const fail = (
    code: CrmBookingLoadFailure["code"],
    message: string,
    error?: unknown,
    branchId?: string | null
  ): CrmBookingLoadFailure => {
    logError("crm.booking_action_load_failed", {
      action,
      bookingId,
      authUserId: ctx.authUserId,
      branchId: branchId ?? ctx.me.branch_id,
      code,
      ...(error === undefined ? {} : { error }),
    });
    return { success: false, code, error: message };
  };

  const { data: baseBooking, error: baseError } = await ctx.supabase
    .from("bookings")
    .select(
      "id, order_id, branch_id, customer_id, service_id, booking_date, start_time, end_time, type, delivery_type, staff_id, driver_id, status, payment_status, booking_progress_status, checked_in_at, session_started_at, resource_id, metadata"
    )
    .eq("id", bookingId)
    .maybeSingle();

  if (baseError) {
    return fail("booking_load_failed", "Booking could not be loaded. Please try again.", baseError);
  }

  const admin = createAdminClient();
  if (!baseBooking) {
    const { data: existing, error: diagnosticError } = await admin
      .from("bookings")
      .select("id, branch_id")
      .eq("id", bookingId)
      .maybeSingle();

    if (diagnosticError) {
      return fail(
        "booking_load_failed",
        "Booking could not be loaded. Please try again.",
        diagnosticError
      );
    }
    if (!existing) {
      return fail("booking_missing", "Booking does not exist.");
    }
    if (!canAccessBookingBranch(ctx, existing.branch_id)) {
      return fail(
        "booking_wrong_branch",
        "Booking belongs to another branch.",
        undefined,
        existing.branch_id
      );
    }
    return fail(
      "booking_permission_denied",
      "You do not have permission to access this booking.",
      undefined,
      existing.branch_id
    );
  }

  if (!canAccessBookingBranch(ctx, baseBooking.branch_id)) {
    return fail(
      "booking_wrong_branch",
      "Booking belongs to another branch.",
      undefined,
      baseBooking.branch_id
    );
  }

  const booking = baseBooking as unknown as CrmBookingActionRow;
  if (ctx.homeServiceOnly && !isHomeServiceBooking(booking))
    return fail("booking_permission_denied", "This action requires a Home Service booking.");

  if (related === "room_summary") {
    const [customerResult, serviceResult, branchResult] = await Promise.all([
      booking.customer_id
        ? admin.from("customers").select("full_name").eq("id", booking.customer_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      booking.service_id
        ? admin.from("services").select("name").eq("id", booking.service_id).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      admin.from("branches").select("name").eq("id", booking.branch_id).maybeSingle(),
    ]);
    const relatedError = customerResult.error ?? serviceResult.error ?? branchResult.error;
    if (relatedError) {
      return fail(
        "booking_load_failed",
        "Booking details could not be loaded. Please try again.",
        relatedError,
        booking.branch_id
      );
    }
    booking.customers = customerResult.data;
    booking.services = serviceResult.data;
    booking.branches = branchResult.data;
  }

  if (related === "staff_summary" && booking.staff_id) {
    const { data: staff, error: staffError } = await admin
      .from("staff")
      .select("id, full_name")
      .eq("id", booking.staff_id)
      .maybeSingle();
    if (staffError) {
      return fail(
        "booking_load_failed",
        "Booking details could not be loaded. Please try again.",
        staffError,
        booking.branch_id
      );
    }
    booking.staff = staff;
  }

  return { success: true, booking };
}

export async function recordBookingFollowup(
  ctx: CrmActionContext,
  rawInput: unknown
): Promise<BookingOperationResult> {
  const parsed = recordBookingFollowupSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  if (!ctx.me.branch_id || !canAccessCrmWorkspace(ctx.me.system_role))
    return { success: false, code: "FORBIDDEN", error: "Unauthorized" };

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.followup.record"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;
  const isCancellation = parsed.data.result === "cancel";
  if (isCancellation && !canCancelBooking(ctx.me.system_role)) {
    return { success: false, error: "You do not have permission to cancel bookings." };
  }
  if (isCancellation && booking.status === "cancelled") {
    return { success: false, error: "Booking is already cancelled." };
  }
  if (
    isCancellation &&
    (booking.status === "completed" || booking.booking_progress_status === "completed")
  ) {
    return { success: false, error: "Completed bookings cannot be cancelled." };
  }
  if (isCancellation && booking.status === "no_show") {
    return { success: false, error: "Booking status does not allow cancellation." };
  }
  if (!isCancellation && CLOSED_BOOKING_STATUSES.has(booking.status)) {
    return { success: false, error: "This booking can no longer be updated." };
  }
  if (
    parsed.data.result === "not_arrived" &&
    (booking.session_started_at || booking.booking_progress_status === "session_started")
  ) {
    return { success: false, error: "Service session has already started." };
  }

  const actorId = ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id;
  const cancellationReason = parsed.data.cancellationReason
    ? getBookingCancellationReasonLabel(parsed.data.cancellationReason)
    : undefined;
  const actionNote = isCancellation
    ? [cancellationReason, parsed.data.note?.trim()].filter(Boolean).join(". ")
    : parsed.data.note;
  const nextStatus = isCancellation ? "cancelled" : booking.status;
  const resetArrivalForNotArrived =
    parsed.data.result === "not_arrived" &&
    !isHomeServiceBooking(booking) &&
    !booking.session_started_at;
  const admin = createAdminClient();
  const { data: updatedRows, error } = await admin
    .from("bookings")
    .update({
      status: nextStatus,
      ...(resetArrivalForNotArrived
        ? {
            booking_progress_status: "not_started",
            checked_in_at: null,
          }
        : {}),
      metadata: withFollowupMetadata(booking.metadata, {
        result: parsed.data.result,
        note: actionNote,
        followUpAt: parsed.data.followUpAt,
        actorId,
        cancellationReason,
        cancellationNote: parsed.data.note,
      }),
    })
    .eq("id", booking.id)
    .eq("branch_id", booking.branch_id)
    .select("id");

  if (error) {
    logError("crm.booking_action_update_failed", {
      action: isCancellation ? "booking.cancel" : "booking.followup.record",
      bookingId: booking.id,
      authUserId: ctx.authUserId,
      branchId: booking.branch_id,
      code: "booking_update_failed",
      error,
    });
    return {
      success: false,
      ...(ctx.allowOwnerCrossBranch === false ? { code: "SERVER_ERROR" } : {}),
      error: "Booking update failed. Please try again.",
    };
  }
  if (!updatedRows || updatedRows.length === 0) {
    return { success: false, error: "Follow-up result could not be saved." };
  }

  if (nextStatus === booking.status) {
    await insertBookingAuditEvent({
      actorId,
      admin,
      bookingId: booking.id,
      fromStatus: booking.status,
      note: actionNote,
      result: parsed.data.result,
      toStatus: booking.status,
    });
  } else {
    await annotateLatestBookingEvent({
      actorId,
      admin,
      bookingId: booking.id,
      note: actionNote,
      previousStatus: booking.status,
      result: parsed.data.result,
      nextStatus,
    });
  }

  if (isCancellation && booking.staff_id && shouldNotifyBookingStaff(booking)) {
    const sameDay = booking.booking_date === new Date().toISOString().split("T")[0];
    await createNotification({
      branchId: booking.branch_id,
      targetWorkspace: "staff",
      recipientStaffId: booking.staff_id,
      type: "booking_cancelled",
      title: "Booking cancelled",
      body: `Your booking on ${booking.booking_date} at ${booking.start_time} has been cancelled.`,
      entityType: "booking",
      entityId: booking.id,
      actionHref: getNotificationTargetPath({
        workspace: "staff-portal",
        entityType: "booking",
        entityId: booking.id,
      }),
      priority: sameDay ? "high" : "normal",
      requiresAction: sameDay,
    });
    await resolveNotificationsForEntity("booking", booking.id, "staff", "booking_assigned");
    await resolveNotificationsForEntity("booking", booking.id, "staff", "home_service_assigned");
  }

  if (isCancellation && booking.driver_id && shouldNotifyBookingStaff(booking)) {
    await createNotification({
      branchId: booking.branch_id,
      targetWorkspace: "driver",
      recipientStaffId: booking.driver_id,
      type: "booking_cancelled",
      title: "Assigned trip cancelled",
      body: `The Home Service trip on ${booking.booking_date} at ${booking.start_time} has been cancelled.`,
      entityType: "booking",
      entityId: booking.id,
      actionHref: `/staff/driver/trips/${booking.id}`,
      priority: "high",
      requiresAction: true,
      dedupeKey: `booking:${booking.id}:driver_cancelled`,
    });
    await resolveNotificationsForEntity("booking", booking.id, "driver", "home_service_assigned");
    void Promise.resolve(processDriverNativePush()).catch(() => undefined);
  }

  revalidateOperationalBookingSurfaces(booking.branch_id);
  scheduleBranchOptimizationReevaluation({
    branchId: booking.branch_id,
    date: booking.booking_date,
    reason: `booking_followup_${parsed.data.result}`,
    actorStaffId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
  });
  return { success: true };
}

/** Says why a therapist does not fit a booking, or null. It never stops the change. */
async function describeTherapistConflict(
  ctx: CrmActionContext,
  booking: CrmBookingActionRow,
  staffId: string,
  changes: NonNullable<Parameters<typeof buildRecommendationContext>[1]>
): Promise<string | null> {
  const context = await buildRecommendationContext(booking.id, changes, {
    supabase: ctx.supabase,
    branchId: ctx.allowOwnerCrossBranch === false ? (ctx.me.branch_id ?? undefined) : undefined,
  }).catch(() => null);
  if (!context) return null;
  const candidate = scoreTherapistCandidates(context).find((item) => item.staffId === staffId);
  if (!candidate) return "The therapist is not listed for this service.";
  return candidate.status === "unavailable"
    ? (candidate.warnings[0] ?? "The therapist is not free at this time.")
    : null;
}

/** Replaces the booking's open "needs checking" alert with the current state. */
async function reportBookingReview(
  booking: CrmBookingActionRow,
  date: string,
  startTime: string,
  notes: string[]
): Promise<void> {
  await resolveNotificationsForEntity("booking", booking.id, "crm", "staff_availability_conflict");
  if (notes.length === 0) return;
  await createNotification({
    branchId: booking.branch_id,
    targetWorkspace: "crm",
    type: "staff_availability_conflict",
    title: "Booking saved, needs checking",
    body: `${date} at ${startTime.slice(0, 5)}: ${notes.join(" ")}`,
    entityType: "booking",
    entityId: booking.id,
    actionHref: `/crm/bookings?bookingId=${encodeURIComponent(booking.id)}`,
    priority: "high",
    requiresAction: true,
    dedupeKey: `booking:${booking.id}:intake_review`,
  });
}

export async function rescheduleBooking(
  ctx: CrmActionContext,
  rawInput: unknown
): Promise<BookingOperationResult> {
  const parsed = rescheduleBookingSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  if (!ctx.me.branch_id || !canAccessCrmWorkspace(ctx.me.system_role))
    return { success: false, code: "FORBIDDEN", error: "Unauthorized" };

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.reschedule",
    "staff_summary"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;
  if (
    CLOSED_BOOKING_STATUSES.has(booking.status) ||
    booking.booking_progress_status === "completed"
  ) {
    return { success: false, error: "This booking can no longer be rescheduled." };
  }
  if (booking.status === "in_progress" || booking.booking_progress_status === "session_started") {
    return { success: false, error: "This booking has already started." };
  }
  if (!booking.service_id) {
    return { success: false, error: "This booking has no service to validate against." };
  }

  const nextDate = parsed.data.date;
  const nextStartTime = normalizeActionTime(parsed.data.startTime);
  const currentStartTime = normalizeActionTime(booking.start_time);
  const scheduleChanged =
    booking.booking_date !== nextDate || shortTime(currentStartTime) !== shortTime(nextStartTime);

  const currentMetadata =
    booking.metadata && typeof booking.metadata === "object" && !Array.isArray(booking.metadata)
      ? (booking.metadata as Record<string, unknown>)
      : {};
  const expected = parsed.data.expected;
  if (
    expected &&
    (expected.date !== booking.booking_date ||
      shortTime(expected.startTime) !== shortTime(currentStartTime) ||
      expected.staffId !== (booking.staff_id ?? null) ||
      expected.resourceId !== (booking.resource_id ?? null) ||
      expected.notes.trim() !== String(currentMetadata.customer_notes ?? "").trim())
  ) {
    return {
      success: false,
      code: "BOOKING_REVISION_CONFLICT",
      error: "Another staff member changed this booking. Reopen it before saving.",
    };
  }
  const notesChanged =
    parsed.data.customerNotes !== undefined &&
    parsed.data.customerNotes.trim() !== String(currentMetadata.customer_notes ?? "").trim();
  const currentHomeAddressRaw = currentMetadata.home_service_address;
  const currentHomeAddress =
    currentHomeAddressRaw &&
    typeof currentHomeAddressRaw === "object" &&
    !Array.isArray(currentHomeAddressRaw)
      ? (currentHomeAddressRaw as Record<string, unknown>)
      : {};
  const currentAddress =
    typeof currentHomeAddress.full_address === "string" ? currentHomeAddress.full_address : "";
  const currentAccessNote =
    typeof currentHomeAddress.access_note === "string" ? currentHomeAddress.access_note : "";
  const nextAddress = parsed.data.homeServiceAddress?.trim();
  const nextAccessNote = parsed.data.homeServiceAccessNote?.trim();
  const hasLocationPatch = [
    parsed.data.homeServicePlaceId,
    parsed.data.homeServiceFormattedAddress,
    parsed.data.homeServiceLat,
    parsed.data.homeServiceLng,
    parsed.data.homeServiceMapUrl,
    parsed.data.homeServiceAddressComponents,
  ].some((value) => value !== undefined);
  const locationChanged = isHomeServiceBooking(booking) && hasLocationPatch;
  if (hasLocationPatch && !isHomeServiceBooking(booking)) {
    return { success: false, error: "A customer destination is only valid for Home Service." };
  }
  if (
    isHomeServiceBooking(booking) &&
    nextAddress !== undefined &&
    nextAddress !== currentAddress &&
    !hasLocationPatch
  ) {
    return { success: false, error: "Select the updated address from the Google suggestions." };
  }
  if (
    hasLocationPatch &&
    (!nextAddress ||
      !parsed.data.homeServicePlaceId?.trim() ||
      !parsed.data.homeServiceFormattedAddress?.trim() ||
      nextAddress !== parsed.data.homeServiceFormattedAddress.trim() ||
      parsed.data.homeServiceLat === undefined ||
      parsed.data.homeServiceLng === undefined)
  ) {
    return {
      success: false,
      error: "Select a valid customer destination from the Google suggestions.",
    };
  }
  const addressChanged =
    isHomeServiceBooking(booking) &&
    (locationChanged ||
      (nextAddress !== undefined && nextAddress !== currentAddress) ||
      (nextAccessNote !== undefined && nextAccessNote !== currentAccessNote));

  const targetStaffId = parsed.data.therapistId ?? booking.staff_id ?? null;
  const staffChanged =
    parsed.data.therapistId !== undefined && parsed.data.therapistId !== (booking.staff_id ?? null);
  const currentResourceId = booking.resource_id ?? null;
  const targetResourceId =
    parsed.data.resourceId !== undefined ? parsed.data.resourceId : currentResourceId;
  const roomChanged =
    parsed.data.resourceId !== undefined && targetResourceId !== currentResourceId;

  if (
    parsed.data.resourceId !== undefined &&
    parsed.data.resourceId !== null &&
    isHomeServiceBooking(booking)
  ) {
    return { success: false, error: "Room assignment does not apply to home-service bookings." };
  }

  if (!scheduleChanged && !addressChanged && !staffChanged && !roomChanged && !notesChanged) {
    return {
      success: false,
      error: "Choose a new date, time, therapist, room, or home-service address before saving.",
    };
  }

  if (staffChanged && !canReassignBooking(ctx.me.system_role)) {
    return { success: false, error: "You do not have permission to reassign therapists" };
  }

  let nextEndTime = booking.end_time ?? nextStartTime;
  if (scheduleChanged || staffChanged || (roomChanged && !booking.end_time)) {
    const startMins = clockMinutes(currentStartTime);
    const endMins = booking.end_time ? clockMinutes(normalizeActionTime(booking.end_time)) : null;
    const nextStartMins = clockMinutes(nextStartTime);
    if (startMins !== null && endMins !== null && endMins > startMins && nextStartMins !== null) {
      const preservedEndMins = nextStartMins + (endMins - startMins);
      if (preservedEndMins >= 24 * 60) {
        return {
          success: false,
          ...(ctx.allowOwnerCrossBranch === false ? { code: "SERVER_ERROR" } : {}),
          error: "The moved booking extends past midnight. Choose an earlier start time.",
        };
      }
      nextEndTime = formatClockMinutes(preservedEndMins);
    } else {
      try {
        nextEndTime = await computeEndTime(nextStartTime, booking.service_id, ctx.supabase);
      } catch {
        return {
          success: false,
          ...(ctx.allowOwnerCrossBranch === false ? { code: "SERVER_ERROR" } : {}),
          error: "Could not calculate the new booking end time.",
        };
      }
    }
  }

  // CRM may move a booking anywhere. A contradicted rule is reported, never enforced;
  // the optimizer re-checks both dates after the save.
  const reviewNotes: string[] = [];
  if (scheduleChanged || staffChanged) {
    if (staffChanged && targetStaffId) {
      const { data: staffData, error: staffError } = await createAdminClient()
        .from("staff")
        .select("id, branch_id, full_name, is_active")
        .eq("id", targetStaffId)
        .maybeSingle();

      if (
        staffError ||
        !staffData ||
        !staffData.is_active ||
        staffData.branch_id !== booking.branch_id
      ) {
        return { success: false, error: "Selected therapist is not available for this branch." };
      }
    }
    if (targetStaffId) {
      const note = await describeTherapistConflict(ctx, booking, targetStaffId, {
        booking_date: nextDate,
        start_time: nextStartTime,
        end_time: nextEndTime,
      });
      if (note) reviewNotes.push(note);
    }
  }

  // Undefined keeps the room as it is; null saves the booking without one.
  let nextResourceId: string | null | undefined = roomChanged ? targetResourceId : undefined;
  if (targetResourceId && !isHomeServiceBooking(booking) && (scheduleChanged || roomChanged)) {
    const admin = createAdminClient();
    const { data: resource, error: resourceError } = await admin
      .from("branch_resources")
      .select("id, branch_id, type, is_active")
      .eq("id", targetResourceId)
      .maybeSingle();

    if (
      resourceError ||
      !resource ||
      resource.branch_id !== booking.branch_id ||
      !resource.is_active
    ) {
      return { success: false, error: "Selected room is not available for this branch." };
    }
    const eligibility = await getServiceResourceEligibility(booking.branch_id, [
      booking.service_id,
    ]);
    if (!isEligibleTreatmentResource(resource, eligibility)) {
      reviewNotes.push("The room is not set up for this service.");
    }

    const resourceAvailable = await isResourceAvailable(
      {
        resourceId: targetResourceId,
        date: nextDate,
        startTime: nextStartTime,
        endTime: nextEndTime,
        excludeBookingId: booking.id,
      },
      { throwOnError: ctx.allowOwnerCrossBranch === false }
    );
    if (!resourceAvailable) {
      nextResourceId = null;
      reviewNotes.push("The room is taken at this time, so no room is assigned yet.");
    }
  }

  const actorId = ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id;
  const now = new Date().toISOString();
  let homeServiceLocation: Parameters<typeof withRescheduleMetadata>[1]["homeServiceLocation"];
  if (locationChanged) {
    const lat = parsed.data.homeServiceLat!;
    const lng = parsed.data.homeServiceLng!;
    const distance = await calculateHomeServiceDistanceQuote({
      branchId: booking.branch_id,
      destination: { lat, lng },
    });
    if (!distance.ok) {
      return { success: false, code: distance.code, error: distance.message };
    }

    const lineTravelFee: unknown =
      currentMetadata.home_service_travel_fee ?? currentHomeAddress.travel_fee;
    let bookedTravelFee: unknown = lineTravelFee;
    if (booking.order_id) {
      const { data: orderLines, error: orderLinesError } = await createAdminClient()
        .from("bookings")
        .select("id")
        .eq("order_id", booking.order_id)
        .eq("branch_id", booking.branch_id)
        .limit(2);
      if (
        orderLinesError ||
        !orderLines ||
        orderLines.length !== 1 ||
        orderLines[0]?.id !== booking.id
      ) {
        return {
          success: false,
          code: "HOME_SERVICE_GROUP_LOCATION_EDIT_REQUIRED",
          error:
            "This order has multiple service lines or its lines could not be verified. Its destination needs a coordinated booking correction.",
        };
      }

      const { data: order, error: orderError } = await createAdminClient()
        .from("booking_orders")
        .select("metadata")
        .eq("id", booking.order_id)
        .eq("branch_id", booking.branch_id)
        .maybeSingle();
      if (
        orderError ||
        !order ||
        !order.metadata ||
        typeof order.metadata !== "object" ||
        Array.isArray(order.metadata)
      ) {
        return {
          success: false,
          code: "HOME_SERVICE_FEE_UNVERIFIED",
          error: "Could not verify the booked travel fee. Refresh and try again.",
        };
      }
      bookedTravelFee = (order.metadata as Record<string, unknown>).home_service_fee;
    }

    const toFeeCents = (value: unknown): number | null => {
      if (
        typeof value !== "number" &&
        !(typeof value === "string" && /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value))
      )
        return null;
      const amount = Number(value);
      const cents = Math.round(amount * 100);
      return Number.isFinite(amount) &&
        amount >= 0 &&
        Number.isSafeInteger(cents) &&
        Math.abs(amount * 100 - cents) < 0.000001
        ? cents
        : null;
    };
    const bookedFeeCents = toFeeCents(bookedTravelFee);
    const lineFeeCents = toFeeCents(lineTravelFee);
    const quotedFeeCents = toFeeCents(distance.quote.travelFee);
    if (
      bookedFeeCents === null ||
      quotedFeeCents === null ||
      (booking.order_id &&
        lineTravelFee !== null &&
        lineTravelFee !== undefined &&
        lineFeeCents !== bookedFeeCents) ||
      bookedFeeCents !== quotedFeeCents
    ) {
      return {
        success: false,
        code: "HOME_SERVICE_REPRICE_REQUIRED",
        error:
          "The new destination changes or cannot verify the booked travel fee. A controlled price correction is required before saving this address.",
      };
    }
    homeServiceLocation = {
      formattedAddress: parsed.data.homeServiceFormattedAddress!.trim(),
      placeId: parsed.data.homeServicePlaceId!.trim(),
      lat,
      lng,
      mapUrl: parsed.data.homeServiceMapUrl?.trim() || buildGoogleMapsSearchUrl(lat, lng),
      addressComponents: parsed.data.homeServiceAddressComponents ?? [],
      distanceKm: distance.quote.distanceKm,
      distanceSource: distance.quote.distanceSource,
      distanceWarning: null,
    };
  }
  let updatedMetadata = withRescheduleMetadata(booking.metadata, {
    actorId,
    fromDate: booking.booking_date,
    fromTime: currentStartTime,
    note: parsed.data.note,
    toDate: nextDate,
    toTime: nextStartTime,
    homeServiceAddress: isHomeServiceBooking(booking) ? nextAddress : undefined,
    homeServiceAccessNote: isHomeServiceBooking(booking) ? nextAccessNote : undefined,
    homeServiceLocation,
  }) as Record<string, unknown>;

  if (parsed.data.customerNotes !== undefined)
    updatedMetadata.customer_notes = parsed.data.customerNotes.trim() || null;

  if (staffChanged && targetStaffId) {
    const previousStaffId = booking.staff_id ?? null;
    const assignmentAudit = Array.isArray(updatedMetadata.assignment_audit)
      ? [...(updatedMetadata.assignment_audit as unknown[])]
      : [];
    assignmentAudit.push({
      staff_id: targetStaffId,
      previous_staff_id: previousStaffId,
      reason: parsed.data.overrideReason ?? "reschedule_reassignment",
      assigned_at: now,
      assigned_by: actorId,
      source: "crm_reschedule",
    });
    updatedMetadata.assignment_audit = assignmentAudit;
  }

  const openScheduleException = getOpenStaffScheduleException(currentMetadata);
  if (openScheduleException) {
    if (staffChanged && targetStaffId) {
      updatedMetadata = resolveStaffScheduleExceptionMetadata(updatedMetadata, {
        resolution: "reassigned_staff",
        resolvedAt: now,
        resolvedByStaffId: actorId,
        previousStaffId: booking.staff_id ?? null,
        newStaffId: targetStaffId,
      }) as Record<string, unknown>;
    } else if (scheduleChanged) {
      updatedMetadata = resolveStaffScheduleExceptionMetadata(updatedMetadata, {
        resolution: "rescheduled_booking",
        resolvedAt: now,
        resolvedByStaffId: actorId,
      }) as Record<string, unknown>;
    }
  }

  const updatePayload: Database["public"]["Tables"]["bookings"]["Update"] = {
    booking_date: nextDate,
    start_time: nextStartTime,
    end_time: nextEndTime,
    ...(staffChanged && targetStaffId
      ? { staff_id: targetStaffId, therapist_selection_source: "front_desk_selected" }
      : {}),
    ...(nextResourceId !== undefined ? { resource_id: nextResourceId } : {}),
    metadata: updatedMetadata as Database["public"]["Tables"]["bookings"]["Update"]["metadata"],
  };

  const { data: updatedRows, error } = await saveDespiteConflict<{ booking_id: string }>(
    "revise_crm_booking_atomic",
    {
    p_actor_auth_user_id: ctx.authUserId,
    p_booking_id: booking.id,
    p_expected: {
      booking_date: booking.booking_date,
      start_time: booking.start_time,
      end_time: booking.end_time,
      staff_id: booking.staff_id ?? null,
      resource_id: booking.resource_id,
      status: booking.status,
      booking_progress_status: booking.booking_progress_status,
      metadata: booking.metadata,
      driver_id: booking.driver_id ?? null,
      payment_status: booking.payment_status,
    },
    p_patch: updatePayload,
  });

  if (error)
    return {
      success: false,
      ...(error.code === "23P01"
        ? { code: "SLOT_CONFLICT" }
        : ctx.allowOwnerCrossBranch === false
          ? { code: "SERVER_ERROR" }
          : {}),
      error: error.message?.includes("BOOKING_REVISION_CONFLICT")
        ? "Another staff member changed this booking. Reopen it before saving."
        : error.message?.includes("BOOKING_REVISION_")
          ? "This booking is already active or dispatched. Use its authorized lifecycle workflow."
          : mapBookingConflictError(error),
    };
  if (!updatedRows?.booking_id) {
    return {
      success: false,
      error: "Booking could not be rescheduled. You may not have permission.",
    };
  }

  // The booking update and audit event were committed together by the revision RPC.

  await reportBookingReview(booking, nextDate, nextStartTime, reviewNotes);

  const notifyStaff = shouldNotifyBookingStaff(booking);
  if (staffChanged) {
    await resolveNotificationsForEntity("booking", booking.id, "staff", "booking_assigned");
    await resolveNotificationsForEntity("booking", booking.id, "staff", "home_service_assigned");

    if (booking.staff_id && notifyStaff) {
      await createNotification({
        branchId: booking.branch_id,
        targetWorkspace: "staff",
        recipientStaffId: booking.staff_id,
        type: "booking_reassigned",
        title: "Booking reassigned",
        body: `The booking on ${nextDate} at ${shortTime(nextStartTime)} is no longer assigned to you.`,
        entityType: "booking",
        entityId: booking.id,
        actionHref: getNotificationTargetPath({
          workspace: "staff-portal",
          entityType: "booking",
          entityId: booking.id,
        }),
        priority: "normal",
        requiresAction: false,
        dedupeKey: `booking:${booking.id}:staff_reassigned_from:${booking.staff_id}`,
      });
    }

    if (targetStaffId && notifyStaff) {
      const isHS = isHomeServiceBooking(booking);
      await createNotification({
        branchId: booking.branch_id,
        targetWorkspace: "staff",
        recipientStaffId: targetStaffId,
        type: isHS ? "home_service_assigned" : "booking_assigned",
        title: isHS ? "Home Service booking assigned" : "Booking assigned to you",
        body: `You have been assigned a booking on ${nextDate} at ${shortTime(nextStartTime)}.`,
        entityType: "booking",
        entityId: booking.id,
        actionHref: getNotificationTargetPath({
          workspace: "staff-portal",
          entityType: "booking",
          entityId: booking.id,
        }),
        priority: isHS ? "high" : "normal",
        requiresAction: isHS,
      });
    }
  } else if (booking.staff_id && scheduleChanged && notifyStaff) {
    await createNotification({
      branchId: booking.branch_id,
      targetWorkspace: "staff",
      recipientStaffId: booking.staff_id,
      type: "booking_rescheduled",
      title: "Booking time changed",
      body: `Your booking has been rescheduled to ${nextDate} at ${shortTime(nextStartTime)}.`,
      entityType: "booking",
      entityId: booking.id,
      actionHref: getNotificationTargetPath({
        workspace: "staff-portal",
        entityType: "booking",
        entityId: booking.id,
      }),
      priority: "high",
      requiresAction: true,
    });
  }

  if (booking.driver_id && scheduleChanged && notifyStaff) {
    await createNotification({
      branchId: booking.branch_id,
      targetWorkspace: "driver",
      recipientStaffId: booking.driver_id,
      type: "booking_rescheduled",
      title: "Assigned trip time changed",
      body: `Your Home Service trip has moved to ${nextDate} at ${shortTime(nextStartTime)}.`,
      entityType: "booking",
      entityId: booking.id,
      actionHref: `/staff/driver/trips/${booking.id}`,
      priority: "high",
      requiresAction: true,
      dedupeKey: `booking:${booking.id}:driver_rescheduled:${nextDate}:${shortTime(nextStartTime)}`,
    });
    void Promise.resolve(processDriverNativePush()).catch(() => undefined);
  }

  if (openScheduleException && (staffChanged || scheduleChanged)) {
    await resolveStaffScheduleExceptionSignals({
      bookingId: booking.id,
      branchId: booking.branch_id,
      staffId: openScheduleException.selectedStaffId,
      reasonCode: openScheduleException.reasonCode,
      completedByStaffId: actorId,
    });
  }

  revalidateOperationalBookingSurfaces(booking.branch_id);
  scheduleBranchOptimizationReevaluation({
    branchId: booking.branch_id,
    date: booking.booking_date,
    reason: "booking_rescheduled",
    actorStaffId: actorId,
  });
  if (nextDate !== booking.booking_date) {
    scheduleBranchOptimizationReevaluation({
      branchId: booking.branch_id,
      date: nextDate,
      reason: "booking_rescheduled_target_date",
      actorStaffId: actorId,
    });
  }
  return { success: true, ...(reviewNotes.length ? { warning: reviewNotes.join(" ") } : {}) };
}

export async function assignBookingTherapist(
  ctx: CrmActionContext,
  rawInput: unknown
): Promise<BookingOperationResult> {
  const parsed = assignBookingTherapistSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  if (!ctx.me.branch_id || !canAccessCrmWorkspace(ctx.me.system_role))
    return { success: false, code: "FORBIDDEN", error: "Unauthorized" };

  if (!canReassignBooking(ctx.me.system_role)) {
    return { success: false, error: "You do not have permission to reassign therapists" };
  }

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.staff.assign",
    "staff_summary"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;
  if (CLOSED_BOOKING_STATUSES.has(booking.status)) {
    return { success: false, error: "This booking is already closed." };
  }

  const admin = createAdminClient();

  // Verify staff exists, is active, and belongs to the booking branch or active arrived assistance
  const [{ data: staff, error: staffError }, activeAssistance] = await Promise.all([
    admin
      .from("staff")
      .select("id, branch_id, full_name, is_active, staff_type, system_role")
      .eq("id", parsed.data.staffId)
      .maybeSingle(),
    getActiveAssistanceAssignmentForStaffAtBranch({
      staffId: parsed.data.staffId,
      branchId: booking.branch_id,
      date: booking.booking_date,
      statuses: ["arrived_clocked_in"],
      supabase: admin as never,
    }).catch(() => null),
  ]);

  if (staffError)
    return {
      success: false,
      ...(ctx.allowOwnerCrossBranch === false ? { code: "SERVER_ERROR" } : {}),
      error: "Staff could not be loaded. Please try again.",
    };
  if (!staff || !staff.is_active || (staff.branch_id !== booking.branch_id && !activeAssistance)) {
    return { success: false, error: "Selected therapist is not available for this branch." };
  }

  const reviewNote = await describeTherapistConflict(ctx, booking, parsed.data.staffId, {});

  const previousStaffId = booking.staff_id ?? null;
  const previousStaffName = firstRelation(booking.staff)?.full_name ?? "Unassigned";
  const nextStaffName = staff.full_name ?? "Selected therapist";
  const now = new Date().toISOString();
  const openScheduleException = getOpenStaffScheduleException(
    booking.metadata && typeof booking.metadata === "object" && !Array.isArray(booking.metadata)
      ? (booking.metadata as Record<string, unknown>)
      : {}
  );
  const actorId = ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id;

  // Build metadata audit entry
  const metadata = booking.metadata ?? {};
  const assignmentAudit = Array.isArray((metadata as Record<string, unknown>).assignment_audit)
    ? [...((metadata as Record<string, unknown>).assignment_audit as unknown[])]
    : [];
  assignmentAudit.push({
    staff_id: parsed.data.staffId,
    previous_staff_id: previousStaffId,
    reason: parsed.data.overrideReason ?? "recommendation_top_pick",
    assigned_at: now,
    assigned_by: actorId,
    source: "assignment_assistant",
  });

  const assignmentMetadata = {
    ...(metadata as Record<string, unknown>),
    assignment_audit: assignmentAudit,
  };
  const nextMetadata =
    openScheduleException && parsed.data.staffId !== previousStaffId
      ? resolveStaffScheduleExceptionMetadata(assignmentMetadata, {
          resolution: "reassigned_staff",
          resolvedAt: now,
          resolvedByStaffId: actorId,
          previousStaffId,
          newStaffId: parsed.data.staffId,
        })
      : assignmentMetadata;

  const assignment = {
    staff_id: parsed.data.staffId,
    therapist_selection_source: "front_desk_selected",
    metadata: nextMetadata as Database["public"]["Tables"]["bookings"]["Update"]["metadata"],
  };
  const direct = await admin
    .from("bookings")
    .update(assignment)
    .eq("id", booking.id)
    .eq("branch_id", booking.branch_id)
    .select("id, branch_id, booking_date, start_time, delivery_type, type, staff_id");
  let updatedRows = direct.data;
  let error: { code?: string; message?: string } | null = direct.error;
  if (isBookingConflict(error)) {
    // A deliberate double booking goes through the audited revision function.
    const revised = await saveDespiteConflict<{ booking_id: string }>(
      "revise_crm_booking_atomic",
      {
        p_actor_auth_user_id: ctx.authUserId,
        p_booking_id: booking.id,
        p_expected: {
          booking_date: booking.booking_date,
          start_time: booking.start_time,
          end_time: booking.end_time,
          staff_id: booking.staff_id ?? null,
          resource_id: booking.resource_id,
          status: booking.status,
          booking_progress_status: booking.booking_progress_status,
          metadata: booking.metadata,
          driver_id: booking.driver_id ?? null,
          payment_status: booking.payment_status,
        },
        p_patch: assignment,
      }
    );
    error = revised.error;
    if (!error && revised.data?.booking_id) {
      updatedRows = [
        {
          id: booking.id,
          branch_id: booking.branch_id,
          booking_date: booking.booking_date,
          start_time: booking.start_time,
          delivery_type: booking.delivery_type ?? "in_spa",
          type: booking.type ?? "walkin",
          staff_id: parsed.data.staffId,
        },
      ];
    }
  }

  if (error)
    return {
      success: false,
      ...(error.code === "23P01"
        ? { code: "SLOT_CONFLICT" }
        : ctx.allowOwnerCrossBranch === false
          ? { code: "SERVER_ERROR" }
          : {}),
      error: mapBookingConflictError(error),
    };
  if (!updatedRows || updatedRows.length === 0) {
    return {
      success: false,
      error: "Therapist could not be assigned. You may not have permission.",
    };
  }

  const updated = updatedRows[0]!;

  // Audit is stored in bookings.metadata.assignment_audit.
  await insertBookingAuditEvent({
    actorId,
    admin,
    bookingId: booking.id,
    fromStatus: booking.status,
    note: `Assigned therapist changed from ${previousStaffName} to ${nextStaffName}. Reason: ${parsed.data.overrideReason ?? "staff_reassigned"}.`,
    result: "staff_reassigned",
    toStatus: booking.status,
  });

  await reportBookingReview(
    booking,
    booking.booking_date,
    booking.start_time,
    reviewNote ? [reviewNote] : []
  );

  // Notify newly assigned therapist
  if (parsed.data.staffId !== previousStaffId && shouldNotifyBookingStaff(booking)) {
    const isHS = updated.delivery_type === "home_service" || updated.type === "home_service";
    await resolveNotificationsForEntity("booking", booking.id, "staff", "booking_assigned");
    await resolveNotificationsForEntity("booking", booking.id, "staff", "home_service_assigned");
    if (previousStaffId) {
      await createNotification({
        branchId: updated.branch_id,
        targetWorkspace: "staff",
        recipientStaffId: previousStaffId,
        type: "booking_reassigned",
        title: "Booking reassigned",
        body: `The booking on ${updated.booking_date} at ${updated.start_time} is no longer assigned to you.`,
        entityType: "booking",
        entityId: booking.id,
        actionHref: getNotificationTargetPath({
          workspace: "staff-portal",
          entityType: "booking",
          entityId: booking.id,
        }),
        priority: "normal",
        requiresAction: false,
        dedupeKey: `booking:${booking.id}:staff_reassigned_from:${previousStaffId}`,
      });
    }
    await createNotification({
      branchId: updated.branch_id,
      targetWorkspace: "staff",
      recipientStaffId: parsed.data.staffId,
      type: isHS ? "home_service_assigned" : "booking_assigned",
      title: isHS ? "Home Service booking assigned" : "Booking assigned to you",
      body: `You have been assigned a booking on ${updated.booking_date} at ${updated.start_time}.`,
      entityType: "booking",
      entityId: booking.id,
      actionHref: getNotificationTargetPath({
        workspace: "staff-portal",
        entityType: "booking",
        entityId: booking.id,
      }),
      priority: isHS ? "high" : "normal",
      requiresAction: isHS,
    });
  }

  if (openScheduleException && parsed.data.staffId !== previousStaffId) {
    await resolveStaffScheduleExceptionSignals({
      bookingId: booking.id,
      branchId: booking.branch_id,
      staffId: openScheduleException.selectedStaffId,
      reasonCode: openScheduleException.reasonCode,
      completedByStaffId: actorId,
    });
  }

  revalidateOperationalBookingSurfaces(booking.branch_id);
  scheduleBranchOptimizationReevaluation({
    branchId: booking.branch_id,
    date: booking.booking_date,
    reason: "therapist_assigned",
    actorStaffId: actorId,
  });
  return { success: true, ...(reviewNote ? { warning: reviewNote } : {}) };
}

export async function updateBookingNotes(
  ctx: CrmActionContext,
  rawInput: unknown
): Promise<BookingOperationResult> {
  const parsed = updateBookingNotesSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  if (!ctx.me.branch_id || !canAccessCrmWorkspace(ctx.me.system_role)) {
    return { success: false, code: "FORBIDDEN", error: "Unauthorized" };
  }

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.notes.update"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;

  if (
    CLOSED_BOOKING_STATUSES.has(booking.status) ||
    booking.booking_progress_status === "completed"
  ) {
    return { success: false, error: "Notes can no longer be edited on a closed booking." };
  }

  const currentMetadata =
    booking.metadata && typeof booking.metadata === "object" && !Array.isArray(booking.metadata)
      ? (booking.metadata as Record<string, unknown>)
      : {};
  const trimmedNotes = parsed.data.notes.trim();
  const updatedMetadata: Record<string, unknown> = {
    ...currentMetadata,
    customer_notes: trimmedNotes || null,
  };

  const admin = createAdminClient();
  const { data: updatedRows, error } = await admin
    .from("bookings")
    .update({
      metadata: updatedMetadata as Database["public"]["Tables"]["bookings"]["Update"]["metadata"],
    })
    .eq("id", booking.id)
    .eq("branch_id", booking.branch_id)
    .select("id");

  if (error || !updatedRows || updatedRows.length === 0) {
    return {
      success: false,
      error: "Booking notes could not be saved. Please try again.",
    };
  }

  const actorId = ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id;
  await insertBookingAuditEvent({
    actorId,
    admin,
    bookingId: booking.id,
    fromStatus: booking.status,
    note: trimmedNotes ? `Notes updated: ${trimmedNotes}` : "Notes cleared.",
    result: "notes_updated",
    toStatus: booking.status,
  });

  revalidateOperationalBookingSurfaces(booking.branch_id);
  return { success: true };
}

export function readDispatchNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function readHomeServiceGps(metadata: CrmBookingActionRow["metadata"]): {
  lat: number | null;
  lng: number | null;
} {
  const current =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  const addressRaw = current.home_service_address;
  const address =
    addressRaw && typeof addressRaw === "object" && !Array.isArray(addressRaw)
      ? (addressRaw as Record<string, unknown>)
      : {};
  return {
    lat: readDispatchNumber(address.lat),
    lng: readDispatchNumber(address.lng),
  };
}

export function readDispatchEta(metadata: CrmBookingActionRow["metadata"]): number {
  const current =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  const dispatchRaw = current.dispatch;
  const dispatch =
    dispatchRaw && typeof dispatchRaw === "object" && !Array.isArray(dispatchRaw)
      ? (dispatchRaw as Record<string, unknown>)
      : {};
  const liveEtaRaw = dispatch.live_eta;
  const liveEta =
    liveEtaRaw && typeof liveEtaRaw === "object" && !Array.isArray(liveEtaRaw)
      ? (liveEtaRaw as Record<string, unknown>)
      : {};
  return readDispatchNumber(liveEta.eta_minutes) ?? readDispatchNumber(dispatch.eta_minutes) ?? 25;
}

export function withDispatchMetadata(
  metadata: CrmBookingActionRow["metadata"],
  input: {
    actorId: string | null;
    status: "scheduled" | "released_to_driver";
    approvedAt: string;
    releaseAt: string;
    releasedAt: string | null;
    etaMinutes: number;
    bufferMinutes: number;
    lat: number;
    lng: number;
    note?: string;
  }
): Database["public"]["Tables"]["bookings"]["Update"]["metadata"] {
  const current =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  const dispatchRaw = current.dispatch;
  const dispatch =
    dispatchRaw && typeof dispatchRaw === "object" && !Array.isArray(dispatchRaw)
      ? (dispatchRaw as Record<string, unknown>)
      : {};

  return {
    ...current,
    dispatch: {
      ...dispatch,
      status: input.status,
      ready: true,
      approved_at: input.approvedAt,
      approved_by: input.actorId,
      release_at: input.releaseAt,
      released_at: input.releasedAt,
      eta_minutes: input.etaMinutes,
      buffer_minutes: input.bufferMinutes,
      destination_lat: input.lat,
      destination_lng: input.lng,
      note: input.note?.trim() || null,
      source: "crm_dispatch_modal",
    },
  } as Database["public"]["Tables"]["bookings"]["Update"]["metadata"];
}

/**
 * Authoritative Home Service operational handoff.
 *
 * This deliberately does NOT use the legacy prepare/approve/release dispatch
 * metadata contract. Payment state is not an operational gate.
 */
export async function confirmHomeServiceHandoff(
  ctx: CrmActionContext,
  rawInput: unknown
): Promise<BookingOperationResult> {
  const parsed = confirmHomeServiceHandoffSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid booking identifier.",
    };
  }

  if (!ctx.me.branch_id || !canAccessCrmWorkspace(ctx.me.system_role)) {
    return { success: false, code: "FORBIDDEN", error: "Unauthorized" };
  }

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.home_service.handoff"
  );
  if (!bookingResult.success) return bookingResult;

  const booking = bookingResult.booking;

  if (!isHomeServiceBooking(booking)) {
    return {
      success: false,
      error: "Confirm & Dispatch only applies to Home Service bookings.",
    };
  }

  if (
    CLOSED_BOOKING_STATUSES.has(booking.status) ||
    booking.status === "completed" ||
    booking.booking_progress_status === "completed"
  ) {
    return {
      success: false,
      error: "This Home Service booking can no longer be dispatched.",
    };
  }

  if (booking.status !== "confirmed") {
    return {
      success: false,
      error: "Confirm the booking in CRM before preparing its Home Service handoff.",
    };
  }

  if (!booking.staff_id) {
    return {
      success: false,
      error: "Assign a therapist before Confirm & Dispatch.",
    };
  }

  if (!booking.driver_id) {
    return {
      success: false,
      error: "Assign a driver before Confirm & Dispatch.",
    };
  }

  const gps = readHomeServiceGps(booking.metadata);
  if (gps.lat === null || gps.lng === null) {
    return {
      success: false,
      error: "Home Service GPS location is missing. Update the location before Confirm & Dispatch.",
    };
  }

  // createNotification uses the project's create-or-update notification
  // workflow. Stable dedupe keys make repeated handoff clicks safe.
  await createNotification({
    branchId: booking.branch_id,
    targetWorkspace: "staff",
    recipientStaffId: booking.staff_id,
    type: "home_service_assigned",
    title: "Home Service visit ready",
    body: "Your assigned Home Service visit is confirmed and ready for the operational workflow.",
    entityType: "booking",
    entityId: booking.id,
    actionHref: getNotificationTargetPath({
      workspace: "staff-portal",
      entityType: "booking",
      entityId: booking.id,
    }),
    priority: "high",
    requiresAction: true,
    dedupeKey: `booking:${booking.id}:home_service_handoff:staff:${booking.staff_id}`,
  });

  // Use the same immutable confirmation notice as CRM confirmation / driver assignment.
  // A subsequent Confirm & Dispatch click must not generate another phone alert.
  await notifyConfirmedHomeServiceDriver(booking.id, booking.branch_id);

  revalidateOperationalBookingSurfaces(booking.branch_id);
  scheduleBranchOptimizationReevaluation({
    branchId: booking.branch_id,
    date: booking.booking_date,
    reason: "home_service_handoff",
    actorStaffId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
  });
  revalidatePath("/crm/dispatch");
  revalidatePath("/manager/dispatch");
  revalidatePath("/driver");
  revalidatePath("/driver/dispatch");
  revalidatePath("/staff-portal");
  revalidatePath("/staff-portal/today");
  revalidatePath("/staff-portal/dispatch");

  return { success: true };
}

export async function prepareHomeServiceDispatch(
  ctx: CrmActionContext,
  rawInput: unknown
): Promise<BookingOperationResult> {
  const parsed = prepareHomeServiceDispatchSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  if (!ctx.me.branch_id || !canAccessCrmWorkspace(ctx.me.system_role))
    return { success: false, code: "FORBIDDEN", error: "Unauthorized" };

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.dispatch.prepare"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;
  if (!isHomeServiceBooking(booking)) {
    return { success: false, error: "Dispatch preparation only applies to home-service bookings." };
  }
  if (
    CLOSED_BOOKING_STATUSES.has(booking.status) ||
    booking.booking_progress_status === "completed"
  ) {
    return { success: false, error: "This booking can no longer be dispatched." };
  }
  if (!booking.driver_id) {
    return { success: false, error: "Assign a driver before dispatch." };
  }
  if (!booking.staff_id) {
    return { success: false, error: "Confirm a therapist before dispatch." };
  }

  const gps = readHomeServiceGps(booking.metadata);
  if (gps.lat === null || gps.lng === null) {
    return {
      success: false,
      error: "GPS location is missing. Dispatch cannot be released without coordinates.",
    };
  }

  const etaMinutes = readDispatchEta(booking.metadata);
  const bufferMinutes = 10;
  const now = new Date();
  const schedule = computeHomeServiceDispatchScheduleState({
    bookingDate: booking.booking_date,
    startTime: booking.start_time,
    etaMinutes,
    bufferMinutes,
    now,
  });
  const releaseAt = new Date(schedule.releaseAtIso);
  const shouldReleaseNow = parsed.data.releaseNow === true || schedule.releasedNow;
  const actorId = ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id;
  const admin = createAdminClient();

  const { data: updatedRows, error } = await admin
    .from("bookings")
    .update({
      metadata: withDispatchMetadata(booking.metadata, {
        actorId,
        status: shouldReleaseNow ? "released_to_driver" : "scheduled",
        approvedAt: now.toISOString(),
        releaseAt: releaseAt.toISOString(),
        releasedAt: shouldReleaseNow ? now.toISOString() : null,
        etaMinutes,
        bufferMinutes,
        lat: gps.lat,
        lng: gps.lng,
        note: parsed.data.note,
      }),
    })
    .eq("id", booking.id)
    .eq("branch_id", booking.branch_id)
    .select("id");

  if (error)
    return {
      success: false,
      ...(ctx.allowOwnerCrossBranch === false ? { code: "SERVER_ERROR" } : {}),
      error: "Booking update failed. Please try again.",
    };
  if (!updatedRows || updatedRows.length === 0) {
    return { success: false, error: "Dispatch could not be prepared." };
  }

  await insertBookingAuditEvent({
    actorId,
    admin,
    bookingId: booking.id,
    fromStatus: booking.status,
    toStatus: booking.status,
    result: shouldReleaseNow ? "dispatch_released" : "dispatch_scheduled",
    note: shouldReleaseNow
      ? `Home-service dispatch released to driver. ${parsed.data.note?.trim() ?? ""}`.trim()
      : `Home-service dispatch scheduled for ${releaseAt.toISOString()}. ${parsed.data.note?.trim() ?? ""}`.trim(),
  });

  if (shouldReleaseNow) {
    await resolveNotificationsForEntity("booking", booking.id, "driver", "home_service_assigned");
    await createNotification({
      branchId: booking.branch_id,
      targetWorkspace: "driver",
      recipientStaffId: booking.driver_id,
      type: "home_service_assigned",
      title: "Home Service trip released",
      body: `Trip is ready. Tap View and follow the saved GPS coordinates.`,
      entityType: "booking",
      entityId: booking.id,
      actionHref: `/staff/driver/map?bookingId=${booking.id}`,
      priority: "high",
      requiresAction: true,
      dedupeKey: `dispatch:released:${booking.id}`,
      metadata: {
        releaseAt: releaseAt.toISOString(),
        etaMinutes,
        destinationLat: gps.lat,
        destinationLng: gps.lng,
      },
    });
  }

  revalidateOperationalBookingSurfaces(booking.branch_id);
  scheduleBranchOptimizationReevaluation({
    branchId: booking.branch_id,
    date: booking.booking_date,
    reason: "home_service_dispatch_prepared",
    actorStaffId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
  });
  revalidatePath("/crm/dispatch");
  revalidatePath("/manager/dispatch");
  revalidatePath("/driver");
  revalidatePath("/driver/dispatch");
  revalidatePath("/staff-portal/dispatch");

  return {
    success: true,
    releasedNow: shouldReleaseNow,
    releaseAt: releaseAt.toISOString(),
  };
}

export const CONFIRMABLE_STATUSES = new Set([
  "pending_payment",
  "pending_crm_confirmation",
  "pending",
]);

export const markBookingConfirmedSchema = bookingIdSchema.extend({
  note: z.string().max(500).optional(),
});

export function normalizeProgress(status: string | null | undefined): string {
  return status || "not_started";
}

export const STAFF_PORTAL_PATHS = [
  "/staff-portal",
  "/staff-portal/today",
  "/staff-portal/schedule",
  "/staff-portal/week",
] as const;

export function revalidateServiceSurfaces(branchId: string): void {
  revalidateOperationalBookingSurfaces(branchId);
  for (const path of STAFF_PORTAL_PATHS) {
    revalidatePath(path);
  }
  revalidatePath("/staff/utility");
  revalidatePath("/staff/utility/work");
}

export async function confirmCrmBooking(
  ctx: CrmActionContext,
  rawInput: unknown
): Promise<BookingOperationResult> {
  const parsed = markBookingConfirmedSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  if (!ctx.me.branch_id || !canAccessCrmWorkspace(ctx.me.system_role)) {
    return { success: false, code: "FORBIDDEN", error: "Unauthorized" };
  }

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.confirm"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;
  if (booking.status === "cancelled") {
    return { success: false, error: "Booking is already cancelled." };
  }
  if (booking.status === "completed" || booking.booking_progress_status === "completed") {
    return { success: false, error: "Completed bookings cannot be confirmed." };
  }
  if (booking.status === "no_show") {
    return { success: false, error: "Booking status does not allow confirmation." };
  }
  if (booking.status !== "confirmed" && !CONFIRMABLE_STATUSES.has(booking.status)) {
    return {
      success: false,
      error: `Booking cannot be confirmed from status "${booking.status}".`,
    };
  }

  if (booking.order_id && booking.type === "online") {
    const admin = createAdminClient();
    const { data, error, overrodeConflict } = await saveDespiteConflict<{
      ok: boolean;
      changed_ids: string[];
    }>("confirm_online_booking_order_atomic", {
      p_booking_id: booking.id,
      p_branch_id: booking.branch_id,
    });
    if (error || !data?.ok) {
      logError("crm.booking_order_confirm_failed", {
        bookingId: booking.id,
        branchId: booking.branch_id,
        authUserId: ctx.authUserId,
        error,
      });
      return {
        success: false,
        error: onlineConfirmationErrorMessage(error),
      };
    }
    if (overrodeConflict) {
      await reportBookingReview(booking, booking.booking_date, booking.start_time, [
        "Confirmed although the therapist or room is not free. Check the assignment.",
      ]);
    }
    for (const id of data.changed_ids) {
      await annotateLatestBookingEvent({
        actorId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
        admin,
        bookingId: id,
        note: parsed.data.note,
        previousStatus: "pending_crm_confirmation",
        result: "confirmed",
        nextStatus: "confirmed",
      });
    }
    // Auto-assign & enroll Home Service lines for scheduled drivers immediately upon CRM confirmation.
    if (isHomeServiceBooking(booking)) {
      await autoAssignAndDispatchConfirmedHomeService({
        admin,
        actor: {
          staffId: ctx.me.id,
          branchId: booking.branch_id,
          role: ctx.me.system_role,
          allowOwnerCrossBranch: true,
        },
        branchId: booking.branch_id,
        bookingIds: [...new Set([booking.id, ...data.changed_ids])],
        triggerSource: "confirm_online_order",
      });
    }
    // The order confirmation RPC has committed. Notify explicitly assigned
    // active staff & drivers, per confirmed service line, with immutable dedupe keys.
    await Promise.all(
      [...new Set([booking.id, ...data.changed_ids])].flatMap((id) => [
        notifyConfirmedHomeServiceDriver(id, booking.branch_id),
        notifyConfirmedAssignedStaff(id, booking.branch_id),
      ])
    );
    // The order confirmation RPC has committed. Clear the shared CRM review
    // alert for every confirmed line, including the primary notification key.
    // This does not dismiss therapist/driver assignments or unpaid balances.
    await resolveConfirmedBookingRequestAlerts({
      branchId: booking.branch_id,
      bookingIds: [booking.id, ...data.changed_ids],
    });
    revalidateOperationalBookingSurfaces(booking.branch_id);
    scheduleBranchOptimizationReevaluation({
      branchId: booking.branch_id,
      date: booking.booking_date,
      reason: "booking_confirmed_multi",
      actorStaffId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
    });
    if (isHomeServiceBooking(booking)) revalidatePath("/crm/dispatch");
    return {
      success: true,
      bookingId: booking.id,
      bookingDate: booking.booking_date,
      deliveryType: booking.delivery_type,
    };
  }

  if (booking.status === "confirmed") {
    if (isHomeServiceBooking(booking) && !booking.driver_id) {
      await autoAssignAndDispatchConfirmedHomeService({
        admin: createAdminClient(),
        actor: {
          staffId: ctx.me.id,
          branchId: booking.branch_id,
          role: ctx.me.system_role,
          allowOwnerCrossBranch: true,
        },
        branchId: booking.branch_id,
        bookingIds: [booking.id],
        triggerSource: "confirm_idempotent_retry",
      });
    }
    // Idempotent retry: the previous confirmation may have committed before
    // notification cleanup completed. Never clear any payment task here.
    await resolveConfirmedBookingRequestAlerts({
      branchId: booking.branch_id,
      bookingIds: [booking.id],
    });
    return {
      success: true,
      bookingId: booking.id,
      bookingDate: booking.booking_date,
      deliveryType: booking.delivery_type,
    };
  }

  const currentProgress = normalizeProgress(booking.booking_progress_status);
  const updatePayload: Database["public"]["Tables"]["bookings"]["Update"] = {
    status: "confirmed",
  };

  if (currentProgress === "not_started") {
    updatePayload.booking_progress_status = "not_started";
  }

  if (parsed.data.note?.trim()) {
    updatePayload.metadata = withFollowupMetadata(booking.metadata, {
      result: "confirmed",
      note: parsed.data.note,
      actorId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
    });
  }

  const admin = createAdminClient();
  const { data: updatedRows, error } = await admin
    .from("bookings")
    .update(updatePayload)
    .eq("id", booking.id)
    .eq("branch_id", booking.branch_id)
    .eq("status", booking.status)
    .select("id");

  if (error) {
    logError("crm.booking_action_update_failed", {
      action: "booking.confirm",
      bookingId: booking.id,
      authUserId: ctx.authUserId,
      branchId: booking.branch_id,
      code: "booking_update_failed",
      error,
    });
    return { success: false, error: "Booking update failed. Please try again." };
  }
  if (!updatedRows || updatedRows.length === 0) {
    return {
      success: false,
      error: "Booking could not be confirmed. You may not have permission to update it.",
    };
  }

  await annotateLatestBookingEvent({
    actorId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
    admin,
    bookingId: booking.id,
    note: parsed.data.note,
    previousStatus: booking.status,
    result: "confirmed",
    nextStatus: "confirmed",
  });

  if (isHomeServiceBooking(booking)) {
    await autoAssignAndDispatchConfirmedHomeService({
      admin,
      actor: {
        staffId: ctx.me.id,
        branchId: booking.branch_id,
        role: ctx.me.system_role,
        allowOwnerCrossBranch: true,
      },
      branchId: booking.branch_id,
      bookingIds: [booking.id],
      triggerSource: "confirm_single_booking",
    });
  }

  // Notify the server-authoritative assigned staff & (for home service) driver.
  await Promise.all([
    notifyConfirmedAssignedStaff(booking.id, booking.branch_id),
    ...(isHomeServiceBooking(booking)
      ? [notifyConfirmedHomeServiceDriver(booking.id, booking.branch_id)]
      : []),
  ]);

  // CRM confirmation is now persisted; the old "booking awaits review"
  // alert is no longer actionable for any CSR in this branch.
  await resolveConfirmedBookingRequestAlerts({
    branchId: booking.branch_id,
    bookingIds: [booking.id],
  });
  revalidateOperationalBookingSurfaces(booking.branch_id);
  scheduleBranchOptimizationReevaluation({
    branchId: booking.branch_id,
    date: booking.booking_date,
    reason: "booking_confirmed",
    actorStaffId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
  });
  return {
    success: true,
    bookingId: booking.id,
    bookingDate: booking.booking_date,
    deliveryType: booking.delivery_type,
  };
}

export async function markCrmBookingArrived(
  ctx: CrmActionContext,
  rawInput: unknown
): Promise<BookingOperationResult> {
  const parsed = bookingIdSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  if (!ctx.me.branch_id || !canAccessCrmWorkspace(ctx.me.system_role)) {
    return { success: false, code: "FORBIDDEN", error: "Unauthorized" };
  }

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.arrival.mark"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;
  if (CLOSED_BOOKING_STATUSES.has(booking.status)) {
    return { success: false, error: "This booking can no longer be marked arrived." };
  }
  if (isHomeServiceBooking(booking)) {
    return { success: false, error: "Customer arrival is only used for in-spa bookings." };
  }

  const currentProgress = normalizeProgress(booking.booking_progress_status);
  if (currentProgress === "checked_in") {
    revalidateOperationalBookingSurfaces(booking.branch_id);
    return { success: true };
  }
  if (currentProgress !== "not_started") {
    return { success: false, error: "This booking is already past arrival." };
  }

  const now = new Date().toISOString();
  const admin = createAdminClient();
  const actorId = ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id;
  const currentMeta =
    booking.metadata && typeof booking.metadata === "object" && !Array.isArray(booking.metadata)
      ? (booking.metadata as Record<string, unknown>)
      : null;
  const currentFollowup =
    currentMeta?.crm_followup &&
    typeof currentMeta.crm_followup === "object" &&
    !Array.isArray(currentMeta.crm_followup)
      ? (currentMeta.crm_followup as Record<string, unknown>)
      : null;
  const nextMetadata =
    currentFollowup?.result === "not_arrived"
      ? ({
          ...currentMeta,
          crm_followup: {
            ...currentFollowup,
            result: "arrived",
            updated_at: now,
            updated_by: actorId,
          },
        } as Database["public"]["Tables"]["bookings"]["Update"]["metadata"])
      : undefined;
  const { data: updatedRows, error } = await admin
    .from("bookings")
    .update({
      booking_progress_status: "checked_in",
      checked_in_at: now,
      ...(nextMetadata ? { metadata: nextMetadata } : {}),
    })
    .eq("id", booking.id)
    .eq("branch_id", booking.branch_id)
    .select("id");

  if (error) return { success: false, error: error.message };
  if (!updatedRows || updatedRows.length === 0) {
    return { success: false, error: "Booking could not be marked arrived." };
  }

  revalidateOperationalBookingSurfaces(booking.branch_id);
  scheduleBranchOptimizationReevaluation({
    branchId: booking.branch_id,
    date: booking.booking_date,
    reason: "booking_arrived",
    actorStaffId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
  });
  return { success: true };
}

export async function startCrmBookingService(
  ctx: CrmActionContext,
  rawInput: unknown
): Promise<BookingOperationResult> {
  const parsed = bookingIdSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid booking ID" };
  }

  if (!ctx.me.branch_id || !canAccessCrmWorkspace(ctx.me.system_role)) {
    return { success: false, code: "FORBIDDEN", error: "Unauthorized" };
  }

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.service.start"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;

  if (CLOSED_BOOKING_STATUSES.has(booking.status)) {
    return { success: false, error: "This booking is already closed." };
  }

  if (isHomeServiceBooking(booking)) {
    return { success: false, error: "Home-service sessions are started by the assigned staff." };
  }

  // Idempotent: fully started (both fields + timestamp set) → return success
  if (
    (booking.booking_progress_status === "session_started" || booking.status === "in_progress") &&
    (booking as { session_started_at?: string | null }).session_started_at
  ) {
    return { success: true, startedAt: booking.session_started_at!, alreadyStarted: true };
  }

  const admin = createAdminClient();
  if (booking.resource_id) {
    let inTurnover = false;
    try {
      inTurnover = await isResourceInActiveTurnover(booking.resource_id);
    } catch (turnoverError) {
      logError("crm.start_service_turnover_check_failed", {
        bookingId: parsed.data.bookingId,
        resourceId: booking.resource_id,
        error: turnoverError,
      });
      return {
        success: false,
        code: "TURNOVER_CHECK_UNAVAILABLE",
        error:
          "Could not verify room cleaning status. Check Utility rooms before starting service.",
      };
    }
    if (inTurnover) {
      return {
        success: false,
        code: "ROOM_IN_TURNOVER",
        error:
          "Assigned room is awaiting or undergoing cleaning turnover. Complete room turnover in Utility before starting service.",
      };
    }
  }
  const { data, error } = await admin.rpc("start_booking_service_session", {
    p_booking_id: parsed.data.bookingId,
    p_source: "crm",
    p_actor_staff_id: ctx.me.id,
    p_resource_id: booking.resource_id ?? undefined,
  });

  if (error) {
    logError("crm.start_service_failed", {
      bookingId: parsed.data.bookingId,
      error,
    });
    return {
      success: false,
      code: serviceStartError(error).code,
      error: serviceStartError(error).message,
    };
  }

  revalidateServiceSurfaces(booking.branch_id);
  const payload =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  if (payload?.already_started !== true) {
    scheduleBranchOptimizationReevaluation({
      branchId: booking.branch_id,
      date: booking.booking_date,
      reason: "service_started",
      actorStaffId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
    });
    await publishServiceTransition({
      bookingId: booking.id,
      branchId: booking.branch_id,
      actorStaffId: ctx.me.id,
      transition: "started",
    }).catch((error) =>
      logError("crm.start_service_notification_failed", { bookingId: booking.id, error })
    );
  }
  return {
    success: true,
    ...(typeof payload?.started_at === "string" ? { startedAt: payload.started_at } : {}),
    ...(typeof payload?.due_at === "string" ? { dueAt: payload.due_at } : {}),
    ...(typeof payload?.already_started === "boolean"
      ? { alreadyStarted: payload.already_started }
      : {}),
  };
}

export async function completeCrmBookingService(
  ctx: CrmActionContext,
  rawInput: unknown
): Promise<BookingOperationResult> {
  const parsed = bookingIdSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid booking ID" };
  }

  if (!ctx.me.branch_id || !canAccessCrmWorkspace(ctx.me.system_role)) {
    return { success: false, code: "FORBIDDEN", error: "Unauthorized" };
  }

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.service.complete"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;

  // Idempotent: already completed → verify & repair turnover if missing
  if (booking.status === "completed" || booking.booking_progress_status === "completed") {
    const turnoverRepairResult = await triggerUtilityRoomTurnoverOnServiceCompletion({
      bookingId: parsed.data.bookingId,
      actorStaffId: ctx.me.id,
    }).catch((err) => {
      logError("crm.turnover_repair_failed", {
        bookingId: parsed.data.bookingId,
        error: err,
      });
      return { ok: false, error: err instanceof Error ? err.message : String(err) } as const;
    });

    const turnoverSyncStatus: "synced" | "failed" | "skipped" = !turnoverRepairResult.ok
      ? "failed"
      : turnoverRepairResult.skipped
        ? "skipped"
        : "synced";

    revalidateServiceSurfaces(booking.branch_id);
    return {
      success: true,
      turnoverSyncStatus,
      ...(turnoverSyncStatus === "failed"
        ? {
            code: "TURNOVER_SYNC_REQUIRED",
            turnoverWarning:
              "Booking was already completed, but room turnover task synchronization requires attention.",
          }
        : {}),
    };
  }

  if (booking.status === "cancelled" || booking.status === "no_show") {
    return { success: false, error: "This booking is already closed." };
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("complete_booking_service_session", {
    p_booking_id: parsed.data.bookingId,
    p_completion_source: "crm_manual",
    p_actor_staff_id: ctx.me.id,
  });

  if (error) {
    logError("crm.complete_service_failed", {
      bookingId: parsed.data.bookingId,
      error,
    });
    return { success: false, error: error.message };
  }

  const payload =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;

  const [, turnoverResult] = await Promise.all([
    payload?.already_completed !== true
      ? publishServiceTransition({
          bookingId: booking.id,
          branchId: booking.branch_id,
          actorStaffId: ctx.me.id,
          transition: "completed",
        }).catch((error) =>
          logError("crm.complete_service_notification_failed", { bookingId: booking.id, error })
        )
      : Promise.resolve(),
    triggerUtilityRoomTurnoverOnServiceCompletion({
      bookingId: parsed.data.bookingId,
      actorStaffId: ctx.me.id,
    }).catch((err) => {
      logError("crm.turnover_trigger_failed", {
        bookingId: parsed.data.bookingId,
        error: err,
      });
      return { ok: false, error: err instanceof Error ? err.message : String(err) } as const;
    }),
  ]);

  let turnoverSyncStatus: "synced" | "failed" | "skipped" = "synced";
  let turnoverWarning: string | undefined;

  if (!turnoverResult.ok) {
    logError("crm.turnover_sync_failed", {
      bookingId: parsed.data.bookingId,
      branchId: booking.branch_id,
      error: turnoverResult.error,
    });
    turnoverSyncStatus = "failed";
    turnoverWarning =
      "Service completed, but room turnover task synchronization failed. Manual turnover sync required.";
  } else if (turnoverResult.skipped) {
    turnoverSyncStatus = "skipped";
  }

  revalidateServiceSurfaces(booking.branch_id);
  if (payload?.already_completed !== true) {
    scheduleBranchOptimizationReevaluation({
      branchId: booking.branch_id,
      date: booking.booking_date,
      reason: "service_completed",
      actorStaffId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
    });
  }
  return {
    success: true,
    ...(typeof payload?.completed_at === "string" ? { completedAt: payload.completed_at } : {}),
    ...(typeof payload?.already_completed === "boolean"
      ? { alreadyCompleted: payload.already_completed }
      : {}),
    turnoverSyncStatus,
    ...(turnoverSyncStatus === "failed"
      ? {
          code: "TURNOVER_SYNC_REQUIRED",
          turnoverWarning,
        }
      : {}),
  };
}
