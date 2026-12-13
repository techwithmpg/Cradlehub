"use client";

import { AlertTriangle, Ellipsis, Home, Pause } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { DailyScheduleStaffRow } from "@/lib/queries/schedule";
import {
  assignTimelineLanes,
  formatScheduleTime,
  getTimelineBlockPercent,
  timeToMinutes,
  type TimelineHourMark,
  type TimelineRange,
} from "@/lib/utils/schedule-timeline";
import type { LiveScheduleConflict } from "@/lib/schedule/live-schedule-conflict-types";
import { cn } from "@/lib/utils";
import {
  getScheduleDisplayLabel,
  getScheduleDisplayState,
  getTimelineStatus,
  type TimelineStatusFilter,
} from "./daily-timeline-operations";

export type DailyTimelineStaffAction =
  | "profile"
  | "capabilities"
  | "schedule"
  | "adjust"
  | "availability"
  | "block"
  | "booking";

type Props = {
  row: DailyScheduleStaffRow;
  date: string;
  now: Date | null;
  staffTypeLabel: string;
  range: TimelineRange;
  hourMarks: TimelineHourMark[];
  timelineMinWidth: number;
  selected: boolean;
  currentTimePercent: number | null;
  conflicts: LiveScheduleConflict[];
  onStaffSelect: (staffId: string) => void;
  onStaffDetails?: (staffId: string) => void;
  onStaffAction?: (staffId: string, action: DailyTimelineStaffAction) => void;
  onBookingSelect: (staffId: string, bookingId: string) => void;
  onSlotClick?: (staffId: string, startTime: string) => void;
};

const STATUS_DOT: Record<Exclude<TimelineStatusFilter, "all">, string> = {
  available: "bg-emerald-600",
  busy: "bg-amber-500",
  scheduled: "bg-emerald-600",
  off: "bg-stone-300",
};

function getInitials(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
}

function getAttendanceLabel(row: DailyScheduleStaffRow): string {
  const state = row.attendance_presence?.state;
  if (state === "checked_in") return "Checked in";
  if (state === "checked_out") return "Checked out";
  if (state === "not_checked_in") return "Not checked in";
  return "Off duty";
}

function formatCompactRange(startTime: string, endTime: string): string {
  const start = formatScheduleTime(startTime).replace(/\s?(AM|PM)$/i, "");
  const end = formatScheduleTime(endTime).replace(/\s?(AM|PM)$/i, "");
  return `${start} – ${end}`;
}

function getConflictForBooking(
  conflicts: LiveScheduleConflict[],
  bookingId: string
): LiveScheduleConflict | null {
  return conflicts.find((conflict) => conflict.affected_booking_ids.includes(bookingId)) ?? null;
}

