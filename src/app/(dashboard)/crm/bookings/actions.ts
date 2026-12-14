"use server";
import {
  CLOSED_BOOKING_STATUSES,
  CrmBookingActionRow,
  DEV_BYPASS_STAFF_ID,
  assignBookingTherapist,
  bookingIdSchema,
  firstRelation,
  insertBookingAuditEvent,
  isHomeServiceBooking,
  loadCrmBookingForAction,
  prepareHomeServiceDispatch,
  recordBookingFollowup,
  rescheduleBooking,
  updateBookingNotes,
  mapBookingConflictError,
  type BookingOperationResult,
  confirmCrmBooking,
  confirmHomeServiceHandoff,
  markCrmBookingArrived,
  startCrmBookingService,
  completeCrmBookingService,
  CONFIRMABLE_STATUSES,
} from "@/lib/bookings/crm-booking-operations";

import { canonicalizeSystemRole } from "@/constants/staff";
import { canAccessCrmWorkspace } from "@/lib/auth/crm-permissions";
import { resolveOwnerFrontDeskBranch } from "@/lib/queries/front-desk-branch";
import { getFrontDeskContext } from "@/lib/queries/crm-context";
import {
  getCrmBookingsOperationalData,
  type CrmBookingsOperationalData,
} from "@/lib/queries/crm-bookings-operational";
import { bookingBlocksAvailability } from "@/lib/bookings/hold-status";
import { readBookingBeds, confirmBookingBed } from "@/lib/bookings/bed-assignment-server";
import type { BookingBedOption } from "@/lib/bookings/bed-assignment-contract";
import { recordBookingPaymentChange } from "@/lib/bookings/payment-transaction";
import { revalidateOperationalBookingSurfaces } from "@/lib/bookings/revalidate-booking-surfaces";
import { scheduleBranchOptimizationReevaluation } from "@/lib/optimization/auto-reevaluate";
import {
  getOpenStaffScheduleException,
  resolveStaffScheduleExceptionMetadata,
} from "@/lib/bookings/staff-schedule-exception";
import { resolveStaffScheduleExceptionSignals } from "@/lib/bookings/staff-schedule-exception-signals";
import { getDevBypassLayoutStaff, isDevAuthBypassEnabled } from "@/lib/dev-bypass";
import { autoAssignBookingResource, getResourceAvailabilityDetail, isResourceAvailable } from "@/lib/engine/resource-availability";
import {
  getServiceResourceEligibility,
  isEligibleTreatmentResource,
} from "@/lib/engine/service-resource-eligibility";
import { getBranchBusinessDate } from "@/lib/engine/slot-time";
import { isResourceInActiveTurnover } from "@/lib/staff-pwa/utility-turnover";
import { logError } from "@/lib/logger";
import { createNotification, resolveNotificationsForEntity } from "@/lib/notifications/create";
import { getNotificationTargetPath } from "@/lib/notifications/notification-targets";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getDriverRecommendationsAction } from "@/lib/actions/assignment-recommendations";
import { assignHomeServiceDriver } from "@/lib/home-service/dispatch-operations";
import { autoAssignAndDispatchConfirmedHomeService } from "@/lib/home-service/auto-dispatch";
import { automaticDriverCandidate } from "@/lib/home-service/automatic-driver-candidate";
import { confirmBookingPaymentSchema } from "@/lib/validations/booking";
import type { Database } from "@/types/supabase";
import { z } from "zod";

