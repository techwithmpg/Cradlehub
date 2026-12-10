import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import {
  PENDING_CRM_BOOKING_STATUS,
  PENDING_CRM_SNAPSHOT_LIMIT,
  type PendingCrmBooking,
} from "@/lib/notifications/pending-booking-policy";

type AdminClient = ReturnType<typeof createAdminClient>;
type Relation<T> = T | T[] | null;
type Row = {
  id: string;
  booking_date: string;
  start_time: string;
  created_at: string;
  customers: Relation<{ full_name: string | null }>;
  services: Relation<{ name: string | null }>;
};
function first<T>(relation: Relation<T>): T | null {
  return Array.isArray(relation) ? (relation[0] ?? null) : relation;
}

/**
 * The bookings table remains the ONLY authority; notifications never decide
 * what is pending. Count is exact even when the detail sample is bounded.
 * Include old overnight requests, not just the current business date.
 */
export async function readPendingCrmBookings(input: {
  branchId: string;
  admin?: AdminClient;
}): Promise<{ count: number; first: PendingCrmBooking | null }> {
  const admin = input.admin ?? createAdminClient();
  const { data, count, error } = await admin
    .from("bookings")
    .select("id, booking_date, start_time, created_at, customers(full_name), services(name)", {
      count: "exact",
    })
    .eq("branch_id", input.branchId)
    .eq("status", PENDING_CRM_BOOKING_STATUS)
    .order("booking_date", { ascending: true })
    .order("start_time", { ascending: true })
    .limit(PENDING_CRM_SNAPSHOT_LIMIT);
  if (error) throw new Error("Pending booking queue could not be loaded.");
  if (count === null || count === undefined) {
    throw new Error("Pending booking count was not returned.");
  }
  const rows = (data ?? []) as Row[];
  const row = rows[0];
  if (count > 0 && !row) throw new Error("Pending booking count and detail were inconsistent.");
  return {
    count,
    first: row
      ? {
          id: row.id,
          bookingDate: row.booking_date,
          startTime: row.start_time,
          createdAt: row.created_at,
          customerName: first(row.customers)?.full_name?.trim() || "Customer",
          serviceName: first(row.services)?.name || "Service",
        }
      : null,
  };
}

export type PastDayUnresolvedBookingSummary = {
  id: string;
  bookingDate: string;
  orderId: string | null;
  status: string;
  paymentStatus: string | null;
  progressStatus: string | null;
  classification:
    | "pending_unpaid"
    | "confirmed_no_arrival"
    | "started_uncompleted"
    | "completed_unpaid"
    | "paid_not_delivered"
    | "other_unresolved";
};

export function classifyPastDayBookingState(row: {
  status: string | null;
  payment_status?: string | null;
  booking_progress_status?: string | null;
  session_started_at?: string | null;
  session_completed_at?: string | null;
}): PastDayUnresolvedBookingSummary["classification"] {
  const status = row.status ?? "";
  const paid = row.payment_status === "paid" || row.payment_status === "settled";
  const progress = row.booking_progress_status ?? "";

  if (["pending", "pending_payment", "pending_crm_confirmation"].includes(status)) {
    return paid ? "paid_not_delivered" : "pending_unpaid";
  }
  if (progress === "completed" || row.session_completed_at) {
    return paid ? "other_unresolved" : "completed_unpaid";
  }
  if (progress === "in_progress" || progress === "started" || row.session_started_at) {
    return "started_uncompleted";
  }
  if (status === "confirmed" || status === "awaiting_payment") {
    return paid ? "paid_not_delivered" : "confirmed_no_arrival";
  }
  return "other_unresolved";
}

export async function readPastDayUnresolvedBookings(input: {
  branchId: string;
  currentBusinessDate: string;
  minBookingDate?: string;
  admin?: AdminClient;
}): Promise<{
  count: number;
  orderCount: number;
  oldestDate: string | null;
  newestDate: string | null;
  firstBookingId: string | null;
  items: PastDayUnresolvedBookingSummary[];
}> {
  const minDate = input.minBookingDate ?? "2026-12-01";
  if (input.currentBusinessDate <= minDate) {
    return {
      count: 0,
      orderCount: 0,
      oldestDate: null,
      newestDate: null,
      firstBookingId: null,
      items: [],
    };
  }

  const admin = input.admin ?? createAdminClient();
  const { data, error } = await admin
    .from("bookings")
    .select(
      "id, booking_date, order_id, status, payment_status, booking_progress_status, session_started_at, session_completed_at"
    )
    .eq("branch_id", input.branchId)
    .gte("booking_date", minDate)
    .lt("booking_date", input.currentBusinessDate)
    .in("status", [
      "pending",
      "pending_payment",
      "pending_crm_confirmation",
      "confirmed",
      "in_progress",
      "awaiting_payment",
    ])
    .order("booking_date", { ascending: true })
    .order("start_time", { ascending: true })
    .limit(200);

  if (error) {
    throw new Error("Past-day unresolved bookings could not be loaded.");
  }

  type PastRow = {
    id: string;
    booking_date: string;
    order_id: string | null;
    status: string | null;
    payment_status: string | null;
    booking_progress_status: string | null;
    session_started_at: string | null;
    session_completed_at: string | null;
  };

  const rows = ((data ?? []) as PastRow[]).filter((row) => {
    const progress = row.booking_progress_status ?? "";
    return progress !== "no_show" && !(progress === "completed" && row.payment_status === "paid");
  });

  const orders = new Set<string>();
  const items: PastDayUnresolvedBookingSummary[] = rows.map((row) => {
    orders.add(row.order_id ?? row.id);
    return {
      id: row.id,
      bookingDate: row.booking_date,
      orderId: row.order_id,
      status: row.status ?? "pending",
      paymentStatus: row.payment_status,
      progressStatus: row.booking_progress_status,
      classification: classifyPastDayBookingState(row),
    };
  });

  const dates = items.map((item) => item.bookingDate).sort();
  return {
    count: items.length,
    orderCount: orders.size,
    oldestDate: dates[0] ?? null,
    newestDate: dates[dates.length - 1] ?? null,
    firstBookingId: items[0]?.id ?? null,
    items,
  };
}
