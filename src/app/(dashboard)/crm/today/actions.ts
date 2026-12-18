"use server";

import { updateBookingStatusAction } from "@/app/(dashboard)/manager/bookings/actions";
import { markBookingConfirmedAction } from "@/app/(dashboard)/crm/bookings/actions";
import type { BookingOperationResult } from "@/lib/bookings/crm-booking-operations";
import { getFrontDeskContext } from "@/lib/queries/crm-context";
import { getBranchBusinessDate } from "@/lib/engine/slot-time";
import {
  getCrmTodayOperationalBookings,
  getCrmTodayOperationalData,
  type CrmTodayOperationalData,
} from "@/lib/queries/crm-today-operational";
import type { CradleFlowBooking } from "@/lib/crm/cradle-flow";

export async function updateWorkQueueBookingStatusAction(
  rawInput: unknown
): Promise<BookingOperationResult> {
  const input = rawInput as { bookingId?: unknown; status?: unknown; notes?: unknown } | null;

  if (input?.status === "confirmed") {
    return markBookingConfirmedAction({
      bookingId: input.bookingId,
      note: typeof input.notes === "string" ? input.notes : undefined,
    });
  }

  return updateBookingStatusAction(rawInput);
}

export async function refreshCrmTodayOperationalDataAction(): Promise<CrmTodayOperationalData> {
  const context = await getFrontDeskContext();
  const date = getBranchBusinessDate();
  return getCrmTodayOperationalData({ branchId: context.branchId, date });
}

export async function refreshCrmTodayCreatedBookingsAction(
  rawInput: unknown
): Promise<CradleFlowBooking[]> {
  const input = rawInput as { bookingIds?: unknown } | null;
  const requestedIds = input?.bookingIds;
  if (!Array.isArray(requestedIds) || requestedIds.length === 0 || requestedIds.length > 100) {
    throw new Error("A valid saved booking selection is required.");
  }
  if (
    requestedIds.some(
      (id) =>
        typeof id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    )
  ) {
    throw new Error("A valid saved booking selection is required.");
  }

  const context = await getFrontDeskContext();
  const date = getBranchBusinessDate();
  return getCrmTodayOperationalBookings({
    branchId: context.branchId,
    bookingIds: [...new Set(requestedIds)],
    date,
  });
}