async function getCrmActionsContext(allowDevBypass = true) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  if (allowDevBypass && isDevAuthBypassEnabled()) {
    const mock = getDevBypassLayoutStaff();
    return {
      supabase,
      authUserId: user.id,
      me: {
        id: DEV_BYPASS_STAFF_ID,
        branch_id: mock.branch_id,
        system_role: mock.system_role,
      },
    };
  }

  const { data: me } = await supabase
    .from("staff")
    .select("id, branch_id, system_role")
    .eq("auth_user_id", user.id)
    .eq("is_active", true)
    .maybeSingle();

  const role = me ? canonicalizeSystemRole(me.system_role) : null;
  if (!me || !role || !canAccessCrmWorkspace(role) || (!me.branch_id && role !== "owner"))
    return null;
  const ownerBranch =
    role === "owner" ? await resolveOwnerFrontDeskBranch(user.id, me.branch_id) : null;
  if (role === "owner" && !ownerBranch) return null;
  return {
    supabase,
    authUserId: user.id,
    me: { ...me, branch_id: ownerBranch?.id ?? me.branch_id!, system_role: role },
  };
}

const resolveStaffScheduleExceptionSchema = bookingIdSchema.extend({
  resolution: z.enum(["kept_selected_staff", "marked_resolved"]),
});

const assignBookingRoomSchema = bookingIdSchema.extend({
  resourceId: z.guid("Invalid room ID"),
  resourceBedId: z.guid("Invalid bed ID").optional(),
  expectedUpdatedAt: z.string().min(1).optional(),
});

export type RoomAssignmentResourceOption = {
  id: string;
  name: string;
  type: string | null;
  capacity: number | null;
  remainingCapacity?: number | null;
  beds?: BookingBedOption[];
  isAvailable: boolean;
  isCurrent: boolean;
  isRecommended: boolean;
  reason: string;
};

export type RoomAssignmentOptionsResult =
  | {
      success: true;
      notApplicable?: false;
      booking: {
        id: string;
        customerName: string;
        serviceName: string;
        bookingDate: string;
        startTime: string;
        endTime: string | null;
        branchName: string;
      };
      resources: RoomAssignmentResourceOption[];
      bookingVersion?: string;
      currentResourceId: string | null;
      recommendedResourceId: string | null;
      setupWarning?: string | null;
    }
  | {
      success: true;
      notApplicable: true;
      message: string;
      booking?: {
        id: string;
        customerName: string;
        serviceName: string;
        bookingDate: string;
        startTime: string;
        endTime: string | null;
        branchName: string;
      };
      resources: [];
      currentResourceId: null;
      recommendedResourceId: null;
      setupWarning?: string | null;
    }
  | { success: false; error: string };

function buildRoomBookingSummary(booking: CrmBookingActionRow) {
  return {
    id: booking.id,
    customerName: firstRelation(booking.customers)?.full_name ?? "Customer",
    serviceName: firstRelation(booking.services)?.name ?? "Service",
    bookingDate: booking.booking_date,
    startTime: booking.start_time,
    endTime: booking.end_time,
    branchName: firstRelation(booking.branches)?.name ?? "Branch",
  };
}

export async function markBookingConfirmedAction(
  rawInput: unknown
): Promise<BookingOperationResult> {
  const ctx = await getCrmActionsContext(false);
  if (!ctx) return { success: false, error: "Unauthorized" };
  return confirmCrmBooking(ctx, rawInput);
}

export async function confirmHomeServiceHandoffAction(
  rawInput: unknown
): Promise<BookingOperationResult> {
  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };
  const initial = await confirmHomeServiceHandoff(ctx, rawInput);
  if (initial.success || initial.error !== "Assign a driver before Confirm & Dispatch.")
    return initial;

  const parsed = bookingIdSchema.safeParse(rawInput);
  if (!parsed.success) return initial;
  const recommendations = await getDriverRecommendationsAction({
    bookingId: parsed.data.bookingId,
  });
  if (!recommendations.success) return initial;
  const driverId = automaticDriverCandidate(null, recommendations.data.drivers);
  if (!driverId) return initial;

  try {
    await assignHomeServiceDriver(
      ctx.supabase,
      {
        staffId: ctx.me.id,
        branchId: ctx.me.branch_id,
        role: ctx.me.system_role,
        allowOwnerCrossBranch: true,
      },
      { bookingId: parsed.data.bookingId, driverId },
      { onlyIfUnassigned: true }
    );
  } catch (error) {
    logError("home_service.auto_driver_assignment_failed", {
      bookingId: parsed.data.bookingId,
      error,
    });
  }
  return confirmHomeServiceHandoff(ctx, rawInput);
}

