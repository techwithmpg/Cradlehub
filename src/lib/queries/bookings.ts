import type { SupabaseClient as SupabaseJsClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import type { Database } from "@/types/supabase";
import { attachBranchResources } from "@/lib/queries/booking-resources";
import {
  CRM_PENDING_BOOKING_STATUSES,
  isBookingClosedForCrm,
  isCrmPendingBookingStatus,
} from "@/lib/bookings/crm-booking-status";
import {
  UPCOMING_BOOKING_STATUSES,
  upcomingBookingEndDate,
} from "@/lib/bookings/upcoming-bookings";

// Full booking with all related data
const BOOKING_SELECT = `
  id, order_id, attendee_id, branch_id, staff_id, requested_staff_id, therapist_selection_source, booking_date, start_time, end_time, type, delivery_type, status,
  booking_attendees!attendee_id ( id, sequence, display_name, customer_id ),
  booking_orders!order_id ( id, order_number, organizer_customer_id, metadata ),
  travel_buffer_mins, metadata, created_at, updated_at,
  resource_id, driver_id,
  branches   ( id, name ),
  services   ( id, name, duration_minutes ),
  staff!staff_id ( id, full_name, nickname, tier ),
  driver:staff!driver_id ( id, full_name ),
  customers  ( id, full_name, phone, email )
`;

const BOOKING_SELECT_CORE = `
  id, order_id, attendee_id, branch_id, staff_id, requested_staff_id, therapist_selection_source, booking_date, start_time, end_time, type, delivery_type, status,
  booking_attendees!attendee_id ( id, sequence, display_name, customer_id ),
  booking_orders!order_id ( id, order_number, organizer_customer_id, metadata ),
  travel_buffer_mins, metadata, created_at, updated_at, driver_id,
  branches   ( id, name ),
  services   ( id, name, duration_minutes ),
  staff!staff_id ( id, full_name, nickname, tier ),
  driver:staff!driver_id ( id, full_name ),
  customers  ( id, full_name, phone, email )
`;

const BOOKING_SELECT_WITH_PAYMENTS = `
  id, order_id, attendee_id, branch_id, staff_id, requested_staff_id, therapist_selection_source, booking_date, start_time, end_time, type, delivery_type, status,
  booking_attendees!attendee_id ( id, sequence, display_name, customer_id ),
  booking_orders!order_id ( id, order_number, organizer_customer_id, metadata ),
  travel_buffer_mins, metadata, created_at, updated_at,
  payment_method, payment_status, payment_reference, amount_paid,
  resource_id, driver_id,
  branches   ( id, name ),
  services   ( id, name, duration_minutes ),
  staff!staff_id ( id, full_name, nickname, tier ),
  driver:staff!driver_id ( id, full_name ),
  customers  ( id, full_name, phone, email )
`;

const BOOKING_SELECT_WITH_PAYMENTS_NO_RESOURCE = `
  id, order_id, attendee_id, branch_id, staff_id, requested_staff_id, therapist_selection_source, booking_date, start_time, end_time, type, delivery_type, status,
  booking_attendees!attendee_id ( id, sequence, display_name, customer_id ),
  booking_orders!order_id ( id, order_number, organizer_customer_id, metadata ),
  travel_buffer_mins, metadata, created_at, updated_at,
  payment_method, payment_status, payment_reference, amount_paid, driver_id,
  branches   ( id, name ),
  services   ( id, name, duration_minutes ),
  staff!staff_id ( id, full_name, nickname, tier ),
  driver:staff!driver_id ( id, full_name ),
  customers  ( id, full_name, phone, email )
`;

const TODAY_SCHEDULE_SELECT = `
  id, order_id, attendee_id, branch_id, staff_id, requested_staff_id, therapist_selection_source, booking_date, start_time, end_time, type, delivery_type, status,
  booking_attendees!attendee_id ( id, sequence, display_name, customer_id ),
  booking_orders!order_id ( id, order_number, organizer_customer_id, metadata ),
  travel_buffer_mins, metadata, created_at, updated_at, driver_id,
  resource_id,
  services  ( id, name, duration_minutes, metadata ),
  staff!staff_id ( id, full_name, nickname, tier ),
  driver:staff!driver_id ( id, full_name ),
  customers ( id, full_name, phone )
`;

const TODAY_SCHEDULE_SELECT_CORE = `
  id, order_id, attendee_id, branch_id, staff_id, requested_staff_id, therapist_selection_source, booking_date, start_time, end_time, type, delivery_type, status,
  booking_attendees!attendee_id ( id, sequence, display_name, customer_id ),
  booking_orders!order_id ( id, order_number, organizer_customer_id, metadata ),
  travel_buffer_mins, metadata, created_at, updated_at, driver_id,
  services  ( id, name, duration_minutes, metadata ),
  staff!staff_id ( id, full_name, nickname, tier ),
  driver:staff!driver_id ( id, full_name ),
  customers ( id, full_name, phone )
`;

const TODAY_SCHEDULE_SELECT_WITH_PAYMENTS = `
  id, order_id, attendee_id, branch_id, staff_id, requested_staff_id, therapist_selection_source, booking_date, start_time, end_time, type, delivery_type, status,
  booking_attendees!attendee_id ( id, sequence, display_name, customer_id ),
  booking_orders!order_id ( id, order_number, organizer_customer_id, metadata ),
  travel_buffer_mins, metadata, created_at, updated_at, driver_id,
  payment_method, payment_status, payment_reference, amount_paid,
  hold_expires_at,
  booking_progress_status,
  checked_in_at, travel_started_at, arrived_at, session_started_at, session_due_at, session_duration_minutes_snapshot, session_completed_at, no_show_at,
  resource_id,
  services  ( id, name, duration_minutes, metadata ),
  staff!staff_id ( id, full_name, nickname, tier ),
  driver:staff!driver_id ( id, full_name ),
  customers ( id, full_name, phone )
`;

const TODAY_SCHEDULE_SELECT_WITH_PAYMENTS_NO_RESOURCE = `
  id, order_id, attendee_id, branch_id, staff_id, requested_staff_id, therapist_selection_source, booking_date, start_time, end_time, type, delivery_type, status,
  booking_attendees!attendee_id ( id, sequence, display_name, customer_id ),
  booking_orders!order_id ( id, order_number, organizer_customer_id, metadata ),
  travel_buffer_mins, metadata, created_at, updated_at, driver_id,
  payment_method, payment_status, payment_reference, amount_paid,
  hold_expires_at,
  booking_progress_status,
  checked_in_at, travel_started_at, arrived_at, session_started_at, session_due_at, session_duration_minutes_snapshot, session_completed_at, no_show_at,
  services  ( id, name, duration_minutes, metadata ),
  staff!staff_id ( id, full_name, nickname, tier ),
  driver:staff!driver_id ( id, full_name ),
  customers ( id, full_name, phone )
`;

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;
type QueryError = { message: string; code?: string | null };
type QueryResult<T> = { data: T[] | null; error: QueryError | null };
type SingleQueryResult<T> = { data: T | null; error: QueryError | null };
type PaymentFields = {
  payment_method: string;
  payment_status: string;
  payment_reference: string | null;
  amount_paid: number;
};
type MaybePaymentFields = {
  payment_method?: unknown;
  payment_status?: unknown;
  payment_reference?: unknown;
  amount_paid?: unknown;
  hold_expires_at?: unknown;
};
type MaybeProgressFields = {
  booking_progress_status?: unknown;
  checked_in_at?: unknown;
  travel_started_at?: unknown;
  arrived_at?: unknown;
  session_started_at?: unknown;
  session_due_at?: unknown;
  session_duration_minutes_snapshot?: unknown;
  session_completed_at?: unknown;
  no_show_at?: unknown;
};
type OneOrMany<T> = T | T[] | null;
type BranchRelation = OneOrMany<{ id: string; name: string }>;
type ServiceRelation = OneOrMany<{
  id: string;
  name: string;
  duration_minutes?: number;
  metadata?: Record<string, unknown> | null;
}>;
type StaffRelation = OneOrMany<{
  id: string;
  full_name: string;
  nickname?: string | null;
  tier?: string;
}>;
type CustomerRelation = OneOrMany<{
  id?: string;
  full_name: string;
  phone?: string | null;
  email?: string | null;
}>;
type AttendeeRelation = OneOrMany<{
  id: string;
  sequence: number;
  display_name: string | null;
  customer_id: string | null;
}>;
type OrderRelation = OneOrMany<{
  id: string;
  order_number: string;
  organizer_customer_id: string;
  metadata: Record<string, unknown> | null;
}>;
type BookingFullRow = {
  id: string;
  staff_id?: string | null;
  requested_staff_id?: string | null;
  therapist_selection_source?: string | null;
  order_id: string | null;
  attendee_id: string | null;
  booking_attendees: AttendeeRelation;
  booking_orders: OrderRelation;
  branch_id: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  type: string;
  delivery_type: string | null;
  status: string;
  travel_buffer_mins: number | null;
  metadata: unknown;
  created_at: string;
  updated_at: string;
  resource_id: string | null;
  driver_id: string | null;
  branches: BranchRelation;
  services: ServiceRelation;
  staff: StaffRelation;
  driver: StaffRelation;
  customers: CustomerRelation;
  booking_events?: unknown;
} & MaybePaymentFields;
type TodayScheduleRow = {
  id: string;
  staff_id?: string | null;
  requested_staff_id?: string | null;
  therapist_selection_source?: string | null;
  order_id: string | null;
  attendee_id: string | null;
  booking_attendees: AttendeeRelation;
  booking_orders: OrderRelation;
  branch_id: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  type: string;
  delivery_type: string | null;
  status: string;
  travel_buffer_mins: number | null;
  metadata: unknown;
  created_at: string;
  updated_at: string;
  resource_id: string | null;
  driver_id: string | null;
  services: ServiceRelation;
  staff: StaffRelation;
  driver: StaffRelation;
  customers: CustomerRelation;
} & MaybePaymentFields &
  MaybeProgressFields;
type StaffUpcomingRow = {
  id: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  type: string;
  delivery_type: "in_spa" | "home_service" | null;
  status: string;
  metadata: unknown;
  resource_id: string | null;
  services: ServiceRelation;
  customers: CustomerRelation;
} & MaybePaymentFields;
type DailyPaymentRow = {
  status: string;
  metadata: unknown;
  order_id?: string | null;
} & MaybePaymentFields;
type SelectVariant = {
  select: string;
  hasResource: boolean;
};

const BOOKING_SELECT_VARIANTS: SelectVariant[] = [
  { select: BOOKING_SELECT_WITH_PAYMENTS, hasResource: true },
  { select: BOOKING_SELECT, hasResource: true },
  { select: BOOKING_SELECT_WITH_PAYMENTS_NO_RESOURCE, hasResource: false },
  { select: BOOKING_SELECT_CORE, hasResource: false },
];

const TODAY_SCHEDULE_SELECT_VARIANTS: SelectVariant[] = [
  { select: TODAY_SCHEDULE_SELECT_WITH_PAYMENTS, hasResource: true },
  { select: TODAY_SCHEDULE_SELECT, hasResource: true },
  { select: TODAY_SCHEDULE_SELECT_WITH_PAYMENTS_NO_RESOURCE, hasResource: false },
  { select: TODAY_SCHEDULE_SELECT_CORE, hasResource: false },
];

const STAFF_UPCOMING_SELECT_VARIANTS: SelectVariant[] = [
  {
    select: `
      id, booking_date, start_time, end_time, type, delivery_type, status, metadata,
      payment_method, payment_status, payment_reference, amount_paid,
      resource_id,
      services  ( id, name, duration_minutes ),
      customers ( id, full_name )
    `,
    hasResource: true,
  },
  {
    select: `
      id, booking_date, start_time, end_time, type, delivery_type, status, metadata,
      resource_id,
      services  ( id, name, duration_minutes ),
      customers ( id, full_name )
    `,
    hasResource: true,
  },
  {
    select: `
      id, booking_date, start_time, end_time, type, delivery_type, status, metadata,
      payment_method, payment_status, payment_reference, amount_paid,
      services  ( id, name, duration_minutes ),
      customers ( id, full_name )
    `,
    hasResource: false,
  },
  {
    select: `
      id, booking_date, start_time, end_time, type, delivery_type, status, metadata,
      services  ( id, name, duration_minutes ),
      customers ( id, full_name )
    `,
    hasResource: false,
  },
];

function isMissingPaymentColumns(error: QueryError | null): boolean {
  if (!error) return false;
  return (
    error.code === "42703" ||
    /column bookings\.(payment_method|payment_status|payment_reference|amount_paid) does not exist/i.test(
      error.message
    )
  );
}

function isMissingResourceColumn(error: QueryError | null): boolean {
  if (!error) return false;
  return (
    error.code === "42703" || /column bookings\.resource_id does not exist/i.test(error.message)
  );
}

function canRetryWithOlderBookingSchema(error: QueryError | null): boolean {
  return (
    isMissingPaymentColumns(error) ||
    isMissingResourceColumn(error) ||
    isMissingProvenanceColumns(error)
  );
}

function isMissingProvenanceColumns(error: QueryError | null): boolean {
  return Boolean(error && /requested_staff_id|therapist_selection_source/i.test(error.message));
}

function withoutProvenance(select: string): string {
  return select.replace(/\b(?:requested_staff_id|therapist_selection_source)\s*,\s*/g, "");
}

function withPaymentDefaults<T extends object>(
  rows: T[]
): Array<T & PaymentFields & { hold_expires_at: string | null }> {
  return rows.map((row) => {
    const payment = row as MaybePaymentFields;
    const amountPaid = Number(payment.amount_paid ?? 0);

    return {
      ...row,
      payment_method:
        typeof payment.payment_method === "string" ? payment.payment_method : "pay_on_site",
      payment_status:
        typeof payment.payment_status === "string" ? payment.payment_status : "unpaid",
      payment_reference:
        typeof payment.payment_reference === "string" ? payment.payment_reference : null,
      amount_paid: Number.isFinite(amountPaid) ? amountPaid : 0,
      hold_expires_at: typeof payment.hold_expires_at === "string" ? payment.hold_expires_at : null,
    };
  });
}

function withResourceDefaults<T extends object>(
  rows: T[],
  hasResource: boolean
): Array<T & { resource_id: string | null }> {
  return rows.map((row) => {
    const maybeResource = row as { resource_id?: unknown };
    return {
      ...row,
      resource_id:
        hasResource && typeof maybeResource.resource_id === "string"
          ? maybeResource.resource_id
          : null,
    };
  });
}

async function loadBookingRows<T extends object>(
  supabase: SupabaseClient,
  variants: SelectVariant[],
  query: (select: string) => Promise<QueryResult<T>>
) {
  let lastError: QueryError | null = null;

  for (const variant of variants) {
    let result = await query(variant.select);
    if (isMissingProvenanceColumns(result.error))
      result = await query(withoutProvenance(variant.select));

    if (!result.error) {
      return attachBranchResources(
        supabase,
        withPaymentDefaults(withResourceDefaults(result.data ?? [], variant.hasResource))
      );
    }

    if (!canRetryWithOlderBookingSchema(result.error)) {
      throw new Error(result.error.message);
    }

    lastError = result.error;
  }

  throw new Error(lastError?.message ?? "Unable to load bookings");
}

async function loadBookingRow<T extends object>(
  supabase: SupabaseClient,
  variants: SelectVariant[],
  query: (select: string) => Promise<SingleQueryResult<T>>
) {
  let lastError: QueryError | null = null;

  for (const variant of variants) {
    let result = await query(variant.select);
    if (isMissingProvenanceColumns(result.error))
      result = await query(withoutProvenance(variant.select));

    if (!result.error) {
      const [booking] = await attachBranchResources(
        supabase,
        withPaymentDefaults(
          withResourceDefaults(result.data ? [result.data] : [], variant.hasResource)
        )
      );
      return booking;
    }

    if (!canRetryWithOlderBookingSchema(result.error)) {
      throw new Error(result.error.message);
    }

    lastError = result.error;
  }

  throw new Error(lastError?.message ?? "Unable to load booking");
}

async function loadDailyPaymentFallbackRows(
  supabase: SupabaseClient,
  branchId: string,
  date: string
): Promise<DailyPaymentRow[]> {
  const fallback = await supabase
    .from("bookings")
    .select("status, metadata, order_id")
    .eq("branch_id", branchId)
    .eq("booking_date", date);

  if (fallback.error) throw new Error(fallback.error.message);
  return (fallback.data ?? []) as DailyPaymentRow[];
}

function readPricePaid(metadata: unknown): number {
  if (!metadata || typeof metadata !== "object") return 0;
  const val = (metadata as Record<string, unknown>)["price_paid"];
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export async function getBookingsByBranch(branchId: string, date: string) {
  const supabase = await createClient();
  return loadBookingRows(supabase, BOOKING_SELECT_VARIANTS, async (select) => {
    const result = await supabase
      .from("bookings")
      .select(select)
      .eq("branch_id", branchId)
      .eq("booking_date", date)
      .order("start_time");
    return result as QueryResult<BookingFullRow>;
  });
}

export async function getAllBookings(filters?: {
  branchId?: string;
  date?: string;
  status?: string;
  type?: string;
  staffId?: string;
}) {
  const supabase = await createClient();
  return loadBookingRows(supabase, BOOKING_SELECT_VARIANTS, async (select) => {
    let q = supabase.from("bookings").select(select);
    if (filters?.branchId) q = q.eq("branch_id", filters.branchId);
    if (filters?.date) q = q.eq("booking_date", filters.date);
    if (filters?.status) q = q.eq("status", filters.status);
    if (filters?.type) q = q.eq("type", filters.type);
    if (filters?.staffId) q = q.eq("staff_id", filters.staffId);
    const result = await q
      .order("booking_date", { ascending: false })
      .order("start_time")
      .limit(500);
    return result as QueryResult<BookingFullRow>;
  });
}

export async function getBookingById(
  bookingId: string,
  options?: { client: SupabaseJsClient<Database>; branchId: string }
) {
  const supabase = options?.client ?? (await createClient());
  if (options) {
    const { data, error } = await supabase
      .from("bookings")
      .select(
        `${BOOKING_SELECT_WITH_PAYMENTS}, booking_progress_status, checked_in_at, travel_started_at, arrived_at, session_started_at, session_completed_at, completed_at,
      booking_events ( id, from_status, to_status, notes, created_at )`
      )
      .eq("id", bookingId)
      .eq("branch_id", options.branchId)
      .maybeSingle();
    if (error) throw error;
    return data;
  }
  return loadBookingRow(
    supabase,
    BOOKING_SELECT_VARIANTS.map((variant) => ({
      ...variant,
      select: `${variant.select}, booking_events ( * )`,
    })),
    async (select) => {
      const result = await supabase.from("bookings").select(select).eq("id", bookingId).single();
      return result as SingleQueryResult<BookingFullRow>;
    }
  );
}

export async function getBookingsByCustomer(customerId: string) {
  const supabase = await createClient();
  return loadBookingRows(supabase, BOOKING_SELECT_VARIANTS, async (select) => {
    const result = await supabase
      .from("bookings")
      .select(select)
      .eq("customer_id", customerId)
      .order("booking_date", { ascending: false })
      .limit(50);
    return result as QueryResult<BookingFullRow>;
  });
}

export async function getMyBookings(staffId: string, date: string) {
  const supabase = await createClient();
  return loadBookingRows(supabase, BOOKING_SELECT_VARIANTS, async (select) => {
    const result = await supabase
      .from("bookings")
      .select(select)
      .eq("staff_id", staffId)
      .eq("booking_date", date)
      .not("status", "in", '("cancelled","no_show")')
      .order("start_time");
    return result as QueryResult<BookingFullRow>;
  });
}

// ── Today's full branch schedule (manager timeline view) ──────────────────
export async function getTodaysSchedule(
  branchId: string,
  date: string,
  client?: SupabaseJsClient<Database>,
  includeOpenTreatments = false
) {
  const supabase = client ?? (await createClient());
  const variants = includeOpenTreatments
    ? TODAY_SCHEDULE_SELECT_VARIANTS.filter((v) => v.select.includes("session_started_at"))
    : TODAY_SCHEDULE_SELECT_VARIANTS;
  return loadBookingRows(supabase, variants, async (select) => {
    const query = supabase
      .from("bookings")
      .select(select, includeOpenTreatments ? { count: "exact" } : {})
      .eq("branch_id", branchId);
    const scoped = includeOpenTreatments
      ? query.or(
          `booking_date.eq.${date},and(booking_date.lt.${date},session_completed_at.gte.${date}T00:00:00+08:00),and(booking_date.lt.${date},session_started_at.not.is.null,session_completed_at.is.null,status.not.in.(completed,cancelled,no_show,expired))`
        )
      : query.eq("booking_date", date);
    const result = await scoped.order("start_time");
    if (includeOpenTreatments && !result.error && result.count !== result.data?.length)
      throw new Error("Wallboard schedule incomplete");
    return result as QueryResult<TodayScheduleRow>;
  });
}

/** Branch-scoped authoritative rows for event-driven CRM reconciliation. */
export async function getCrmBookingsByIds(
  branchId: string,
  bookingIds: string[],
  client?: SupabaseJsClient<Database>
) {
  const ids = [...new Set(bookingIds)];
  if (ids.length === 0) return [];
  const supabase = client ?? (await createClient());
  return loadBookingRows(supabase, TODAY_SCHEDULE_SELECT_VARIANTS, async (select) => {
    const result = await supabase
      .from("bookings")
      .select(select)
      .eq("branch_id", branchId)
      .in("id", ids)
      .order("booking_date")
      .order("start_time")
      .order("id");
    return result as QueryResult<TodayScheduleRow>;
  });
}

// ── CRM pending / incoming queue (today forward) ─────────────────────────
export async function getCrmPendingBookingQueue(
  branchId: string,
  fromDate: string,
  client?: SupabaseJsClient<Database>,
  toDate?: string
) {
  const supabase = client ?? (await createClient());
  return loadBookingRows(supabase, TODAY_SCHEDULE_SELECT_VARIANTS, async (select) => {
    let query = supabase
      .from("bookings")
      .select(select)
      .eq("branch_id", branchId)
      .in("status", [...CRM_PENDING_BOOKING_STATUSES])
      .gte("booking_date", fromDate);
    if (toDate) query = query.lte("booking_date", toDate);
    const result = await query.order("booking_date").order("start_time").limit(100);
    return result as QueryResult<TodayScheduleRow>;
  });
}

export async function getCrmBookingsCommandCenterRows(branchId: string, date: string) {
  return getTodaysSchedule(branchId, date);
}

/**
 * Unresolved December-onward past-day bookings requiring CRM disposition,
 * excluding completed/cancelled/no-show rows and Sep/Nov historical exclusions.
 */
export async function getCrmPastDayUnresolvedBookings(
  branchId: string,
  businessDate: string,
  minBookingDate = "2026-12-01",
  client?: SupabaseJsClient<Database>
) {
  if (businessDate <= minBookingDate) return [];
  const supabase = client ?? (await createClient());
  return loadBookingRows(supabase, TODAY_SCHEDULE_SELECT_VARIANTS, async (select) => {
    const result = await supabase
      .from("bookings")
      .select(select)
      .eq("branch_id", branchId)
      .gte("booking_date", minBookingDate)
      .lt("booking_date", businessDate)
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
    return result as QueryResult<TodayScheduleRow>;
  });
}

/** Complete order details for an already branch-scoped CRM list. */
export async function getCrmOrderServiceLines(
  branchId: string,
  orderIds: string[],
  client?: SupabaseJsClient<Database>
) {
  if (orderIds.length === 0) return [];
  const supabase = client ?? (await createClient());
  const rows: Awaited<ReturnType<typeof getTodaysSchedule>> = [];
  const ids = [...new Set(orderIds)];
  for (let offset = 0; offset < ids.length; offset += 100) {
    const chunk = ids.slice(offset, offset + 100);
    const loaded = await loadBookingRows(
      supabase,
      TODAY_SCHEDULE_SELECT_VARIANTS,
      async (select) => {
        const result = await supabase
          .from("bookings")
          .select(select)
          .eq("branch_id", branchId)
          .in("order_id", chunk)
          .order("booking_date")
          .order("start_time");
        return result as QueryResult<TodayScheduleRow>;
      }
    );
    rows.push(...loaded);
  }
  return rows;
}

export async function getCrmUpcomingBookings(
  branchId: string,
  businessDate: string,
  client?: SupabaseJsClient<Database>
) {
  const supabase = client ?? (await createClient());
  return loadBookingRows(supabase, TODAY_SCHEDULE_SELECT_VARIANTS, async (select) => {
    const rows: TodayScheduleRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const result = await supabase
        .from("bookings")
        .select(select)
        .eq("branch_id", branchId)
        .gt("booking_date", businessDate)
        .lte("booking_date", upcomingBookingEndDate(businessDate))
        .in("status", [...UPCOMING_BOOKING_STATUSES])
        .order("booking_date")
        .order("start_time")
        .order("id")
        .range(offset, offset + 499);
      if (result.error) return result as QueryResult<TodayScheduleRow>;
      rows.push(...((result.data ?? []) as unknown as TodayScheduleRow[]));
      if (!result.data || result.data.length < 500) break;
    }
    return {
      data: rows.filter(
        (row) => !["completed", "no_show"].includes(String(row.booking_progress_status ?? ""))
      ),
      error: null,
    };
  });
}

/**
 * Every daily total reads the same rows with the same query, so that screens
 * showing several totals ask the database once (see withSharedReads).
 */
function selectDayTotals(supabase: SupabaseJsClient<Database>, branchId: string, date: string) {
  return supabase
    .from("bookings")
    .select("status, staff_id, metadata, order_id, payment_method, payment_status, amount_paid")
    .eq("branch_id", branchId)
    .eq("booking_date", date);
}

/** Confirmed bookings on a day that have no therapist yet. */
export async function countUnassignedConfirmedBookings(branchId: string, date: string) {
  const { data, error } = await selectDayTotals(await createClient(), branchId, date);
  if (error) throw new Error(error.message);
  return (data ?? []).filter((row) => row.status === "confirmed" && !row.staff_id).length;
}

// ── Daily payment summary for a branch ───────────────────────────────────
export async function getDailyPaymentSummary(branchId: string, date: string) {
  const supabase = await createClient();
  const result = await selectDayTotals(supabase, branchId, date);

  if (result.error && !isMissingPaymentColumns(result.error)) {
    throw new Error(result.error.message);
  }

  const rows = result.error
    ? withPaymentDefaults(await loadDailyPaymentFallbackRows(supabase, branchId, date))
    : withPaymentDefaults((result.data ?? []) as DailyPaymentRow[]);

  const activeRows = rows.filter((r) => !isBookingClosedForCrm(r.status));
  const orderIds = [...new Set(activeRows.flatMap((r) => (r.order_id ? [r.order_id] : [])))];
  const orderStates = new Map<string, { total: number; paid: number; status: string }>();
  const canonicalMethodTotals: Record<string, number> = {};
  if (orderIds.length > 0) {
    const [
      { data: summaries, error: summaryError },
      { data: orders, error: ordersError },
      { data: payments, error: paymentsError },
    ] = await Promise.all([
      supabase
        .from("v_booking_order_financial_summaries")
        .select("order_id, total_payable, net_allocated, payment_state")
        .in("order_id", orderIds),
      supabase.from("booking_orders").select("id, metadata").in("id", orderIds),
      supabase
        .from("financial_transactions")
        .select("source_id, financial_account_movements(amount, payment_method)")
        .eq("source_type", "booking_order")
        .eq("status", "posted")
        .in("source_id", orderIds),
    ]);
    if (summaryError || ordersError || paymentsError) {
      throw new Error("Could not load order payment summaries.");
    }
    const quotes = new Map(
      (orders ?? []).map((order) => [
        order.id,
        Number((order.metadata as Record<string, unknown> | null)?.total_amount) || 0,
      ])
    );
    for (const summary of summaries ?? []) {
      if (!summary.order_id) continue;
      const payable = Number(summary.total_payable) || 0;
      orderStates.set(summary.order_id, {
        total: payable > 0 ? payable : (quotes.get(summary.order_id) ?? 0),
        paid: Number(summary.net_allocated) || 0,
        status:
          payable > 0 || (quotes.get(summary.order_id) ?? 0) === 0
            ? (summary.payment_state ?? "unpaid")
            : "unpaid",
      });
    }
    for (const payment of payments ?? []) {
      for (const movement of payment.financial_account_movements ?? []) {
        const amount = Number(movement.amount) || 0;
        if (amount <= 0) continue;
        const method = movement.payment_method ?? "other";
        canonicalMethodTotals[method] = (canonicalMethodTotals[method] ?? 0) + amount;
      }
    }
  }
  const seenOrders = new Set<string>();
  let totalExpected = 0;
  let totalCollected = 0;
  let totalUnpaid = 0;
  let paidCount = 0;
  let unpaidCount = 0;
  for (const row of activeRows) {
    if (row.order_id) {
      const state = orderStates.get(row.order_id);
      if (!state) continue;
      if (state.status === "paid") paidCount++;
      else unpaidCount++;
      if (seenOrders.has(row.order_id)) continue;
      seenOrders.add(row.order_id);
      totalExpected += state.total;
      totalCollected += state.paid;
      totalUnpaid += Math.max(0, state.total - state.paid);
    } else {
      const expected = readPricePaid(row.metadata);
      const collected = Number(row.amount_paid ?? 0);
      totalExpected += expected;
      totalCollected += collected;
      totalUnpaid += Math.max(0, expected - collected);
      if (row.payment_status === "paid") paidCount++;
      else unpaidCount++;
    }
  }

  const byMethod: Record<string, number> = {
    cash: 0,
    gcash: 0,
    maya: 0,
    card: 0,
    pay_on_site: 0,
    other: 0,
  };
  for (const [method, amount] of Object.entries(canonicalMethodTotals)) {
    byMethod[method] = (byMethod[method] ?? 0) + amount;
  }
  for (const r of activeRows.filter((row) => !row.order_id && Number(row.amount_paid ?? 0) > 0)) {
    const m = r.payment_method ?? "other";
    byMethod[m] = (byMethod[m] ?? 0) + Number(r.amount_paid ?? 0);
  }

  return {
    date,
    total_expected: totalExpected,
    total_collected: totalCollected,
    total_unpaid: totalUnpaid,
    paid_count: paidCount,
    unpaid_count: unpaidCount,
    total_count: activeRows.length,
    by_method: byMethod as {
      cash: number;
      gcash: number;
      maya: number;
      card: number;
      pay_on_site: number;
      other: number;
    },
  };
}

// ── 7-day schedule for manager planning view ──────────────────────────────
export async function getWeekSchedule(branchId: string, startDate: string, endDate: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("bookings")
    .select(
      `
      id, booking_date, start_time, end_time, type, status,
      services ( id, name, duration_minutes ),
      staff!staff_id ( id, full_name, nickname, tier ),
      customers( id, full_name )
    `
    )
    .eq("branch_id", branchId)
    .gte("booking_date", startDate)
    .lte("booking_date", endDate)
    .not("status", "in", '("cancelled","no_show")')
    .order("booking_date")
    .order("start_time");
  if (error) throw new Error(error.message);
  return data ?? [];
}

// ── Manager dashboard stats for today ─────────────────────────────────────
export async function getManagerDashboardStats(
  branchId: string,
  date: string,
  supabase?: SupabaseJsClient<Database>
) {
  const client = supabase ?? (await createClient());
  const { data, error } = await selectDayTotals(client, branchId, date);
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  return {
    total: rows.length,
    pending: rows.filter((r) => isCrmPendingBookingStatus(r.status)).length,
    confirmed: rows.filter((r) => r.status === "confirmed").length,
    in_progress: rows.filter((r) => r.status === "in_progress").length,
    completed: rows.filter((r) => r.status === "completed").length,
    cancelled: rows.filter((r) => r.status === "cancelled").length,
    no_show: rows.filter((r) => r.status === "no_show").length,
  };
}

// ── Owner cross-branch booking list with filters ───────────────────────────
export async function getAllBookingsOwner(filters?: {
  branchId?: string;
  staffId?: string;
  fromDate?: string;
  toDate?: string;
  status?: string;
  type?: string;
}) {
  const supabase = await createClient();
  let q = supabase.from("bookings").select(`
      id, booking_date, start_time, end_time, type, status,
      travel_buffer_mins, metadata, created_at,
      branches  ( id, name ),
      services  ( id, name, duration_minutes ),
      staff!staff_id ( id, full_name, nickname, tier ),
      customers ( id, full_name, phone )
    `);

  if (filters?.branchId) q = q.eq("branch_id", filters.branchId);
  if (filters?.staffId) q = q.eq("staff_id", filters.staffId);
  if (filters?.status) q = q.eq("status", filters.status);
  if (filters?.type) q = q.eq("type", filters.type);
  if (filters?.fromDate) q = q.gte("booking_date", filters.fromDate);
  if (filters?.toDate) q = q.lte("booking_date", filters.toDate);

  const { data, error } = await q
    .order("booking_date", { ascending: false })
    .order("start_time")
    .limit(500);
  if (error) throw new Error(error.message);
  return data ?? [];
}

// ── Staff: own upcoming bookings — NO customer phone/email (Rule 13) ───────
export async function getMyUpcomingBookings(staffId: string, fromDate: string, toDate: string) {
  const supabase = await createClient();
  return loadBookingRows(supabase, STAFF_UPCOMING_SELECT_VARIANTS, async (select) => {
    const result = await supabase
      .from("bookings")
      .select(select)
      .eq("staff_id", staffId)
      .gte("booking_date", fromDate)
      .lte("booking_date", toDate)
      .not("status", "in", '("cancelled","no_show")')
      .order("booking_date")
      .order("start_time");
    return result as QueryResult<StaffUpcomingRow>;
  });
}

// ── Staff: personal monthly stats (Rule 14: uses metadata.price_paid) ─────
export async function getMyMonthlyStats(staffId: string, year: number, month: number) {
  const supabase = await createClient();
  const fromDate = `${year}-${String(month).padStart(2, "0")}-01`;
  const toDate = new Date(year, month, 0).toISOString().split("T")[0]!;

  const { data, error } = await supabase
    .from("bookings")
    .select("status, metadata")
    .eq("staff_id", staffId)
    .gte("booking_date", fromDate)
    .lte("booking_date", toDate);
  if (error) throw new Error(error.message);

  const rows = data ?? [];
  const completed = rows.filter((r) => r.status === "completed");
  const revenue = completed.reduce((sum, r) => {
    return sum + Number((r.metadata as Record<string, unknown>)?.["price_paid"] ?? 0);
  }, 0);

  return {
    total_assigned: rows.length,
    completed: completed.length,
    cancelled: rows.filter((r) => r.status === "cancelled").length,
    no_show: rows.filter((r) => r.status === "no_show").length,
    revenue_generated: revenue,
  };
}
