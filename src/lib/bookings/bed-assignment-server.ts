import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/types/supabase";
import type { CrmBookingActionRow } from "@/lib/bookings/crm-booking-operations";
import { createAdminClient } from "@/lib/supabase/admin";
import { bookingBlocksAvailability } from "@/lib/bookings/hold-status";
import { logError } from "@/lib/logger";
import {
  bookingBedOptionsSchema,
  type BookingBedOption,
} from "@/lib/bookings/bed-assignment-contract";
import { z } from "zod";

// Narrow extension for the two newly verified database functions.
// Do not overwrite the existing generated database types.
type BedDatabase = Omit<Database, "public"> & {
  public: Omit<Database["public"], "Functions"> & {
    Functions: Database["public"]["Functions"] & {
      get_booking_bed_options: {
        Args: { p_booking_id: string };
        Returns: Json;
      };
      assign_booking_bed: {
        Args: {
          p_booking_id: string;
          p_branch_id: string;
          p_resource_id: string;
          p_bed_id: string;
          p_expected_updated_at: string;
        };
        Returns: Json;
      };
    };
  };
};

type AdminClient = ReturnType<typeof createAdminClient>;

function bedClient(admin: AdminClient) {
  return admin as unknown as SupabaseClient<BedDatabase>;
}

type BedState =
  | {
      ok: true;
      updatedAt: string;
      options: BookingBedOption[];
    }
  | {
      ok: false;
      error: string;
    };

export async function readBookingBeds(
  admin: AdminClient,
  booking: CrmBookingActionRow
): Promise<BedState> {
  const fail = (error: string): BedState => ({ ok: false, error });

  try {
    const snapshot = await admin
      .from("bookings")
      .select("id,branch_id,booking_date,start_time,end_time,status,resource_id,updated_at,hold_expires_at")
      .eq("id", booking.id)
      .eq("branch_id", booking.branch_id)
      .maybeSingle();

    if (snapshot.error || !snapshot.data) {
      return fail("Could not verify the current booking.");
    }

    const row = snapshot.data;

    if (
      row.booking_date !== booking.booking_date ||
      row.start_time !== booking.start_time ||
      row.end_time !== booking.end_time ||
      row.resource_id !== booking.resource_id ||
      row.status !== booking.status
    ) {
      return fail("Booking changed. Refresh before assigning a bed.");
    }

    if (
      ["completed", "cancelled", "no_show", "expired"].includes(row.status) ||
      !bookingBlocksAvailability(row)
    ) {
      return fail("This booking is no longer eligible for bed assignment.");
    }

    const result = await bedClient(admin).rpc(
      "get_booking_bed_options",
      { p_booking_id: booking.id }
    );

    if (result.error) {
      logError("crm.bed_options_failed", {
        bookingId: booking.id,
        error: result.error,
      });

      return fail("Bed availability could not be verified.");
    }

    const parsed = bookingBedOptionsSchema.safeParse(result.data);

    if (!parsed.success) {
      return fail("The bed availability response was invalid.");
    }

    const latest = await admin
      .from("bookings")
      .select("updated_at")
      .eq("id", booking.id)
      .eq("branch_id", booking.branch_id)
      .maybeSingle();

    if (
      latest.error ||
      !latest.data ||
      latest.data.updated_at !== row.updated_at
    ) {
      return fail("Booking changed. Refresh before assigning a bed.");
    }

    return {
      ok: true,
      updatedAt: row.updated_at,
      options: parsed.data,
    };
  } catch (error) {
    logError("crm.bed_options_unavailable", {
      bookingId: booking.id,
      error,
    });

    return fail("Could not verify treatment bed availability.");
  }
}

const savedBedSchema = z.object({
  ok: z.literal(true),
  bookingId: z.guid(),
  resourceId: z.guid(),
  bedId: z.guid(),
});

const failedBedSchema = z.object({
  ok: z.literal(false),
  code: z.string(),
});

export async function confirmBookingBed(
  admin: AdminClient,
  input: {
    bookingId: string;
    branchId: string;
    resourceId: string;
    bedId: string;
    updatedAt: string;
  }
): Promise<{ success: boolean; error?: string }> {
  const result = await bedClient(admin).rpc(
    "assign_booking_bed",
    {
      p_booking_id: input.bookingId,
      p_branch_id: input.branchId,
      p_resource_id: input.resourceId,
      p_bed_id: input.bedId,
      p_expected_updated_at: input.updatedAt,
    }
  );

  if (result.error) {
    logError("crm.bed_assignment_failed", {
      bookingId: input.bookingId,
      resourceId: input.resourceId,
      error: result.error,
    });

    const message = result.error.message ?? "";

    if (message.includes("BOOKING_BED_LEGACY_ASSIGNMENT_REQUIRED")) {
      return {
        success: false,
        error: "An existing room booking has no verified bed assignment.",
      };
    }

    if (result.error.code === "23P01") {
      return {
        success: false,
        error: "This treatment space is no longer available. Select another bed.",
      };
    }

    return {
      success: false,
      error: "Bed assignment could not be saved.",
    };
  }

  const saved = savedBedSchema.safeParse(result.data);

  if (
    saved.success &&
    saved.data.bookingId === input.bookingId &&
    saved.data.resourceId === input.resourceId &&
    saved.data.bedId === input.bedId
  ) {
    return { success: true };
  }

  const failed = failedBedSchema.safeParse(result.data);

  return {
    success: false,
    error: failed.success && failed.data.code === "booking_changed"
      ? "Another update changed this booking. Refresh and try again."
      : "The selected bed could not be confirmed.",
  };
}
