import { getBranchBusinessDate, timeToMinutes, rangesOverlap } from "@/lib/engine/slot-time";
import { NO_CHECKED_IN_STAFF_WARNING } from "@/lib/engine/availability";
import {
  canActAsBookingServiceProvider,
  staffTypeCanPerformService,
  type ServiceCapabilityContext,
} from "@/lib/staff/service-providers";
import {
  evaluateDriverEligibilityForWindow,
  parseDriverVehicleCapacity,
  type DriverBlockedTimeRow,
  type DriverOverrideRow,
  type DriverScheduleRow,
  type DriverTripForConflictCheck,
} from "@/lib/home-service/driver-eligibility";
import { isAttendanceEnforcementEnabled } from "@/lib/config/mvp-flags";
import {
  doesDurationFitWithinScheduleWindows,
  resolveScheduleForStaffDay,
  type IndividualScheduleSourceRow,
  type ResolvedStaffSchedule,
  type ScheduleOverrideSourceRow,
} from "@/lib/schedule/resolve-staff-schedule";

// ── Types ──────────────────────────────────────────────────────────────────────

export type RecommendationType = "therapist" | "driver";
export type RecommendationBookingMode =
  | "walkin"
  | "phone"
  | "home_service"
  | "standard_future"
  | "online"
  | "unknown";

export type ScoredStaff = {
  staffId: string;
  displayName: string;
  roleLabel: string;
  tier: string | null;
  recommendationType: RecommendationType;
  score: number;
  status: "recommended" | "available" | "warning" | "unavailable";
  reasons: string[];
  warnings: string[];
  queuePosition?: number | null;
  checkedInAt?: string | null;
  attendanceState?: "checked_in" | "checked_out" | "not_arrived" | "unknown";
  workloadCount?: number;
  eligibilityStatusLabel?: string;
  eligibilityCode?: string;
};

export type StaffForScoring = {
  id: string;
  full_name: string;
  staff_type: string | null;
  system_role: string | null;
  tier: string | null;
  is_active: boolean;
  branch_id: string;
  archived_at?: string | null;
  merged_into_staff_id?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type ScheduleForScoring = {
  id?: string | null;
  staff_id: string;
  day_of_week: number;
  start_time: string;
  end_time: string;
  is_active: boolean;
  shift_type: string | null;
  window_order?: number | null;
  ends_next_day?: boolean | null;
};

export type OverrideForScoring = {
  staff_id: string;
  override_date: string;
  is_day_off: boolean;
  shift_type: string | null;
  start_time: string | null;
  end_time: string | null;
};

export type BlockForScoring = {
  staff_id: string;
  block_date: string;
  start_time: string;
  end_time: string;
};

export type CheckinForScoring = {
  staff_id: string;
  shift_date: string;
  status: string;
  checked_in_at: string | null;
  checked_out_at: string | null;
  attendance_status: string | null;
  shift_type: string | null;
  branch_id: string;
};

export type ConflictBooking = {
  booking_id?: string;
  order_id?: string | null;
  staff_id: string;
  start_time: string;
  end_time: string;
  travel_buffer_mins?: number | null;
  booking_progress_status?: string | null;
  metadata?: unknown;
  status: string;
};

export type StaffServiceMapping = {
  staff_id: string;
  service_id: string;
};

export type StaffPreference = {
  staff_id: string;
  can_do_home_service: boolean;
  can_drive: boolean;
  max_services_per_day: number | null;
  max_trips_per_day: number | null;
};

export type ServiceContext = ServiceCapabilityContext & {
  id: string;
  duration_minutes: number;
};

export type RecommendationContext = {
  branchId?: string;
  bookingDate: string;
  bookingStartTime: string;
  bookingEndTime: string;
  bookingMode: RecommendationBookingMode;
  isHomeService: boolean;
  targetBookingIds?: string[];
  targetOrderId?: string | null;
  targetVehicleJourneyId?: string | null;
  travelBufferMins?: number | null;
  requestedPassengerCount?: number;
  service: ServiceContext | null;
  staffList: StaffForScoring[];
  staffServices: StaffServiceMapping[];
  schedules: ScheduleForScoring[];
  overrides: OverrideForScoring[];
  blockedTimes: BlockForScoring[];
  checkins: CheckinForScoring[];
  existingBookings: ConflictBooking[];
  preferences: StaffPreference[];
};

// ── Scoring constants ──────────────────────────────────────────────────────────

const SCORE = {
  checkedIn: 40,
  queuePosition1: 30,
  queuePosition2: 25,
  queuePosition3: 20,
  queuePosition4Plus: 15,
  noConflict: 30,
  sameBranch: 20,
  serviceCapable: 20,
  insideShift: 15,
  shiftAlignment: 10,
  lessWorkload: 10,
  notCheckedIn: -50,
  activeConflict: -50,
  blockedTime: -30,
  dayOff: -30,
  noSchedule: -20,
} as const;

const STATUS_THRESHOLDS = {
  recommended: 60,
  available: 20,
  warning: 0,
} as const;

// ── Helpers ────────────────────────────────────────────────────────────────────

function dayOfWeekFromYmd(date: string): number {
  const [y = "0", m = "1", d = "1"] = date.split("-");
  return new Date(Number(y), Number(m) - 1, Number(d)).getDay();
}

function formatAttendanceTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-PH", {
    hour: "numeric",
    minute: "2-digit",
  });
}

function timesOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  return rangesOverlap(
    timeToMinutes(startA),
    timeToMinutes(endA),
    timeToMinutes(startB),
    timeToMinutes(endB)
  );
}

function workloadToday(staffId: string, existingBookings: ConflictBooking[]): number {
  return existingBookings.filter((b) => b.staff_id === staffId).length;
}

function hasBlockedTime(
  staffId: string,
  bookingDate: string,
  bookingStart: string,
  bookingEnd: string,
  blockedTimes: BlockForScoring[]
): boolean {
  return blockedTimes.some(
    (b) =>
      b.staff_id === staffId &&
      b.block_date === bookingDate &&
      timesOverlap(b.start_time, b.end_time, bookingStart, bookingEnd)
  );
}

function bookingDurationMinutes(startTime: string, endTime: string): number {
  const start = timeToMinutes(startTime);
  let end = timeToMinutes(endTime);
  if (start === null || end === null) return 1;
  if (end <= start) end += 24 * 60;
  return Math.max(1, end - start);
}

function resolveScoringSchedule(
  staff: StaffForScoring,
  dayOfWeek: number,
  ctx: RecommendationContext
): ResolvedStaffSchedule {
  const override = ctx.overrides.find(
    (candidate) => candidate.staff_id === staff.id && candidate.override_date === ctx.bookingDate
  );
  const individualRows: IndividualScheduleSourceRow[] = ctx.schedules
    .filter((schedule) => schedule.staff_id === staff.id && schedule.day_of_week === dayOfWeek)
    .map((schedule) => ({
      id: schedule.id ?? null,
      shift_type: schedule.shift_type,
      start_time: schedule.start_time,
      end_time: schedule.end_time,
      is_active: schedule.is_active,
      window_order: schedule.window_order ?? null,
      ends_next_day: schedule.ends_next_day ?? null,
    }));
  const scheduleOverride: ScheduleOverrideSourceRow = override
    ? {
        is_day_off: override.is_day_off,
        shift_type: override.shift_type,
        start_time: override.start_time,
        end_time: override.end_time,
      }
    : null;

  return resolveScheduleForStaffDay({
    override: scheduleOverride,
    individualRows,
    staff,
  });
}

function bookingFitsResolvedSchedule(
  schedule: ResolvedStaffSchedule,
  ctx: RecommendationContext
): boolean {
  if (schedule.status !== "resolved") return false;
  const durationMinutes = bookingDurationMinutes(ctx.bookingStartTime, ctx.bookingEndTime);
  return doesDurationFitWithinScheduleWindows({
    slotStartTime: ctx.bookingStartTime,
    durationMinutes,
    windows: schedule.windows,
  });
}

function hasBookingConflict(
  staffId: string,
  bookingStart: string,
  bookingEnd: string,
  existingBookings: ConflictBooking[]
): boolean {
  return existingBookings.some(
    (b) =>
      b.staff_id === staffId &&
      !["cancelled", "no_show"].includes(b.status) &&
      timesOverlap(b.start_time, b.end_time, bookingStart, bookingEnd)
  );
}

