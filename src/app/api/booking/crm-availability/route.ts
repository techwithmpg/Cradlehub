import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { canonicalizeSystemRole } from "@/constants/staff";
import { canAccessCrmWorkspace } from "@/lib/auth/crm-permissions";
import { parseBookingTime } from "@/lib/bookings/booking-clock-time";
import { isDevAuthBypassEnabled } from "@/lib/dev-bypass";
import { getAvailableSlotsMulti } from "@/lib/engine/availability";
import { resolveExactCrmBookingTime } from "@/lib/engine/exact-crm-booking-time";
import { getCrmRoomSummaryAndAlternatives } from "@/lib/optimization/onsite-availability-adapter";
import { validateBranchServiceEligibility } from "@/lib/services/service-catalog";
import { createAdminClient } from "@/lib/supabase/admin";
import { withSharedReads } from "@/lib/supabase/shared-reads";
import { createClient } from "@/lib/supabase/server";
import { serviceLineRequestSchema } from "@/lib/validations/booking";
import { resolveBookingLineQuotes } from "@/lib/services/resolve-booking-line-quotes";

const crmAvailabilitySchema = z.object({
  branchId: z.guid("Invalid branch ID"),
  serviceIds: z.array(z.guid("Invalid service ID")).min(1).max(5),
  serviceLines: z.array(serviceLineRequestSchema).max(5).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
  staffId: z.guid("Invalid staff ID").optional(),
  excludeBookingId: z.guid("Invalid booking ID").optional(),
  bookingMode: z.enum(["walkin", "phone", "home_service", "standard_future"]),
  deliveryType: z.enum(["in_spa", "home_service"]),
  allowPastStartTime: z.boolean().optional(),
  includeDebug: z.boolean().optional(),
});

async function assertCrmAccess(branchId: string) {
  if (isDevAuthBypassEnabled()) return { ok: true as const, role: "owner" };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { ok: false as const, status: 401, error: "Please sign in and try again." };
  }

  const { data: staff } = await supabase
    .from("staff")
    .select("branch_id, system_role")
    .eq("auth_user_id", user.id)
    .eq("is_active", true)
    .is("archived_at", null)
    .is("merged_into_staff_id", null)
    .maybeSingle();

  const role = canonicalizeSystemRole(staff?.system_role ?? "");
  if (!staff || !canAccessCrmWorkspace(role)) {
    return {
      ok: false as const,
      status: 403,
      error: "You do not have permission to check CRM availability.",
    };
  }

  if (role !== "owner" && staff.branch_id !== branchId) {
    return {
      ok: false as const,
      status: 403,
      error: "You can only check availability for your assigned branch.",
    };
  }

  return { ok: true as const, role };
}

/** Only reads, so the therapist, time and room checks share identical database reads. */
export function POST(request: NextRequest) {
  return withSharedReads(() => checkAvailability(request));
}

