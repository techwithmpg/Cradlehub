"use client";

import { useEffect, useState } from "react";
import { computeWorkingShiftTimeline } from "@/lib/attendance/working-shift-timeline";
import { formatWorkedDuration } from "@/lib/attendance/crm-attendance-presenter";
import type { AttendanceCredit } from "@/lib/attendance/v2-policy";

export function LiveWorkingShiftProgress({
  staffName,
  clockInAt,
  scheduledStartAt,
  scheduledEndAt,
  initialNowMs,
  credit,
}: {
  staffName: string;
  clockInAt: string | null;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  initialNowMs: number;
  credit?: AttendanceCredit | null;
}) {
  const [tick, setTick] = useState<{
    anchor: number;
    now: number;
  } | null>(null);

  useEffect(() => {
    const startedAt = performance.now();

    const timer = window.setInterval(() => {
      setTick({
        anchor: initialNowMs,
        now: initialNowMs + performance.now() - startedAt,
      });
    }, 30_000);

    return () => window.clearInterval(timer);
  }, [initialNowMs]);

  const nowMs =
    tick?.anchor === initialNowMs ? tick.now : initialNowMs;

  const detail = computeWorkingShiftTimeline({
    clockInAt,
    scheduledStartAt,
    scheduledEndAt,
    nowMs,
    credit,
  });

  if (!detail) {
    return (
      <span className="text-xs text-[var(--cs-text-muted)]">
        Active shift · Schedule unavailable
      </span>
    );
  }

  const durationLabel = (minutes: number) =>
    formatWorkedDuration(minutes, "0m");

  const workLabel = detail.hasCredit ? "Credited" : "Elapsed";
  const elapsed = Math.round(detail.elapsedPercent);

  const summary = [
    `Missed: ${durationLabel(detail.missedMinutes)}`,
    `${workLabel}: ${durationLabel(detail.workedMinutes)}`,
    `Remaining: ${durationLabel(detail.remainingMinutes)}`,
  ].join(". ");

  return (
    <div className="flex w-full flex-col items-end gap-1">
      <div className="flex items-center justify-end gap-2">
        <div
          role="progressbar"
          aria-label={`${staffName} scheduled shift timeline`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={elapsed}
          aria-valuetext={summary}
          title={summary}
          className="relative h-2.5 w-28 overflow-hidden rounded-full bg-[#E3DDD2] ring-1 ring-inset ring-black/8 sm:w-36"
        >
          <div
            className="absolute inset-y-0 left-0 bg-amber-400"
            style={{ width: `${detail.missedPercent}%` }}
          />
          <div
            className="absolute inset-y-0 bg-[#2D6A45] transition-[width] duration-500 motion-reduce:transition-none"
            style={{
              left: `${detail.workStartPercent}%`,
              width: `${detail.workedPercent}%`,
            }}
          />
        </div>

        <span className="text-xs font-semibold tabular-nums text-[var(--cs-text-secondary)]">
          {elapsed}% elapsed
        </span>
      </div>

      <div className="flex flex-wrap justify-end gap-x-2 gap-y-0.5 text-[0.65rem] tabular-nums">
        {detail.missedMinutes > 0 ? (
          <span className="font-semibold text-amber-700">
            {durationLabel(detail.missedMinutes)} missed
          </span>
        ) : null}

        <span className="font-semibold text-[#1F4E33]">
          {durationLabel(detail.workedMinutes)}{" "}
          {detail.hasCredit ? "credited" : "elapsed work"}
        </span>

        <span className="text-[var(--cs-text-muted)]">
          {durationLabel(detail.remainingMinutes)} left
        </span>
      </div>

      {detail.beyondScheduleMinutes > 0 ? (
        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[0.62rem] font-bold text-amber-800">
          {durationLabel(detail.beyondScheduleMinutes)} beyond schedule
        </span>
      ) : null}
    </div>
  );
}