import { AlertTriangle, CheckCircle2, Sparkles } from "lucide-react";
import type { DailyScheduleStaffRow } from "@/lib/queries/schedule";
import type { LiveScheduleConflict } from "@/lib/schedule/live-schedule-conflict-types";
import { timeToMinutes } from "@/lib/utils/schedule-timeline";
import { getShiftGroup, getStaffGroupKey } from "./daily-timeline-operations";

type Props = {
  rows: DailyScheduleStaffRow[];
  staffTypeById: Map<string, string | null>;
  date: string;
  now: Date | null;
  groupLabel: string;
  conflicts: LiveScheduleConflict[];
  onOpenConflicts?: () => void;
};

const SERVICE_PROVIDER_GROUPS = new Set(["therapist", "salon", "aesthetician"]);

function windowDurationMinutes(startTime: string, endTime: string, endsNextDay?: boolean): number {
  const start = timeToMinutes(startTime);
  let end = timeToMinutes(endTime);
  if (endsNextDay || end <= start) end += 24 * 60;
  return Math.max(0, end - start);
}

export function DailyTimelineSummary({
  rows,
  staffTypeById,
  conflicts,
  onOpenConflicts,
}: Props) {
  const scheduledRows = rows.filter((row) => getShiftGroup(row) !== "off");
  const providerRows = scheduledRows.filter((row) =>
    SERVICE_PROVIDER_GROUPS.has(getStaffGroupKey(staffTypeById.get(row.staff_id)))
  );
  const capacityPool = providerRows.length > 0 ? providerRows : scheduledRows;

  let totalAvailableMinutes = 0;
  let totalBookedMinutes = 0;
  let activeBookingCount = 0;

  for (const row of capacityPool) {
    const shiftMinutes = row.schedule_windows.reduce(
      (sum, w) => sum + windowDurationMinutes(w.startTime, w.endTime, w.endsNextDay),
      0
    );
    const blockedMinutes = row.blocks.reduce(
      (sum, b) => sum + windowDurationMinutes(b.start_time, b.end_time),
      0
    );
    totalAvailableMinutes += Math.max(0, shiftMinutes - blockedMinutes);
  }

  for (const row of rows) {
    for (const booking of row.bookings) {
      if (booking.status === "cancelled" || booking.status === "no_show") continue;
      activeBookingCount += 1;
      totalBookedMinutes += windowDurationMinutes(booking.start_time, booking.end_time);
    }
  }

  // Estimate realistic daily capacity (~75 min average session + turnover per service provider)
  const estimatedCapacity = Math.max(
    activeBookingCount,
    Math.round(totalAvailableMinutes / 75)
  );
  const utilizationPercent =
    totalAvailableMinutes > 0
      ? Math.min(100, Math.round((totalBookedMinutes / totalAvailableMinutes) * 100))
      : 0;

  const isNearFull = utilizationPercent >= 85;

  return (
    <section
      aria-label="Daily capacity summary"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d6eadf] bg-[#edf7f1] px-4 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <span className="inline-flex items-center gap-2 font-medium text-stone-800">
          <Sparkles className="size-4 text-[#006044]" />
          <span>
            Capacity suggestion:{" "}
            <strong className="font-bold text-stone-950">
              ~{estimatedCapacity} bookings for today
            </strong>
          </span>
        </span>

        <span className="hidden h-4 w-px bg-[#cbe2d5] sm:inline-block" />

        <span className="font-medium text-stone-700">
          Current:{" "}
          <strong className="font-bold text-stone-950">
            {activeBookingCount} booking{activeBookingCount === 1 ? "" : "s"} ({utilizationPercent}%
            utilization)
          </strong>
        </span>

        <span
          className={
            isNearFull
              ? "inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-100/80 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900"
              : "inline-flex items-center gap-1 rounded-full border border-[#bfe0ce] bg-[#dff1e7] px-2.5 py-0.5 text-[11px] font-semibold text-[#006044]"
          }
        >
          <CheckCircle2 className="size-3" />
          {isNearFull ? "High utilization · check slots carefully" : "You can still take more bookings"}
        </span>
      </div>

      {conflicts.length > 0 && onOpenConflicts ? (
        <button
          type="button"
          onClick={onOpenConflicts}
          className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-[11px] font-bold text-amber-900 transition hover:bg-amber-100"
        >
          <AlertTriangle className="size-3.5 text-amber-600" />
          {conflicts.length} schedule issue{conflicts.length === 1 ? "" : "s"}
        </button>
      ) : null}
    </section>
  );
}
