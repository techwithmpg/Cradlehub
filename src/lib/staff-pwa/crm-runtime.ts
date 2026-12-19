import "server-only";

import { canManageBookings } from "@/lib/auth/crm-permissions";
import { CRM_OPERATIONAL_BOOKING_STATUSES } from "@/lib/bookings/crm-booking-status";
import { getProviderBusinessDate } from "./provider-date";
import { getStaffPwaContext } from "./staff-context";
import type { CrmMobileBooking } from "./crm-model";
import type { WorkBooking } from "./work-model";

const MAX_BOOKINGS = 120;

export type CrmMobileBookingRow = WorkBooking & {
  customers: { full_name: string | null } | { full_name: string | null }[] | null;
  services: { name: string | null } | { name: string | null }[] | null;
};

export type CrmMobileBookingResult = {
  data: CrmMobileBookingRow[] | null;
  error: { message: string } | null;
};

export type CrmMobileSharedSource = {
  context: Awaited<ReturnType<typeof getStaffPwaContext>>;
  date: string;
  bookingResult: PromiseLike<CrmMobileBookingResult>;
};

export type CrmMobileRuntime = {
  date: string;
  canViewBookings: boolean;
  bookings: CrmMobileBooking[];
  bookingError: string | null;
  truncated: boolean;
};

function firstRelation<T>(value: T | T[] | null): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

/**
 * Resolves identity/date once and exposes one booking query to the CRM home and
 * work projections. The query is still constrained by the authenticated staff
 * context and remains request-local.
 */
export async function getCrmMobileSharedSource(): Promise<CrmMobileSharedSource> {
  const context = await getStaffPwaContext();
  const { db, staff, group } = context;
  const date = group === "crm_general" ? await getProviderBusinessDate(staff.branch_id) : "";
  const canViewBookings = group === "crm_general" && canManageBookings(staff.system_role);
  const end = date ? new Date(`${date}T12:00:00Z`) : null;
  end?.setUTCDate(end.getUTCDate() + 14);
  const endDate = end?.toISOString().slice(0, 10) ?? "";

  const bookingResult = canViewBookings
    ? (db
        .from("bookings")
        .select(
          "id, branch_id, booking_date, start_time, status, payment_status, booking_progress_status, delivery_type, staff_id, driver_id, metadata, customers(full_name), services(name)"
        )
        .eq("branch_id", staff.branch_id)
        .gte("booking_date", date)
        .lte("booking_date", endDate)
        .in("status", [...CRM_OPERATIONAL_BOOKING_STATUSES, "completed"])
        .order("booking_date")
        .order("start_time")
        .limit(MAX_BOOKINGS + 1) as PromiseLike<CrmMobileBookingResult>)
    : Promise.resolve({ data: [], error: null });

  return { context, date, bookingResult };
}

/** A bounded read-only view. Authorization and branch come from the active server session. */
export async function getCrmMobileRuntime(
  sharedSource?: PromiseLike<CrmMobileSharedSource>
): Promise<CrmMobileRuntime> {
  const { context, date, bookingResult } = await (sharedSource ?? getCrmMobileSharedSource());
  const { staff, group } = context;
  if (group !== "crm_general") throw new Error("CRM mobile access denied.");
  const canViewBookings = canManageBookings(staff.system_role);
  if (!canViewBookings) {
    return { date, canViewBookings, bookings: [], bookingError: null, truncated: false };
  }

  const { data, error } = await bookingResult;
  if (error) {
    return {
      date,
      canViewBookings,
      bookings: [],
      bookingError: "Booking schedule could not be loaded. Refresh when your connection returns.",
      truncated: false,
    };
  }

  const scoped = (data ?? []).filter((row) => row.branch_id === staff.branch_id);
  return {
    date,
    canViewBookings,
    bookings: scoped.slice(0, MAX_BOOKINGS).map((row) => ({
      id: row.id,
      branchId: row.branch_id,
      date: row.booking_date,
      time: row.start_time,
      status: row.status,
      progress: row.booking_progress_status,
      deliveryType: row.delivery_type,
      customerName: firstRelation(row.customers)?.full_name?.trim() || "Customer",
      serviceName: firstRelation(row.services)?.name?.trim() || "Service",
    })),
    bookingError: null,
    truncated: scoped.length > MAX_BOOKINGS,
  };
}
