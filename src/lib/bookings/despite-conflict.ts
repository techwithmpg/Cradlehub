import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";

type RpcError = { message: string; code?: string; details?: string | null };
type RpcResult<T> = { data: T | null; error: RpcError | null };

/**
 * The database refuses overlapping bookings. CRM staff may save them on purpose,
 * so each of these functions has a "_despite_conflict" twin that skips only the
 * overlap check (supabase/migrations/20270101150000_crm_open_booking_intake.sql).
 */
const CONFLICTS = [
  "BOOKING_STAFF_TIME_CONFLICT",
  "BOOKING_RESOURCE_TIME_CONFLICT",
  "BOOKING_BED_TIME_CONFLICT",
  "BOOKING_BED_NO_VERIFIED_SPACE",
  "BOOKING_BED_LEGACY_ASSIGNMENT_REQUIRED",
  // Raised only when CRM confirms an online request:
  "BOOKING_ROOM_CAPACITY_UNAVAILABLE",
  "BOOKING_STAFF_NOT_QUALIFIED",
  "BOOKING_STAFF_SCHEDULE_UNAVAILABLE",
];

type OpenIntakeFunction =
  | "create_inhouse_order_with_payment_atomic"
  | "confirm_crm_booking_request_atomic"
  | "revise_crm_booking_atomic"
  | "confirm_online_booking_order_atomic";

export function isBookingConflict(error: { message?: string } | null | undefined): boolean {
  return CONFLICTS.some((code) => error?.message?.includes(code));
}

/**
 * Runs a booking write normally first. Only if the database reports a conflict is it
 * repeated through the twin, so an ordinary booking keeps every existing safeguard.
 * Each attempt is one transaction, so the refused one leaves nothing behind.
 */
export async function saveDespiteConflict<T>(
  name: OpenIntakeFunction,
  args: Record<string, unknown>
): Promise<RpcResult<T> & { overrodeConflict: boolean }> {
  const admin = createAdminClient() as unknown as {
    rpc: (name: string, args: Record<string, unknown>) => Promise<RpcResult<T>>;
  };
  const first = await admin.rpc(name, args);
  if (!isBookingConflict(first.error)) return { ...first, overrodeConflict: false };

  const second = await admin.rpc(name.replace(/_atomic$/, "_despite_conflict"), args);
  // PGRST202: the database update has not been applied yet, so report the real conflict.
  if (second.error?.code === "PGRST202") return { ...first, overrodeConflict: false };
  return { ...second, overrodeConflict: !second.error };
}