export async function recordBookingFollowupAction(
  rawInput: unknown
): Promise<BookingOperationResult> {
  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };
  return recordBookingFollowup(ctx, rawInput);
}

export async function rescheduleBookingAction(rawInput: unknown): Promise<BookingOperationResult> {
  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };
  return rescheduleBooking(ctx, rawInput);
}

export async function updateBookingNotesAction(rawInput: unknown): Promise<BookingOperationResult> {
  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };
  return updateBookingNotes(ctx, rawInput);
}

export async function resolveStaffScheduleExceptionAction(
  rawInput: unknown
): Promise<{ success: boolean; error?: string }> {
  const parsed = resolveStaffScheduleExceptionSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid input",
    };
  }

  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.staff_exception.resolve"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;
  const currentMetadata =
    booking.metadata && typeof booking.metadata === "object" && !Array.isArray(booking.metadata)
      ? (booking.metadata as Record<string, unknown>)
      : {};
  const scheduleException = getOpenStaffScheduleException(currentMetadata);
  if (!scheduleException) return { success: true };

  const actorId = ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id;
  const nextMetadata = resolveStaffScheduleExceptionMetadata(currentMetadata, {
    resolution: parsed.data.resolution,
    resolvedAt: new Date().toISOString(),
    resolvedByStaffId: actorId,
  });
  const admin = createAdminClient();
  const { data: updatedRows, error } = await admin
    .from("bookings")
    .update({
      metadata: nextMetadata as Database["public"]["Tables"]["bookings"]["Update"]["metadata"],
    })
    .eq("id", booking.id)
    .eq("branch_id", booking.branch_id)
    .select("id");

  if (error) {
    return {
      success: false,
      error: error.code === "23P01" ? mapBookingConflictError(error) : error.message,
    };
  }
  if (!updatedRows || updatedRows.length === 0) {
    return { success: false, error: "Staff review could not be resolved." };
  }

  const resolutionLabel =
    parsed.data.resolution === "kept_selected_staff" ? "kept selected staff" : "marked resolved";
  await insertBookingAuditEvent({
    actorId,
    admin,
    bookingId: booking.id,
    fromStatus: booking.status,
    note: `Resolved staff schedule exception (${resolutionLabel}). Original reason: ${scheduleException.reasonLabel}.`,
    result: "staff_schedule_exception_resolved",
    toStatus: booking.status,
  });
  await resolveStaffScheduleExceptionSignals({
    bookingId: booking.id,
    branchId: booking.branch_id,
    staffId: scheduleException.selectedStaffId,
    reasonCode: scheduleException.reasonCode,
    completedByStaffId: actorId,
  });

  revalidateOperationalBookingSurfaces(booking.branch_id);
  scheduleBranchOptimizationReevaluation({
    branchId: booking.branch_id,
    date: booking.booking_date,
    reason: "staff_schedule_exception_resolved",
    actorStaffId: actorId,
  });
  return { success: true };
}

export async function markBookingArrivedAction(
  rawInput: unknown
): Promise<{ success: boolean; error?: string }> {
  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };
  return markCrmBookingArrived(ctx, rawInput);
}

