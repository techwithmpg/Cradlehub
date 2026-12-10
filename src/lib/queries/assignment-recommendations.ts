import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";
export type RecommendationQueryOptions = {
  supabase?: SupabaseClient<Database>;
  throwOnError?: boolean;
  branchId?: string;
};
import { createClient } from "@/lib/supabase/server";
import type {
  RecommendationContext,
  RecommendationBookingMode,
  StaffForScoring,
  ScheduleForScoring,
  OverrideForScoring,
  BlockForScoring,
  CheckinForScoring,
  ConflictBooking,
  StaffServiceMapping,
  StaffPreference,
} from "@/lib/assignments/recommendation-engine";
import { isOperationalStaff, type OperationalStaffFlags } from "@/lib/staff/operational-staff";
import { getActiveAssistanceAssignmentsForBranchDate } from "@/lib/staff/interbranch-assistance-eligibility";
import { getDayOfWeekFromYmd } from "@/lib/engine/slot-time";
import type { Json } from "@/types/supabase";

// ── Types ──────────────────────────────────────────────────────────────────────

export type BookingForRecommendation = {
  id: string;
  branch_id: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  delivery_type: string | null;
  type: string;
  staff_id: string | null;
  driver_id: string | null;
  service_id: string | null;
  metadata: Json | null;
};

export type ServiceForRecommendation = {
  id: string;
  name: string;
  duration_minutes: number;
  category_name: string | null;
};

// ── Booking fetch ──────────────────────────────────────────────────────────────

export async function getBookingForRecommendation(
  bookingId: string,
  options: RecommendationQueryOptions = {}
): Promise<BookingForRecommendation | null> {
  const supabase = options.supabase ?? (await createClient());
  const query = supabase
    .from("bookings")
    .select(
      "id, branch_id, booking_date, start_time, end_time, delivery_type, type, staff_id, driver_id, service_id, metadata"
    )
    .eq("id", bookingId);
  if (options.branchId) query.eq("branch_id", options.branchId);
  const { data, error } = await (options.throwOnError ? query.maybeSingle() : query.single());

  if (error && options.throwOnError) throw error;
  if (error || !data) return null;

  return {
    id: data.id,
    branch_id: data.branch_id,
    booking_date: data.booking_date,
    start_time: data.start_time,
    end_time: data.end_time ?? "",
    delivery_type: data.delivery_type,
    type: data.type,
    staff_id: data.staff_id,
    driver_id: data.driver_id,
    service_id: data.service_id,
    metadata: data.metadata,
  };
}

// ── Service fetch ──────────────────────────────────────────────────────────────

export async function getServiceForRecommendation(
  serviceId: string | null,
  options: RecommendationQueryOptions = {}
): Promise<ServiceForRecommendation | null> {
  if (!serviceId) return null;
  const supabase = options.supabase ?? (await createClient());
  const { data, error } = await supabase
    .from("services")
    .select("id, name, duration_minutes, service_categories ( name )")
    .eq("id", serviceId)
    .single();

  if (error && options.throwOnError) throw error;
  if (error || !data) return null;

  const categoryName = (() => {
    const rel = data.service_categories;
    if (Array.isArray(rel)) return rel[0]?.name ?? null;
    return rel?.name ?? null;
  })();

  return {
    id: data.id,
    name: data.name,
    duration_minutes: data.duration_minutes,
    category_name: categoryName,
  };
}

// ── Staff list ─────────────────────────────────────────────────────────────────

