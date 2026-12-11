import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { canonicalizeSystemRole } from "@/constants/staff";
import { createAdminClient } from "@/lib/supabase/admin";
import { createNotification, resolveNotificationsForEntity } from "@/lib/notifications/create";
import { invalidateCrmWorkspace } from "@/lib/cache/cache-tags";
import { logError } from "@/lib/logger";
import { scheduleBranchOptimizationReevaluation } from "@/lib/optimization/auto-reevaluate";
import { revalidatePath } from "next/cache";
import type { Database } from "@/types/supabase";

import { canAccessCrmWorkspace } from "@/lib/auth/crm-permissions";
import { readDispatchJourneys, type DispatchJourney } from "@/lib/driver/dispatch";
import { processDriverNativePush } from "@/lib/driver/native-push";
import { getBranchBusinessDate, rangesOverlap } from "@/lib/engine/slot-time";
import {
  computeTransportCommitmentWindow,
  countDistinctBookingPassengers,
  evaluateDriverEligibilityForWindow,
  getHomeServiceJourneyLockState,
  isStaffDriverRole,
  parseDriverVehicleCapacity,
  type DriverBlockedTimeRow,
  type DriverOverrideRow,
  type DriverScheduleRow,
  type DriverTripForConflictCheck,
} from "@/lib/home-service/driver-eligibility";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Invalid UUID");

const assignDriverSchema = z.object({
  bookingId: uuid,
  bookingIds: z.array(uuid).min(1).optional(),
  driverId: uuid.nullable(),
  applyToGroupOrder: z.boolean().optional(),
  expectedDriverId: uuid.nullable().optional(),
  expectedJourneyRevision: z.number().int().min(0).optional(),
  requestId: z.string().trim().min(1).max(160).optional(),
});

export type HomeServiceMutationActor = {
  staffId: string;
  branchId: string;
  role: string;
  allowOwnerCrossBranch?: boolean;
};

export type HomeServiceOperationFailure = {
  ok: false;
  code:
    | "FORBIDDEN"
    | "SERVER_ERROR"
    | "VALIDATION_ERROR"
    | "BOOKING_NOT_FOUND"
    | "BRANCH_FORBIDDEN"
    | "NOT_HOME_SERVICE"
    | "DRIVER_NOT_FOUND"
    | "DRIVER_INACTIVE"
    | "DRIVER_WRONG_BRANCH"
    | "DRIVER_ROLE_INVALID"
    | "JOURNEY_LOCKED"
    | "CONCURRENT_MODIFICATION"
    | "SCHEDULE_CONFLICT"
    | "BLOCKED_TIME"
    | "TRANSPORT_CONFLICT"
    | "POOL_CAPACITY_EXCEEDED"
    | "SAVE_FAILED";
  message: string;
};

export type HomeServiceOperationResult =
  | { ok: true; idempotentReplay?: boolean }
  | HomeServiceOperationFailure;

type BookingAssignmentRow = {
  id: string;
  branch_id: string;
  order_id?: string | null;
  attendee_id?: string | null;
  customer_id?: string | null;
  delivery_type: string | null;
  type: string | null;
  driver_id: string | null;
  booking_date: string;
  start_time: string;
  end_time?: string | null;
  status: string;
  booking_progress_status?: string | null;
  home_service_tracking_status?: string | null;
  travel_buffer_mins?: number | null;
  pax?: number | null;
  metadata?: unknown;
};

function canAccessBranch(actor: HomeServiceMutationActor, bookingBranchId: string): boolean {
  if (actor.branchId === bookingBranchId) return true;

  return actor.allowOwnerCrossBranch === true && canonicalizeSystemRole(actor.role) === "owner";
}

function isMissingRpcFunctionError(
  error: { code?: string | null; message?: string | null } | null | undefined
): boolean {
  if (!error) return false;
  const code = (error.code ?? "").toUpperCase();
  const message = (error.message ?? "").toLowerCase();
  return (
    code === "42883" ||
    code === "PGRST202" ||
    message.includes("could not find the function") ||
    message.includes("does not exist")
  );
}