export async function getRoomAssignmentOptionsAction(
  rawInput: unknown
): Promise<RoomAssignmentOptionsResult> {
  const parsed = bookingIdSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.room.options",
    "room_summary"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;

  const summary = buildRoomBookingSummary(booking);

  if (isHomeServiceBooking(booking)) {
    return {
      success: true,
      notApplicable: true,
      message: "Room assignment does not apply to home-service bookings.",
      booking: summary,
      resources: [],
      currentResourceId: null,
      recommendedResourceId: null,
    };
  }

  const admin = createAdminClient();

  const bedState = await readBookingBeds(admin, booking);

  if (!bedState.ok) {
    return { success: false, error: bedState.error };
  }
  const { data: resources, error: resourcesError } = await admin
    .from("branch_resources")
    .select("id, name, type, capacity, is_active")
    .eq("branch_id", booking.branch_id)
    .eq("is_active", true)
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });

  if (resourcesError) return { success: false, error: resourcesError.message };

  const activeResources = resources ?? [];
  const eligibility = await getServiceResourceEligibility(
    booking.branch_id,
    booking.service_id ? [booking.service_id] : []
  );
  const recommendedResourceId =
    eligibility?.resourceIds.length === 0
      ? null
      : await autoAssignBookingResource({
          branchId: booking.branch_id,
          date: booking.booking_date,
          startTime: booking.start_time,
          endTime: booking.end_time ?? booking.start_time,
          excludeBookingId: booking.id,
          eligibleResourceIds: eligibility?.resourceIds,
        });

  const isTodayBooking = booking.booking_date === getBranchBusinessDate();
  const resourceOptions: RoomAssignmentResourceOption[] = [];
  for (const resource of activeResources) {
    const roomBeds = bedState.options.filter(
      bed => bed.resourceId === resource.id
    );
    if (!isEligibleTreatmentResource(resource, eligibility)) {
      resourceOptions.push({
        id: resource.id,
        name: resource.name,
        type: resource.type ?? null,
        capacity: resource.capacity ?? null,
        beds: roomBeds.map(bed => ({
          ...bed,
          available: false,
          reason: "not_compatible",
        })),
        isAvailable: false,
        isCurrent: resource.id === booking.resource_id,
        isRecommended: false,
        reason: "Not configured for this service",
      });
      continue;
    }
    const [availability, turnoverState] = await Promise.all([
      getResourceAvailabilityDetail({
        resourceId: resource.id,
        date: booking.booking_date,
        startTime: booking.start_time,
        endTime: booking.end_time ?? booking.start_time,
        excludeBookingId: booking.id,
      }, { throwOnError: true }).catch(error => {
        logError("crm.room_capacity_check_failed", {
          bookingId: booking.id,
          resourceId: resource.id,
          error,
        });

        return {
          available: false,
          remainingCapacity: null,
        };
      }),
      isTodayBooking
        ? isResourceInActiveTurnover(resource.id)
            .then((active): "clear" | "in_turnover" | "unavailable" =>
              active ? "in_turnover" : "clear"
            )
            .catch((err): "unavailable" => {
              logError("crm.room_options_turnover_check_failed", {
                bookingId: booking.id,
                resourceId: resource.id,
                error: err,
              });
              return "unavailable";
            })
        : Promise.resolve<"clear" | "in_turnover" | "unavailable">("clear"),
    ]);

    const available =
      availability.available &&
      availability.remainingCapacity !== null;

    const usable = available && turnoverState === "clear";
    const isCurrent = resource.id === booking.resource_id;
    const beds = roomBeds.map(bed => ({
      ...bed,
      available: usable && bed.available,
      reason: turnoverState === "in_turnover"
        ? "cleaning"
        : turnoverState !== "clear"
          ? "availability_unknown"
          : bed.reason ?? (!usable ? "room_unavailable" : null),
    }));

    const selectable = beds.some(bed => bed.available);

    const isRecommended =
      resource.id === recommendedResourceId && selectable;
    resourceOptions.push({
      id: resource.id,
      name: resource.name,
      type: resource.type ?? null,
      capacity: resource.capacity ?? null,
      beds,
      remainingCapacity: usable
        ? beds.filter(bed => bed.available).length
        : null,
      isAvailable: selectable,
      isCurrent,
      isRecommended,
      reason:
        turnoverState === "in_turnover"
          ? "Undergoing cleaning turnover"
          : turnoverState === "unavailable"
            ? "Could not verify room cleaning status"
            : selectable
              ? "Available treatment beds"
              : beds.some(bed => bed.reason === "legacy_assignment_unknown")
                ? "Existing reservation needs bed verification"
                : availability.remainingCapacity === 0
                  ? "Fully reserved or blocked for this time"
                  : "No verified available bed",
    });
  }

  const recommendation =
    resourceOptions.find(room => room.isRecommended && room.isAvailable) ??
    resourceOptions.find(room => room.isAvailable);

  for (const room of resourceOptions) {
    room.isRecommended = room.id === recommendation?.id;
  }

  return {
    success: true,
    booking: summary,
    resources: resourceOptions,
    bookingVersion: bedState.updatedAt,
    currentResourceId: booking.resource_id,
    recommendedResourceId: recommendation?.id ?? null,
    setupWarning:
      activeResources.length === 0
        ? "No active rooms are set up for this branch."
        : eligibility?.resourceIds.length === 0
          ? "No compatible treatment room is configured for this service. Ask a manager to configure one."
          : null,
  };
}

