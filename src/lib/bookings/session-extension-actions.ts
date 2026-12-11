"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { canAccessCrmWorkspace } from "@/lib/auth/crm-permissions";
import { canonicalizeSystemRole } from "@/constants/staff";
import { isDevAuthBypassEnabled, getDevBypassLayoutStaff } from "@/lib/dev-bypass";
import { resolveExactCrmBookingTime } from "@/lib/engine/exact-crm-booking-time";
import { bookingBlocksAvailability } from "@/lib/bookings/hold-status";
import { rangesOverlap, timeToMinutes } from "@/lib/engine/slot-time";
import { formatTime12h } from "@/lib/utils/time-format";
import { createOrUpdateNotification } from "@/lib/notifications/workflow-notifications-store";
import { logError } from "@/lib/logger";
import { revalidateOperationalBookingSurfaces } from "@/lib/bookings/revalidate-booking-surfaces";
import { scheduleBranchOptimizationReevaluation } from "@/lib/optimization/auto-reevaluate";
import type { Json } from "@/types/supabase";

export type SessionExtensionConflictResolution =
  | {
      kind: "clear";
      summary: string;
    }
  | {
      kind: "domino_auto_swap";
      conflictingBookingId: string;
      conflictingCustomerName: string;
      conflictingStartTime: string;
      replacementStaffId: string;
      replacementStaffName: string;
      replacementStatusLabel: string;
      wasCustomerRequested: boolean;
      summary: string;
    }
  | {
      kind: "blocked";
      reason: string;
    };

export type SessionExtensionPreview = {
  ok: boolean;
  error?: string;
  bookingId: string;
  extraMinutes: number;
  currentDurationMinutes: number;
  newDurationMinutes: number;
  currentEndTime: string;
  newEndTime: string;
  newSessionDueAtIso: string | null;
  currentPrice: number;
  additionalPrice: number;
  newTotalPrice: number;
  resolution: SessionExtensionConflictResolution;
};

export type CommitSessionExtensionResult = {
  ok: boolean;
  message: string;
  newEndTime?: string;
  newSessionDueAtIso?: string | null;
  newDurationMinutes?: number;
  additionalPrice?: number;
  newTotalPrice?: number;
  swappedBookingId?: string | null;
  swappedToStaffName?: string | null;
};