function getStaffPreference(
  staffId: string,
  preferences: StaffPreference[]
): StaffPreference | undefined {
  return preferences.find((preference) => preference.staff_id === staffId);
}

function isCheckedInToday(
  staffId: string,
  bookingDate: string,
  checkins: CheckinForScoring[]
): boolean {
  return checkins.some(
    (c) =>
      c.staff_id === staffId &&
      c.shift_date === bookingDate &&
      c.status === "checked_in" &&
      !c.checked_out_at
  );
}

function hasActiveCheckinsForDate(bookingDate: string, checkins: CheckinForScoring[]): boolean {
  return checkins.some(
    (c) => c.shift_date === bookingDate && c.status === "checked_in" && !c.checked_out_at
  );
}

function shouldUseAttendancePreference(ctx: RecommendationContext): boolean {
  return (
    ctx.bookingMode === "walkin" &&
    !ctx.isHomeService &&
    ctx.bookingDate === getBranchBusinessDate()
  );
}

function getTodayCheckin(
  staffId: string,
  bookingDate: string,
  checkins: CheckinForScoring[]
): CheckinForScoring | undefined {
  return checkins.find(
    (c) =>
      c.staff_id === staffId &&
      c.shift_date === bookingDate &&
      c.status === "checked_in" &&
      !c.checked_out_at
  );
}

export function isCurrentlyCheckedIn(
  staffId: string,
  bookingDate: string,
  checkins: CheckinForScoring[]
): boolean {
  return Boolean(getTodayCheckin(staffId, bookingDate, checkins));
}

export function getCheckedInAt(
  staffId: string,
  bookingDate: string,
  checkins: CheckinForScoring[]
): string | null {
  return getTodayCheckin(staffId, bookingDate, checkins)?.checked_in_at ?? null;
}

export function getTodayQueuePosition(
  staffId: string,
  bookingDate: string,
  checkins: CheckinForScoring[]
): number | null {
  const activeCheckins = checkins
    .filter(
      (c) =>
        c.shift_date === bookingDate &&
        c.status === "checked_in" &&
        !c.checked_out_at &&
        c.checked_in_at
    )
    .sort((a, b) => new Date(a.checked_in_at!).getTime() - new Date(b.checked_in_at!).getTime());

  const index = activeCheckins.findIndex((c) => c.staff_id === staffId);
  return index >= 0 ? index + 1 : null;
}

function isServiceProvider(staff: StaffForScoring): boolean {
  return canActAsBookingServiceProvider({
    is_active: staff.is_active,
    staff_type: staff.staff_type,
    system_role: staff.system_role,
  });
}

function canPerformService(
  staff: StaffForScoring,
  service: ServiceContext | null,
  staffServices: StaffServiceMapping[]
): boolean {
  if (!isServiceProvider(staff)) return false;

  // Direct staff_service mapping
  const hasMapping = staffServices.some((s) => s.staff_id === staff.id);
  if (hasMapping) return true;

  // Fallback: staff_type keyword matching
  if (service && staffTypeCanPerformService(staff.staff_type, service)) return true;

  // If no service specified but staff is a service provider, allow
  if (!service) return true;

  return false;
}

function isDriver(staff: StaffForScoring): boolean {
  return staff.system_role === "driver" || staff.staff_type === "driver";
}

function hasActiveDriverTrip(staffId: string, existingBookings: ConflictBooking[]): boolean {
  // Only flag currently travelling trips here; scheduled future conflicts are evaluated by window overlap.
  return existingBookings.some(
    (b) =>
      b.staff_id === staffId &&
      (b.status === "in_progress" || b.booking_progress_status === "travel_started")
  );
}

// ── Scoring ────────────────────────────────────────────────────────────────────

