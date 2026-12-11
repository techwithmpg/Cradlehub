"use client";

import { AlertTriangle, Ellipsis } from "lucide-react";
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
  type TimelineHourMark,
  type TimelineRange,
} from "@/lib/utils/schedule-timeline";
import {
  databaseShiftToUi,
  getScheduleShiftLabel,
  type ScheduleShiftKind,
} from "@/lib/schedule/schedule-domain";
import type { LiveScheduleConflict } from "@/lib/schedule/live-schedule-conflict-types";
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
};

const STATUS_COLORS: Record<Exclude<TimelineStatusFilter, "all">, string> = {
  available: "bg-emerald-500",
  busy: "bg-amber-500",
  scheduled: "bg-sky-500",
  off: "bg-stone-400",
};

const SHIFT_BLOCK_CLASS: Record<ScheduleShiftKind, string> = {
  opening: "border-emerald-200 bg-emerald-50/90 text-emerald-900",
  regular: "border-blue-200 bg-blue-50/90 text-blue-900",
  closing: "border-purple-200 bg-purple-50/90 text-purple-900",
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
  return "Not expected";
}

function formatWindowTitle(startTime: string, endTime: string, endsNextDay?: boolean): string {
  return `${formatScheduleTime(startTime)} - ${formatScheduleTime(endTime)}${endsNextDay ? " +1 day" : ""}`;
}

function getBookingClass(
  status: string,
  type: string | null,
  conflict: LiveScheduleConflict | null
): string {
  if (conflict?.severity === "critical") return "border-red-300 bg-red-100 text-red-800";
  if (conflict) return "border-amber-300 bg-amber-100 text-amber-900";
  if (status === "in_progress") return "border-emerald-400 bg-emerald-600 text-white";
  if (type === "home_service") return "border-sky-300 bg-sky-100 text-sky-900";
  return "border-amber-300 bg-amber-50 text-amber-950";
}