function minutesToClockTime(totalMinutes: number): string {
  const clamped = Math.min(23 * 60 + 59, Math.max(0, Math.round(totalMinutes)));
  const hh = Math.floor(clamped / 60);
  const mm = clamped % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00`;
}

function roundPhpPrice(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

async function getCrmOperator() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return null;

  if (isDevAuthBypassEnabled()) {
    const mock = getDevBypassLayoutStaff();
    return {
      id: "00000000-0000-0000-0000-000000000000",
      branch_id: mock.branch_id,
      system_role: mock.system_role,
    };
  }

  const admin = createAdminClient();
  const { data: staff } = await admin
    .from("staff")
    .select("id, branch_id, system_role")
    .eq("auth_user_id", auth.user.id)
    .eq("is_active", true)
    .is("archived_at", null)
    .is("merged_into_staff_id", null)
    .maybeSingle();

  if (!staff) return null;
  const role = canonicalizeSystemRole(staff.system_role);
  if (!role || !canAccessCrmWorkspace(role)) return null;
  return { ...staff, system_role: role };
}

export async function previewSessionExtensionAction(input: {
  bookingId: string;
  extraMinutes: number;
}): Promise<SessionExtensionPreview> {
  const extraMinutes = Math.max(5, Math.min(180, Math.round(Number(input.extraMinutes) || 0)));
  const operator = await getCrmOperator();
  if (!operator) {
    return {
      ok: false,
      error: "Unauthorized to preview session extension.",
      bookingId: input.bookingId,
      extraMinutes,
      currentDurationMinutes: 60,
      newDurationMinutes: 60 + extraMinutes,
      currentEndTime: "",
      newEndTime: "",
      newSessionDueAtIso: null,
      currentPrice: 0,
      additionalPrice: 0,
      newTotalPrice: 0,
      resolution: { kind: "blocked", reason: "Unauthorized" },
    };
  }

  const admin = createAdminClient();
  const { data: booking, error } = await admin
    .from("bookings")
    .select(
      "id, order_id, branch_id, service_id, staff_id, resource_id, booking_date, start_time, end_time, status, booking_progress_status, delivery_type, session_started_at, session_due_at, metadata, services(name, price, duration_minutes)"
    )
    .eq("id", input.bookingId)
    .maybeSingle();

  if (error || !booking) {
    return {
      ok: false,
      error: "Booking could not be found.",
      bookingId: input.bookingId,
      extraMinutes,
      currentDurationMinutes: 60,
      newDurationMinutes: 60 + extraMinutes,
      currentEndTime: "",
      newEndTime: "",
      newSessionDueAtIso: null,
      currentPrice: 0,
      additionalPrice: 0,
      newTotalPrice: 0,
      resolution: { kind: "blocked", reason: "Booking not found" },
    };
  }

  if (operator.system_role !== "owner" && booking.branch_id !== operator.branch_id) {
    return {
      ok: false,
      error: "Unauthorized to preview session extension for another branch.",
      bookingId: input.bookingId,
      extraMinutes,
      currentDurationMinutes: 60,
      newDurationMinutes: 60 + extraMinutes,
      currentEndTime: "",
      newEndTime: "",
      newSessionDueAtIso: null,
      currentPrice: 0,
      additionalPrice: 0,
      newTotalPrice: 0,
      resolution: { kind: "blocked", reason: "Unauthorized branch access" },
    };
  }

  const meta =
    booking.metadata && typeof booking.metadata === "object" && !Array.isArray(booking.metadata)
      ? (booking.metadata as Record<string, unknown>)
      : {};

  const svcRel = Array.isArray(booking.services) ? booking.services[0] : booking.services;
  const currentDurationMinutes =
    typeof meta.duration_minutes === "number" && meta.duration_minutes > 0
      ? meta.duration_minutes
      : svcRel?.duration_minutes ?? 60;

  const currentPrice =
    typeof meta.price_paid === "number" && meta.price_paid >= 0
      ? meta.price_paid
      : Number(svcRel?.price ?? 0);

  // Pro-rata extension calculation based on the active service's per-minute rate
  const perMinuteRate = currentDurationMinutes > 0 ? currentPrice / currentDurationMinutes : 0;
  const additionalPrice = roundPhpPrice(Math.round((perMinuteRate * extraMinutes) / 10) * 10);
  const newTotalPrice = roundPhpPrice(currentPrice + additionalPrice);
  const newDurationMinutes = currentDurationMinutes + extraMinutes;

  const startMins = timeToMinutes(booking.start_time);
  const currentEndMins = booking.end_time
    ? timeToMinutes(booking.end_time)
    : startMins + currentDurationMinutes;
  const newEndMins = currentEndMins + extraMinutes;

  if (newEndMins >= 24 * 60) {
    return {
      ok: false,
      error: "Extension crosses midnight.",
      bookingId: booking.id,
      extraMinutes,
      currentDurationMinutes,
      newDurationMinutes,
      currentEndTime: booking.end_time ?? minutesToClockTime(currentEndMins),
      newEndTime: minutesToClockTime(newEndMins),
      newSessionDueAtIso: null,
      currentPrice,
      additionalPrice,
      newTotalPrice,
      resolution: {
        kind: "blocked",
        reason: "Extended session would cross midnight. Choose a shorter extension.",
      },
    };
  }

  const currentEndTime = booking.end_time ?? minutesToClockTime(currentEndMins);
  const newEndTime = minutesToClockTime(newEndMins);

  let newSessionDueAtIso: string | null = null;
  if (booking.session_due_at) {
    const dueMs = Date.parse(booking.session_due_at);
    if (Number.isFinite(dueMs)) {
      newSessionDueAtIso = new Date(dueMs + extraMinutes * 60_000).toISOString();
    }
  } else if (booking.session_started_at) {
    const startMs = Date.parse(booking.session_started_at);
    if (Number.isFinite(startMs)) {
      newSessionDueAtIso = new Date(startMs + newDurationMinutes * 60_000).toISOString();
    }
  }

  const [{ data: dayBookings }, { data: schedRulesRow }] = await Promise.all([
    admin
      .from("bookings")
      .select(
        "id, service_id, staff_id, therapist_selection_source, resource_id, start_time, end_time, status, hold_expires_at, delivery_type, metadata, customers(full_name)"
      )
      .eq("branch_id", booking.branch_id)
      .eq("booking_date", booking.booking_date)
      .neq("id", booking.id),
    admin
      .from("scheduling_rules")
      .select("room_reset_buffer_minutes")
      .eq("branch_id", booking.branch_id)
      .maybeSingle(),
  ]);

  const now = new Date();
  const activeDayBookings = (dayBookings ?? []).filter((b) => bookingBlocksAvailability(b, now));
  const roomResetMins = Math.max(0, Number(schedRulesRow?.room_reset_buffer_minutes ?? 10));

  // 0. Check room capacity conflict (including mandatory room reset buffer) even when unassigned
  if (booking.resource_id && booking.delivery_type !== "home_service") {
    const { data: roomRow } = await admin
      .from("branch_resources")
      .select("capacity, name")
      .eq("id", booking.resource_id)
      .eq("branch_id", booking.branch_id)
      .maybeSingle();
    const roomCap = roomRow?.capacity ?? 1;
    const roomOverlapCount = activeDayBookings.filter((b) => {
      if (b.resource_id !== booking.resource_id) return false;
      const bStart = timeToMinutes(b.start_time);
      const bEnd = b.end_time ? timeToMinutes(b.end_time) : bStart + 60;
      return rangesOverlap(
        currentEndMins,
        newEndMins + roomResetMins,
        bStart,
        bEnd + roomResetMins
      );
    }).length;
    if (roomOverlapCount >= roomCap) {
      return {
        ok: false,
        error: "Assigned room is booked by another guest or requires reset turnover during this extension.",
        bookingId: booking.id,
        extraMinutes,
        currentDurationMinutes,
        newDurationMinutes,
        currentEndTime,
        newEndTime,
        newSessionDueAtIso,
        currentPrice,
        additionalPrice,
        newTotalPrice,
        resolution: {
          kind: "blocked",
          reason: `${roomRow?.name ?? "The assigned room"} reaches full capacity (${roomCap}) including ${roomResetMins}m turnover reset between ${formatTime12h(currentEndTime)} and ${formatTime12h(newEndTime)}.`,
        },
      };
    }
  }

  // Check if the assigned therapist has any overlapping booking during [currentEndMins, newEndMins]
  if (!booking.staff_id) {
    return {
      ok: true,
      bookingId: booking.id,
      extraMinutes,
      currentDurationMinutes,
      newDurationMinutes,
      currentEndTime,
      newEndTime,
      newSessionDueAtIso,
      currentPrice,
      additionalPrice,
      newTotalPrice,
      resolution: {
        kind: "clear",
        summary: `Ready to extend by +${extraMinutes} min (until ${formatTime12h(newEndTime)}).`,
      },
    };
  }

  // 1. Check Therapist Conflicts in the extended window
  const therapistConflicts = activeDayBookings.filter((b) => {
    if (b.staff_id !== booking.staff_id) return false;
    const bStart = timeToMinutes(b.start_time);
    const bEnd = b.end_time ? timeToMinutes(b.end_time) : bStart + 60;
    return rangesOverlap(currentEndMins, newEndMins, bStart, bEnd);
  });

  if (therapistConflicts.length === 0) {
    return {
      ok: true,
      bookingId: booking.id,
      extraMinutes,
      currentDurationMinutes,
      newDurationMinutes,
      currentEndTime,
      newEndTime,
      newSessionDueAtIso,
      currentPrice,
      additionalPrice,
      newTotalPrice,
      resolution: {
        kind: "clear",
        summary: `Therapist and room are available until ${formatTime12h(newEndTime)}. Checkout balance will update automatically (+₱${additionalPrice.toFixed(2)}).`,
      },
    };
  }

  if (therapistConflicts.length > 1) {
    return {
      ok: false,
      error: "Multiple upcoming bookings conflict with this extension.",
      bookingId: booking.id,
      extraMinutes,
      currentDurationMinutes,
      newDurationMinutes,
      currentEndTime,
      newEndTime,
      newSessionDueAtIso,
      currentPrice,
      additionalPrice,
      newTotalPrice,
      resolution: {
        kind: "blocked",
        reason: `This extension overlaps ${therapistConflicts.length} upcoming bookings for this therapist.`,
      },
    };
  }

  // Exactly 1 conflicting upcoming booking -> Run Domino Auto-Swap Finder using our FCFS Engine!
  const nextBooking = therapistConflicts[0]!;
  const nextMeta =
    nextBooking.metadata &&
    typeof nextBooking.metadata === "object" &&
    !Array.isArray(nextBooking.metadata)
      ? (nextBooking.metadata as Record<string, unknown>)
      : {};
  const provenance =
    nextMeta._therapist_provenance &&
    typeof nextMeta._therapist_provenance === "object"
      ? (nextMeta._therapist_provenance as Record<string, unknown>)
      : {};
  const dbSelectionSource = (nextBooking as { therapist_selection_source?: unknown })
    .therapist_selection_source;
  const wasCustomerRequested =
    dbSelectionSource === "customer_selected" ||
    provenance.therapist_selection_source === "customer_selected";
  const nextCustRel = Array.isArray(nextBooking.customers)
    ? nextBooking.customers[0]
    : nextBooking.customers;
  const nextCustomerName = nextCustRel?.full_name ?? "Next Guest";
  const nextDuration =
    typeof nextMeta.duration_minutes === "number" && nextMeta.duration_minutes > 0
      ? nextMeta.duration_minutes
      : Math.max(30, timeToMinutes(nextBooking.end_time ?? nextBooking.start_time) - timeToMinutes(nextBooking.start_time));

  if (!nextBooking.service_id) {
    return {
      ok: false,
      error: "Conflicting booking has no service ID for auto-swap.",
      bookingId: booking.id,
      extraMinutes,
      currentDurationMinutes,
      newDurationMinutes,
      currentEndTime,
      newEndTime,
      newSessionDueAtIso,
      currentPrice,
      additionalPrice,
      newTotalPrice,
      resolution: {
        kind: "blocked",
        reason: `Therapist has an upcoming booking at ${formatTime12h(nextBooking.start_time)} (${nextCustomerName}).`,
      },
    };
  }

  const nextAvailability = await resolveExactCrmBookingTime({
    branchId: booking.branch_id,
    serviceIds: [nextBooking.service_id],
    selectedDurationMinutes: [nextDuration],
    date: booking.booking_date,
    startTime: nextBooking.start_time,
    bookingMode: "walkin",
    deliveryType: nextBooking.delivery_type === "home_service" ? "home_service" : "in_spa",
  });

  const replacement = nextAvailability.providers.find(
    (p) => p.selectable && p.staffId !== booking.staff_id
  );

  if (!replacement) {
    return {
      ok: false,
      error: "No replacement therapist available for the next booking.",
      bookingId: booking.id,
      extraMinutes,
      currentDurationMinutes,
      newDurationMinutes,
      currentEndTime,
      newEndTime,
      newSessionDueAtIso,
      currentPrice,
      additionalPrice,
      newTotalPrice,
      resolution: {
        kind: "blocked",
        reason: `Therapist is booked at ${formatTime12h(nextBooking.start_time)} for ${nextCustomerName}, and no other qualified therapist is free to take over that appointment.`,
      },
    };
  }

  return {
    ok: true,
    bookingId: booking.id,
    extraMinutes,
    currentDurationMinutes,
    newDurationMinutes,
    currentEndTime,
    newEndTime,
    newSessionDueAtIso,
    currentPrice,
    additionalPrice,
    newTotalPrice,
    resolution: {
      kind: "domino_auto_swap",
      conflictingBookingId: nextBooking.id,
      conflictingCustomerName: nextCustomerName,
      conflictingStartTime: formatTime12h(nextBooking.start_time),
      replacementStaffId: replacement.staffId,
      replacementStaffName: replacement.fullName,
      replacementStatusLabel: replacement.statusLabel,
      wasCustomerRequested,
      summary: wasCustomerRequested
        ? `Note: ${nextCustomerName} (${formatTime12h(nextBooking.start_time)}) requested this therapist, but ${replacement.fullName} (${replacement.statusLabel}) can cover if approved.`
        : `Smart Auto-Swap Ready: ${nextCustomerName}'s ${formatTime12h(nextBooking.start_time)} appointment ("Any Therapist") will automatically move to ${replacement.fullName} (${replacement.statusLabel}).`,
    },
  };
}

