import { createAdminClient } from "@/lib/supabase/admin";
import { withSharedReads } from "@/lib/supabase/shared-reads";
import type { AvailabilitySlot, StaffTier } from "@/types";
import { GroupTherapistAllocationError, SlotUnavailableError } from "@/types/errors";
import { assignStaffToWindows } from "@/lib/bookings/group-arrangement";
import {
  canActAsBookingServiceProvider,
  staffTypeCanPerformService,
  type ServiceCapabilityContext,
} from "@/lib/staff/service-providers";
import { isOperationalStaff, type OperationalStaffFlags } from "@/lib/staff/operational-staff";
import { getActiveAssistanceAssignmentsForBranchDate } from "@/lib/staff/interbranch-assistance-eligibility";
import {
  BRANCH_TIMEZONE,
  filterPastSlotsForDate,
  getBranchBusinessDate,
  getDayOfWeekFromYmd,
  rangesOverlap,
  timeToMinutes,
} from "./slot-time";
import { bookingBlocksAvailability } from "@/lib/bookings/hold-status";
import {
  doesDurationFitWithinScheduleWindows,
  resolveScheduleForStaffDay,
  type IndividualScheduleSourceRow,
} from "@/lib/schedule/resolve-staff-schedule";
import { validateBranchServiceEligibility } from "@/lib/services/service-catalog";
import type { ServiceDeliveryMode } from "@/lib/services/service-types";
import { filterSlotsByRoomAndHomeTravel } from "@/lib/optimization/onsite-availability-adapter";
import { findDistinctStaffAssignment } from "./staff-assignment";
export { findDistinctStaffAssignment } from "./staff-assignment";

type StaffProviderRow = {
  id: string;
  branch_id: string;
  is_active: boolean;
  staff_type: string | null;
  system_role: string | null;
  archived_at?: string | null;
  merged_into_staff_id?: string | null;
  metadata?: Record<string, unknown> | null;
};

type StaffServiceRow = {
  staff_id: string;
  service_id: string;
};

type AdminClient = ReturnType<typeof createAdminClient>;

type CategoryRelation = { name: string | null } | { name: string | null }[] | null;

type ServiceTiming = ServiceCapabilityContext & {
  id: string;
  durationMinutes: number;
  bufferBefore: number;
  bufferAfter: number;
};

type StaffScheduleRow = {
  id?: string | null;
  staff_id: string;
  shift_type: string | null;
  start_time: string;
  end_time: string;
  is_active: boolean;
  window_order?: number | null;
  ends_next_day?: boolean | null;
};

type ScheduleOverrideRow = {
  staff_id: string;
  shift_type: string | null;
  start_time: string | null;
  end_time: string | null;
  is_day_off: boolean;
  ends_next_day?: boolean | null;
};

type BlockingBookingRow = {
  id?: string;
  staff_id: string;
  start_time: string;
  end_time: string;
  status: string | null;
  hold_expires_at: string | null;
};

type ActiveCheckinQueueRow = {
  staff_id: string;
  checked_in_at: string | null;
  scheduled_start_at?: string | null;
};

const AVAILABILITY_RPC_ROW_LIMIT = 10000;

export const NO_CHECKED_IN_STAFF_WARNING =
  "No therapist has clocked in yet, but scheduled staff are available.";

export const CRM_AVAILABILITY_MESSAGES = {
  noServiceCapability:
    "No therapist is assigned to this service yet. Check Staff Management \u2192 Service Assignments.",
  noSchedule: "No therapist is scheduled for the selected date and time.",
  outsideInSpaHours: "The selected time is outside this branch's in-spa booking hours.",
  outsideHomeServiceHours:
    "Home Service is disabled or the selected time is outside Home Service hours for this branch.",
  noScheduledTherapist: "All qualified therapists are already booked or unavailable at this time.",
  noClockInWarning: NO_CHECKED_IN_STAFF_WARNING,
} as const;

export type CrmAvailabilityReasonCode =
  | "inactive_staff"
  | "wrong_branch"
  | "missing_service_capability"
  | "no_schedule_for_time"
  | "blocked_by_override"
  | "blocked_by_booking"
  | "attendance_required_for_walkin"
  | "outside_home_service_hours"
  | "outside_in_spa_hours"
  | "attendance_not_checked_in_preference_only"
  | "eligible";

export type CrmRejectedTherapistReason = {
  staff_id: string;
  full_name: string;
  active: boolean;
  branch_match: boolean;
  service_capability: boolean;
  schedule_available: boolean;
  override_blocked: boolean;
  booking_overlap: boolean;
  attendance_ignored_or_preferred: boolean;
  reason_code: CrmAvailabilityReasonCode;
};

function isMissingStaffProviderColumnError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("staff_type") &&
    (lower.includes("does not exist") ||
      lower.includes("schema cache") ||
      lower.includes("could not find"))
  );
}

function isMissingBranchServiceDurationColumnError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("custom_duration_minutes") &&
    (lower.includes("does not exist") ||
      lower.includes("schema cache") ||
      lower.includes("could not find"))
  );
}

function firstCategoryName(value: CategoryRelation | undefined): string | null {
  if (!value) return null;
  const category = Array.isArray(value) ? value[0] : value;
  return category?.name ?? null;
}

