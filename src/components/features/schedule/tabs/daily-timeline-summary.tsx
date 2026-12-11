import { AlertTriangle, CalendarClock, CalendarOff, Coffee, UserCheck, Users } from "lucide-react";
import type { DailyScheduleStaffRow } from "@/lib/queries/schedule";
import type { LiveScheduleConflict } from "@/lib/schedule/live-schedule-conflict-types";
import { getShiftGroup, getTimelineStatus } from "./daily-timeline-operations";

type Props = {
  rows: DailyScheduleStaffRow[];
  date: string;
  now: Date | null;
  groupLabel: string;
  conflicts: LiveScheduleConflict[];
};

export function DailyTimelineSummary({ rows, date, now, groupLabel, conflicts }: Props) {
  const scheduled = rows.filter((row) => getShiftGroup(row) !== "off").length;
  const available = rows.filter((row) => getTimelineStatus(row, date, now) === "available").length;
  const busy = rows.filter((row) => getTimelineStatus(row, date, now) === "busy").length;
  const off = rows.length - scheduled;
  const blocked = rows.filter((row) => row.blocks.length > 0).length;
  const conflictCount = conflicts.length;
  const metrics = [
    { label: "Total Staff", value: rows.length, icon: Users, color: "text-stone-700" },
    { label: "Scheduled", value: scheduled, icon: UserCheck, color: "text-emerald-700" },
    { label: "Open now (schedule)", value: available, icon: UserCheck, color: "text-emerald-700" },
    { label: "Busy Now", value: busy, icon: Coffee, color: "text-amber-700" },
    { label: "Off Today", value: off, icon: CalendarOff, color: "text-stone-600" },
    { label: "Blocked", value: blocked, icon: CalendarClock, color: "text-orange-700" },
    { label: "Conflicts", value: conflictCount, icon: AlertTriangle, color: "text-red-600" },
  ];
  const dateLabel = new Date(`${date}T00:00:00`).toLocaleDateString("en-PH", {
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  return (
    <section className="flex min-w-0 flex-wrap overflow-hidden rounded-xl border border-[var(--cs-border)] bg-white">
      <div className="min-w-[150px] flex-1 border-r border-[var(--cs-border-soft)] px-3 py-2">
        <p className="text-[10px] font-bold text-[var(--cs-text)]">
          Schedule Summary · {groupLabel}
        </p>
        <p className="mt-1 text-[9px] text-[var(--cs-text-muted)]">{dateLabel}</p>
      </div>
      {metrics.map((metric) => {
        const Icon = metric.icon;
        return (
          <div
            key={metric.label}
            className="flex min-h-12 min-w-[85px] flex-1 items-center gap-2 border-r border-[var(--cs-border-soft)] px-3 py-1.5"
          >
            <Icon className={`size-3.5 shrink-0 ${metric.color}`} />
            <div>
              <p className="text-[9px] text-[var(--cs-text-muted)]">{metric.label}</p>
              <p className={`text-base font-bold tabular-nums ${metric.color}`}>{metric.value}</p>
            </div>
          </div>
        );
      })}
    </section>
  );
}
