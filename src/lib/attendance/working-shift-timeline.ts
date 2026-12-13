import type { AttendanceCredit } from "@/lib/attendance/v2-policy";

export function computeWorkingShiftTimeline(input: {
  clockInAt: string | null;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  nowMs: number;
  credit?: AttendanceCredit | null;
}) {
  const start = Date.parse(input.scheduledStartAt ?? "");
  const end = Date.parse(input.scheduledEndAt ?? "");
  const arrival = Date.parse(input.clockInAt ?? "");
  const now = input.nowMs;

  if (
    ![start, end, arrival, now].every(Number.isFinite) ||
    end <= start ||
    arrival > now
  ) {
    return null;
  }

  const duration = end - start;
  const clamp = (value: number) =>
    Math.max(start, Math.min(end, value));

  const percent = (value: number) =>
    Math.max(0, Math.min(100, value / duration * 100));

  const elapsedEnd = clamp(now);
  const arrivalPoint = clamp(arrival);

  const missedMs = arrivalPoint - start;

  let workStart = Math.max(start, arrival);
  let workEnd = Math.min(now, end);

  if (input.credit) {
    const creditedStart = Date.parse(input.credit.creditedStartAt);
    const authorizedEnd = Date.parse(
      input.credit.authorizedEndAt ?? ""
    );

    if (
      Number.isFinite(creditedStart) &&
      Number.isFinite(authorizedEnd)
    ) {
      workStart = Math.max(workStart, creditedStart);
      workEnd = Math.min(workEnd, authorizedEnd);
    } else {
      workEnd = workStart;
    }
  }

  workStart = clamp(workStart);
  workEnd = clamp(Math.max(workStart, workEnd));

  const workedMs = workEnd - workStart;

  return {
    missedPercent: percent(missedMs),
    workStartPercent: percent(workStart - start),
    workedPercent: percent(workedMs),
    elapsedPercent: percent(elapsedEnd - start),

    missedMinutes: Math.round(missedMs / 60_000),
    workedMinutes: Math.round(workedMs / 60_000),

    remainingMinutes: Math.max(
      0,
      Math.ceil((end - now) / 60_000)
    ),

    beyondScheduleMinutes: Math.max(
      0,
      Math.floor((now - end) / 60_000)
    ),

    hasCredit: Boolean(input.credit),
  };
}