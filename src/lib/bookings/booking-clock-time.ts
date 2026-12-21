import { BRANCH_TIMEZONE, getBranchTime } from "@/lib/engine/slot-time";

export type ParsedBookingTime = {
  canonicalTime: string;
  displayTime: string;
  minutesIntoDay: number;
};

export type BookingTimeParseResult =
  | { ok: true; value: ParsedBookingTime }
  | { ok: false; error: string };

const TIME_ERROR = "The selected time could not be understood. Choose the time again.";

function formatDisplayTime(hours: number, minutes: number): string {
  const period = hours >= 12 ? "PM" : "AM";
  const displayHour = hours % 12 || 12;
  return `${displayHour}:${String(minutes).padStart(2, "0")} ${period}`;
}

export function parseBookingTime(input: string): BookingTimeParseResult {
  const value = input.trim();
  if (!value) return { ok: false, error: TIME_ERROR };

  const twelveHour = /^(\d{1,2})(?::(\d{2}))?\s*([ap]m)$/i.exec(value);
  const twentyFourHour = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value);

  let hours: number;
  let minutes: number;
  let seconds = 0;

  if (twelveHour) {
    const rawHours = Number(twelveHour[1]);
    minutes = twelveHour[2] !== undefined ? Number(twelveHour[2]) : 0;
    const period = twelveHour[3]!.toLowerCase();

    if (!Number.isInteger(rawHours) || rawHours < 1 || rawHours > 12) {
      return { ok: false, error: TIME_ERROR };
    }
    hours = (rawHours % 12) + (period === "pm" ? 12 : 0);
  } else if (twentyFourHour) {
    hours = Number(twentyFourHour[1]);
    minutes = Number(twentyFourHour[2]);
    seconds = Number(twentyFourHour[3] ?? "0");

    if (!Number.isInteger(hours) || hours < 0 || hours > 23) {
      return { ok: false, error: TIME_ERROR };
    }
  } else {
    return { ok: false, error: TIME_ERROR };
  }

  if (
    !Number.isInteger(minutes) ||
    minutes < 0 ||
    minutes > 59 ||
    !Number.isInteger(seconds) ||
    seconds < 0 ||
    seconds > 59
  ) {
    return { ok: false, error: TIME_ERROR };
  }

  return {
    ok: true,
    value: {
      canonicalTime: `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`,
      displayTime: formatDisplayTime(hours, minutes),
      minutesIntoDay: hours * 60 + minutes,
    },
  };
}

export function getBranchWalkInDefaults(
  now: Date = new Date(),
  intervalMinutes = 15
): { date: string; time: string } {
  const branchTime = getBranchTime(now, BRANCH_TIMEZONE);
  const interval = Math.max(1, Math.floor(intervalMinutes));
  const roundedMinutes = Math.min(
    23 * 60 + 45,
    Math.ceil(branchTime.minutesIntoDay / interval) * interval
  );
  const hours = Math.floor(roundedMinutes / 60);
  const minutes = roundedMinutes % 60;

  return {
    date: branchTime.ymd,
    time: `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:00`,
  };
}

/**
 * Compute an HH:MM default start time in Asia/Manila `minutesAgo` before now
 * for the "Already started" booking entry input.
 */
export function getBranchRecentPastStartTime(
  minutesAgo = 15,
  now: Date = new Date()
): string {
  const branchTime = getBranchTime(now, BRANCH_TIMEZONE);
  const targetMinutes = Math.max(0, Math.floor(branchTime.minutesIntoDay) - Math.max(1, minutesAgo));
  const hours = Math.floor(targetMinutes / 60);
  const minutes = targetMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}


/**
 * CRM reservations and actual service execution are separate.
 * Use the branch clock and minute-resolution booking times.
 */
export function getCrmReservationClockPolicy(params: {
  date: string;
  startTime: string;
  bookingMode: string;
  openingTime: string;
  allowPastStartTime?: boolean;
  now?: Date;
}) {
  const branch = getBranchTime(
    params.now ?? new Date(),
    BRANCH_TIMEZONE
  );

  const requested = parseBookingTime(params.startTime);
  const opening = parseBookingTime(params.openingTime);
  const sameDay = params.date === branch.ymd;
  const currentMinute = Math.floor(branch.minutesIntoDay);

  if (!requested.ok) {
    return {
      pastTime: true,
      requireCurrentCheckIn: true,
    };
  }

  const requestedMinute = requested.value.minutesIntoDay;
  const isRetroactiveSameDay =
    Boolean(params.allowPastStartTime) &&
    sameDay &&
    requestedMinute <= currentMinute;

  const atOpening =
    opening.ok &&
    requestedMinute === opening.value.minutesIntoDay;

  return {
    pastTime:
      params.date < branch.ymd ||
      (!isRetroactiveSameDay && sameDay && requestedMinute < currentMinute),

    requireCurrentCheckIn:
      params.bookingMode === "walkin" &&
      sameDay &&
      requestedMinute <= currentMinute &&
      !atOpening &&
      !(Boolean(params.allowPastStartTime) && requestedMinute < currentMinute),
  };
}

export type RetroactiveSessionPreview = {
  startedAtIso: string;
  dueAtIso: string;
  hasStarted: boolean;
  shouldMarkCompleted: boolean;
  effectiveState: "upcoming" | "in_service" | "overtime" | "completed";
  elapsedMinutes: number;
  remainingMinutes: number;
  overdueMinutes: number;
};

const AUTO_COMPLETE_GRACE_MINUTES = 15;

/**
 * Compute authoritative Asia/Manila (+08:00) session start/due timestamps and
 * catch-up state from a CRM-supplied date, startTime, and duration.
 */
export function computeManilaSessionTimestamps(params: {
  date: string;
  startTime: string;
  durationMinutes: number;
  now?: Date;
}): RetroactiveSessionPreview | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.date)) return null;
  const parsed = parseBookingTime(params.startTime);
  if (!parsed.ok) return null;

  const startedAt = new Date(`${params.date}T${parsed.value.canonicalTime}+08:00`);
  if (Number.isNaN(startedAt.getTime())) return null;

  const safeDuration = Math.max(1, Math.round(params.durationMinutes));
  const dueAt = new Date(startedAt.getTime() + safeDuration * 60_000);
  const graceEndMs = dueAt.getTime() + AUTO_COMPLETE_GRACE_MINUTES * 60_000;
  const nowMs = (params.now ?? new Date()).getTime();

  const hasStarted = startedAt.getTime() <= nowMs;
  const shouldMarkCompleted = nowMs >= graceEndMs;
  const elapsedMinutes = Math.max(0, Math.floor((nowMs - startedAt.getTime()) / 60_000));
  const remainingMinutes = Math.max(0, Math.ceil((dueAt.getTime() - nowMs) / 60_000));
  const overdueMinutes = Math.max(0, Math.floor((nowMs - dueAt.getTime()) / 60_000));

  let effectiveState: RetroactiveSessionPreview["effectiveState"] = "upcoming";
  if (hasStarted) {
    if (shouldMarkCompleted) {
      effectiveState = "completed";
    } else if (nowMs >= dueAt.getTime()) {
      effectiveState = "overtime";
    } else {
      effectiveState = "in_service";
    }
  }

  return {
    startedAtIso: startedAt.toISOString(),
    dueAtIso: dueAt.toISOString(),
    hasStarted,
    shouldMarkCompleted,
    effectiveState,
    elapsedMinutes,
    remainingMinutes,
    overdueMinutes,
  };
}