function minutesToHhMm(totalMinutes: number): string {
  const wrapped = ((totalMinutes % (24 * 60)) + 24 * 60) % (24 * 60);
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function DailyTimelineStaffRow({
  row,
  date,
  now,
  staffTypeLabel,
  range,
  hourMarks,
  timelineMinWidth,
  selected,
  currentTimePercent,
  conflicts,
  onStaffSelect,
  onStaffDetails,
  onStaffAction,
  onBookingSelect,
  onSlotClick,
}: Props) {
  const status = getTimelineStatus(row, date, now);
  const displayState = getScheduleDisplayState(row);
  const scheduleEmptyLabel = getScheduleDisplayLabel(row);
  const attendanceLabel = getAttendanceLabel(row);
  const staffConflictSummary = conflicts
    .map((conflict) => conflict.plain_language_message)
    .slice(0, 3)
    .join("\n");

  const activeBookings = row.bookings.filter(
    (b) => b.status !== "cancelled" && b.status !== "no_show"
  );
  const bookingLanes = assignTimelineLanes(activeBookings);
  const laneCount = Math.max(1, ...Array.from(bookingLanes.values()).map((item) => item.laneCount));
  const rowMinHeight = Math.max(50, laneCount * 40 + 10);

  // Split open shift intervals into clean hourly-aligned bookable segments
  const openSlots = (() => {
    if (displayState !== "valid") return [];
    const occupied: Array<[number, number]> = [
      ...activeBookings.map((b) => {
        const s = timeToMinutes(b.start_time);
        let e = timeToMinutes(b.end_time);
        if (e <= s) e += 24 * 60;
        return [s, e] as [number, number];
      }),
      ...row.blocks.map((bl) => {
        const s = timeToMinutes(bl.start_time);
        let e = timeToMinutes(bl.end_time);
        if (e <= s) e += 24 * 60;
        return [s, e] as [number, number];
      }),
    ].sort((a, b) => a[0] - b[0]);

    const gaps: Array<{ start: string; end: string }> = [];
    for (const win of row.schedule_windows) {
      let cursor = Math.max(range.startMinutes, timeToMinutes(win.startTime));
      let winEnd = timeToMinutes(win.endTime);
      if (win.endsNextDay || winEnd <= cursor) winEnd += 24 * 60;
      winEnd = Math.min(range.endMinutes, winEnd);

      for (const [occStart, occEnd] of occupied) {
        if (occEnd <= cursor) continue;
        if (occStart >= winEnd) break;
        if (occStart - cursor >= 45) {
          gaps.push({ start: minutesToHhMm(cursor), end: minutesToHhMm(occStart) });
        }
        cursor = Math.max(cursor, occEnd);
      }
      if (winEnd - cursor >= 45) {
        gaps.push({ start: minutesToHhMm(cursor), end: minutesToHhMm(winEnd) });
      }
    }
    return gaps;
  })();

  return (
    <div
      className={cn(
        "group/row grid transition-colors",
        selected ? "bg-[#eef8f3]/70" : "bg-white hover:bg-stone-50/70"
      )}
      style={{ gridTemplateColumns: `256px minmax(${timelineMinWidth}px, 1fr)` }}
    >
      {/* Left Sticky Staff Cell */}
      <div className="sticky left-0 z-20 flex min-w-0 items-center border-b border-r border-stone-200/80 bg-inherit">
        <button
          type="button"
          onClick={() => (onStaffDetails ?? onStaffSelect)(row.staff_id)}
          className="flex min-w-0 flex-1 self-stretch items-center gap-2.5 px-3 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-[#006044]"
        >
          <span className="grid size-7.5 shrink-0 place-items-center rounded-full border border-stone-200 bg-stone-50 text-[11px] font-bold text-stone-700">
            {getInitials(row.staff_name)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-bold leading-tight text-stone-900">
              {row.staff_name}
            </span>
            <span className="mt-0.5 block truncate text-[11px] leading-tight text-stone-500">
              {staffTypeLabel}
              {row.work_start && row.work_end
                ? ` · ${formatCompactRange(row.work_start, row.work_end)}`
                : ""}
            </span>
          </span>
          <span
            className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[status])}
            aria-label={`${status}; ${attendanceLabel}`}
            title={`${staffTypeLabel} · ${attendanceLabel}`}
          />
          {conflicts.length > 0 ? (
            <span
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-600"
              title={staffConflictSummary}
              aria-label={`${row.staff_name} has ${conflicts.length} schedule conflict${conflicts.length === 1 ? "" : "s"}`}
            >
              <AlertTriangle className="size-3.5" />
            </span>
          ) : null}
        </button>

        {onStaffAction ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              type="button"
              aria-label={`Actions for ${row.staff_name}`}
              className="mr-1.5 grid size-7 shrink-0 place-items-center rounded-lg text-stone-400 opacity-75 transition hover:bg-stone-100 hover:text-stone-800 group-hover/row:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[#006044]"
            >
              <Ellipsis className="size-4" />
            </DropdownMenuTrigger>

            <DropdownMenuContent align="start" className="w-52 rounded-xl">
              <DropdownMenuItem onClick={() => onStaffAction(row.staff_id, "profile")}>
                Edit Profile
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onStaffAction(row.staff_id, "capabilities")}>
                Edit Capabilities
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => onStaffAction(row.staff_id, "schedule")}>
                View Full Schedule
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onStaffAction(row.staff_id, "adjust")}>
                Adjust Schedule
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onStaffAction(row.staff_id, "availability")}>
                Check Availability
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onStaffAction(row.staff_id, "block")}>
                Block Staff Time
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => onStaffAction(row.staff_id, "booking")}>
                New Booking
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      {/* Right Single-Track Timeline Canvas */}
      <div
        className="relative overflow-hidden border-b border-stone-200/80 bg-[#f6f5f1]"
        style={{ minWidth: timelineMinWidth, minHeight: rowMinHeight }}
        onClick={() => onStaffSelect(row.staff_id)}
      >
        {/* Subtle vertical hour gridlines */}
        {hourMarks.slice(0, -1).map((mark) => (
          <span
            key={mark.minutes}
            className="absolute inset-y-0 z-1 border-l border-stone-200/60"
            style={{ left: `${((mark.minutes - range.startMinutes) / range.totalMinutes) * 100}%` }}
          />
        ))}

        {/* Active Shift Window Clean White Backdrop */}
        {(displayState === "valid" ? row.schedule_windows : []).map((window) => {
          const position = getTimelineBlockPercent(
            window.startTime,
            window.endTime,
            range,
            window.endsNextDay === true
          );
          return (
            <div
              key={
                window.id ??
                `${row.staff_id}-${window.windowOrder ?? window.startTime}-${window.endTime}`
              }
              className="pointer-events-none absolute inset-y-0 bg-white"
              style={{
                left: `${position.leftPercent}%`,
                width: `${position.widthPercent}%`,
              }}
            />
          );
        })}

        {/* Interactive Open Shift Slots (subtle hover pill, zero clutter) */}
        {openSlots.map((slot) => {
          const position = getTimelineBlockPercent(slot.start, slot.end, range);
          if (position.widthPercent < 3) return null;
          return (
            <button
              key={`open-${slot.start}-${slot.end}`}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                if (onSlotClick) {
                  onSlotClick(row.staff_id, slot.start);
                } else {
                  onStaffSelect(row.staff_id);
                }
              }}
              title={`Available ${formatScheduleTime(slot.start)} – ${formatScheduleTime(slot.end)} · Click to book`}
              className="group/slot absolute inset-y-1 z-5 flex items-center justify-center rounded-lg border border-transparent px-2 text-[11px] font-semibold text-[#006044] transition hover:border-dashed hover:border-[#006044]/40 hover:bg-[#f2f9f5]"
              style={{
                left: `calc(${position.leftPercent}% + 2px)`,
                width: `calc(${position.widthPercent}% - 4px)`,
              }}
            >
              <span className="truncate opacity-0 transition group-hover/slot:opacity-100">
                + Book {formatScheduleTime(slot.start)}
              </span>
            </button>
          );
        })}

        {/* Blocked Time Blocks (Diagonal Hatched Stone) */}
        {row.blocks.map((block) => {
          const position = getTimelineBlockPercent(block.start_time, block.end_time, range);
          return (
            <div
              key={block.id}
              title={block.reason ?? "Blocked time"}
              className="absolute top-1.5 bottom-1.5 z-10 flex flex-col justify-center overflow-hidden rounded-lg border border-stone-200 px-2.5 text-left"
              style={{
                left: `calc(${position.leftPercent}% + 2px)`,
                width: `calc(${position.widthPercent}% - 4px)`,
                backgroundColor: "#f2efe9",
                backgroundImage:
                  "repeating-linear-gradient(-45deg, transparent, transparent 5px, rgba(168,162,158,0.16) 5px, rgba(168,162,158,0.16) 10px)",
              }}
            >
              <span className="block truncate text-[11px] font-semibold leading-tight text-stone-600">
                Blocked
              </span>
              <span className="block truncate text-[10px] leading-tight text-stone-500">
                {block.reason ?? "Unavailable"}
              </span>
            </div>
          );
        })}

        {/* Booking Blocks (Booked / In Service / Home Service) */}
        {activeBookings.map((booking) => {
          const position = getTimelineBlockPercent(booking.start_time, booking.end_time, range);
          const lane = bookingLanes.get(booking.id)?.lane ?? 0;
          const conflict = getConflictForBooking(conflicts, booking.id);
          const isInProgress = booking.status === "in_progress";
          const isHome = booking.type === "home_service";

          const blockStyle = conflict
            ? "border-red-300 bg-red-50 text-red-900"
            : isInProgress
              ? "border-[#004d37] bg-[#006044] text-white shadow-xs"
              : isHome
                ? "border-[#c5ddf8] bg-[#e7f1fd] text-[#174878]"
                : "border-[#c4e6d2] bg-[#e6f5ec] text-[#114232]";

          return (
            <button
              key={booking.id}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onBookingSelect(row.staff_id, booking.id);
              }}
              className={cn(
                "absolute z-10 flex flex-col justify-center overflow-hidden rounded-lg border px-2 text-left transition hover:brightness-[0.98] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#006044]",
                blockStyle
              )}
              style={{
                left: `calc(${position.leftPercent}% + 2px)`,
                top: 5 + lane * 40,
                height: 38,
                width: `calc(${position.widthPercent}% - 4px)`,
                minWidth: 0,
              }}
              title={
                conflict
                  ? `${conflict.title}: ${conflict.plain_language_message}`
                  : `${formatScheduleTime(booking.start_time)} – ${formatScheduleTime(booking.end_time)} · ${booking.service} (${booking.customer})`
              }
              aria-label={`${conflict ? `Conflict: ${conflict.plain_language_message}. ` : ""}${booking.service} for ${booking.customer}, ${formatScheduleTime(booking.start_time)} to ${formatScheduleTime(booking.end_time)}`}
            >
              <div className="flex min-w-0 items-center gap-1">
                {isInProgress ? (
                  <span className="grid size-3.5 shrink-0 place-items-center rounded bg-white/20">
                    <Pause className="size-2.5 text-white" />
                  </span>
                ) : isHome ? (
                  <Home className="size-3 shrink-0 text-[#1d5fa3]" />
                ) : null}
                <span className="truncate text-[10.5px] font-bold leading-tight tabular-nums">
                  {conflict ? "! " : ""}
                  {formatCompactRange(booking.start_time, booking.end_time)}
                </span>
              </div>
              <span
                className={cn(
                  "truncate text-[10.5px] leading-tight",
                  isInProgress ? "text-white/90" : "opacity-85"
                )}
              >
                {booking.service}
              </span>
            </button>
          );
        })}

        {/* Day Off / Unconfigured Label */}
        {displayState !== "valid" ? (
          <span
            className={cn(
              "absolute inset-y-0 left-4 flex items-center text-xs",
              displayState === "needs_review"
                ? "font-semibold text-red-600"
                : "font-medium text-stone-400"
            )}
          >
            {scheduleEmptyLabel}
          </span>
        ) : null}

        {/* Live Current Time Vertical Line */}
        {currentTimePercent !== null ? (
          <span
            className="pointer-events-none absolute inset-y-0 z-20 w-[1.5px] bg-[#006044]"
            style={{ left: `${currentTimePercent}%` }}
          />
        ) : null}
      </div>
    </div>
  );
}