function mapRpcErrorToFailure(message: string | null | undefined): HomeServiceOperationFailure {
  const lower = (message ?? "").toLowerCase();
  if (lower.includes("concurrent_assignment_modification")) {
    return {
      ok: false,
      code: "CONCURRENT_MODIFICATION",
      message:
        "Another staff member changed this driver assignment. Refresh and review before retrying.",
    };
  }
  if (
    lower.includes("locked_delivery_leg") ||
    lower.includes("locked_collection_leg") ||
    lower.includes("locked_journey") ||
    lower.includes("completed_journey") ||
    lower.includes("complete")
  ) {
    return {
      ok: false,
      code: "JOURNEY_LOCKED",
      message:
        "This home-service journey leg is already active or completed and cannot be reassigned.",
    };
  }
  if (lower.includes("driver_pool_capacity_exceeded") || lower.includes("pool_capacity_exceeded")) {
    return {
      ok: false,
      code: "POOL_CAPACITY_EXCEEDED",
      message: "Assigned group passenger load exceeds the selected driver's vehicle capacity.",
    };
  }
  if (lower.includes("transport_window_conflict")) {
    return {
      ok: false,
      code: "TRANSPORT_CONFLICT",
      message: "Driver already has an overlapping home-service transport commitment.",
    };
  }
  if (
    lower.includes("schedule_day_off") ||
    lower.includes("not_scheduled") ||
    lower.includes("blocked")
  ) {
    return {
      ok: false,
      code: lower.includes("blocked") ? "BLOCKED_TIME" : "SCHEDULE_CONFLICT",
      message: lower.includes("blocked")
        ? "Driver has a blocked time overlapping the dispatch window."
        : "Driver is not scheduled for duty during this booking window.",
    };
  }
  if (
    lower.includes("driver_ineligible") ||
    lower.includes("wrong_branch") ||
    lower.includes("branch_scope_mismatch")
  ) {
    return {
      ok: false,
      code: lower.includes("branch_scope_mismatch") ? "BRANCH_FORBIDDEN" : "DRIVER_WRONG_BRANCH",
      message: lower.includes("branch_scope_mismatch")
        ? "Booking is not in your branch."
        : "Driver is inactive or not authorized for this branch.",
    };
  }
  return {
    ok: false,
    code: "SAVE_FAILED",
    message: "Driver assignment could not be saved.",
  };
}

function extractDriverAssignmentRequestId(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const da = (metadata as Record<string, unknown>).driver_assignment;
  if (!da || typeof da !== "object" || Array.isArray(da)) return null;
  const reqId = (da as Record<string, unknown>).requestId;
  return typeof reqId === "string" && reqId.trim().length > 0 ? reqId.trim() : null;
}

function extractDriverCollectionMeta(metadata: unknown): {
  decision?: "required" | "not_required" | "undecided";
  meta?: Record<string, unknown>;
} {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return {};
  const dc = (metadata as Record<string, unknown>).driver_collection;
  if (!dc || typeof dc !== "object" || Array.isArray(dc)) return {};
  const dcObj = dc as Record<string, unknown>;
  const decision =
    dcObj.decision === "required" ||
    dcObj.decision === "not_required" ||
    dcObj.decision === "undecided"
      ? dcObj.decision
      : undefined;
  return { decision, meta: dcObj };
}

function extractVehicleJourneyIdFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const o4Plan = (metadata as Record<string, unknown>).o4_plan;
  if (!o4Plan || typeof o4Plan !== "object" || Array.isArray(o4Plan)) return null;
  const vj = (o4Plan as Record<string, unknown>).vehicleJourneyId;
  return typeof vj === "string" && vj.length > 0 ? vj : null;
}

/**
 * Authoritative driver assignment operation used by:
 * - home-service booking creation
 * - Cradle Intake
 * - Dispatch & Control Console
 * - Desktop Bearer API
 *
 * Privileged booking mutation remains server-only.
 */