export async function assignBookingRoomAction(
  rawInput: unknown
): Promise<{ success: boolean; error?: string }> {
  const parsed = assignBookingRoomSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };

  const bookingResult = await loadCrmBookingForAction(
    ctx,
    parsed.data.bookingId,
    "booking.room.assign"
  );
  if (!bookingResult.success) return bookingResult;
  const booking = bookingResult.booking;
  if (CLOSED_BOOKING_STATUSES.has(booking.status)) {
    return { success: false, error: "This booking can no longer be assigned a room." };
  }
  if (isHomeServiceBooking(booking)) {
    return { success: false, error: "Room assignment does not apply to home-service bookings." };
  }

  const admin = createAdminClient();
  const { data: resource, error: resourceError } = await admin
    .from("branch_resources")
    .select("id, branch_id, type, is_active")
    .eq("id", parsed.data.resourceId)
    .maybeSingle();

  if (resourceError) return { success: false, error: resourceError.message };
  if (!resource || resource.branch_id !== booking.branch_id || !resource.is_active) {
    return { success: false, error: "Selected room is not available for this branch." };
  }
  const eligibility = await getServiceResourceEligibility(
    booking.branch_id,
    booking.service_id ? [booking.service_id] : []
  );
  if (!isEligibleTreatmentResource(resource, eligibility)) {
    return {
      success: false,
      error:
        "This treatment room is not configured for the selected service. Choose an eligible room or ask a manager to configure one.",
    };
  }

  const [available, turnoverState] = await Promise.all([
    isResourceAvailable({
      resourceId: resource.id,
      date: booking.booking_date,
      startTime: booking.start_time,
      endTime: booking.end_time ?? booking.start_time,
      excludeBookingId: booking.id,
    }, { throwOnError: true }).catch(error => {
      logError("crm.assign_room_capacity_check_failed", {
        bookingId: booking.id,
        resourceId: resource.id,
        error,
      });
      return false;
    }),
    booking.booking_date === getBranchBusinessDate()
      ? isResourceInActiveTurnover(resource.id)
          .then((active): "clear" | "in_turnover" | "unavailable" =>
            active ? "in_turnover" : "clear"
          )
          .catch((err): "unavailable" => {
            logError("crm.assign_room_turnover_check_failed", {
              bookingId: booking.id,
              resourceId: resource.id,
              error: err,
            });
            return "unavailable";
          })
      : Promise.resolve<"clear" | "in_turnover" | "unavailable">("clear"),
  ]);

  if (turnoverState === "unavailable") {
    return {
      success: false,
      error: "Could not verify room cleaning status. Check Utility rooms before assigning.",
    };
  }
  if (turnoverState === "in_turnover") {
    return {
      success: false,
      error:
        "Selected room is still undergoing turnover cleaning. Wait for Utility to mark it ready.",
    };
  }
  if (!available) {
    return { success: false, error: "The selected room is no longer available for this time." };
  }

  // Existing branch, service, room and cleaning checks have passed.

  const bedState = await readBookingBeds(admin, booking);

  if (!bedState.ok) {
    return { success: false, error: bedState.error };
  }

  if (parsed.data.resourceBedId && !parsed.data.expectedUpdatedAt) {
    return {
      success: false,
      error: "Refresh the booking before choosing an individual bed.",
    };
  }

  if (
    parsed.data.expectedUpdatedAt &&
    parsed.data.expectedUpdatedAt !== bedState.updatedAt
  ) {
    return {
      success: false,
      error: "Booking changed. Refresh the room selector.",
    };
  }

  const candidates = bedState.options.filter(
    bed => bed.resourceId === resource.id && bed.available
  );

  const selectedBed = parsed.data.resourceBedId
    ? candidates.find(bed => bed.bedId === parsed.data.resourceBedId)
    : candidates.find(bed => bed.isCurrent) ?? candidates[0];

  if (!selectedBed) {
    return {
      success: false,
      error: "The selected treatment bed is not available.",
    };
  }

  const saved = await confirmBookingBed(admin, {
    bookingId: booking.id,
    branchId: booking.branch_id,
    resourceId: resource.id,
    bedId: selectedBed.bedId,
    updatedAt: bedState.updatedAt,
  });

  if (!saved.success) return saved;

  revalidateOperationalBookingSurfaces(booking.branch_id);
  scheduleBranchOptimizationReevaluation({
    branchId: booking.branch_id,
    date: booking.booking_date,
    reason: "room_assigned",
    actorStaffId: ctx.me.id === DEV_BYPASS_STAFF_ID ? null : ctx.me.id,
  });
  return { success: true };
}

