"use server";

import { createClient } from "@/lib/supabase/server";
import { getDevBypassLayoutStaff, isDevAuthBypassEnabled } from "@/lib/dev-bypass";
import { canAccessCrmWorkspace } from "@/lib/auth/crm-permissions";
import { logError } from "@/lib/logger";
import { z } from "zod";
import {
  buildRecommendationContext,
  buildDriverRecommendationContext,
  buildProspectiveDriverRecommendationContext,
} from "@/lib/queries/assignment-recommendations";
import { timeToMinutes } from "@/lib/utils/time-format";
import {
  scoreTherapistCandidates,
  scoreDriverCandidates,
  type ScoredStaff,
} from "@/lib/assignments/recommendation-engine";

// ── Validation ─────────────────────────────────────────────────────────────────

const recommendSchema = z.object({
  bookingId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Invalid UUID"),
});

// ── Auth helper ────────────────────────────────────────────────────────────────

type RecCtx =
  | { error: string }
  | {
      supabase: Awaited<ReturnType<typeof createClient>>;
      me: { id: string; branch_id: string; system_role: string };
    };

async function requireRecommendationAccess(): Promise<RecCtx> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not logged in" };

  if (isDevAuthBypassEnabled()) {
    const mock = getDevBypassLayoutStaff();
    return {
      supabase,
      me: {
        id: "00000000-0000-0000-0000-000000000000",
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

  if (!me) return { error: "No active staff record" };
  if (!canAccessCrmWorkspace(me.system_role)) return { error: "Insufficient permissions" };

  return { supabase, me: { id: me.id, branch_id: me.branch_id ?? "", system_role: me.system_role } };
}

// ── Return types ───────────────────────────────────────────────────────────────

export type RecommendationResult = {
  therapists: ScoredStaff[];
  drivers: ScoredStaff[];
};

export type RecommendationActionResult =
  | { success: true; data: RecommendationResult }
  | { success: false; error: string };

// ── Main action ────────────────────────────────────────────────────────────────

export async function getAssignmentRecommendationsAction(
  rawInput: unknown
): Promise<RecommendationActionResult> {
  const parsed = recommendSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await requireRecommendationAccess();
  if ("error" in ctx) return { success: false, error: ctx.error };

  try {
    const { bookingId } = parsed.data;

    // Verify branch scope
    const { data: booking } = await ctx.supabase
      .from("bookings")
      .select("branch_id")
      .eq("id", bookingId)
      .single();

    if (!booking) return { success: false, error: "Booking not found" };

    const isOwner = ctx.me.system_role === "owner";
    if (!isOwner && ctx.me.branch_id !== booking.branch_id) {
      return { success: false, error: "Booking is not in your branch" };
    }

    // Build contexts and score
    const [therapistCtx, driverCtx] = await Promise.all([
      buildRecommendationContext(bookingId),
      buildDriverRecommendationContext(bookingId),
    ]);

    if (!therapistCtx || !driverCtx) {
      return { success: false, error: "Failed to build recommendation context" };
    }

    const therapists = scoreTherapistCandidates(therapistCtx);
    const drivers = scoreDriverCandidates(driverCtx);

    return {
      success: true,
      data: { therapists, drivers },
    };
  } catch (error) {
    logError("Assignment recommendation failed", {
      error: error instanceof Error ? error.message : String(error),
      bookingId: (rawInput as { bookingId?: string })?.bookingId,
    });
    return { success: false, error: "Failed to generate recommendations" };
  }
}

// ── Lightweight action: therapist only ─────────────────────────────────────────

export async function getTherapistRecommendationsAction(
  rawInput: unknown
): Promise<RecommendationActionResult> {
  const parsed = recommendSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await requireRecommendationAccess();
  if ("error" in ctx) return { success: false, error: ctx.error };

  try {
    const { bookingId } = parsed.data;

    const { data: booking } = await ctx.supabase
      .from("bookings")
      .select("branch_id")
      .eq("id", bookingId)
      .single();

    if (!booking) return { success: false, error: "Booking not found" };

    const isOwner = ctx.me.system_role === "owner";
    if (!isOwner && ctx.me.branch_id !== booking.branch_id) {
      return { success: false, error: "Booking is not in your branch" };
    }

    const therapistCtx = await buildRecommendationContext(bookingId);
    if (!therapistCtx) {
      return { success: false, error: "Failed to build recommendation context" };
    }

    const therapists = scoreTherapistCandidates(therapistCtx);
    return { success: true, data: { therapists, drivers: [] } };
  } catch (error) {
    logError("Therapist recommendation failed", {
      error: error instanceof Error ? error.message : String(error),
      bookingId: (rawInput as { bookingId?: string })?.bookingId,
    });
    return { success: false, error: "Failed to generate therapist recommendations" };
  }
}

// ── Lightweight action: driver only ────────────────────────────────────────────

export async function getDriverRecommendationsAction(
  rawInput: unknown
): Promise<RecommendationActionResult> {
  const parsed = recommendSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await requireRecommendationAccess();
  if ("error" in ctx) return { success: false, error: ctx.error };

  try {
    const { bookingId } = parsed.data;

    const { data: booking } = await ctx.supabase
      .from("bookings")
      .select("branch_id, delivery_type, type")
      .eq("id", bookingId)
      .single();

    if (!booking) return { success: false, error: "Booking not found" };

    const isHomeService =
      booking.delivery_type === "home_service" || booking.type === "home_service";
    if (!isHomeService) {
      return { success: false, error: "Driver recommendations are only for home-service bookings" };
    }

    const isOwner = ctx.me.system_role === "owner";
    if (!isOwner && ctx.me.branch_id !== booking.branch_id) {
      return { success: false, error: "Booking is not in your branch" };
    }

    const driverCtx = await buildDriverRecommendationContext(bookingId);
    if (!driverCtx) {
      return { success: false, error: "Failed to build recommendation context" };
    }

    const drivers = scoreDriverCandidates(driverCtx);
    return { success: true, data: { therapists: [], drivers } };
  } catch (error) {
    logError("Driver recommendation failed", {
      error: error instanceof Error ? error.message : String(error),
      bookingId: (rawInput as { bookingId?: string })?.bookingId,
    });
    return { success: false, error: "Failed to generate driver recommendations" };
  }
}

const prospectiveDriverSchema = z.object({
  branchId: z.guid("Invalid branch identifier").optional(),
  bookingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Valid booking date is required"),
  startTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, "Valid start time is required"),
  endTime: z
    .string()
    .regex(/^\d{2}:\d{2}(:\d{2})?$/)
    .optional(),
  durationMinutes: z.number().int().min(15).max(720).optional(),
  travelBufferMins: z.number().int().min(0).max(240).nullable().optional(),
  attendeeCount: z.number().int().min(1).max(12).optional(),
  orderId: z.string().uuid().nullable().optional(),
  excludeBookingId: z.string().uuid().nullable().optional(),
  vehicleJourneyId: z.string().uuid().nullable().optional(),
});

function computeEndTimeFromStartAndDuration(startTime: string, durationMinutes: number): string {
  const startMin = timeToMinutes(startTime) ?? 0;
  const total = (startMin + durationMinutes) % (24 * 60);
  const hh = String(Math.floor(total / 60)).padStart(2, "0");
  const mm = String(total % 60).padStart(2, "0");
  return `${hh}:${mm}:00`;
}

export async function getProspectiveDriverRecommendationsAction(
  rawInput: unknown
): Promise<RecommendationActionResult> {
  const parsed = prospectiveDriverSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }

  const ctx = await requireRecommendationAccess();
  if ("error" in ctx) return { success: false, error: ctx.error };

  try {
    const targetBranchId = parsed.data.branchId ?? ctx.me.branch_id;
    const isOwner = ctx.me.system_role === "owner";
    if (!isOwner && ctx.me.branch_id !== targetBranchId) {
      return { success: false, error: "Cannot load drivers for another branch" };
    }

    const startTime =
      parsed.data.startTime.length === 5 ? `${parsed.data.startTime}:00` : parsed.data.startTime;
    const endTime = parsed.data.endTime
      ? parsed.data.endTime.length === 5
        ? `${parsed.data.endTime}:00`
        : parsed.data.endTime
      : computeEndTimeFromStartAndDuration(startTime, parsed.data.durationMinutes ?? 60);

    const driverCtx = await buildProspectiveDriverRecommendationContext(
      {
        branchId: targetBranchId,
        bookingDate: parsed.data.bookingDate,
        startTime,
        endTime,
        travelBufferMins: parsed.data.travelBufferMins ?? null,
        attendeeCount: parsed.data.attendeeCount ?? 1,
        orderId: parsed.data.orderId ?? null,
        excludeBookingId: parsed.data.excludeBookingId ?? null,
        vehicleJourneyId: parsed.data.vehicleJourneyId ?? null,
      },
      { supabase: ctx.supabase }
    );

    const drivers = scoreDriverCandidates(driverCtx);
    return { success: true, data: { therapists: [], drivers } };
  } catch (error) {
    logError("Prospective driver recommendation failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { success: false, error: "Failed to generate prospective driver recommendations" };
  }
}