function getConflictForBooking(
  conflicts: LiveScheduleConflict[],
  bookingId: string
): LiveScheduleConflict | null {
  return conflicts.find((conflict) => conflict.affected_booking_ids.includes(bookingId)) ?? null;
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
}: Props) {
  const status = getTimelineStatus(row, date, now);
  const displayState = getScheduleDisplayState(row);
  const scheduleEmptyLabel = getScheduleDisplayLabel(row);
  const attendanceLabel = getAttendanceLabel(row);
  const staffConflictSummary = conflicts
    .map((conflict) => conflict.plain_language_message)
    .slice(0, 3)
    .join("\n");
  const bookingLanes = assignTimelineLanes(row.bookings);
  const laneCount = Math.max(1, ...Array.from(bookingLanes.values()).map((item) => item.laneCount));
  const rowMinHeight = Math.max(
    48,
    40 + (row.bookings.length > 0 ? laneCount * 24 : 0) + (row.blocks.length > 0 ? 24 : 0)
  );

  return (
    <div
      className={selected ? "grid bg-emerald-50/40" : "grid bg-white hover:bg-stone-50/70"}
      style={{ gridTemplateColumns: `236px minmax(${timelineMinWidth}px, 1fr)` }}
    >
      <div className="sticky left-0 z-20 flex min-w-0 items-center border-b border-r border-[var(--cs-border-soft)] bg-inherit">
        <button
          type="button"
          onClick={() => (onStaffDetails ?? onStaffSelect)(row.staff_id)}
          className="flex min-w-0 flex-1 self-stretch items-center gap-2 px-2.5 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-emerald-700"
        >
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-stone-100 text-[11px] font-bold text-stone-700">
            {getInitials(row.staff_name)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block break-words text-xs font-semibold text-[var(--cs-text)]">
              {row.staff_name}
            </span>
            <span className="block break-words text-[10px] leading-snug text-[var(--cs-text-muted)]">
              {staffTypeLabel} · {attendanceLabel}
            </span>
          </span>
          <span
            className={`size-2 shrink-0 rounded-full ${STATUS_COLORS[status]}`}
            aria-label={`${status}; ${attendanceLabel}`}
            title={attendanceLabel}
          />
          {conflicts.length > 0 ? (
            <span
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-700"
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
              className="mr-1 grid size-8 shrink-0 place-items-center rounded-md text-stone-500 hover:bg-stone-100 hover:text-emerald-800 focus-visible:outline-2 focus-visible:outline-emerald-700"
            >
              <Ellipsis className="size-4" />
            </DropdownMenuTrigger>

            <DropdownMenuContent align="start" className="w-56">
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

      <div
        className="relative overflow-hidden border-b border-[var(--cs-border-soft)]"
        style={{ minWidth: timelineMinWidth, minHeight: rowMinHeight }}
        onClick={() => onStaffSelect(row.staff_id)}
      >
        {hourMarks.slice(0, -1).map((mark) => (
          <span
            key={mark.minutes}
            className="absolute inset-y-0 border-l border-stone-100"
            style={{ left: `${((mark.minutes - range.startMinutes) / range.totalMinutes) * 100}%` }}
          />
        ))}

        {(displayState === "valid" ? row.schedule_windows : []).map((window) => {
          const shiftKind = databaseShiftToUi(window.shiftType);
          const position = getTimelineBlockPercent(
            window.startTime,
            window.endTime,
            range,
            window.endsNextDay === true
          );
          const title = `${getScheduleShiftLabel(shiftKind)} ${formatWindowTitle(window.startTime, window.endTime, window.endsNextDay)}`;
          return (
            <button
              key={
                window.id ??
                `${row.staff_id}-${window.windowOrder ?? window.startTime}-${window.endTime}`
              }
              type="button"
              onClick={() => onStaffSelect(row.staff_id)}
              className={`absolute top-1 h-8 overflow-hidden rounded-md border px-2 text-left ${SHIFT_BLOCK_CLASS[shiftKind]}`}
              style={{
                left: `${position.leftPercent}%`,
                width: `${position.widthPercent}%`,
                minWidth: 0,
              }}
              title={title}
            >
              <span className="block truncate text-[10px] font-semibold">
                {formatWindowTitle(window.startTime, window.endTime, window.endsNextDay)}
              </span>
              <span className="block truncate text-[9px] opacity-70">
                {getScheduleShiftLabel(shiftKind)}
              </span>
            </button>
          );
        })}

        {row.bookings.map((booking) => {
          const position = getTimelineBlockPercent(booking.start_time, booking.end_time, range);
          const lane = bookingLanes.get(booking.id)?.lane ?? 0;
          const conflict = getConflictForBooking(conflicts, booking.id);
          return (
            <button
              key={booking.id}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onBookingSelect(row.staff_id, booking.id);
              }}
              className={`absolute z-10 h-5 overflow-hidden rounded border px-1.5 text-left text-[9px] font-semibold shadow-sm ${getBookingClass(booking.status, booking.type, conflict)}`}
              style={{
                left: `${position.leftPercent}%`,
                top: 38 + lane * 24,
                width: `${position.widthPercent}%`,
                minWidth: 0,
              }}
              title={
                conflict
                  ? `${conflict.title}: ${conflict.plain_language_message}`
                  : `${booking.service} - ${booking.customer}`
              }
              aria-label={`${conflict ? `Conflict: ${conflict.plain_language_message}. ` : ""}${booking.service} for ${booking.customer}, ${formatScheduleTime(booking.start_time)} to ${formatScheduleTime(booking.end_time)}`}
            >
              <span className="block truncate">
                {conflict ? "! " : ""}
                {formatScheduleTime(booking.start_time)} {booking.service}
              </span>
            </button>
          );
        })}

        {row.blocks.map((block) => {
          const position = getTimelineBlockPercent(block.start_time, block.end_time, range);
          return (
            <span
              key={block.id}
              className="absolute bottom-1 z-10 h-5 overflow-hidden rounded border border-orange-200 bg-orange-50 px-1.5 text-[9px] font-medium leading-5 text-orange-900"
              style={{
                left: `${position.leftPercent}%`,
                width: `${position.widthPercent}%`,
                minWidth: 0,
              }}
              title={block.reason ?? "Blocked time"}
            >
              <span className="block truncate">{block.reason ?? "Blocked"}</span>
            </span>
          );
        })}

        {displayState !== "valid" ? (
          <span
            className={
              displayState === "needs_review"
                ? "absolute inset-y-0 left-3 flex items-center text-[11px] font-semibold text-red-700"
                : "absolute inset-y-0 left-3 flex items-center text-[11px] font-medium text-stone-500"
            }
          >
            {scheduleEmptyLabel}
          </span>
        ) : null}

        {currentTimePercent !== null ? (
          <span
            className="pointer-events-none absolute inset-y-0 z-20 w-px bg-emerald-600"
            style={{ left: `${currentTimePercent}%` }}
          />
        ) : null}
      </div>
    </div>
  );
}