export async function confirmBookingPaymentAction(
  rawInput: unknown
): Promise<{ success: boolean; error?: string }> {
  const parsed = confirmBookingPaymentSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };
  const { supabase, me } = ctx;

  const {
    bookingId,
    paymentMethod,
    paymentReference,
    amountPaid,
    note,
    financialAccountId,
    payments,
    idempotencyKey,
    businessDate,
  } = parsed.data;

  // Load booking — try with hold_expires_at first, fall back if column absent
  type BookingRow = {
    id: string;
    branch_id: string;
    status: string;
    hold_expires_at: string | null;
    staff_id: string | null;
    driver_id: string | null;
    customer_id: string | null;
    booking_date: string;
    start_time: string;
    end_time: string | null;
    delivery_type: string | null;
    type: string;
    payment_method: string | null;
    payment_status: string | null;
    amount_paid: number | null;
    payment_reference: string | null;
  };

  let booking: BookingRow | null = null;

  const { data: fullBooking, error: fetchErr } = await supabase
    .from("bookings")
    .select(
      "id, branch_id, status, hold_expires_at, staff_id, driver_id, customer_id, booking_date, start_time, end_time, delivery_type, type, payment_method, payment_status, amount_paid, payment_reference"
    )
    .eq("id", bookingId)
    .maybeSingle();

  if (!fetchErr) {
    booking = fullBooking as BookingRow | null;
  } else if (fetchErr.code === "42703") {
    // hold_expires_at not yet present — retry without it
    const { data: fallback } = await supabase
      .from("bookings")
      .select(
        "id, branch_id, status, staff_id, driver_id, customer_id, booking_date, start_time, end_time, delivery_type, type, payment_method, payment_status, amount_paid, payment_reference"
      )
      .eq("id", bookingId)
      .maybeSingle();
    if (fallback)
      booking = { ...(fallback as Omit<BookingRow, "hold_expires_at">), hold_expires_at: null };
  }

  if (!booking) {
    const diagnostic = await loadCrmBookingForAction(ctx, bookingId, "booking.payment.confirm");
    if (!diagnostic.success) return diagnostic;
    logError("crm.booking_action_load_failed", {
      action: "booking.payment.confirm",
      bookingId,
      authUserId: ctx.authUserId,
      branchId: diagnostic.booking.branch_id,
      code: "booking_load_failed",
      error: fetchErr,
    });
    return { success: false, error: "Booking could not be loaded. Please try again." };
  }

  // Fetch customer name for the staff notification — best-effort, never blocks the action
  let customerName = "the customer";
  try {
    if (booking.customer_id) {
      const { data: cust } = await supabase
        .from("customers")
        .select("full_name")
        .eq("id", booking.customer_id)
        .maybeSingle();
      if (cust?.full_name) customerName = cust.full_name;
    }
  } catch {
    /* non-critical — fall back to generic label */
  }

  // Branch guard (owner bypasses)
  if (me.system_role !== "owner" && booking.branch_id !== me.branch_id) {
    return { success: false, error: "Booking belongs to another branch." };
  }

  // Status check
  if (!CONFIRMABLE_STATUSES.has(booking.status)) {
    return { success: false, error: `Booking cannot be confirmed from status "${booking.status}"` };
  }

  // Expired hold → check for staff conflicts before allowing confirmation
  const now = new Date();
  const holdActive =
    booking.hold_expires_at !== null &&
    Number.isFinite(new Date(booking.hold_expires_at).getTime()) &&
    new Date(booking.hold_expires_at).getTime() > now.getTime();

  if (!holdActive && booking.staff_id) {
    const { data: candidates } = await supabase
      .from("bookings")
      .select("id, status, hold_expires_at, start_time, end_time")
      .eq("staff_id", booking.staff_id)
      .eq("booking_date", booking.booking_date)
      .neq("id", bookingId);

    if (candidates && candidates.length > 0) {
      const bStart = new Date(`${booking.booking_date}T${booking.start_time}`).getTime();
      const bEnd = booking.end_time
        ? new Date(`${booking.booking_date}T${booking.end_time}`).getTime()
        : bStart + 60 * 60 * 1000;

      const hasConflict = candidates.some((c) => {
        if (!bookingBlocksAvailability(c, now)) return false;
        const cStart = new Date(`${booking.booking_date}T${c.start_time}`).getTime();
        const cEnd = c.end_time
          ? new Date(`${booking.booking_date}T${c.end_time}`).getTime()
          : cStart + 60 * 60 * 1000;
        return cStart < bEnd && cEnd > bStart;
      });

      if (hasConflict) {
        return {
          success: false,
          error:
            "This time slot is no longer available. Please reschedule the booking before confirming.",
        };
      }
    }
  }

  const paymentResult = await recordBookingPaymentChange(supabase, {
    bookingId,
    branchId: me.system_role === "owner" ? null : booking.branch_id,
    paymentMethod,
    paymentStatus: "paid",
    amountPaid: amountPaid ?? booking.amount_paid ?? 0,
    paymentReference,
    reason: note?.trim() || "CRM payment confirmation",
    changedByStaffId: me.id === DEV_BYPASS_STAFF_ID ? null : me.id,
    nextStatus: "confirmed",
    clearHold: true,
    financialAccountId,
    payments,
    idempotencyKey,
    businessDate,
  });

  if (!paymentResult.ok) {
    return {
      success: false,
      error: paymentResult.error,
    };
  }

  // Notify assigned staff & driver in background (non-blocking after atomic payment RPC succeeded)
  if (booking.staff_id) {
    const isHS = booking.delivery_type === "home_service" || booking.type === "home_service";
    void createNotification({
      branchId: booking.branch_id,
      targetWorkspace: "staff",
      recipientStaffId: booking.staff_id,
      type: isHS ? "home_service_assigned" : "booking_assigned",
      title: isHS
        ? `Home Service booking confirmed — ${customerName}`
        : `Booking confirmed — ${customerName}`,
      body: `${customerName}'s ${isHS ? "Home Service " : ""}booking on ${booking.booking_date} at ${booking.start_time} has been confirmed and assigned to you.`,
      entityType: "booking",
      entityId: bookingId,
      actionHref: getNotificationTargetPath({
        workspace: "staff-portal",
        entityType: "booking",
        entityId: bookingId,
      }),
      priority: isHS ? "high" : "normal",
      requiresAction: isHS,
      dedupeKey: `booking:${bookingId}:staff_assignment_confirmed`,
    });
  }

  if (booking.delivery_type === "home_service" || booking.type === "home_service") {
    await autoAssignAndDispatchConfirmedHomeService({
      admin: createAdminClient(),
      actor: {
        staffId: me.id === DEV_BYPASS_STAFF_ID ? booking.branch_id : me.id,
        branchId: booking.branch_id,
        role: me.system_role,
        allowOwnerCrossBranch: true,
      },
      branchId: booking.branch_id,
      bookingIds: [bookingId],
      triggerSource: "confirm_payment",
    });
  }

  if (
    booking.driver_id &&
    (booking.delivery_type === "home_service" || booking.type === "home_service")
  ) {
    void createNotification({
      branchId: booking.branch_id,
      targetWorkspace: "driver",
      recipientStaffId: booking.driver_id,
      type: "home_service_assigned",
      title: "Home Service trip assigned",
      body: `A confirmed Home Service trip is assigned to you on ${booking.booking_date} at ${booking.start_time}.`,
      entityType: "booking",
      entityId: bookingId,
      actionHref: `/staff/driver/trips/${bookingId}`,
      priority: "high",
      requiresAction: true,
      dedupeKey: `booking:${bookingId}:driver_assignment_confirmed`,
    });
  }

  // Resolve CRM payment_pending notification
  await resolveNotificationsForEntity("booking", bookingId, "crm", "payment_pending");

  revalidateOperationalBookingSurfaces(booking.branch_id);
  return { success: true };
}