export async function getBranchStaffForScoring(
  branchId: string,
  options: RecommendationQueryOptions = {}
): Promise<StaffForScoring[]> {
  const supabase = options.supabase ?? (await createClient());
  const { data, error } = await supabase
    .from("staff")
    .select(
      "id, full_name, staff_type, system_role, tier, is_active, branch_id, archived_at, merged_into_staff_id, metadata"
    )
    .eq("branch_id", branchId)
    .eq("is_active", true)
    .is("archived_at", null)
    .is("merged_into_staff_id", null)
    .order("full_name");

  if (error) throw new Error(error.message);

  return (data ?? [])
    .filter((s) => isOperationalStaff(s as OperationalStaffFlags))
    .map((s) => ({
      id: s.id,
      full_name: s.full_name,
      staff_type: s.staff_type ?? null,
      system_role: s.system_role ?? null,
      tier: s.tier ?? null,
      is_active: s.is_active,
      branch_id: s.branch_id,
      archived_at: s.archived_at ?? null,
      merged_into_staff_id: s.merged_into_staff_id ?? null,
      metadata: (s.metadata as Record<string, unknown> | null) ?? null,
    }));
}

// ── Staff services ─────────────────────────────────────────────────────────────

export async function getStaffServicesForScoring(
  serviceId: string | null,
  staffIds: string[],
  options: RecommendationQueryOptions = {}
): Promise<StaffServiceMapping[]> {
  if (!serviceId || staffIds.length === 0) return [];

  const supabase = options.supabase ?? (await createClient());
  const { data, error } = await supabase
    .from("staff_services")
    .select("staff_id, service_id")
    .eq("service_id", serviceId)
    .in("staff_id", staffIds);

  if (error) throw new Error(error.message);
  return (data ?? []) as StaffServiceMapping[];
}

// ── Staff schedules ────────────────────────────────────────────────────────────

export async function getStaffSchedulesForScoring(
  staffIds: string[],
  dayOfWeek: number,
  options: RecommendationQueryOptions = {}
): Promise<ScheduleForScoring[]> {
  if (staffIds.length === 0) return [];

  const supabase = options.supabase ?? (await createClient());
  const { data, error } = await supabase
    .from("staff_schedules")
    .select(
      "id, staff_id, day_of_week, start_time, end_time, is_active, shift_type, window_order, ends_next_day"
    )
    .eq("day_of_week", dayOfWeek)
    .eq("is_active", true)
    .in("staff_id", staffIds);

  if (error) throw new Error(error.message);
  return (data ?? []) as ScheduleForScoring[];
}

// ── Schedule overrides ─────────────────────────────────────────────────────────

export async function getScheduleOverridesForScoring(
  staffIds: string[],
  date: string,
  options: RecommendationQueryOptions = {}
): Promise<OverrideForScoring[]> {
  if (staffIds.length === 0) return [];

  const supabase = options.supabase ?? (await createClient());
  const { data, error } = await supabase
    .from("schedule_overrides")
    .select("staff_id, override_date, is_day_off, shift_type, start_time, end_time")
    .eq("override_date", date)
    .in("staff_id", staffIds);

  if (error) throw new Error(error.message);
  return (data ?? []) as OverrideForScoring[];
}

// ── Blocked times ──────────────────────────────────────────────────────────────

export async function getBlockedTimesForScoring(
  staffIds: string[],
  date: string,
  options: RecommendationQueryOptions = {}
): Promise<BlockForScoring[]> {
  if (staffIds.length === 0) return [];

  const supabase = options.supabase ?? (await createClient());
  const { data, error } = await supabase
    .from("blocked_times")
    .select("staff_id, block_date, start_time, end_time")
    .eq("block_date", date)
    .in("staff_id", staffIds);

  if (error) throw new Error(error.message);
  return (data ?? []) as BlockForScoring[];
}

// ── Check-ins ──────────────────────────────────────────────────────────────────

export async function getCheckinsForScoring(
  branchId: string,
  date: string,
  options: RecommendationQueryOptions = {}
): Promise<CheckinForScoring[]> {
  const supabase = options.supabase ?? (await createClient());
  const { data, error } = await supabase
    .from("staff_shift_checkins")
    .select(
      "staff_id, shift_date, status, checked_in_at, checked_out_at, attendance_status, shift_type, branch_id"
    )
    .eq("branch_id", branchId)
    .eq("shift_date", date)
    .eq("is_test", false)
    .neq("status", "voided");

  if (error) throw new Error(error.message);
  return (data ?? []) as CheckinForScoring[];
}

