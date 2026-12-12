/** Owner-approved 2026-11-16 / reconciled 2026-11-18: one scan; arrival and credited start stay distinct. */
export const EARLY_ARRIVAL_LIMIT_MINUTES = 480;
export const DEFAULT_CLOCK_OUT_EARLY_GRACE_MINUTES = 5;
export const DEFAULT_CLOCK_OUT_LATE_GRACE_MINUTES = 15;

/**
 * Departure punctuality is independent of credited working time.
 * A delayed scan must not automatically create overtime.
 */
export function clockOutDiscipline(input: {
  actualAt: string;
  earliestAt: string | null;
  latestAt: string | null;
}): {
  kind: "early" | "normal" | "late";
  minutesOutsideWindow: number;
} | null {
  const actual = Date.parse(input.actualAt);
  const earliest = Date.parse(input.earliestAt ?? "");
  const latest = Date.parse(input.latestAt ?? "");

  if (
    ![actual, earliest, latest].every(Number.isFinite) ||
    latest < earliest
  ) {
    return null;
  }

  if (actual < earliest) {
    return {
      kind: "early",
      minutesOutsideWindow: Math.ceil(
        (earliest - actual) / 60_000
      ),
    };
  }

  if (actual > latest) {
    return {
      kind: "late",
      minutesOutsideWindow: Math.ceil(
        (actual - latest) / 60_000
      ),
    };
  }

  return {
    kind: "normal",
    minutesOutsideWindow: 0,
  };
}
export const STANDARD_CLOCK_OUT_REMINDER_DELAY_MINUTES = 0;
export const HOME_SERVICE_CLOCK_OUT_REMINDER_DELAY_MINUTES = 0;
export const CLOCK_OUT_REMINDER_REPEAT_INTERVAL_MS = 15 * 60_000;
export const CLOCK_OUT_REMINDER_INTERVAL_MS = STANDARD_CLOCK_OUT_REMINDER_DELAY_MINUTES * 60_000;

export type AttendanceCredit = {
  version: 2;
  creditedStartAt: string;
  authorizedEndAt: string | null;
  creditedEndAt: string | null;
  actualClockOutAt: string | null;
  state: "preliminary" | "final" | "review";
  reason: string;
  revision?: number;
  activeWork?: boolean;
};

export function readAttendanceCredit(snapshot: unknown): AttendanceCredit | null {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  const value = (snapshot as Record<string, unknown>).v2;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const credit = value as Partial<AttendanceCredit>;
  if (
    credit.version !== 2 ||
    typeof credit.creditedStartAt !== "string" ||
    !Number.isFinite(Date.parse(credit.creditedStartAt)) ||
    !["preliminary", "final", "review"].includes(credit.state ?? "")
  )
    return null;
  for (const field of ["authorizedEndAt", "creditedEndAt", "actualClockOutAt"] as const) {
    if (
      credit[field] !== null &&
      (typeof credit[field] !== "string" || !Number.isFinite(Date.parse(credit[field])))
    )
      return null;
  }
  if (credit.revision !== undefined && (!Number.isInteger(credit.revision) || credit.revision < 1))
    return null;
  return credit as AttendanceCredit;
}

/** Current interval only after an outage; never replay a burst of missed notices. */
export function dueClockOutReminder(
  deadline: string,
  now: string,
  options?: {
    delayMinutes?: number;
    repeatMinutes?: number;
    graceMinutes?: number;
    reminderKind?: "shift_end" | "final_home_service";
  }
): {
  interval: number;
  delayMinutes: number;
  reminderKind: "shift_end" | "final_home_service";
  dueAt: string;
  nextDueAt: string | null;
} | null {
  const end = Date.parse(deadline);
  const instant = Date.parse(now);

  if (![end, instant].every(Number.isFinite)) return null;

  const delayMinutes = options?.delayMinutes ?? 0;
  const grace = options?.graceMinutes ?? 15;

  if (
    !Number.isFinite(delayMinutes) ||
    !Number.isFinite(grace) ||
    delayMinutes < 0 ||
    grace < 0
  ) return null;

  const stages = [
    delayMinutes,
    delayMinutes + Math.min(10, grace),
    delayMinutes + grace,
  ];

  const elapsed = (instant - end) / 60_000;
  let index = -1;

  for (const [i, stage] of stages.entries()) {
    if (elapsed >= stage) index = i;
  }

  if (index < 0) return null;

  const dueStage = stages[index];
  const nextStage = stages[index + 1];

  if (dueStage === undefined) return null;

  return {
    interval: index + 1,
    delayMinutes,
    reminderKind: options?.reminderKind ?? "shift_end",
    dueAt: new Date(end + dueStage * 60_000).toISOString(),
    nextDueAt:
      nextStage !== undefined
        ? new Date(end + nextStage * 60_000).toISOString()
        : null,
  };
}
export function attendanceV2Status(input: {
  checkedInAt: string;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  checkedOutAt: string | null;
  provisionalAutoClosedAt?: string | null;
  snapshot: unknown;
  now: string;
}): string | null {
  const credit = readAttendanceCredit(input.snapshot);
  if (!credit) return null;
  if (input.provisionalAutoClosedAt && !credit.actualClockOutAt) {
    return credit.state === "final" &&
      credit.reason === "forgotten_clock_out_auto_closed"
      ? "Automatically closed"
      : "Provisionally closed";
  }
  if (input.checkedOutAt && credit.actualClockOutAt)
    return credit.state === "review" ? "Checked out - time review" : "Completed";
  if (credit.state === "review") return "Needs review";
  if (input.checkedOutAt) return "Completed";
  const now = Date.parse(input.now);
  if (now < Date.parse(credit.creditedStartAt)) return "Early arrival";
  const active = credit.activeWork === true || (input.snapshot as Record<string, unknown>).hasActiveAssignment === true;
  if (active) return input.scheduledEndAt && now > Date.parse(input.scheduledEndAt) ? "Authorized extension" : "Working";
  if (
    credit.authorizedEndAt &&
    now >= Date.parse(credit.authorizedEndAt)
  ) {
    const snapshot = input.snapshot as Record<string, unknown>;
    const authorizedEnd = Date.parse(credit.authorizedEndAt);

    const configuredDeadline =
      typeof snapshot.latestNormalClockOutAt === "string"
        ? Date.parse(snapshot.latestNormalClockOutAt)
        : Number.NaN;

    const deadline =
      Number.isFinite(configuredDeadline) &&
      configuredDeadline >= authorizedEnd
        ? configuredDeadline
        : authorizedEnd +
          DEFAULT_CLOCK_OUT_LATE_GRACE_MINUTES * 60_000;

    return now > deadline
      ? "Clock-out overdue"
      : "Awaiting clock-out";
  }
  if (input.scheduledEndAt && now > Date.parse(input.scheduledEndAt)) return "Authorized extension";
  return "Working";
}

export function attendanceClockOutLabel(
  record: {
    checked_out_at: string | null;
    clock_out_method?: string | null;
    attendance_policy_snapshot?: unknown;
  },
  format: (value: string | null) => string
): string {
  const credit = readAttendanceCredit(record.attendance_policy_snapshot);
  if (record.clock_out_method === "system_auto_close") {
    return credit?.state === "final" &&
      credit.reason === "forgotten_clock_out_auto_closed"
      ? "Automatically closed"
      : "Provisional closure";
  }
  if (credit && record.checked_out_at && !credit.actualClockOutAt) return "Reviewed time";
  return format(credit ? credit.actualClockOutAt : record.checked_out_at);
}


