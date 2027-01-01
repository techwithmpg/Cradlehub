import type { BookingEntityDelta } from "./entity-delta-bus";

type ShownBooking = {
  booking_date?: string | null;
  staff_id?: string | null;
  driver_id?: string | null;
  resource_id?: string | null;
};

/**
 * True when a booking change cannot be drawn from the event alone: a new therapist,
 * driver or room arrives without its name, and a booking that moves onto or off the
 * shown day is not in the list, or no longer belongs there.
 */
export function bookingDeltaNeedsRefetch(
  shown: ShownBooking | undefined,
  delta: BookingEntityDelta,
  shownDate: string | undefined
): boolean {
  if (!shown) {
    return (
      shownDate !== undefined &&
      delta.bookingDate === shownDate &&
      delta.status !== "cancelled" &&
      delta.status !== "no_show"
    );
  }
  const unnamed = (
    next: string | null | undefined,
    current: string | null | undefined,
    name: string | null | undefined
  ) => Boolean(next) && next !== (current ?? null) && !name;
  return (
    (delta.bookingDate !== undefined && delta.bookingDate !== shown.booking_date) ||
    unnamed(delta.staffId, shown.staff_id, delta.staffName) ||
    unnamed(delta.driverId, shown.driver_id, delta.driverName) ||
    unnamed(delta.resourceId, shown.resource_id, delta.resourceName)
  );
}