// ── Existing bookings (therapist conflicts) ────────────────────────────────────

export async function getTherapistConflictBookings(
  branchId: string,
  date: string,
  options: RecommendationQueryOptions = {}
): Promise<ConflictBooking[]> {
  const supabase = options.supabase ?? (await createClient());
  const { data, error } = await supabase
    .from("bookings")
    .select("id, staff_id, start_time, end_time, status")
    .eq("branch_id", branchId)
    .eq("booking_date", date)
    .not("status", "in", '("cancelled","no_show")')
    .not("staff_id", "is", null);

  if (error) throw new Error(error.message);
  return (data ?? []).map((b) => ({
    booking_id: b.id,
    staff_id: b.staff_id as string,
    start_time: b.start_time,
    end_time: b.end_time ?? b.start_time,
    status: b.status,
  }));
}

// ── Existing bookings (driver conflicts) ───────────────────────────────────────

export async function getDriverConflictBookings(
  branchId: string,
  date: string,
  options: RecommendationQueryOptions = {}
): Promise<ConflictBooking[]> {
  const supabase = options.supabase ?? (await createClient());
  const { data, error } = await supabase
    .from("bookings")
    .select(
      "id, order_id, driver_id, start_time, end_time, status, travel_buffer_mins, booking_progress_status, metadata"
    )
    .eq("branch_id", branchId)
    .eq("booking_date", date)
    .not("status", "in", '("cancelled","no_show","expired")')
    .not("driver_id", "is", null);

  if (error) throw new Error(error.message);
  return (data ?? []).map((b) => ({
    booking_id: b.id,
    order_id: b.order_id ?? null,
    staff_id: b.driver_id as string,
    start_time: b.start_time,
    end_time: b.end_time ?? b.start_time,
    travel_buffer_mins: b.travel_buffer_mins ?? null,
    booking_progress_status: b.booking_progress_status ?? null,
    metadata: b.metadata ?? null,
    status: b.status,
  }));
}

// ── Staff preferences ──────────────────────────────────────────────────────────

export async function getStaffPreferencesForScoring(
  staffIds: string[],
  options: RecommendationQueryOptions = {}
): Promise<StaffPreference[]> {
  if (staffIds.length === 0) return [];

  const supabase = options.supabase ?? (await createClient());
  const { data, error } = await supabase
    .from("staff_scheduling_preferences")
    .select("staff_id, can_do_home_service, can_drive, max_services_per_day, max_trips_per_day")
    .in("staff_id", staffIds);

  if (error) {
    // Gracefully return empty if table doesn't exist yet
    if (
      !options.throwOnError &&
      (error.message.includes("does not exist") || error.message.includes("could not find"))
    ) {
      return [];
    }
    throw new Error(error.message);
  }

  return (data ?? []).map((p) => ({
    staff_id: p.staff_id,
    can_do_home_service: p.can_do_home_service ?? false,
    can_drive: p.can_drive ?? false,
    max_services_per_day: p.max_services_per_day ?? null,
    max_trips_per_day: p.max_trips_per_day ?? null,
  }));
}

// ── Internal context builder ───────────────────────────────────────────────────

function isRecord(value: Json | null): value is Record<string, Json> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function resolveRecommendationBookingMode(
  booking: BookingForRecommendation
): RecommendationBookingMode {
  if (isRecord(booking.metadata)) {
    const mode = booking.metadata.crm_booking_mode;
    if (
      mode === "walkin" ||
      mode === "phone" ||
      mode === "home_service" ||
      mode === "standard_future"
    ) {
      return mode;
    }
  }

  if (booking.delivery_type === "home_service" || booking.type === "home_service") {
    return "home_service";
  }
  if (booking.type === "walkin") return "walkin";
  if (booking.type === "online") return "online";
  return "unknown";
}