export async function assignHomeServiceDriver(
  client: SupabaseClient<Database>,
  actor: HomeServiceMutationActor,
  rawInput: unknown,
  options: { onlyIfUnassigned?: boolean } = {}
): Promise<HomeServiceOperationResult> {
  if (!actor.branchId || !canAccessCrmWorkspace(actor.role))
    return { ok: false, code: "FORBIDDEN", message: "CRM access is required." };
  const parsed = assignDriverSchema.safeParse(rawInput);

  if (!parsed.success) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Invalid input.",
    };
  }

  const { bookingId, driverId } = parsed.data;
  const explicitBookingIds = parsed.data.bookingIds;
  const applyToGroupOrder = parsed.data.applyToGroupOrder === true;
  const expectedDriverId = parsed.data.expectedDriverId;
  const expectedJourneyRevision = parsed.data.expectedJourneyRevision;
  const requestId = parsed.data.requestId;

  const { data: bookingRaw, error: bookingError } = await client
    .from("bookings")
    .select(
      "id, branch_id, order_id, attendee_id, customer_id, delivery_type, type, driver_id, booking_date, start_time, end_time, status, booking_progress_status, home_service_tracking_status, travel_buffer_mins, metadata"
    )
    .eq("id", bookingId)
    .maybeSingle();

  const booking = bookingRaw as unknown as BookingAssignmentRow | null;

  if (bookingError)
    return { ok: false, code: "SERVER_ERROR", message: "Booking could not be loaded." };
  if (!booking) {
    return {
      ok: false,
      code: "BOOKING_NOT_FOUND",
      message: "Booking not found.",
    };
  }

  if (!canAccessBranch(actor, booking.branch_id)) {
    return {
      ok: false,
      code: "BRANCH_FORBIDDEN",
      message: "Booking is not in your branch.",
    };
  }

  const isHomeService = booking.delivery_type === "home_service" || booking.type === "home_service";

  if (!isHomeService) {
    return {
      ok: false,
      code: "NOT_HOME_SERVICE",
      message: "Driver assignment is only available for home-service bookings.",
    };
  }

  let candidateBookings: BookingAssignmentRow[] = [booking];

  if (explicitBookingIds && explicitBookingIds.some((id) => id !== booking.id)) {
    const requestedSet = new Set([booking.id, ...explicitBookingIds]);
    const { data: extraRowsRaw, error: extraErr } = await client
      .from("bookings")
      .select(
        "id, branch_id, order_id, attendee_id, customer_id, delivery_type, type, driver_id, booking_date, start_time, end_time, status, booking_progress_status, home_service_tracking_status, travel_buffer_mins, metadata"
      )
      .in("id", Array.from(requestedSet));

    if (extraErr) {
      return { ok: false, code: "SERVER_ERROR", message: "Related bookings could not be loaded." };
    }
    const extraRows = (extraRowsRaw ?? []) as unknown as BookingAssignmentRow[];
    if (extraRows.length > 0) {
      const byId = new Map(extraRows.map((row) => [row.id, row]));
      candidateBookings = Array.from(requestedSet)
        .map((id) => byId.get(id))
        .filter((row): row is BookingAssignmentRow => Boolean(row));
    }
  } else if (applyToGroupOrder && booking.order_id) {
    const { data: siblingRowsRaw } = await client
      .from("bookings")
      .select(
        "id, branch_id, order_id, attendee_id, customer_id, delivery_type, type, driver_id, booking_date, start_time, end_time, status, booking_progress_status, home_service_tracking_status, travel_buffer_mins, metadata"
      )
      .eq("branch_id", booking.branch_id)
      .eq("order_id", booking.order_id);

    const siblingRows = (siblingRowsRaw ?? []) as unknown as BookingAssignmentRow[];
    const primaryWin = booking.end_time
      ? computeTransportCommitmentWindow({
          startTime: booking.start_time,
          endTime: booking.end_time,
          travelBufferMins: booking.travel_buffer_mins,
        })
      : null;

    const compatibleSiblings = siblingRows.filter((row) => {
      if (row.id === booking.id) return false;
      if (row.delivery_type !== "home_service" && row.type !== "home_service") return false;
      if (row.booking_date !== booking.booking_date) return false;
      if (["cancelled", "no_show", "expired"].includes((row.status ?? "").toLowerCase()))
        return false;
      if ((row.booking_progress_status ?? "").toLowerCase() === "no_show") return false;
      if (!primaryWin || !row.end_time) return true;
      const sibWin = computeTransportCommitmentWindow({
        startTime: row.start_time,
        endTime: row.end_time,
        travelBufferMins: row.travel_buffer_mins,
      });
      return (
        !sibWin ||
        rangesOverlap(
          primaryWin.startMinute,
          primaryWin.endMinute,
          sibWin.startMinute,
          sibWin.endMinute
        )
      );
    });
    candidateBookings = [booking, ...compatibleSiblings];
  }

  for (const cb of candidateBookings) {
    if (!canAccessBranch(actor, cb.branch_id) || cb.branch_id !== booking.branch_id) {
      return {
        ok: false,
        code: "BRANCH_FORBIDDEN",
        message: "Related booking is not in your branch.",
      };
    }
    if (cb.delivery_type !== "home_service" && cb.type !== "home_service") {
      return {
        ok: false,
        code: "NOT_HOME_SERVICE",
        message: "Driver assignment is only available for home-service bookings.",
      };
    }
  }

  const targetBookings = options.onlyIfUnassigned
    ? candidateBookings.filter((b) => !b.driver_id)
    : candidateBookings;

  if (targetBookings.length === 0) return { ok: true, idempotentReplay: true };

  // Inspect live Unified Driver Journeys state so active/completed legs are protected.
  const unifiedEnabled = process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED === "true";
  const journeyByBookingId = new Map<string, DispatchJourney>();
  if (unifiedEnabled) {
    try {
      const dispatchJourneys = await readDispatchJourneys(client, booking.branch_id);
      for (const item of dispatchJourneys) {
        journeyByBookingId.set(item.journey.bookingId, item);
      }
    } catch {
      // Read fallback when unified dispatch view/RPC is unavailable in test mocks.
    }
  }

  // Idempotent retry short-circuit: same requestId already committed matching driver & synced journey.
  if (
    requestId &&
    targetBookings.every((tb) => {
      if (tb.driver_id !== driverId) return false;
      if (extractDriverAssignmentRequestId(tb.metadata) !== requestId) return false;
      if (unifiedEnabled && driverId !== null) {
        const j = journeyByBookingId.get(tb.id)?.journey;
        return j ? j.activeDriverId === driverId || j.deliveryDriverId === driverId : true;
      }
      return true;
    })
  ) {
    return { ok: true, idempotentReplay: true };
  }

  if (expectedDriverId !== undefined) {
    const mismatch = targetBookings.some((tb) => tb.driver_id !== expectedDriverId);
    if (mismatch) {
      return {
        ok: false,
        code: "CONCURRENT_MODIFICATION",
        message:
          "Another staff member modified this booking's driver assignment. Refresh and review before retrying.",
      };
    }
  }

  if (expectedJourneyRevision !== undefined) {
    const revMismatch = targetBookings.some((tb) => {
      const rev = journeyByBookingId.get(tb.id)?.journey.revision;
      return typeof rev === "number" && rev !== expectedJourneyRevision;
    });
    if (revMismatch) {
      return {
        ok: false,
        code: "CONCURRENT_MODIFICATION",
        message:
          "This journey was updated concurrently. Refresh and verify the latest driver state.",
      };
    }
  }

  for (const tb of targetBookings) {
    if (tb.driver_id !== driverId) {
      const lockState = getHomeServiceJourneyLockState({
        bookingStatus: tb.status,
        bookingProgressStatus: tb.booking_progress_status,
        homeServiceTrackingStatus: tb.home_service_tracking_status,
        journey: journeyByBookingId.get(tb.id)?.journey ?? null,
      });
      if (lockState.locked) {
        return {
          ok: false,
          code: "JOURNEY_LOCKED",
          message:
            lockState.reason ??
            "This home-service journey is already underway or completed and cannot be reassigned.",
        };
      }
    }
  }

  const targetBookingIds = targetBookings.map((b) => b.id);

  if (driverId !== null) {
    const { data: driverRaw, error: driverError } = await client
      .from("staff")
      .select(
        "id, branch_id, system_role, staff_type, is_active, archived_at, merged_into_staff_id, metadata"
      )
      .eq("id", driverId)
      .maybeSingle();

    const driver = driverRaw as {
      id: string;
      branch_id: string | null;
      system_role: string | null;
      staff_type: string | null;
      is_active: boolean | null;
      archived_at?: string | null;
      merged_into_staff_id?: string | null;
      metadata?: unknown;
    } | null;

    if (driverError)
      return { ok: false, code: "SERVER_ERROR", message: "Driver could not be loaded." };
    if (!driver) {
      return {
        ok: false,
        code: "DRIVER_NOT_FOUND",
        message: "Driver staff record not found.",
      };
    }

    if (!driver.is_active || driver.archived_at || driver.merged_into_staff_id) {
      return {
        ok: false,
        code: "DRIVER_INACTIVE",
        message: "Selected driver is not active.",
      };
    }

    if (driver.branch_id !== booking.branch_id) {
      return {
        ok: false,
        code: "DRIVER_WRONG_BRANCH",
        message: "Driver must belong to the same branch as the booking.",
      };
    }

    if (!isStaffDriverRole(driver)) {
      return {
        ok: false,
        code: "DRIVER_ROLE_INVALID",
        message: "Selected staff is not a driver.",
      };
    }

    // Revalidate schedule, blocked times, transport window overlap, and pool capacity.
    const [schedulesRes, overridesRes, blockedRes, sameDayTripsRes] = await Promise.all([
      client
        .from("staff_schedules")
        .select(
          "id, staff_id, day_of_week, shift_type, start_time, end_time, is_active, window_order, ends_next_day"
        )
        .eq("staff_id", driverId),
      client
        .from("schedule_overrides")
        .select(
          "id, staff_id, override_date, shift_type, is_day_off, start_time, end_time, ends_next_day"
        )
        .eq("staff_id", driverId)
        .eq("override_date", booking.booking_date),
      client
        .from("blocked_times")
        .select("staff_id, block_date, start_time, end_time")
        .eq("staff_id", driverId)
        .eq("block_date", booking.booking_date),
      client
        .from("bookings")
        .select(
          "id, order_id, attendee_id, customer_id, driver_id, booking_date, start_time, end_time, travel_buffer_mins, status, booking_progress_status, metadata"
        )
        .eq("branch_id", booking.branch_id)
        .eq("booking_date", booking.booking_date)
        .eq("driver_id", driverId),
    ]);

    const sortedStarts = targetBookings.map((b) => b.start_time).sort();
    const sortedEnds = targetBookings.map((b) => b.end_time ?? b.start_time).sort();
    const windowStart = sortedStarts[0] ?? booking.start_time;
    const windowEnd = sortedEnds[sortedEnds.length - 1] ?? booking.end_time ?? booking.start_time;

    const existingVehicleJourneyId =
      targetBookings
        .map(
          (tb) =>
            journeyByBookingId.get(tb.id)?.journey.vehicleJourneyId ??
            extractVehicleJourneyIdFromMetadata(tb.metadata)
        )
        .find((id): id is string => Boolean(id)) ?? null;

    const existingTrips: DriverTripForConflictCheck[] = (
      (sameDayTripsRes?.data ?? []) as BookingAssignmentRow[]
    )
      .filter((row) => Boolean(row.driver_id) && Boolean(row.end_time))
      .map((row) => ({
        bookingId: row.id,
        orderId: row.order_id ?? null,
        attendeeId: row.attendee_id ?? null,
        customerId: row.customer_id ?? null,
        driverId: row.driver_id!,
        vehicleJourneyId:
          journeyByBookingId.get(row.id)?.journey.vehicleJourneyId ??
          extractVehicleJourneyIdFromMetadata(row.metadata),
        startTime: row.start_time,
        endTime: row.end_time!,
        travelBufferMins: row.travel_buffer_mins ?? null,
        status: row.status,
        bookingProgressStatus: row.booking_progress_status ?? null,
        collectionDecision:
          journeyByBookingId.get(row.id)?.journey.collectionDecision ??
          extractDriverCollectionMeta(row.metadata).decision ??
          null,
      }));

    const requestedPassengerCount = countDistinctBookingPassengers(targetBookings);
    const requestedPassengerKeys = Array.from(
      new Set(
        targetBookings.map((tb) =>
          tb.attendee_id
            ? `attendee:${tb.attendee_id}`
            : tb.customer_id
              ? `customer:${tb.customer_id}`
              : `booking:${tb.id}`
        )
      )
    );
    const collectionRequired = targetBookings.some(
      (tb) =>
        (journeyByBookingId.get(tb.id)?.journey.collectionDecision ??
          extractDriverCollectionMeta(tb.metadata).decision) !== "not_required"
    );
    const vehicleCapacity = parseDriverVehicleCapacity(driver.metadata);

    if (windowEnd && windowEnd !== windowStart) {
      const eligibility = evaluateDriverEligibilityForWindow({
        driver,
        targetBranchId: booking.branch_id,
        bookingDate: booking.booking_date,
        businessDate: getBranchBusinessDate(),
        startTime: windowStart,
        endTime: windowEnd,
        travelBufferMins:
          Math.max(...targetBookings.map((tb) => tb.travel_buffer_mins ?? 0), 0) || null,
        collectionRequired,
        targetBookingIds,
        targetOrderId: booking.order_id ?? null,
        targetVehicleJourneyId: existingVehicleJourneyId,
        requestedPassengerCount,
        requestedPassengerKeys,
        vehicleCapacity,
        schedules: (schedulesRes?.data ?? []) as DriverScheduleRow[],
        overrides: (overridesRes?.data ?? []) as DriverOverrideRow[],
        blockedTimes: (blockedRes?.data ?? []) as DriverBlockedTimeRow[],
        existingTrips,
      });

      if (!eligibility.eligible) {
        const failureCode =
          eligibility.code === "SCHEDULE_CONFLICT"
            ? "SCHEDULE_CONFLICT"
            : eligibility.code === "BLOCKED_TIME"
              ? "BLOCKED_TIME"
              : eligibility.code === "POOL_CAPACITY_EXCEEDED"
                ? "POOL_CAPACITY_EXCEEDED"
                : eligibility.code === "TRANSPORT_CONFLICT"
                  ? "TRANSPORT_CONFLICT"
                  : eligibility.code === "DRIVER_INACTIVE" ||
                      eligibility.code === "DRIVER_WRONG_BRANCH" ||
                      eligibility.code === "DRIVER_ROLE_INVALID"
                    ? eligibility.code
                    : "SAVE_FAILED";

        return {
          ok: false,
          code: failureCode,
          message: eligibility.reason ?? "Selected driver is not eligible for this assignment.",
        };
      }
    }
  }

  let saved = false;
  let idempotentReplay = false;

  const expectedRevisionsMap: Record<string, number> | null =
    expectedJourneyRevision !== undefined
      ? Object.fromEntries(targetBookingIds.map((id) => [id, expectedJourneyRevision]))
      : null;

  // Prefer the transactional advisory-locked RPC when installed.
  try {
    const rpcCall = await (
      client as unknown as {
        rpc: (
          fn: string,
          args: Record<string, unknown>
        ) => Promise<
          { data: unknown; error: { code?: string; message?: string } | null } | undefined
        >;
      }
    ).rpc("assign_home_service_driver_atomic", {
      p_branch_id: booking.branch_id,
      p_booking_ids: targetBookingIds,
      p_driver_id: driverId,
      p_expected_statuses: null,
      p_preserve_existing_plan: true,
      p_expected_driver_id: expectedDriverId ?? null,
      p_enforce_expected_driver: expectedDriverId !== undefined,
      p_expected_revisions: expectedRevisionsMap,
      p_request_id: requestId ?? null,
    });

    if (rpcCall) {
      if (rpcCall.error) {
        if (!isMissingRpcFunctionError(rpcCall.error)) {
          logError("home_service.driver_assignment.atomic_rpc_failed", {
            error: rpcCall.error,
            bookingId,
            branchId: booking.branch_id,
            staffId: actor.staffId,
          });
          return mapRpcErrorToFailure(rpcCall.error.message);
        }
      } else if (
        rpcCall.data &&
        typeof rpcCall.data === "object" &&
        (rpcCall.data as Record<string, unknown>).ok === true
      ) {
        saved = true;
        idempotentReplay = (rpcCall.data as Record<string, unknown>).idempotentReplay === true;
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg && !msg.toLowerCase().includes("does not exist")) {
      return mapRpcErrorToFailure(msg);
    }
  }

  // Unified Driver Journeys mode MUST synchronize through an authoritative journey RPC;
  // never silently fall back to raw bookings.driver_id writes when unified journeys are active.
  if (!saved && unifiedEnabled && driverId !== null) {
    const orderedTargets = [...targetBookings].sort(
      (a, b) => a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id)
    );
    const sharedVehicleJourneyId =
      orderedTargets
        .map(
          (tb) =>
            journeyByBookingId.get(tb.id)?.journey.vehicleJourneyId ??
            extractVehicleJourneyIdFromMetadata(tb.metadata)
        )
        .find((id): id is string => Boolean(id)) ??
      (orderedTargets.length > 1 ? crypto.randomUUID() : undefined);

    const bookingUpdates = orderedTargets.map((tb, index) => {
      const existingJourney = journeyByBookingId.get(tb.id)?.journey ?? null;
      const metaCol = extractDriverCollectionMeta(tb.metadata);
      const collectionDecision =
        existingJourney?.collectionDecision ?? metaCol.decision ?? "undecided";
      return {
        bookingId: tb.id,
        vehicleJourneyId: existingJourney?.vehicleJourneyId ?? sharedVehicleJourneyId,
        deliveryDriverId: driverId,
        collectionDriverId: existingJourney?.collectionDriverId ?? undefined,
        stopOrder: existingJourney?.stopOrder ?? index + 1,
        collectionDecision,
        collectionApprovalMetadata:
          existingJourney?.collectionApprovalMetadata ?? metaCol.meta ?? undefined,
        returnDestination: existingJourney?.returnDestination ?? undefined,
      };
    });

    const o4Res = await (
      client as unknown as {
        rpc: (
          fn: string,
          args: Record<string, unknown>
        ) => Promise<
          { data: unknown; error: { code?: string; message?: string } | null } | undefined
        >;
      }
    ).rpc("driver_o4_commit_plan", {
      p_branch_id: booking.branch_id,
      p_plan: {
        snapshotId: `crm-direct:${crypto.randomUUID()}`,
        bookingUpdates,
      },
    });

    if (o4Res?.error) {
      logError("home_service.driver_assignment.o4_commit_failed", {
        error: o4Res.error,
        bookingId,
        branchId: booking.branch_id,
        staffId: actor.staffId,
      });
      return isMissingRpcFunctionError(o4Res.error)
        ? {
            ok: false,
            code: "SERVER_ERROR",
            message:
              "Unified driver journey synchronization function is unavailable; driver assignment was not applied.",
          }
        : mapRpcErrorToFailure(o4Res.error.message);
    }
    if (o4Res) {
      saved = true;
    } else {
      return {
        ok: false,
        code: "SERVER_ERROR",
        message:
          "Unified driver journey synchronization could not be verified; driver assignment was not applied.",
      };
    }
  }

  if (!saved && unifiedEnabled && driverId === null) {
    return {
      ok: false,
      code: "SERVER_ERROR",
      message:
        "Transactional driver unassignment requires assign_home_service_driver_atomic while unified driver journeys are active.",
    };
  }

  // Legacy-only fallback (strictly when Unified Driver Journeys are disabled).
  if (!saved) {
    const admin = createAdminClient();

    let update = admin.from("bookings").update({ driver_id: driverId });

    update =
      targetBookingIds.length === 1
        ? update.eq("id", targetBookingIds[0]!)
        : update.in("id", targetBookingIds);

    update = update.eq("branch_id", booking.branch_id);
    if (options.onlyIfUnassigned) update = update.is("driver_id", null);
    else if (expectedDriverId !== undefined) {
      update =
        expectedDriverId === null
          ? update.is("driver_id", null)
          : update.eq("driver_id", expectedDriverId);
    }
    const { data: updatedRows, error: updateError } = await update.select("id");

    if (updateError || !updatedRows || updatedRows.length === 0) {
      logError("home_service.driver_assignment.failed", {
        error: updateError,
        bookingId,
        branchId: booking.branch_id,
        staffId: actor.staffId,
      });

      return {
        ok: false,
        code:
          expectedDriverId !== undefined && !updateError
            ? "CONCURRENT_MODIFICATION"
            : "SAVE_FAILED",
        message:
          expectedDriverId !== undefined && !updateError
            ? "Another staff member modified this booking's driver assignment. Refresh before retrying."
            : "Driver assignment could not be saved.",
      };
    }
  }

  if (idempotentReplay) {
    return { ok: true, idempotentReplay: true };
  }

  let notifiedAnyConfirmedAssignment = false;

  // Notifications must remain non-blocking so a committed assignment/journey is never
  // reversed or misreported if notification dispatch encounters a transient error.
  try {
    // Driver assignment is operational and must work for pay-after-service bookings.
    for (const tb of targetBookings) {
      if (tb.driver_id !== driverId) {
        await resolveNotificationsForEntity("booking", tb.id, "driver", "home_service_assigned");

        if (driverId) {
          await resolveNotificationsForEntity(
            "booking",
            tb.id,
            "crm",
            "home_service_dispatch_conflict"
          );
        }

        if (tb.driver_id) {
          await createNotification({
            branchId: booking.branch_id,
            targetWorkspace: "driver",
            recipientStaffId: tb.driver_id,
            type: "booking_reassigned",
            title: driverId ? "Home Service trip reassigned" : "Home Service trip unassigned",
            body: driverId
              ? `The trip on ${tb.booking_date} at ${tb.start_time} is no longer assigned to you.`
              : `You were unassigned from the trip on ${tb.booking_date} at ${tb.start_time}.`,
            entityType: "booking",
            entityId: tb.id,
            actionHref: `/staff/driver/trips/${tb.id}`,
            priority: "normal",
            dedupeKey: `booking:${tb.id}:driver_reassigned_from:${tb.driver_id}:to:${driverId ?? "none"}`,
          });
        }

        // Pending requests are not confirmed trips. The CRM confirmation transition
        // sends the definitive notice when the booking becomes confirmed.
        if (driverId && ["confirmed", "in_progress"].includes(tb.status)) {
          notifiedAnyConfirmedAssignment = true;
          await createNotification({
            branchId: booking.branch_id,
            targetWorkspace: "driver",
            recipientStaffId: driverId,
            type: "home_service_assigned",
            title: "Home Service trip assigned",
            body: `A confirmed trip is assigned to you on ${tb.booking_date} at ${tb.start_time}.`,
            entityType: "booking",
            entityId: tb.id,
            actionHref: `/staff/driver/map?bookingId=${tb.id}`,
            priority: "high",
            requiresAction: true,
            dedupeKey: `booking:${tb.id}:confirmed:driver:${driverId}`,
          });
        }
      }
    }

    if (notifiedAnyConfirmedAssignment) {
      void Promise.resolve(processDriverNativePush()).catch((pushErr) => {
        logError("home_service.driver_assignment.native_push_failed", {
          error: pushErr,
          bookingId,
          branchId: booking.branch_id,
        });
      });
    }
  } catch (notifyErr) {
    logError("home_service.driver_assignment.notification_failed", {
      error: notifyErr,
      bookingId,
      branchId: booking.branch_id,
      driverId,
    });
  }

  revalidatePath("/manager/control");
  revalidatePath("/crm/control");
  revalidatePath("/crm/today");
  revalidatePath("/crm/bookings");
  revalidatePath("/crm/dispatch");
  revalidatePath("/cradle-live");
  revalidatePath("/driver");
  revalidatePath("/staff/driver");
  revalidatePath("/staff/driver/map");

  invalidateCrmWorkspace(booking.branch_id);
  scheduleBranchOptimizationReevaluation({
    branchId: booking.branch_id,
    date: booking.booking_date,
    reason: "driver_assigned",
    actorStaffId: actor.staffId,
  });

  return { ok: true };
}