export async function commitSessionExtensionAction(input: {
  bookingId: string;
  extraMinutes: number;
}): Promise<CommitSessionExtensionResult> {
  const preview = await previewSessionExtensionAction(input);
  if (!preview.ok || preview.resolution.kind === "blocked") {
    return {
      ok: false,
      message:
        preview.resolution.kind === "blocked"
          ? preview.resolution.reason
          : preview.error ?? "Could not extend session.",
    };
  }

  const operator = await getCrmOperator();
  if (!operator) {
    return { ok: false, message: "Unauthorized." };
  }

  const admin = createAdminClient();
  const { data: booking } = await admin
    .from("bookings")
    .select(
      "id, order_id, branch_id, booking_date, staff_id, end_time, session_due_at, payment_status, amount_paid, metadata, customers(full_name)"
    )
    .eq("id", input.bookingId)
    .maybeSingle();

  if (!booking) {
    return { ok: false, message: "Booking not found." };
  }
  if (operator.system_role !== "owner" && booking.branch_id !== operator.branch_id) {
    return { ok: false, message: "Unauthorized to modify bookings for another branch." };
  }

  let swappedBookingId: string | null = null;
  let swappedToStaffName: string | null = null;

  const swap =
    preview.resolution.kind === "domino_auto_swap" ? preview.resolution : null;

  const currentMeta =
    booking.metadata && typeof booking.metadata === "object" && !Array.isArray(booking.metadata)
      ? (booking.metadata as Record<string, unknown>)
      : {};
  const existingExtensions = Array.isArray(currentMeta.session_extensions)
    ? currentMeta.session_extensions
    : [];
  const nextPaymentStatus =
    booking.payment_status === "paid" && preview.additionalPrice > 0
      ? "pending"
      : booking.payment_status;

  // Prefer single atomic DB transaction (locks booking_orders + bookings + order_payable_items)
  const rpcResult = await (
    admin as unknown as {
      rpc?: (
        fn: string,
        args: Record<string, unknown>
      ) => Promise<{ data: unknown; error: { message?: string } | null }>;
    }
  ).rpc?.("commit_ops_session_extension_atomic", {
    p_booking_id: booking.id,
    p_branch_id: booking.branch_id,
    p_operator_staff_id: operator.id,
    p_extra_minutes: preview.extraMinutes,
    p_additional_price: roundPhpPrice(preview.additionalPrice),
    p_expected_end_time: booking.end_time,
    p_new_end_time: preview.newEndTime,
    p_new_due_at: preview.newSessionDueAtIso,
    p_new_duration_minutes: preview.newDurationMinutes,
    p_new_total_price: preview.newTotalPrice,
    p_swap_booking_id: swap?.conflictingBookingId ?? null,
    p_swap_staff_id: swap?.replacementStaffId ?? null,
  });

  if (rpcResult?.error) {
    const msg = rpcResult.error.message ?? "";
    if (msg.includes("CONCURRENT_MODIFICATION")) {
      return {
        ok: false,
        message: "Booking schedule changed concurrently. Refresh and retry if an extension is still needed.",
      };
    }
    if (msg.includes("SWAP_BOOKING_NOT_FOUND")) {
      return { ok: false, message: "Conflicting booking was not found in this branch." };
    }
    // Fall back only when the atomic RPC is absent in partial mock/local test harnesses
    if (!msg.includes("Could not find the function") && !msg.includes("does not exist")) {
      return { ok: false, message: "Could not save session extension." };
    }
  }

  if (rpcResult && !rpcResult.error && rpcResult.data) {
    if (swap) {
      swappedBookingId = swap.conflictingBookingId;
      swappedToStaffName = swap.replacementStaffName;
    }
  } else {
    let swapRollbackState: {
      staffId: string | null;
      therapistSelectionSource: string | null;
      metadata: Json;
    } | null = null;

    if (swap) {
      const { data: conflictingRow } = await admin
        .from("bookings")
        .select("id, staff_id, therapist_selection_source, branch_id, metadata")
        .eq("id", swap.conflictingBookingId)
        .eq("branch_id", booking.branch_id)
        .maybeSingle();

      if (!conflictingRow) {
        return { ok: false, message: "Conflicting booking was not found in this branch." };
      }

      const conflictMeta =
        conflictingRow.metadata &&
        typeof conflictingRow.metadata === "object" &&
        !Array.isArray(conflictingRow.metadata)
          ? (conflictingRow.metadata as Record<string, unknown>)
          : {};

      swapRollbackState = {
        staffId: conflictingRow.staff_id ?? null,
        therapistSelectionSource:
          (conflictingRow as { therapist_selection_source?: string | null })
            .therapist_selection_source ?? null,
        metadata: conflictingRow.metadata,
      };

      const { error: swapErr } = await admin
        .from("bookings")
        .update({
          staff_id: swap.replacementStaffId,
          therapist_selection_source: "front_desk_selected",
          metadata: {
            ...conflictMeta,
            domino_reassigned_at: new Date().toISOString(),
            domino_reassigned_by: operator.id,
            domino_reassigned_reason: `Auto-reassigned to accommodate +${preview.extraMinutes}m session extension on prior booking`,
          } as Json,
        })
        .eq("id", swap.conflictingBookingId)
        .eq("branch_id", booking.branch_id);

      if (swapErr) {
        return {
          ok: false,
          message: "Could not reassign the overlapping upcoming booking. Please try again.",
        };
      }

      swappedBookingId = swap.conflictingBookingId;
      swappedToStaffName = swap.replacementStaffName;
    }

    const rollbackSwap = async (): Promise<boolean> => {
      if (!swappedBookingId || !swapRollbackState) return true;
      const { error: swapRollbackError } = await admin
        .from("bookings")
        .update({
          staff_id: swapRollbackState.staffId as never,
          ...(swapRollbackState.therapistSelectionSource
            ? { therapist_selection_source: swapRollbackState.therapistSelectionSource }
            : {}),
          metadata: swapRollbackState.metadata,
        })
        .eq("id", swappedBookingId)
        .eq("branch_id", booking.branch_id);
      if (swapRollbackError) {
        logError("session_extension_rollback_swap_failed", {
          bookingId: booking.id,
          swappedBookingId,
          error: swapRollbackError.message,
        });
        return false;
      }
      return true;
    };

    const updatedMeta: Record<string, unknown> = {
      ...currentMeta,
      duration_minutes: preview.newDurationMinutes,
      price_paid: preview.newTotalPrice,
      session_extensions: [
        ...existingExtensions,
        {
          added_minutes: preview.extraMinutes,
          additional_price: preview.additionalPrice,
          previous_end_time: preview.currentEndTime,
          new_end_time: preview.newEndTime,
          extended_at: new Date().toISOString(),
          extended_by: operator.id,
          swapped_booking_id: swappedBookingId,
        },
      ],
    };

    const { data: updatedBookingRows, error: updateError } = await admin
      .from("bookings")
      .update({
        end_time: preview.newEndTime,
        ...(preview.newSessionDueAtIso ? { session_due_at: preview.newSessionDueAtIso } : {}),
        payment_status: nextPaymentStatus,
        metadata: updatedMeta as Json,
      })
      .eq("id", booking.id)
      .eq("branch_id", booking.branch_id)
      .eq("end_time", booking.end_time)
      .select("id");

    if (updateError) {
      const swapOk = await rollbackSwap();
      return {
        ok: false,
        message: swapOk
          ? "Could not save session extension."
          : "Could not save session extension and compensating swap rollback failed; verify therapist assignments manually.",
      };
    }

    if (!Array.isArray(updatedBookingRows) || updatedBookingRows.length === 0) {
      const swapOk = await rollbackSwap();
      return {
        ok: false,
        message: swapOk
          ? "Booking schedule changed concurrently. Refresh and retry if an extension is still needed."
          : "Booking schedule changed concurrently and compensating swap rollback failed; verify therapist assignments manually.",
      };
    }

    if (booking.order_id && preview.additionalPrice > 0) {
      const rollbackBooking = async (): Promise<boolean> => {
        const { error: bookingRollbackError } = await admin
          .from("bookings")
          .update({
            end_time: booking.end_time,
            session_due_at: booking.session_due_at,
            payment_status: booking.payment_status,
            metadata: booking.metadata,
          })
          .eq("id", booking.id)
          .eq("branch_id", booking.branch_id);
        if (bookingRollbackError) {
          logError("session_extension_rollback_booking_failed", {
            bookingId: booking.id,
            orderId: booking.order_id,
            error: bookingRollbackError.message,
          });
        }
        const swapOk = await rollbackSwap();
        return !bookingRollbackError && swapOk;
      };

      const { data: orderRow } = await admin
        .from("booking_orders")
        .select("id, metadata")
        .eq("id", booking.order_id)
        .maybeSingle();

      if (orderRow) {
        const orderMeta =
          orderRow.metadata &&
          typeof orderRow.metadata === "object" &&
          !Array.isArray(orderRow.metadata)
            ? (orderRow.metadata as Record<string, unknown>)
            : {};
        const oldOrderTotal = Number(orderMeta.total_amount ?? preview.currentPrice);
        const oldSubtotal = Number(orderMeta.subtotal_amount ?? preview.currentPrice);

        const { error: orderErr } = await admin
          .from("booking_orders")
          .update({
            metadata: {
              ...orderMeta,
              total_amount: roundPhpPrice(oldOrderTotal + preview.additionalPrice),
              subtotal_amount: roundPhpPrice(oldSubtotal + preview.additionalPrice),
              payment_received: false,
            } as Json,
          })
          .eq("id", orderRow.id)
          .eq("branch_id", booking.branch_id);
        if (orderErr) {
          const rbOk = await rollbackBooking();
          return {
            ok: false,
            message: rbOk
              ? "Could not synchronize order total for session extension."
              : "Could not synchronize order total and compensating rollback failed; reconcile booking and order totals manually.",
          };
        }

        const { data: existingPayables, error: payablesErr } = await admin
          .from("order_payable_items")
          .select("id, sequence")
          .eq("order_id", orderRow.id)
          .order("sequence", { ascending: false });

        if (payablesErr) {
          const { error: orderRollbackErr } = await admin
            .from("booking_orders")
            .update({ metadata: orderRow.metadata })
            .eq("id", orderRow.id)
            .eq("branch_id", booking.branch_id);
          if (orderRollbackErr) {
            logError("session_extension_rollback_order_failed", {
              bookingId: booking.id,
              orderId: orderRow.id,
              error: orderRollbackErr.message,
            });
          }
          const bookingRbOk = await rollbackBooking();
          return {
            ok: false,
            message:
              !orderRollbackErr && bookingRbOk
                ? "Could not synchronize order payable items for session extension."
                : "Could not synchronize order payable items and compensating rollback failed; reconcile booking and order totals manually.",
          };
        }

        if (existingPayables && existingPayables.length > 0) {
          const nextSequence =
            Math.max(0, ...existingPayables.map((row) => Number(row.sequence ?? 0))) + 1;
          const actorId =
            operator.id === "00000000-0000-0000-0000-000000000000" ? null : operator.id;
          const { error: payableInsertErr } = await admin
            .from("order_payable_items")
            .insert({
              order_id: orderRow.id,
              booking_id: booking.id,
              charge_type: "surcharge",
              description: `Session extension (+${preview.extraMinutes} min)`,
              amount: roundPhpPrice(preview.additionalPrice),
              currency: "PHP",
              sequence: nextSequence,
              source_type: "service_continuation",
              source_id: booking.id,
              created_by: actorId,
            });

          if (payableInsertErr) {
            const { error: orderRollbackErr } = await admin
              .from("booking_orders")
              .update({ metadata: orderRow.metadata })
              .eq("id", orderRow.id)
              .eq("branch_id", booking.branch_id);
            if (orderRollbackErr) {
              logError("session_extension_rollback_order_failed", {
                bookingId: booking.id,
                orderId: orderRow.id,
                error: orderRollbackErr.message,
              });
            }
            const bookingRbOk = await rollbackBooking();
            return {
              ok: false,
              message:
                !orderRollbackErr && bookingRbOk
                  ? "Could not append session extension charge to order payables."
                  : "Could not append session extension charge to order payables and compensating rollback failed; reconcile booking and order totals manually.",
            };
          }
        }
      }
    }
  }

  if (swappedBookingId && preview.resolution.kind === "domino_auto_swap") {
    const swap = preview.resolution;
    void createOrUpdateNotification({
      branchId: booking.branch_id,
      targetWorkspace: "staff",
      recipientStaffId: swap.replacementStaffId,
      actorStaffId: operator.id,
      type: "booking_reassigned",
      title: `New Assigned Appointment at ${swap.conflictingStartTime}`,
      body: `You have been assigned ${swap.conflictingCustomerName}'s ${swap.conflictingStartTime} appointment (covering for an extended session).`,
      entityType: "booking",
      entityId: swap.conflictingBookingId,
      actionHref: "/staff-portal/schedule",
      priority: "high",
      requiresAction: false,
      dedupeKey: `domino-swap:${swap.conflictingBookingId}:${Date.now()}`,
    });
  }

  // 4. Notify the active therapist via Web Push that their session was extended
  if (booking.staff_id) {
    const custRel = Array.isArray(booking.customers) ? booking.customers[0] : booking.customers;
    const custName = custRel?.full_name ?? "Guest";
    void createOrUpdateNotification({
      branchId: booking.branch_id,
      targetWorkspace: "staff",
      recipientStaffId: booking.staff_id,
      actorStaffId: operator.id,
      type: "booking_status_changed",
      title: `Session Extended +${preview.extraMinutes} min`,
      body: `${custName}'s session has been extended by +${preview.extraMinutes} min (new finish time: ${formatTime12h(preview.newEndTime)}).`,
      entityType: "booking",
      entityId: booking.id,
      actionHref: "/staff-portal",
      priority: "high",
      requiresAction: false,
      dedupeKey: `session-ext:${booking.id}:${Date.now()}`,
    });
  }

  revalidateOperationalBookingSurfaces(booking.branch_id);
  scheduleBranchOptimizationReevaluation({
    branchId: booking.branch_id,
    date: booking.booking_date,
    reason: "session_extended",
    actorStaffId: operator.id,
  });
  revalidatePath("/crm/today");
  revalidatePath("/crm/bookings");
  revalidatePath("/crm/cash-flow");

  return {
    ok: true,
    message: swappedToStaffName
      ? `Extended +${preview.extraMinutes}m (+₱${preview.additionalPrice.toFixed(2)}) and auto-moved next booking to ${swappedToStaffName}!`
      : `Session extended by +${preview.extraMinutes}m (+₱${preview.additionalPrice.toFixed(2)})! Checkout total updated automatically.`,
    newEndTime: preview.newEndTime,
    newSessionDueAtIso: preview.newSessionDueAtIso,
    newDurationMinutes: preview.newDurationMinutes,
    additionalPrice: preview.additionalPrice,
    newTotalPrice: preview.newTotalPrice,
    swappedBookingId,
    swappedToStaffName,
  };
}