// ── CRM Service Start ────────────────────────────────────────────────────────
// Calls the update_booking_progress RPC to atomically set:
//   booking_progress_status = 'session_started'
//   session_started_at = now()
//   status = 'in_progress'
// This is the correct way for CRM to start a service session.
export async function assignBookingTherapistAction(
  rawInput: unknown
): Promise<BookingOperationResult> {
  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };
  return assignBookingTherapist(ctx, rawInput);
}

export async function prepareHomeServiceDispatchAction(
  rawInput: unknown
): Promise<BookingOperationResult> {
  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };
  return prepareHomeServiceDispatch(ctx, rawInput);
}

export async function crmStartServiceAction(rawInput: unknown): Promise<BookingOperationResult> {
  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };
  return startCrmBookingService(ctx, rawInput);
}

// ── CRM Service Complete ─────────────────────────────────────────────────────
// Calls the update_booking_progress RPC to atomically set:
//   booking_progress_status = 'completed'
//   session_completed_at = now()
//   status = 'completed'
// This is the correct way for CRM to complete a service session.
export async function crmCompleteServiceAction(rawInput: unknown): Promise<BookingOperationResult> {
  const ctx = await getCrmActionsContext();
  if (!ctx) return { success: false, error: "Unauthorized" };
  return completeCrmBookingService(ctx, rawInput);
}

export async function refreshCrmBookingsOperationalDataAction(params?: {
  date?: string;
  upcoming?: boolean;
  dateScope?: "past";
  bookingId?: string;
}): Promise<CrmBookingsOperationalData> {
  const context = await getFrontDeskContext();
  return getCrmBookingsOperationalData({
    branchId: context.branchId,
    branchName: context.branchName,
    role: context.role,
    date: params?.date,
    upcoming: params?.upcoming,
    dateScope: params?.dateScope,
    bookingId: params?.bookingId,
  });
}