function scoreTherapist(staff: StaffForScoring, ctx: RecommendationContext): ScoredStaff {
  const reasons: string[] = [];
  const warnings: string[] = [];
  let score = 0;
  const dayOfWeek = dayOfWeekFromYmd(ctx.bookingDate);
  const scheduleResolution = resolveScoringSchedule(staff, dayOfWeek, ctx);

  // Active check
  if (!staff.is_active) {
    warnings.push("Staff is inactive");
    return buildResult(staff, "therapist", score, reasons, warnings, ctx);
  }

  // Check-in status is only an assignment preference for walk-ins happening today.
  const useAttendancePreference = shouldUseAttendancePreference(ctx);
  const hasCheckedInStaff = hasActiveCheckinsForDate(ctx.bookingDate, ctx.checkins);
  const checkedIn = isCheckedInToday(staff.id, ctx.bookingDate, ctx.checkins);
  const queuePosition = getTodayQueuePosition(staff.id, ctx.bookingDate, ctx.checkins);
  const checkedInAt = getCheckedInAt(staff.id, ctx.bookingDate, ctx.checkins);

  if (useAttendancePreference) {
    if (checkedIn && queuePosition) {
      score += SCORE.checkedIn;
      // Strict monotonic FCFS bonus: #1 gets 35, #2 gets 32, #3 gets 29, #4 gets 26, etc.
      const queueBonus = Math.max(5, 38 - queuePosition * 3);
      score += queueBonus;
      reasons.push(`#${queuePosition} in today's attendance queue`);
      if (checkedInAt) {
        reasons.push(`Clocked in at ${formatAttendanceTime(checkedInAt)}`);
      }
    } else if (checkedIn) {
      score += SCORE.checkedIn;
      reasons.push("Checked in");
    } else if (hasCheckedInStaff) {
      score += isAttendanceEnforcementEnabled() ? SCORE.notCheckedIn : 0;
      warnings.push("Not checked in for today");
    } else {
      warnings.push(NO_CHECKED_IN_STAFF_WARNING);
    }
  }

  // Same branch (implicit since we filter by branch, but document it)
  reasons.push("Same branch");
  score += SCORE.sameBranch;

  // Service capability
  const serviceCapable = canPerformService(staff, ctx.service, ctx.staffServices);
  if (serviceCapable) {
    score += SCORE.serviceCapable;
    reasons.push(ctx.service ? `Offers ${ctx.service.name}` : "Service-capable");
  } else {
    warnings.push("Does not offer this service");
  }

  if (ctx.isHomeService) {
    const preference = getStaffPreference(staff.id, ctx.preferences);
    if (preference?.can_do_home_service === false) {
      warnings.push("Not eligible for home service");
    } else if (preference?.can_do_home_service === true) {
      reasons.push("Home-service eligible");
    }
  }

  // Schedule presence
  if (scheduleResolution.status === "conflict") {
    score += SCORE.activeConflict;
    warnings.push("Schedule has conflicting windows");
  } else if (scheduleResolution.status === "missing") {
    score += SCORE.noSchedule;
    warnings.push("No schedule for this day");
  } else if (scheduleResolution.status === "day_off") {
    score += SCORE.dayOff;
    warnings.push(
      scheduleResolution.source === "override"
        ? "Day-off override on this date"
        : "Day off for this day"
    );
  }

  // Blocked time
  const blocked = hasBlockedTime(
    staff.id,
    ctx.bookingDate,
    ctx.bookingStartTime,
    ctx.bookingEndTime,
    ctx.blockedTimes
  );
  if (blocked) {
    score += SCORE.blockedTime;
    warnings.push("Blocked during booking window");
  }

  // Inside active shift
  const insideShift = bookingFitsResolvedSchedule(scheduleResolution, ctx);
  if (insideShift) {
    score += SCORE.insideShift;
    reasons.push("Inside active shift");
  } else if (scheduleResolution.status === "resolved") {
    warnings.push("Booking extends outside shift hours");
  }

  // Booking conflict
  const conflict = hasBookingConflict(
    staff.id,
    ctx.bookingStartTime,
    ctx.bookingEndTime,
    ctx.existingBookings
  );
  if (conflict) {
    score += SCORE.activeConflict;
    warnings.push("Has overlapping booking");
  } else {
    score += SCORE.noConflict;
    reasons.push("Free during booking window");
  }

  // Workload
  const workload = workloadToday(staff.id, ctx.existingBookings);
  if (workload === 0) {
    score += SCORE.lessWorkload;
    reasons.push("No bookings today");
  } else if (workload <= 2) {
    score += SCORE.shiftAlignment;
    reasons.push(`Light workload (${workload} booking${workload === 1 ? "" : "s"})`);
  }

  return buildResult(staff, "therapist", score, reasons, warnings, ctx);
}