async function buildContextFromBooking(
  booking: BookingForRecommendation,
  conflictType: "therapist" | "driver",
  options: RecommendationQueryOptions = {}
): Promise<RecommendationContext> {
  const { branch_id: branchId, booking_date: date, service_id: serviceId } = booking;
  const dayOfWeek = (() => {
    const [y = "0", m = "1", d = "1"] = date.split("-");
    return new Date(Number(y), Number(m) - 1, Number(d)).getDay();
  })();

  const [baseStaffList, borrowedEntries] = await Promise.all([
    getBranchStaffForScoring(branchId, options),
    conflictType === "therapist"
      ? getActiveAssistanceAssignmentsForBranchDate({
          branchId,
          date,
          statuses: ["arrived_clocked_in"],
          supabase: options.supabase as never,
        }).catch(() => [])
      : Promise.resolve([]),
  ]);
  const baseIds = new Set(baseStaffList.map((s) => s.id));
  const staffList: StaffForScoring[] = [
    ...baseStaffList,
    ...borrowedEntries
      .filter((entry) => !baseIds.has(entry.staff.id) && isOperationalStaff(entry.staff))
      .map((entry) => ({
        id: entry.staff.id,
        full_name: entry.staff.full_name,
        staff_type: entry.staff.staff_type ?? null,
        system_role: entry.staff.system_role ?? null,
        tier: entry.staff.tier ?? null,
        is_active: entry.staff.is_active,
        branch_id: entry.staff.branch_id ?? branchId,
        archived_at: entry.staff.archived_at ?? null,
        merged_into_staff_id: entry.staff.merged_into_staff_id ?? null,
        metadata: entry.staff.metadata ?? null,
      })),
  ];
  const staffIds = staffList.map((s) => s.id);
  const homeStaffIds = baseStaffList.map((s) => s.id);
  const borrowedStaffIds = borrowedEntries.map((entry) => entry.staff.id);

  const [
    service,
    staffServices,
    homeSchedules,
    homeOverrides,
    blockedTimes,
    checkins,
    conflictBookings,
    borrowedConflictBookings,
    preferences,
  ] = await Promise.all([
    getServiceForRecommendation(serviceId, options),
    getStaffServicesForScoring(serviceId, staffIds, options),
    getStaffSchedulesForScoring(homeStaffIds, dayOfWeek, options),
    getScheduleOverridesForScoring(homeStaffIds, date, options),
    getBlockedTimesForScoring(staffIds, date, options),
    getCheckinsForScoring(branchId, date, options),
    conflictType === "driver"
      ? getDriverConflictBookings(branchId, date, options)
      : getTherapistConflictBookings(branchId, date, options),
    conflictType === "therapist" && borrowedStaffIds.length > 0
      ? (options.supabase ?? (await createClient()))
          .from("bookings")
          .select("id, staff_id, start_time, end_time, status")
          .eq("booking_date", date)
          .in("staff_id", borrowedStaffIds)
          .not("status", "in", '("cancelled","no_show")')
          .then(({ data }) =>
            (data ?? []).map((b) => ({
              booking_id: b.id,
              staff_id: b.staff_id as string,
              start_time: b.start_time,
              end_time: b.end_time ?? b.start_time,
              status: b.status,
            }))
          )
      : Promise.resolve([]),
    getStaffPreferencesForScoring(staffIds, options),
  ]);

  const borrowedSchedules: ScheduleForScoring[] = borrowedEntries.map((entry) => ({
    id: entry.assignment.id,
    staff_id: entry.staff.id,
    day_of_week: dayOfWeek,
    start_time: entry.startTime,
    end_time: entry.endTime,
    is_active: true,
    shift_type: "single",
    window_order: 1,
    ends_next_day: entry.endsNextDay,
  }));
  const individualSchedules = [...homeSchedules, ...borrowedSchedules];
  const overrides = homeOverrides;
  const seenConflictIds = new Set<string>();
  const allConflictBookings = [...conflictBookings, ...borrowedConflictBookings].filter((row) => {
    if (!row.booking_id) return true;
    if (seenConflictIds.has(row.booking_id)) return false;
    seenConflictIds.add(row.booking_id);
    return true;
  });

  const isHomeService = booking.delivery_type === "home_service" || booking.type === "home_service";

  return {
    branchId: booking.branch_id,
    bookingDate: date,
    bookingStartTime: booking.start_time,
    bookingEndTime: booking.end_time || booking.start_time,
    bookingMode: resolveRecommendationBookingMode(booking),
    isHomeService,
    targetBookingIds: [booking.id],
    targetOrderId: (booking as { order_id?: string | null }).order_id ?? null,
    travelBufferMins:
      (booking as { travel_buffer_mins?: number | null }).travel_buffer_mins ?? null,
    service: service
      ? {
          id: service.id,
          name: service.name,
          duration_minutes: service.duration_minutes,
          categoryName: service.category_name,
        }
      : null,
    staffList,
    staffServices,
    schedules: individualSchedules,
    overrides,
    blockedTimes,
    checkins,
    existingBookings: allConflictBookings.filter((row) => row.booking_id !== booking.id),
    preferences,
  };
}