function uniqueSlotsByStaffAndTime(slots: AvailabilitySlot[]): AvailabilitySlot[] {
  const seen = new Set<string>();
  const out: AvailabilitySlot[] = [];

  for (const slot of slots) {
    const key = `${slot.staff_id}:${slot.slot_time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(slot);
  }

  return out;
}

async function getServiceTimings(
  supabase: AdminClient,
  branchId: string,
  serviceIds: string[]
): Promise<Map<string, ServiceTiming>> {
  if (serviceIds.length === 0) return new Map();

  const { data: services, error } = await supabase
    .from("services")
    .select("id, name, duration_minutes, buffer_before, buffer_after, service_categories ( name )")
    .in("id", serviceIds);

  if (error) throw new Error(`Failed to fetch service timings: ${error.message}`);

  let customDurations = new Map<string, number>();
  const overrides = await supabase
    .from("branch_services")
    .select("service_id, custom_duration_minutes")
    .eq("branch_id", branchId)
    .in("service_id", serviceIds);

  if (!overrides.error) {
    customDurations = new Map(
      (
        (overrides.data ?? []) as unknown as Array<{
          service_id: string;
          custom_duration_minutes?: number | null;
        }>
      )
        .filter((row) => typeof row.custom_duration_minutes === "number")
        .map((row) => [row.service_id, row.custom_duration_minutes as number])
    );
  } else if (!isMissingBranchServiceDurationColumnError(overrides.error.message)) {
    throw new Error(`Failed to fetch branch service durations: ${overrides.error.message}`);
  }

  return new Map(
    (
      (services ?? []) as Array<{
        id: string;
        name: string;
        duration_minutes: number;
        buffer_before: number;
        buffer_after: number;
        service_categories?: CategoryRelation;
      }>
    ).map((service) => [
      service.id,
      {
        id: service.id,
        name: service.name,
        categoryName: firstCategoryName(service.service_categories),
        durationMinutes: customDurations.get(service.id) ?? service.duration_minutes,
        bufferBefore: service.buffer_before,
        bufferAfter: service.buffer_after,
      },
    ])
  );
}

function totalBlockMinutes(
  serviceIds: string[],
  serviceTimings: Map<string, ServiceTiming>,
  selectedDurations?: number[]
): number {
  return serviceIds.reduce((sum, serviceId, index) => {
    const timing = serviceTimings.get(serviceId);
    if (!timing) return sum;
    return (
      sum +
      (selectedDurations?.[index] ?? timing.durationMinutes) +
      timing.bufferBefore +
      timing.bufferAfter
    );
  }, 0);
}

function normalizeMinuteWindow(startTime: string, endTime: string): { start: number; end: number } {
  const start = timeToMinutes(startTime);
  let end = timeToMinutes(endTime);
  if (end <= start) end += 1440;
  return { start, end };
}

function slotOverlapsNormalizedWindow(
  slotStart: number,
  checkMinutes: number,
  window: { start: number; end: number }
): boolean {
  if (rangesOverlap(slotStart, slotStart + checkMinutes, window.start, window.end)) {
    return true;
  }
  return (
    window.end > 1440 &&
    rangesOverlap(slotStart + 1440, slotStart + 1440 + checkMinutes, window.start, window.end)
  );
}

/**
 * When rescheduling an existing booking, `get_available_slots` SQL RPC still sees
 * the target booking row as busy. Re-enable slots on that staff member that were
 * blocked solely by `excludeBookingId` (after verifying no other blocking booking
 * or blocked_times entry occupies the window).
 */
async function unblockSlotsBlockedOnlyByExcludedBooking(input: {
  supabase: AdminClient;
  date: string;
  slots: AvailabilitySlot[];
  blockMinutes: number;
  defaultBlockMinutes: number;
  excludeBookingId?: string;
}): Promise<AvailabilitySlot[]> {
  if (
    !input.excludeBookingId ||
    input.slots.length === 0 ||
    !input.slots.some((s) => !s.available)
  ) {
    return input.slots;
  }

  const { data: dayBookings, error } = await input.supabase
    .from("bookings")
    .select("id, staff_id, start_time, end_time, status, hold_expires_at")
    .eq("booking_date", input.date);
  if (error || !Array.isArray(dayBookings)) {
    return input.slots;
  }

  const rows = dayBookings as BlockingBookingRow[];
  const excludedBooking = rows.find((row) => row.id === input.excludeBookingId);
  if (!excludedBooking?.staff_id) {
    return input.slots;
  }

  const targetStaffId = excludedBooking.staff_id;
  if (!input.slots.some((slot) => !slot.available && slot.staff_id === targetStaffId)) {
    return input.slots;
  }

  let blockedTimeRows: Array<{ start_time: string; end_time: string }> = [];
  try {
    const blockedRes = await input.supabase
      .from("blocked_times")
      .select("start_time, end_time")
      .eq("staff_id", targetStaffId)
      .eq("block_date", input.date);
    if (!blockedRes?.error && Array.isArray(blockedRes?.data)) {
      blockedTimeRows = blockedRes.data as Array<{ start_time: string; end_time: string }>;
    }
  } catch {
    blockedTimeRows = [];
  }

  const now = new Date();
  const excludedWindow = normalizeMinuteWindow(
    excludedBooking.start_time,
    excludedBooking.end_time
  );
  const otherWindows = [
    ...rows
      .filter(
        (row) =>
          row.id !== input.excludeBookingId &&
          row.staff_id === targetStaffId &&
          bookingBlocksAvailability(row, now)
      )
      .map((row) => normalizeMinuteWindow(row.start_time, row.end_time)),
    ...blockedTimeRows.map((row) => normalizeMinuteWindow(row.start_time, row.end_time)),
  ];
  const excludedCheckMinutes = Math.max(input.blockMinutes, input.defaultBlockMinutes);

  return input.slots.map((slot) => {
    if (slot.available || slot.staff_id !== targetStaffId) {
      return slot;
    }
    const slotStart = timeToMinutes(slot.slot_time);
    if (!slotOverlapsNormalizedWindow(slotStart, excludedCheckMinutes, excludedWindow)) {
      return slot;
    }
    const blockedByOther = otherWindows.some((window) =>
      slotOverlapsNormalizedWindow(slotStart, input.blockMinutes, window)
    );
    return blockedByOther ? slot : { ...slot, available: true };
  });
}

async function filterSlotsForFullBookingWindow(input: {
  supabase: AdminClient;
  date: string;
  slots: AvailabilitySlot[];
  blockMinutes: number;
  excludeBookingId?: string;
}): Promise<AvailabilitySlot[]> {
  const staffIds = Array.from(new Set(input.slots.map((slot) => slot.staff_id)));
  if (staffIds.length === 0) return input.slots;
  const { data, error } = await input.supabase
    .from("bookings")
    .select("id, staff_id, start_time, end_time, status, hold_expires_at")
    .eq("booking_date", input.date)
    .in("staff_id", staffIds);
  if (error) throw new Error(`Could not verify full booking window: ${error.message}`);
  const now = new Date();
  const blocked = new Map<string, Array<{ start: number; end: number }>>();
  for (const booking of (data ?? []) as BlockingBookingRow[]) {
    if (input.excludeBookingId && booking.id === input.excludeBookingId) continue;
    if (!bookingBlocksAvailability(booking, now)) continue;
    const windows = blocked.get(booking.staff_id) ?? [];
    windows.push(normalizeMinuteWindow(booking.start_time, booking.end_time));
    blocked.set(booking.staff_id, windows);
  }
  return input.slots.map((slot) => {
    if (!slot.available) return slot;
    const start = timeToMinutes(slot.slot_time);
    const end = start + input.blockMinutes;
    const conflict = (blocked.get(slot.staff_id) ?? []).some((window) =>
      rangesOverlap(start, end, window.start, window.end)
    );
    return { ...slot, available: end < 24 * 60 && !conflict };
  });
}

/**
 * Post-filter: confirms that each slot fits fully inside at least one valid
 * working window for that staff member.
 *
 * Window priority (matches the SQL RPC):
 *   1. schedule_override with explicit times → single override window
 *   2. schedule_override is_day_off = TRUE   → slot dropped
 *   3. individual staff_schedules rows        → ordered weekly windows
 *   4. no individual schedule                 → slot dropped
 *
 * Multi-window: overlapping or touching windows are evaluated as unique
 * continuous coverage, while split shifts with a real gap stay separate.
 */
async function filterSlotsToWorkingWindows(params: {
  supabase: AdminClient;
  date: string;
  slots: AvailabilitySlot[];
  totalBlockMinutes: number;
  branchId: string;
}): Promise<AvailabilitySlot[]> {
  if (params.slots.length === 0) return params.slots;
  if (params.totalBlockMinutes <= 0) return uniqueSlotsByStaffAndTime(params.slots);

  const staffIds = Array.from(new Set(params.slots.map((slot) => slot.staff_id)));
  const dayOfWeek = getDayOfWeekFromYmd(params.date);

  const [schedulesResult, overridesResult, borrowedEntries] = await Promise.all([
    params.supabase
      .from("staff_schedules")
      .select(
        "id, staff_id, shift_type, start_time, end_time, is_active, window_order, ends_next_day"
      )
      .in("staff_id", staffIds)
      .eq("day_of_week", dayOfWeek),
    params.supabase
      .from("schedule_overrides")
      .select("staff_id, shift_type, start_time, end_time, is_day_off, ends_next_day")
      .in("staff_id", staffIds)
      .eq("override_date", params.date),
    getActiveAssistanceAssignmentsForBranchDate({
      branchId: params.branchId,
      date: params.date,
      statuses: ["arrived_clocked_in"],
      supabase: params.supabase as never,
    }).catch(() => []),
  ]);

  if (schedulesResult.error) {
    throw new Error(`Staff schedule query failed: ${schedulesResult.error.message}`);
  }
  if (overridesResult.error) {
    throw new Error(`Schedule override query failed: ${overridesResult.error.message}`);
  }

  const borrowedByStaffId = new Map(borrowedEntries.map((entry) => [entry.staff.id, entry]));

  const individualRowsByStaff = new Map<string, IndividualScheduleSourceRow[]>();
  for (const row of (schedulesResult.data ?? []) as StaffScheduleRow[]) {
    const rows = individualRowsByStaff.get(row.staff_id) ?? [];
    rows.push({
      id: row.id ?? null,
      shift_type: row.shift_type ?? "single",
      start_time: row.start_time,
      end_time: row.end_time,
      is_active: row.is_active,
      window_order: row.window_order ?? null,
      ends_next_day: row.ends_next_day ?? null,
    });
    individualRowsByStaff.set(row.staff_id, rows);
  }

  const overridesByStaff = new Map<string, ScheduleOverrideRow>();
  for (const row of (overridesResult.data ?? []) as ScheduleOverrideRow[]) {
    overridesByStaff.set(row.staff_id, row);
  }

  return uniqueSlotsByStaffAndTime(
    params.slots.filter((slot) => {
      const borrowedEntry = borrowedByStaffId.get(slot.staff_id);
      const resolved = borrowedEntry
        ? borrowedEntry.schedule
        : resolveScheduleForStaffDay({
            override: overridesByStaff.get(slot.staff_id) ?? null,
            individualRows: individualRowsByStaff.get(slot.staff_id) ?? [],
          });

      if (!resolved.isWorking) return false;

      return doesDurationFitWithinScheduleWindows({
        slotStartTime: slot.slot_time,
        durationMinutes: params.totalBlockMinutes,
        windows: resolved.windows,
      });
    })
  );
}

async function getActiveStaffProviderRows(
  branchId: string,
  date?: string
): Promise<StaffProviderRow[]> {
  const supabase = createAdminClient();
  const [primary, borrowedEntries] = await Promise.all([
    supabase
      .from("staff")
      .select(
        "id, branch_id, is_active, staff_type, system_role, archived_at, merged_into_staff_id, metadata"
      )
      .eq("branch_id", branchId)
      .eq("is_active", true)
      .is("archived_at", null)
      .is("merged_into_staff_id", null),
    date
      ? getActiveAssistanceAssignmentsForBranchDate({
          branchId,
          date,
          statuses: ["arrived_clocked_in"],
          supabase: supabase as never,
        }).catch(() => [])
      : Promise.resolve([]),
  ]);

  let baseRows: StaffProviderRow[];
  if (!primary.error) {
    baseRows = ((primary.data ?? []) as StaffProviderRow[]).filter((member) =>
      isOperationalStaff(member as OperationalStaffFlags)
    );
  } else {
    if (!isMissingStaffProviderColumnError(primary.error.message)) {
      throw new Error(`Staff provider query failed: ${primary.error.message}`);
    }

    const fallback = await supabase
      .from("staff")
      .select("id, branch_id, is_active, system_role, archived_at, merged_into_staff_id, metadata")
      .eq("branch_id", branchId)
      .eq("is_active", true)
      .is("archived_at", null)
      .is("merged_into_staff_id", null);

    if (fallback.error) {
      throw new Error(`Staff provider fallback query failed: ${fallback.error.message}`);
    }

    baseRows = ((fallback.data ?? []) as Array<Omit<StaffProviderRow, "staff_type">>)
      .filter((member) => isOperationalStaff(member as OperationalStaffFlags))
      .map((member) => ({
        ...member,
        staff_type: null,
      }));
  }

  const seenIds = new Set(baseRows.map((member) => member.id));
  for (const entry of borrowedEntries) {
    if (seenIds.has(entry.staff.id) || !isOperationalStaff(entry.staff)) continue;
    seenIds.add(entry.staff.id);
    baseRows.push({
      id: entry.staff.id,
      branch_id: branchId,
      is_active: entry.staff.is_active,
      staff_type: entry.staff.staff_type,
      system_role: entry.staff.system_role,
      archived_at: entry.staff.archived_at,
      merged_into_staff_id: entry.staff.merged_into_staff_id,
      metadata: entry.staff.metadata,
    });
  }
  return baseRows;
}

async function fetchAvailableSlotsFromRpc(
  supabase: AdminClient,
  rpcArgs: {
    p_branch_id: string;
    p_service_id: string;
    p_staff_id?: string;
    p_date: string;
  }
): Promise<AvailabilitySlot[]> {
  const { data, error } = await supabase
    .rpc("get_available_slots", rpcArgs)
    .range(0, AVAILABILITY_RPC_ROW_LIMIT - 1);

  if (error) throw new Error(`Availability query failed: ${error.message}`);
  return (data ?? []) as AvailabilitySlot[];
}

/**
 * Loads the slots of many staff members with one query instead of one per person.
 * The server returns a limited number of rows at a time (1,000 by default), so
 * the exact total is requested and any remaining rows are fetched in order.
 */
async function fetchAvailableSlotsForStaff(
  supabase: AdminClient,
  rpcArgs: { p_branch_id: string; p_service_id: string; p_date: string },
  staffIds: string[]
): Promise<AvailabilitySlot[]> {
  if (staffIds.length === 0) return [];

  const rows: AvailabilitySlot[] = [];
  let total = 0;
  do {
    const { data, error, count } = await supabase
      .rpc("get_available_slots", rpcArgs, { count: "exact" })
      .in("staff_id", staffIds)
      .order("staff_id")
      .order("slot_time")
      .range(rows.length, rows.length + AVAILABILITY_RPC_ROW_LIMIT - 1);
    if (error) throw new Error(`Availability query failed: ${error.message}`);

    const page = (data ?? []) as AvailabilitySlot[];
    rows.push(...page);
    total = count ?? rows.length;
    // Never return a partial day: a missing therapist would look fully booked.
    if (page.length === 0 && rows.length < total) {
      throw new Error("Availability query failed: incomplete result");
    }
  } while (rows.length < total);

  // Keep the caller's staff order, which the per-person queries used to give.
  const byStaff = new Map<string, AvailabilitySlot[]>(staffIds.map((id) => [id, []]));
  for (const row of rows) byStaff.get(row.staff_id)?.push(row);
  return [...byStaff.values()].flat();
}

function serviceCapabilitySets(rows: StaffServiceRow[]) {
  const staffIdsByService = new Map<string, Set<string>>();
  const serviceIdsByStaff = new Map<string, Set<string>>();

  for (const row of rows) {
    const staffSet = staffIdsByService.get(row.service_id) ?? new Set<string>();
    staffSet.add(row.staff_id);
    staffIdsByService.set(row.service_id, staffSet);

    const serviceSet = serviceIdsByStaff.get(row.staff_id) ?? new Set<string>();
    serviceSet.add(row.service_id);
    serviceIdsByStaff.set(row.staff_id, serviceSet);
  }

  return { staffIdsByService, serviceIdsByStaff };
}

async function filterSlotsForQualifiedProviders(params: {
  branchId: string;
  date?: string;
  serviceIds: string[];
  slots: AvailabilitySlot[];
  serviceTimings: Map<string, ServiceTiming>;
  requireExplicitServiceAssignment?: boolean;
  allowStaffTypeFallbackAlongsideAssignments?: boolean;
}): Promise<AvailabilitySlot[]> {
  if (params.slots.length === 0 || params.serviceIds.length === 0) return params.slots;

  const supabase = createAdminClient();
  const [staffRows, capabilityResult] = await Promise.all([
    getActiveStaffProviderRows(params.branchId, params.date),
    supabase
      .from("staff_services")
      .select("staff_id, service_id")
      .in("service_id", params.serviceIds),
  ]);

  if (capabilityResult.error) {
    throw new Error(`Staff service capability query failed: ${capabilityResult.error.message}`);
  }

  const staffById = new Map(staffRows.map((member) => [member.id, member]));
  const slotStaffIds = new Set(params.slots.map((slot) => slot.staff_id));
  const scopedCapabilityRows = ((capabilityResult.data ?? []) as StaffServiceRow[]).filter(
    (row) => {
      const staff = staffById.get(row.staff_id);
      if (!staff) return false;
      if (!canActAsBookingServiceProvider(staff, true)) return false;

      return staff.staff_type
        ? staffTypeCanPerformService(staff.staff_type, params.serviceTimings.get(row.service_id))
        : true;
    }
  );
  const { staffIdsByService, serviceIdsByStaff } = serviceCapabilitySets(scopedCapabilityRows);
  const constrainedServiceIds = new Set(
    params.serviceIds.filter((serviceId) => {
      const mappedStaffIds = staffIdsByService.get(serviceId);
      return (
        !!mappedStaffIds && Array.from(mappedStaffIds).some((staffId) => slotStaffIds.has(staffId))
      );
    })
  );

  return params.slots.filter((slot) => {
    const staff = staffById.get(slot.staff_id);
    if (!staff) return false;

    const staffServiceIds = serviceIdsByStaff.get(slot.staff_id) ?? new Set<string>();
    const hasMatchingCapability = params.serviceIds.some((serviceId) =>
      staffServiceIds.has(serviceId)
    );

    if (!canActAsBookingServiceProvider(staff, hasMatchingCapability)) {
      return false;
    }

    if (params.requireExplicitServiceAssignment) {
      return params.serviceIds.every((serviceId) => staffServiceIds.has(serviceId));
    }

    if (params.allowStaffTypeFallbackAlongsideAssignments) {
      return params.serviceIds.every((serviceId) => {
        if (staffServiceIds.has(serviceId)) return true;
        const service = params.serviceTimings.get(serviceId);
        return staff.staff_type ? staffTypeCanPerformService(staff.staff_type, service) : false;
      });
    }

    return params.serviceIds.every((serviceId) => {
      const qualifiedStaffIds = staffIdsByService.get(serviceId);
      if (constrainedServiceIds.has(serviceId)) {
        return !!qualifiedStaffIds?.has(slot.staff_id);
      }

      const service = params.serviceTimings.get(serviceId);
      return staff.staff_type
        ? staffTypeCanPerformService(staff.staff_type, service)
        : hasMatchingCapability;
    });
  });
}

/**
 * Calls the get_available_slots RPC and returns all slots.
 * If staff_services rows exist for the selected service, slots are filtered to
 * those staff members. When no capability rows exist, legacy fallback still
 * excludes drivers, utility, CSR, admin, and manager-only staff.
 */
export async function getAvailableSlots(params: {
  branchId: string;
  serviceId: string;
  staffId?: string;
  date: string;
  deliveryMode?: ServiceDeliveryMode;
  requireStaffServiceAssignment?: boolean;
  allowStaffTypeFallbackAlongsideAssignments?: boolean;
  selectedDurationMinutes?: number;
  excludeBookingId?: string;
}): Promise<AvailabilitySlot[]> {
  const today = getBranchBusinessDate();
  if (params.date < today) return [];

  const serviceEligibility = await validateBranchServiceEligibility({
    branchId: params.branchId,
    serviceIds: [params.serviceId],
    audience: "management",
    deliveryMode: params.deliveryMode ?? "in_spa",
    useAdminClient: true,
  });
  if (!serviceEligibility.ok) return [];

  const supabase = createAdminClient();
  const serviceTimings = await getServiceTimings(supabase, params.branchId, [params.serviceId]);
  const defaultBlockMinutes = totalBlockMinutes([params.serviceId], serviceTimings);
  const blockMinutes = totalBlockMinutes(
    [params.serviceId],
    serviceTimings,
    params.selectedDurationMinutes === undefined ? undefined : [params.selectedDurationMinutes]
  );

  const rpcArgs = {
    p_branch_id: params.branchId,
    p_service_id: params.serviceId,
    p_date: params.date,
  };

  let slots: AvailabilitySlot[];
  if (params.staffId) {
    slots = await fetchAvailableSlotsFromRpc(supabase, {
      ...rpcArgs,
      p_staff_id: params.staffId,
    });
  } else {
    const staffRows = await getActiveStaffProviderRows(params.branchId, params.date);
    const candidateStaffIds = staffRows
      .filter((member) => canActAsBookingServiceProvider(member, true))
      .map((member) => member.id);

    slots = await fetchAvailableSlotsForStaff(supabase, rpcArgs, candidateStaffIds);
  }

  if (params.excludeBookingId) {
    slots = await unblockSlotsBlockedOnlyByExcludedBooking({
      supabase,
      date: params.date,
      slots,
      blockMinutes,
      defaultBlockMinutes,
      excludeBookingId: params.excludeBookingId,
    });
  }

  if (params.selectedDurationMinutes !== undefined) {
    slots = await filterSlotsForFullBookingWindow({
      supabase,
      date: params.date,
      slots,
      blockMinutes,
      excludeBookingId: params.excludeBookingId,
    });
  }
  slots = await filterSlotsToWorkingWindows({
    supabase,
    date: params.date,
    slots,
    totalBlockMinutes: blockMinutes,
    branchId: params.branchId,
  });

  slots = await filterSlotsForQualifiedProviders({
    branchId: params.branchId,
    date: params.date,
    serviceIds: [params.serviceId],
    slots,
    serviceTimings,
    requireExplicitServiceAssignment: params.requireStaffServiceAssignment,
    allowStaffTypeFallbackAlongsideAssignments: params.allowStaffTypeFallbackAlongsideAssignments,
  });

  slots = await filterSlotsByRoomAndHomeTravel({
    supabase,
    branchId: params.branchId,
    date: params.date,
    deliveryMode: params.deliveryMode === "home_service" ? "home_service" : "in_spa",
    blockMinutes,
    excludeBookingId: params.excludeBookingId,
    slots,
  });

  return filterPastSlotsForDate({
    selectedDate: params.date,
    slots,
    timezone: BRANCH_TIMEZONE,
  });
}

/**
 * When customer selects "any therapist", we call get_available_slots
 * with no staffId (returns all staff), then pick by seniority rule:
 *   Senior → Mid → Junior
 *   Tie-break: alphabetical by staff_name
 *
 * Returns the assigned staff_id, or throws SlotUnavailableError if none available.
 */
export async function assignTherapistBySeniority(params: {
  branchId: string;
  serviceId: string;
  date: string;
  startTime: string;
  requireStaffServiceAssignment?: boolean;
  selectedDurationMinutes?: number;
}): Promise<string> {
  const slots = await getAvailableSlots({
    branchId: params.branchId,
    serviceId: params.serviceId,
    date: params.date,
    requireStaffServiceAssignment: params.requireStaffServiceAssignment,
    selectedDurationMinutes: params.selectedDurationMinutes,
    // No staffId — returns all staff
  });

  // Filter to the requested time that is still available
  const candidates = slots.filter(
    (s) => s.available && s.slot_time.startsWith(params.startTime.substring(0, 5)) // compare HH:MM
  );

  if (candidates.length === 0) throw new SlotUnavailableError();

  const metrics = await getCandidateFcfsMetrics({
    branchId: params.branchId,
    date: params.date,
    staffIds: candidates.map((c) => c.staff_id),
  });
  candidates.sort((a, b) => compareCandidatesByFcfsAndShift(a, b, metrics));

  return candidates[0]!.staff_id;
}

/**
 * Multi-service variant of getAvailableSlots.
 * Combines durations of all selected services and post-filters slots so only
 * (staff, slot_time) pairs with the full combined window free are marked available.
 */
export async function getAvailableSlotsMulti(params: {
  branchId: string;
  serviceIds: string[];
  date: string;
  deliveryMode?: ServiceDeliveryMode;
  requireStaffServiceAssignment?: boolean;
  allowStaffTypeFallbackAlongsideAssignments?: boolean;
  selectedDurationMinutes?: number[];
  excludeBookingId?: string;
}): Promise<AvailabilitySlot[]> {
  const { branchId, serviceIds, date } = params;

  if (serviceIds.length === 0) return [];
  if (serviceIds.length === 1) {
    return getAvailableSlots({
      branchId,
      serviceId: serviceIds[0]!,
      date,
      deliveryMode: params.deliveryMode,
      requireStaffServiceAssignment: params.requireStaffServiceAssignment,
      allowStaffTypeFallbackAlongsideAssignments: params.allowStaffTypeFallbackAlongsideAssignments,
      selectedDurationMinutes: params.selectedDurationMinutes?.[0],
      excludeBookingId: params.excludeBookingId,
    });
  }

  const serviceEligibility = await validateBranchServiceEligibility({
    branchId,
    serviceIds,
    audience: "management",
    deliveryMode: params.deliveryMode ?? "in_spa",
    useAdminClient: true,
  });
  if (!serviceEligibility.ok) return [];

  const supabase = createAdminClient();
  const serviceTimings = await getServiceTimings(supabase, branchId, serviceIds);
  const totalMinutes = totalBlockMinutes(
    serviceIds,
    serviceTimings,
    params.selectedDurationMinutes
  );

  // 1. Total effective duration across all services
  if (totalMinutes <= 0) return [];

  // 2. Get base slots using first service (provides correct slot intervals)
  const baseSlots = await getAvailableSlots({
    branchId,
    serviceId: serviceIds[0]!,
    date,
    deliveryMode: params.deliveryMode,
    requireStaffServiceAssignment: params.requireStaffServiceAssignment,
    allowStaffTypeFallbackAlongsideAssignments: params.allowStaffTypeFallbackAlongsideAssignments,
    excludeBookingId: params.excludeBookingId,
  });
  if (baseSlots.length === 0) return [];

  // 3. Fetch existing bookings for the day to validate full combined window
  const staffIds = Array.from(new Set(baseSlots.map((slot) => slot.staff_id)));
  const { data: dayBookings, error: dayBookingsError } = await supabase
    .from("bookings")
    .select("id, staff_id, start_time, end_time, status, hold_expires_at")
    .eq("booking_date", date)
    .in("staff_id", staffIds);
  if (dayBookingsError)
    throw new Error(`Could not verify full booking window: ${dayBookingsError.message}`);

  const bookingsByStaff = new Map<string, Array<{ start: number; end: number }>>();
  const now = new Date();
  for (const b of (dayBookings ?? []) as Array<BlockingBookingRow & { id?: string }>) {
    if (params.excludeBookingId && b.id === params.excludeBookingId) continue;
    if (!bookingBlocksAvailability(b, now)) continue;

    if (!bookingsByStaff.has(b.staff_id)) bookingsByStaff.set(b.staff_id, []);
    bookingsByStaff.get(b.staff_id)!.push({
      start: timeToMinutes(b.start_time),
      end: timeToMinutes(b.end_time),
    });
  }

  const combinedSlots = baseSlots.map((slot) => {
    if (!slot.available) return slot;

    const slotStart = timeToMinutes(slot.slot_time);
    const slotEnd = slotStart + totalMinutes;

    const staffBookings = bookingsByStaff.get(slot.staff_id) ?? [];
    const hasConflict = staffBookings.some((b) =>
      rangesOverlap(slotStart, slotEnd, b.start, b.end)
    );

    return { ...slot, available: !hasConflict };
  });

  const workingSlots = await filterSlotsToWorkingWindows({
    supabase,
    date,
    slots: combinedSlots,
    totalBlockMinutes: totalMinutes,
    branchId,
  });

  const qualifiedSlots = await filterSlotsForQualifiedProviders({
    branchId,
    serviceIds,
    slots: workingSlots,
    serviceTimings,
    requireExplicitServiceAssignment: params.requireStaffServiceAssignment,
    allowStaffTypeFallbackAlongsideAssignments: params.allowStaffTypeFallbackAlongsideAssignments,
  });

  const unifiedSlots = await filterSlotsByRoomAndHomeTravel({
    supabase,
    branchId,
    date,
    deliveryMode: params.deliveryMode === "home_service" ? "home_service" : "in_spa",
    blockMinutes: totalMinutes,
    excludeBookingId: params.excludeBookingId,
    slots: qualifiedSlots,
  });

  // Belt-and-suspenders: ensure same-day past slots are never returned even if
  // they somehow survived the baseSlots filter (e.g. clock skew between the RPC
  // call and this post-filter, or a future code path that bypasses getAvailableSlots).
  return filterPastSlotsForDate({
    selectedDate: date,
    slots: unifiedSlots,
    timezone: BRANCH_TIMEZONE,
  });
}

async function getActiveCheckinQueue(params: {
  branchId: string;
  date: string;
  staffIds: string[];
}): Promise<Map<string, number>> {
  if (params.staffIds.length === 0) return new Map();

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("staff_shift_checkins")
    .select("staff_id, checked_in_at, scheduled_start_at")
    .eq("branch_id", params.branchId)
    .eq("shift_date", params.date)
    .eq("status", "checked_in")
    .eq("is_test", false)
    .is("checked_out_at", null)
    .in("staff_id", params.staffIds)
    .order("checked_in_at", { ascending: true });

  if (error) throw new Error(`Attendance queue lookup failed: ${error.message}`);

  const queue = new Map<string, number>();
  const nowMs = Date.now();
  for (const row of (data ?? []) as ActiveCheckinQueueRow[]) {
    const checkedInMs = Date.parse(row.checked_in_at ?? "");
    if (
      !Number.isFinite(checkedInMs) ||
      checkedInMs > nowMs ||
      checkedInMs < nowMs - 18 * 60 * 60_000
    )
      continue;
    // Early arrival alone must not make staff available for bookings before scheduled duty begins.
    const scheduledStartMs = row.scheduled_start_at ? Date.parse(row.scheduled_start_at) : NaN;
    if (Number.isFinite(scheduledStartMs) && nowMs < scheduledStartMs) continue;
    if (!queue.has(row.staff_id)) queue.set(row.staff_id, queue.size + 1);
  }

  return queue;
}

async function getCandidateFcfsMetrics(params: {
  branchId: string;
  date: string;
  staffIds: string[];
}): Promise<{
  checkinQueue: Map<string, number>;
  workloadCount: Map<string, number>;
  shiftEndMinutes: Map<string, number>;
}> {
  const uniqueIds = Array.from(new Set(params.staffIds));
  if (uniqueIds.length === 0) {
    return {
      checkinQueue: new Map(),
      workloadCount: new Map(),
      shiftEndMinutes: new Map(),
    };
  }

  const supabase = createAdminClient();
  const dayOfWeek = getDayOfWeekFromYmd(params.date);

  const [checkinQueue, bookingsRes, schedulesRes, overridesRes] = await Promise.all([
    getActiveCheckinQueue({ branchId: params.branchId, date: params.date, staffIds: uniqueIds }),
    supabase
      .from("bookings")
      .select("staff_id, start_time, end_time, status, hold_expires_at")
      .eq("branch_id", params.branchId)
      .eq("booking_date", params.date)
      .in("staff_id", uniqueIds),
    supabase
      .from("staff_schedules")
      .select("staff_id, start_time, end_time, is_active")
      .in("staff_id", uniqueIds)
      .eq("day_of_week", dayOfWeek)
      .eq("is_active", true),
    supabase
      .from("schedule_overrides")
      .select("staff_id, start_time, end_time, is_day_off")
      .in("staff_id", uniqueIds)
      .eq("override_date", params.date),
  ]);

  const workloadCount = new Map<string, number>();
  const now = new Date();
  for (const b of (bookingsRes.data ?? []) as BlockingBookingRow[]) {
    if (!bookingBlocksAvailability(b, now)) continue;
    workloadCount.set(b.staff_id, (workloadCount.get(b.staff_id) ?? 0) + 1);
  }

  const shiftEndMinutes = new Map<string, number>();
  for (const s of (schedulesRes.data ?? []) as Array<{ staff_id: string; end_time: string }>) {
    const endMins = timeToMinutes(s.end_time);
    const prev = shiftEndMinutes.get(s.staff_id);
    if (prev === undefined || endMins < prev) shiftEndMinutes.set(s.staff_id, endMins);
  }
  for (const o of (overridesRes.data ?? []) as Array<{
    staff_id: string;
    end_time: string | null;
    is_day_off: boolean;
  }>) {
    if (!o.is_day_off && o.end_time) {
      shiftEndMinutes.set(o.staff_id, timeToMinutes(o.end_time));
    }
  }

  return { checkinQueue, workloadCount, shiftEndMinutes };
}

function compareCandidatesByFcfsAndShift(
  a: { staff_id: string; staff_tier?: string; staff_name: string },
  b: { staff_id: string; staff_tier?: string; staff_name: string },
  metrics: {
    checkinQueue: Map<string, number>;
    workloadCount: Map<string, number>;
    shiftEndMinutes: Map<string, number>;
  }
): number {
  const TIER_ORDER: Record<string, number> = { senior: 0, mid: 1, junior: 2 };

  if (metrics.checkinQueue.size > 0) {
    const aCheckedIn = metrics.checkinQueue.has(a.staff_id);
    const bCheckedIn = metrics.checkinQueue.has(b.staff_id);
    if (aCheckedIn !== bCheckedIn) return aCheckedIn ? -1 : 1;
  }

  const aLoad = metrics.workloadCount.get(a.staff_id) ?? 0;
  const bLoad = metrics.workloadCount.get(b.staff_id) ?? 0;
  if (aLoad !== bLoad) return aLoad - bLoad;

  const aQueue = metrics.checkinQueue.get(a.staff_id) ?? 9999;
  const bQueue = metrics.checkinQueue.get(b.staff_id) ?? 9999;
  if (aQueue !== bQueue) return aQueue - bQueue;

  const aEnd = metrics.shiftEndMinutes.get(a.staff_id) ?? 9999;
  const bEnd = metrics.shiftEndMinutes.get(b.staff_id) ?? 9999;
  if (aEnd !== bEnd) return aEnd - bEnd;

  const tierDiff = (TIER_ORDER[a.staff_tier ?? ""] ?? 9) - (TIER_ORDER[b.staff_tier ?? ""] ?? 9);
  if (tierDiff !== 0) return tierDiff;
  return a.staff_name.localeCompare(b.staff_name);
}

/**
 * Multi-service variant of assignTherapistBySeniority.
 * Finds available therapists for the combined duration and assigns by tier priority.
 */
export async function assignTherapistBySeniorityMulti(params: {
  branchId: string;
  serviceIds: string[];
  date: string;
  startTime: string;
  deliveryMode?: ServiceDeliveryMode;
  requireStaffServiceAssignment?: boolean;
  selectedDurationMinutes?: number[];
}): Promise<string> {
  const assignment = await assignTherapistBySeniorityMultiDetailed(params);
  return assignment.staffId;
}

export async function assignTherapistBySeniorityMultiDetailed(params: {
  branchId: string;
  serviceIds: string[];
  date: string;
  startTime: string;
  deliveryMode?: ServiceDeliveryMode;
  preferCheckedIn?: boolean;
  requireStaffServiceAssignment?: boolean;
  allowStaffTypeFallbackAlongsideAssignments?: boolean;
  selectedDurationMinutes?: number[];
}): Promise<{ staffId: string; warning?: string }> {
  const slots = await getAvailableSlotsMulti({
    branchId: params.branchId,
    serviceIds: params.serviceIds,
    date: params.date,
    deliveryMode: params.deliveryMode,
    requireStaffServiceAssignment: params.requireStaffServiceAssignment,
    allowStaffTypeFallbackAlongsideAssignments: params.allowStaffTypeFallbackAlongsideAssignments,
    selectedDurationMinutes: params.selectedDurationMinutes,
  });

  const candidates = slots.filter(
    (s) => s.available && s.slot_time.startsWith(params.startTime.substring(0, 5))
  );

  if (candidates.length === 0) throw new SlotUnavailableError();

  const useAttendancePreference =
    params.preferCheckedIn === true || params.date === getBranchBusinessDate();
  const metrics = await getCandidateFcfsMetrics({
    branchId: params.branchId,
    date: params.date,
    staffIds: candidates.map((slot) => slot.staff_id),
  });

  candidates.sort((a, b) => compareCandidatesByFcfsAndShift(a, b, metrics));

  return {
    staffId: candidates[0]!.staff_id,
    warning:
      useAttendancePreference && metrics.checkinQueue.size === 0
        ? NO_CHECKED_IN_STAFF_WARNING
        : undefined,
  };
}

export async function getScheduledAvailabilityFallbackWarning(params: {
  branchId: string;
  serviceIds: string[];
  date: string;
  startTime: string;
  deliveryMode?: ServiceDeliveryMode;
  requireStaffServiceAssignment?: boolean;
  allowStaffTypeFallbackAlongsideAssignments?: boolean;
}): Promise<string | undefined> {
  const slots = await getAvailableSlotsMulti({
    branchId: params.branchId,
    serviceIds: params.serviceIds,
    date: params.date,
    deliveryMode: params.deliveryMode,
    requireStaffServiceAssignment: params.requireStaffServiceAssignment,
    allowStaffTypeFallbackAlongsideAssignments: params.allowStaffTypeFallbackAlongsideAssignments,
  });

  const candidates = slots.filter(
    (s) => s.available && s.slot_time.startsWith(params.startTime.substring(0, 5))
  );

  if (candidates.length === 0) return undefined;

  const checkedInQueue = await getActiveCheckinQueue({
    branchId: params.branchId,
    date: params.date,
    staffIds: Array.from(new Set(candidates.map((slot) => slot.staff_id))),
  });

  return checkedInQueue.size === 0 ? NO_CHECKED_IN_STAFF_WARNING : undefined;
}

/**
 * Verifies a specific slot is still available.
 * Throws SlotUnavailableError if taken (race condition protection).
 */
export async function assertSlotAvailable(params: {
  branchId: string;
  serviceId: string;
  staffId: string;
  date: string;
  startTime: string;
}): Promise<void> {
  const slots = await getAvailableSlots({
    branchId: params.branchId,
    serviceId: params.serviceId,
    staffId: params.staffId,
    date: params.date,
  });

  const slot = slots.find(
    (s) => s.staff_id === params.staffId && s.slot_time.startsWith(params.startTime.substring(0, 5))
  );

  if (!slot?.available) throw new SlotUnavailableError();
}

export async function assertMultiServiceSlotAvailable(params: {
  branchId: string;
  serviceIds: string[];
  staffId: string;
  date: string;
  startTime: string;
}): Promise<void> {
  const slots = await getAvailableSlotsMulti({
    branchId: params.branchId,
    serviceIds: params.serviceIds,
    date: params.date,
  });

  const slot = slots.find(
    (candidate) =>
      candidate.staff_id === params.staffId &&
      candidate.available &&
      candidate.slot_time.startsWith(params.startTime.substring(0, 5))
  );

  if (!slot) throw new SlotUnavailableError();
}

export type OrderAttendeeRequirement = {
  id?: string;
  serviceIds: string[];
  selectedDurationMinutes?: number[];
};

/**
 * Calculates availability for a multi-attendee booking order.
 * - Same attendee's services run sequentially (handled by getAvailableSlotsMulti)
 * - Different attendees run concurrently at the same startTime
 * - Requires enough distinct, qualified therapists free simultaneously for all attendees.
 */
export async function getAvailableSlotsForOrder(params: {
  branchId: string;
  attendees: OrderAttendeeRequirement[];
  date: string;
  deliveryMode?: ServiceDeliveryMode;
  requireStaffServiceAssignment?: boolean;
  allowStaffTypeFallbackAlongsideAssignments?: boolean;
}): Promise<AvailabilitySlot[]> {
  const { branchId, attendees, date, deliveryMode } = params;

  if (attendees.length === 0) return [];
  if (attendees.length === 1) {
    return getAvailableSlotsMulti({
      branchId,
      serviceIds: attendees[0]!.serviceIds,
      date,
      deliveryMode,
      requireStaffServiceAssignment: params.requireStaffServiceAssignment,
      allowStaffTypeFallbackAlongsideAssignments: params.allowStaffTypeFallbackAlongsideAssignments,
      selectedDurationMinutes: attendees[0]!.selectedDurationMinutes,
    });
  }

  // Multi-attendee order: get candidate slots for each attendee concurrently
  const attendeeSlots = await withSharedReads(() =>
    Promise.all(
      attendees.map((attendee) =>
        getAvailableSlotsMulti({
          branchId,
          serviceIds: attendee.serviceIds,
          date,
          deliveryMode,
          requireStaffServiceAssignment: params.requireStaffServiceAssignment,
          allowStaffTypeFallbackAlongsideAssignments:
            params.allowStaffTypeFallbackAlongsideAssignments,
          selectedDurationMinutes: attendee.selectedDurationMinutes,
        })
      )
    )
  );

  // Collect all unique slot times across all attendees
  const allSlotTimes = new Set<string>();
  for (const slots of attendeeSlots) {
    for (const slot of slots) {
      allSlotTimes.add(slot.slot_time);
    }
  }

  const sortedSlotTimes = Array.from(allSlotTimes).sort();
  const orderSlots: AvailabilitySlot[] = [];

  for (const slotTime of sortedSlotTimes) {
    const candidatesPerAttendee: string[][] = [];
    let allAttendeesHaveCandidates = true;

    for (let i = 0; i < attendees.length; i++) {
      const attendeeSlotList = attendeeSlots[i]!;
      const availableStaff = attendeeSlotList
        .filter((s) => s.slot_time === slotTime && s.available)
        .map((s) => s.staff_id);

      if (availableStaff.length === 0) {
        allAttendeesHaveCandidates = false;
        break;
      }
      candidatesPerAttendee.push(availableStaff);
    }

    const isAvailable =
      allAttendeesHaveCandidates && findDistinctStaffAssignment(candidatesPerAttendee) !== null;

    // Pick first candidate's slot metadata for display
    const firstAttendeeSlots = attendeeSlots[0]!;
    const matchingFirst = firstAttendeeSlots.find((s) => s.slot_time === slotTime);

    orderSlots.push({
      staff_id: matchingFirst?.staff_id ?? "auto",
      staff_name: isAvailable ? "Available Therapists" : "Unavailable",
      staff_tier: (matchingFirst?.staff_tier ?? "senior") as StaffTier,
      slot_time: slotTime,
      available: isAvailable,
    });
  }

  return filterPastSlotsForDate({
    selectedDate: date,
    slots: orderSlots,
    timezone: BRANCH_TIMEZONE,
  });
}

export { GroupTherapistAllocationError };

export function filterGroupBookingCandidatesByAttendance<T extends { staff_id: string }>(
  candidates: T[],
  checkinQueue: ReadonlyMap<string, number>,
  requireCurrentCheckIn: boolean
): T[] {
  return requireCurrentCheckIn
    ? candidates.filter((candidate) => checkinQueue.has(candidate.staff_id))
    : candidates;
}

/**
 * Assigns distinct therapists to each attendee concurrently at startTime.
 * Prioritizes seniority and ensures no therapist is double-booked across attendees.
 */
export function assignTherapistsForOrder(
  params: AssignTherapistsForOrderParams
): Promise<Array<{ attendeeId?: string; staffId: string }>> {
  // Choosing therapists only reads; the booking write that follows is outside.
  return withSharedReads(() => assignTherapistsForOrderFromReads(params));
}

type AssignTherapistsForOrderParams = {
  branchId: string;
  attendees: Array<{
    id?: string;
    serviceIds: string[];
    selectedDurationMinutes?: number[];
    startTime?: string;
    staffId?: string;
  }>;
  date: string;
  startTime: string;
  deliveryMode?: ServiceDeliveryMode;
  preferredStaffId?: string;
  requireStaffServiceAssignment?: boolean;
  requireCurrentCheckIn?: boolean;
  crmBookingMode?: "walkin" | "phone" | "standard_future" | "home_service";
  travelBufferMins?: number;
  allowPastStartTime?: boolean;
};

async function assignTherapistsForOrderFromReads(
  params: AssignTherapistsForOrderParams
): Promise<Array<{ attendeeId?: string; staffId: string }>> {
  const { branchId, attendees, date, startTime, deliveryMode, preferredStaffId } = params;

  if (attendees.length === 0) throw new SlotUnavailableError();

  if (params.crmBookingMode) {
    const { resolveExactCrmBookingTime } = await import("./exact-crm-booking-time");
    const resolved = await Promise.all(
      attendees.map((attendee, index) =>
        resolveExactCrmBookingTime({
          branchId,
          serviceIds: attendee.serviceIds,
          selectedDurationMinutes: attendee.selectedDurationMinutes,
          date,
          startTime: attendee.startTime ?? startTime,
          bookingMode: params.crmBookingMode!,
          deliveryType: deliveryMode === "home_service" ? "home_service" : "in_spa",
          staffId: attendee.staffId ?? (index === 0 ? preferredStaffId : undefined),
          travelBufferMins: params.travelBufferMins,
          allowPastStartTime: params.allowPastStartTime,
        })
      )
    );
    const candidates = resolved.map((result, index) => {
      const selected = attendees[index]!.staffId ?? (index === 0 ? preferredStaffId : undefined);
      const providers = result.providers.filter(
        (provider) => provider.selectable && (!selected || provider.staffId === selected)
      );
      if (!providers.length)
        throw new GroupTherapistAllocationError(
          "INDIVIDUAL_THERAPIST_UNAVAILABLE",
          index,
          attendees[index]!.serviceIds,
          result.message ??
            `No qualified provider is available for guest ${index + 1}. Save the request or choose another arrangement.`
        );
      return providers;
    });
    const windows = candidates.map((providers) => {
      const provider = providers[0]!;
      return {
        start: timeToMinutes(provider.operationalStartTime!),
        end: timeToMinutes(provider.operationalEndTime!),
      };
    });
    const assignment = assignStaffToWindows(
      candidates.map((providers) => providers.map((provider) => provider.staffId)),
      windows
    );
    if (!assignment)
      throw new GroupTherapistAllocationError(
        "GROUP_THERAPIST_CAPACITY_EXCEEDED",
        undefined,
        undefined,
        "Every guest needs a feasible provider window. Stagger the guest start times or save the entire request for arrangement."
      );
    return attendees.map((attendee, index) => ({
      attendeeId: attendee.id,
      staffId: assignment[index]!,
    }));
  }

  const TIER_ORDER: Record<string, number> = { senior: 0, mid: 1, junior: 2 };

  // If preferred staff is specified and capable for attendee 0, prioritize them
  const candidateLists = await Promise.all(
    attendees.map(async (attendee, idx) => {
      const slots = await getAvailableSlotsMulti({
        branchId,
        serviceIds: attendee.serviceIds,
        date,
        deliveryMode,
        requireStaffServiceAssignment: params.requireStaffServiceAssignment ?? true,
        selectedDurationMinutes: attendee.selectedDurationMinutes,
      });

      const candidates = slots.filter(
        (s) => s.available && s.slot_time.startsWith(startTime.substring(0, 5))
      );

      const metrics = await getCandidateFcfsMetrics({
        branchId,
        date,
        staffIds: candidates.map((c) => c.staff_id),
      });
      const eligibleCandidates = filterGroupBookingCandidatesByAttendance(
        candidates,
        metrics.checkinQueue,
        params.requireCurrentCheckIn === true
      );
      eligibleCandidates.sort((a, b) => compareCandidatesByFcfsAndShift(a, b, metrics));

      let staffIds = eligibleCandidates.map((c) => c.staff_id);

      // If preferred staff is specified and capable for attendee 0, prioritize them
      if (idx === 0 && preferredStaffId && staffIds.includes(preferredStaffId)) {
        staffIds = [preferredStaffId, ...staffIds.filter((id) => id !== preferredStaffId)];
      }

      return staffIds;
    })
  );

  // Check if any individual attendee has 0 qualified therapists
  for (let idx = 0; idx < attendees.length; idx++) {
    if (candidateLists[idx]!.length === 0) {
      throw new GroupTherapistAllocationError(
        "INDIVIDUAL_THERAPIST_UNAVAILABLE",
        idx,
        attendees[idx]!.serviceIds,
        `No qualified therapist is available for attendee ${idx + 1} at this time.`
      );
    }
  }

  const assignment = findDistinctStaffAssignment(candidateLists);
  if (!assignment || assignment.length !== attendees.length) {
    const availableCount = new Set(candidateLists.flat()).size;
    throw new GroupTherapistAllocationError(
      "GROUP_THERAPIST_CAPACITY_EXCEEDED",
      undefined,
      undefined,
      availableCount < attendees.length
        ? `Only ${availableCount} qualified therapists are available at this time. This group requires ${attendees.length} simultaneous therapist assignments.`
        : `The available therapists cannot cover every guest's service requirements simultaneously at this time.`
    );
  }

  return attendees.map((attendee, idx) => ({
    attendeeId: attendee.id,
    staffId: assignment[idx]!,
  }));
}