function scoreDriver(staff: StaffForScoring, ctx: RecommendationContext): ScoredStaff {
  const reasons: string[] = [];
  const warnings: string[] = [];
  let score = 0;
  const dayOfWeek = dayOfWeekFromYmd(ctx.bookingDate);
  const scheduleResolution = resolveScoringSchedule(staff, dayOfWeek, ctx);

  // Active check
  if (!staff.is_active) {
    warnings.push("Staff is inactive");
    return buildResult(staff, "driver", score, reasons, warnings, ctx);
  }

  // Must be driver
  if (!isDriver(staff)) {
    warnings.push("Not a driver");
    return buildResult(staff, "driver", score, reasons, warnings, ctx);
  }

  // Check-in status is only an assignment preference for walk-ins happening today.
  const useAttendancePreference = shouldUseAttendancePreference(ctx);
  const hasCheckedInStaff = hasActiveCheckinsForDate(ctx.bookingDate, ctx.checkins);
  const checkedIn = isCheckedInToday(staff.id, ctx.bookingDate, ctx.checkins);

  if (useAttendancePreference) {
    if (checkedIn) {
      score += SCORE.checkedIn;
      reasons.push("Checked in");
    } else if (hasCheckedInStaff) {
      score += isAttendanceEnforcementEnabled() ? SCORE.notCheckedIn : 0;
      warnings.push("Not checked in for today");
    } else {
      warnings.push(NO_CHECKED_IN_STAFF_WARNING);
    }
  }

  // Same branch
  reasons.push("Same branch");
  score += SCORE.sameBranch;

  // No active trip
  const activeTrip = hasActiveDriverTrip(staff.id, ctx.existingBookings);
  if (activeTrip) {
    score += SCORE.activeConflict;
    warnings.push("Has active trip/dispatch");
  } else {
    score += SCORE.noConflict;
    reasons.push("No active trip");
  }

  // Schedule presence
  if (scheduleResolution.status === "conflict") {
    score += SCORE.activeConflict;
    warnings.push("Schedule has conflicting windows");
  } else if (scheduleResolution.status === "missing") {
    score += SCORE.noSchedule;
    warnings.push("No schedule for this day");
  } else if (scheduleResolution.status === "day_off") {
    score += SCORE.dayOff;
    warnings.push(
      scheduleResolution.source === "override"
        ? "Day-off override on this date"
        : "Day off for this day"
    );
  }

  // Blocked time
  const blocked = hasBlockedTime(
    staff.id,
    ctx.bookingDate,
    ctx.bookingStartTime,
    ctx.bookingEndTime,
    ctx.blockedTimes
  );
  if (blocked) {
    score += SCORE.blockedTime;
    warnings.push("Blocked during dispatch window");
  }

  // Inside active shift
  const insideShift = bookingFitsResolvedSchedule(scheduleResolution, ctx);
  if (insideShift) {
    score += SCORE.insideShift;
    reasons.push("Inside active shift");
  } else if (scheduleResolution.status === "resolved") {
    warnings.push("Dispatch extends outside shift hours");
  }

  // Workload
  const workload = workloadToday(staff.id, ctx.existingBookings);
  if (workload === 0) {
    score += SCORE.lessWorkload;
    reasons.push("No trips today");
  } else if (workload <= 2) {
    score += SCORE.shiftAlignment;
    reasons.push(`Light trip load (${workload} trip${workload === 1 ? "" : "s"})`);
  }

  return buildResult(staff, "driver", score, reasons, warnings, ctx);
}