// ── Combined context builder ───────────────────────────────────────────────────

export async function buildRecommendationContext(
  bookingId: string,
  overrides: Partial<
    Pick<BookingForRecommendation, "booking_date" | "start_time" | "end_time">
  > = {},
  options: RecommendationQueryOptions = {}
): Promise<RecommendationContext | null> {
  const booking = await getBookingForRecommendation(bookingId, options);
  if (!booking) return null;
  return buildContextFromBooking({ ...booking, ...overrides }, "therapist", options);
}

// ── Convenience: build driver-specific context ─────────────────────────────────

export async function buildDriverRecommendationContext(
  bookingId: string,
  overrides: Partial<
    Pick<BookingForRecommendation, "booking_date" | "start_time" | "end_time">
  > = {},
  options: RecommendationQueryOptions = {}
): Promise<RecommendationContext | null> {
  const booking = await getBookingForRecommendation(bookingId, options);
  if (!booking) return null;
  return buildContextFromBooking({ ...booking, ...overrides }, "driver", options);
}

export async function buildProspectiveDriverRecommendationContext(
  input: {
    branchId: string;
    bookingDate: string;
    startTime: string;
    endTime: string;
    travelBufferMins?: number | null;
    attendeeCount?: number | null;
    orderId?: string | null;
    excludeBookingId?: string | null;
    vehicleJourneyId?: string | null;
  },
  options: RecommendationQueryOptions = {}
): Promise<RecommendationContext> {
  const dayOfWeek = getDayOfWeekFromYmd(input.bookingDate);
  const staffList = await getBranchStaffForScoring(input.branchId, options);
  const staffIds = staffList.map((s) => s.id);

  const [schedules, overrides, blockedTimes, checkins, existingBookings, preferences] =
    await Promise.all([
      getStaffSchedulesForScoring(staffIds, dayOfWeek, options),
      getScheduleOverridesForScoring(staffIds, input.bookingDate, options),
      getBlockedTimesForScoring(staffIds, input.bookingDate, options),
      getCheckinsForScoring(input.branchId, input.bookingDate, options),
      getDriverConflictBookings(input.branchId, input.bookingDate, options),
      getStaffPreferencesForScoring(staffIds, options),
    ]);

  return {
    branchId: input.branchId,
    bookingDate: input.bookingDate,
    bookingStartTime: input.startTime,
    bookingEndTime: input.endTime,
    bookingMode: "home_service",
    isHomeService: true,
    targetBookingIds: input.excludeBookingId ? [input.excludeBookingId] : [],
    targetOrderId: input.orderId ?? null,
    targetVehicleJourneyId: input.vehicleJourneyId ?? null,
    travelBufferMins: input.travelBufferMins ?? null,
    requestedPassengerCount:
      input.attendeeCount && input.attendeeCount > 0 ? input.attendeeCount : 1,
    service: null,
    staffList,
    staffServices: [],
    schedules,
    overrides,
    blockedTimes,
    checkins,
    existingBookings: input.excludeBookingId
      ? existingBookings.filter((row) => row.booking_id !== input.excludeBookingId)
      : existingBookings,
    preferences,
  };
}