async function checkAvailability(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const parsed = crmAvailabilitySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid availability request.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const parsedTime = parseBookingTime(parsed.data.time);
  if (!parsedTime.ok) {
    return NextResponse.json(
      { error: parsedTime.error, reasonCode: "invalid_time" },
      { status: 400 }
    );
  }

  try {
    const [access, serviceEligibility, lineQuotes] = await Promise.all([
      assertCrmAccess(parsed.data.branchId),
      validateBranchServiceEligibility({
        branchId: parsed.data.branchId,
        serviceIds: parsed.data.serviceIds,
        audience: "crm",
        deliveryMode: parsed.data.deliveryType,
        useAdminClient: true,
      }),
      resolveBookingLineQuotes({
        branchId: parsed.data.branchId,
        serviceIds: parsed.data.serviceIds,
        serviceLines: parsed.data.serviceLines,
        audience: "crm",
        deliveryMode: parsed.data.deliveryType,
      }),
    ]);

    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }

    let authorizedExcludeBookingId: string | undefined;
    if (parsed.data.excludeBookingId) {
      const admin = createAdminClient();
      const { data: excludedBooking, error: excludeError } = await admin
        .from("bookings")
        .select("id, branch_id, status, booking_progress_status")
        .eq("id", parsed.data.excludeBookingId)
        .maybeSingle();

      if (excludeError) {
        return NextResponse.json(
          { error: "Could not verify the booking being rescheduled." },
          { status: 500 }
        );
      }

      if (!excludedBooking || excludedBooking.branch_id !== parsed.data.branchId) {
        return NextResponse.json(
          {
            error: "You cannot exclude availability for that booking.",
            reasonCode: "invalid_exclude_booking",
          },
          { status: 403 }
        );
      }

      if (
        ["completed", "cancelled", "no_show", "in_progress"].includes(excludedBooking.status) ||
        excludedBooking.booking_progress_status === "completed" ||
        excludedBooking.booking_progress_status === "session_started"
      ) {
        return NextResponse.json(
          {
            error: "This booking can no longer be rescheduled.",
            reasonCode: "booking_not_reschedulable",
          },
          { status: 400 }
        );
      }

      authorizedExcludeBookingId = excludedBooking.id;
    }

    if (!serviceEligibility.ok) {
      return NextResponse.json(
        {
          error:
            "One or more selected services are not available for this booking type at this branch.",
          reasonCode: "service_ineligible",
        },
        { status: 400 }
      );
    }

    const canSeeDebug =
      process.env.NODE_ENV !== "production" ||
      ["owner", "manager", "assistant_manager", "store_manager"].includes(access.role);
    const selectedDurationMinutes = lineQuotes.map((quote) => quote.selectedDurationMinutes);

    // QuickBookingForm only uses `slots` when mode is phone or standard_future
    const needsAlternativeSlots =
      parsed.data.bookingMode === "phone" || parsed.data.bookingMode === "standard_future";

    const [exactAvailability, slots, unifiedInsight] = await Promise.all([
      resolveExactCrmBookingTime({
        branchId: parsed.data.branchId,
        serviceIds: parsed.data.serviceIds,
        selectedDurationMinutes,
        date: parsed.data.date,
        startTime: parsedTime.value.canonicalTime,
        staffId: parsed.data.staffId,
        excludeBookingId: authorizedExcludeBookingId,
        bookingMode: parsed.data.bookingMode,
        deliveryType: parsed.data.deliveryType,
        allowPastStartTime: Boolean(parsed.data.allowPastStartTime),
        includeDebug: Boolean(parsed.data.includeDebug && canSeeDebug),
        openIntake: true,
      }),
      needsAlternativeSlots
        ? getAvailableSlotsMulti({
            branchId: parsed.data.branchId,
            serviceIds: parsed.data.serviceIds,
            selectedDurationMinutes,
            date: parsed.data.date,
            deliveryMode: parsed.data.deliveryType,
            excludeBookingId: authorizedExcludeBookingId,
            requireStaffServiceAssignment: parsed.data.deliveryType === "home_service",
            allowStaffTypeFallbackAlongsideAssignments: parsed.data.deliveryType !== "home_service",
          })
        : Promise.resolve([]),
      getCrmRoomSummaryAndAlternatives({
        branchId: parsed.data.branchId,
        date: parsed.data.date,
        serviceIds: parsed.data.serviceIds,
        durationsMinutes: selectedDurationMinutes,
        requestedStartTime: parsedTime.value.canonicalTime,
        deliveryType: parsed.data.deliveryType,
        preferredStaffId: parsed.data.staffId,
        excludeBookingId: authorizedExcludeBookingId,
        findAlternatives: true,
      }).catch(() => ({ roomSummary: null, alternatives: [] })),
    ]);

    // Full rooms never stop CRM intake: the booking is saved and the room arranged later.
    const roomsFull =
      parsed.data.deliveryType === "in_spa" &&
      Boolean(unifiedInsight.roomSummary?.enforced) &&
      (unifiedInsight.roomSummary?.availableRooms ?? 0) <= 0;

    return NextResponse.json({
      ...exactAvailability,
      ...(roomsFull
        ? {
            warning: [
              exactAvailability.warning,
              "All rooms are taken at this time. You can still save and arrange a room later.",
            ]
              .filter(Boolean)
              .join(" "),
          }
        : {}),
      slots,
      roomSummary: unifiedInsight.roomSummary,
      nextBestAlternatives: unifiedInsight.alternatives,
    });
  } catch (error) {
    console.error("[CRM_AVAILABILITY] exact-time resolution failed", error);
    return NextResponse.json({ error: "Could not load exact CRM availability." }, { status: 500 });
  }
}