function buildResult(
  staff: StaffForScoring,
  recommendationType: RecommendationType,
  score: number,
  reasons: string[],
  warnings: string[],
  ctx: RecommendationContext
): ScoredStaff {
  let status: ScoredStaff["status"];
  if (score >= STATUS_THRESHOLDS.recommended) status = "recommended";
  else if (score >= STATUS_THRESHOLDS.available) status = "available";
  else if (score >= STATUS_THRESHOLDS.warning) status = "warning";
  else status = "unavailable";

  // If there are critical warnings, cap status
  const criticalWarnings = warnings.filter((w) =>
    [
      "Blocked during booking window",
      "Booking extends outside shift hours",
      "Day off for this day",
      "Day-off override on this date",
      "Does not offer this service",
      "Has overlapping booking",
      "No schedule for this day",
      "Not a driver",
      "Not eligible for home service",
      "Schedule has conflicting windows",
      "Staff is inactive",
    ].includes(w)
  );
  if (criticalWarnings.length > 0) {
    status = "unavailable";
  }

  const roleLabel = staff.staff_type
    ? staff.staff_type.replace(/_/g, " ")
    : (staff.system_role?.replace(/_/g, " ") ?? "Staff");

  const attendanceState: ScoredStaff["attendanceState"] =
    getTodayQueuePosition(staff.id, ctx.bookingDate, ctx.checkins) !== null
      ? "checked_in"
      : ctx.checkins.some(
            (c) =>
              c.staff_id === staff.id &&
              c.shift_date === ctx.bookingDate &&
              c.status === "checked_out"
          )
        ? "checked_out"
        : ctx.checkins.some((c) => c.staff_id === staff.id && c.shift_date === ctx.bookingDate)
          ? "not_arrived"
          : "unknown";

  return {
    staffId: staff.id,
    displayName: staff.full_name,
    roleLabel: roleLabel.charAt(0).toUpperCase() + roleLabel.slice(1),
    tier: staff.tier,
    recommendationType,
    score,
    status,
    reasons,
    warnings,
    queuePosition: getTodayQueuePosition(staff.id, ctx.bookingDate, ctx.checkins),
    checkedInAt: getCheckedInAt(staff.id, ctx.bookingDate, ctx.checkins),
    attendanceState,
    workloadCount: workloadToday(staff.id, ctx.existingBookings),
  };
}

// ── Public API ─────────────────────────────────────────────────────────────────

export function scoreTherapistCandidates(ctx: RecommendationContext): ScoredStaff[] {
  const candidates = ctx.staffList
    .filter((s) => isServiceProvider(s))
    .map((s) => scoreTherapist(s, ctx));

  return candidates.sort((a, b) => b.score - a.score);
}

function extractCollectionDecisionFromMeta(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const dc = (metadata as Record<string, unknown>).driver_collection;
  if (!dc || typeof dc !== "object" || Array.isArray(dc)) return null;
  return typeof (dc as Record<string, unknown>).decision === "string"
    ? ((dc as Record<string, unknown>).decision as string)
    : null;
}

function extractVehicleJourneyFromMeta(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const o4Plan = (metadata as Record<string, unknown>).o4_plan;
  if (!o4Plan || typeof o4Plan !== "object" || Array.isArray(o4Plan)) return null;
  return typeof (o4Plan as Record<string, unknown>).vehicleJourneyId === "string"
    ? ((o4Plan as Record<string, unknown>).vehicleJourneyId as string)
    : null;
}

export function scoreDriverCandidates(ctx: RecommendationContext): ScoredStaff[] {
  const staffById = new Map(ctx.staffList.map((s) => [s.id, s]));
  const driverSchedules: DriverScheduleRow[] = ctx.schedules.map((s) => ({
    id: s.id ?? undefined,
    staff_id: s.staff_id,
    day_of_week: s.day_of_week,
    shift_type: s.shift_type,
    start_time: s.start_time,
    end_time: s.end_time,
    is_active: s.is_active,
    window_order: s.window_order ?? undefined,
    ends_next_day: s.ends_next_day ?? undefined,
  }));
  const driverOverrides: DriverOverrideRow[] = ctx.overrides.map((ov) => ({
    staff_id: ov.staff_id,
    override_date: ov.override_date,
    is_day_off: ov.is_day_off,
    shift_type: ov.shift_type,
    start_time: ov.start_time,
    end_time: ov.end_time,
  }));
  const driverBlockedTimes: DriverBlockedTimeRow[] = ctx.blockedTimes.map((bt) => ({
    staff_id: bt.staff_id,
    block_date: bt.block_date,
    start_time: bt.start_time,
    end_time: bt.end_time,
  }));
  const existingTrips: DriverTripForConflictCheck[] = ctx.existingBookings.map((b) => ({
    bookingId: b.booking_id ?? `${b.staff_id}:${b.start_time}`,
    orderId: b.order_id ?? null,
    driverId: b.staff_id,
    vehicleJourneyId: extractVehicleJourneyFromMeta(b.metadata),
    startTime: b.start_time,
    endTime: b.end_time,
    travelBufferMins: b.travel_buffer_mins ?? null,
    status: b.status,
    bookingProgressStatus: b.booking_progress_status ?? null,
    collectionDecision: extractCollectionDecisionFromMeta(b.metadata),
  }));

  const businessDate = getBranchBusinessDate();

  const candidates = ctx.staffList
    .filter((s) => isDriver(s))
    .map((s) => {
      const scored = scoreDriver(s, ctx);
      const staff = staffById.get(s.id) ?? s;
      const targetBranchId = ctx.branchId ?? staff.branch_id;

      if (ctx.bookingEndTime && ctx.bookingEndTime !== ctx.bookingStartTime) {
        const eligibility = evaluateDriverEligibilityForWindow({
          driver: staff,
          targetBranchId,
          bookingDate: ctx.bookingDate,
          businessDate,
          startTime: ctx.bookingStartTime,
          endTime: ctx.bookingEndTime,
          travelBufferMins: ctx.travelBufferMins ?? null,
          targetBookingIds: ctx.targetBookingIds ?? [],
          targetOrderId: ctx.targetOrderId ?? null,
          targetVehicleJourneyId: ctx.targetVehicleJourneyId ?? null,
          requestedPassengerCount: ctx.requestedPassengerCount ?? 1,
          vehicleCapacity: parseDriverVehicleCapacity((staff as { metadata?: unknown }).metadata),
          schedules: driverSchedules,
          overrides: driverOverrides,
          blockedTimes: driverBlockedTimes,
          existingTrips,
          hasCheckedInToday: scored.attendanceState === "checked_in",
        });

        if (!eligibility.eligible) {
          const warnings = eligibility.reason
            ? Array.from(new Set([...scored.warnings, eligibility.reason]))
            : scored.warnings;
          return {
            ...scored,
            status: "unavailable" as const,
            score: Math.min(scored.score, -10),
            warnings,
            eligibilityStatusLabel: eligibility.statusLabel,
            eligibilityCode: eligibility.code,
          };
        }

        const hasScheduleOrRoleBlockWarning = scored.warnings.some((w) =>
          [
            "Has blocked time",
            "Blocked during dispatch window",
            "Off duty",
            "Day off for this day",
            "Day-off override on this date",
            "No schedule for this day",
            "Not a driver",
            "Schedule has conflicting windows",
            "Staff is inactive",
            "Not eligible for home service",
          ].includes(w)
        );

        if (eligibility.code === "OK_POOLED" && !hasScheduleOrRoleBlockWarning) {
          const hadActiveTripWarning = scored.warnings.some(
            (w) => w === "Has active trip/dispatch" || w === "Has overlapping booking"
          );
          const cleanedWarnings = scored.warnings.filter(
            (w) => w !== "Has active trip/dispatch" && w !== "Has overlapping booking"
          );
          const nextScore = hadActiveTripWarning
            ? Math.max(40, scored.score + 95)
            : scored.score + 15;
          const nextStatus: ScoredStaff["status"] =
            scored.status === "unavailable" && hadActiveTripWarning
              ? nextScore >= 60
                ? "recommended"
                : "available"
              : scored.status;

          return {
            ...scored,
            score: nextScore,
            status: nextStatus,
            warnings: cleanedWarnings,
            reasons: Array.from(new Set(["Pooled trip compatible", ...scored.reasons])),
            eligibilityStatusLabel: eligibility.statusLabel,
            eligibilityCode: eligibility.code,
          };
        }

        const scoredHasUnavailableWarning = scored.status === "unavailable";
        return {
          ...scored,
          eligibilityStatusLabel: scoredHasUnavailableWarning
            ? scored.warnings.some((w) => w.toLowerCase().includes("overlap"))
              ? "Transport conflict"
              : "Schedule conflict"
            : eligibility.statusLabel,
          eligibilityCode: scoredHasUnavailableWarning ? "SCHEDULE_CONFLICT" : eligibility.code,
        };
      }

      const fallbackLabel =
        scored.status === "unavailable"
          ? scored.warnings.some((w) => w.toLowerCase().includes("overlap"))
            ? "Transport conflict"
            : "Schedule conflict"
          : "Available for selected time";

      return {
        ...scored,
        eligibilityStatusLabel: fallbackLabel,
      };
    });

  return candidates.sort((a, b) => b.score - a.score);
}
