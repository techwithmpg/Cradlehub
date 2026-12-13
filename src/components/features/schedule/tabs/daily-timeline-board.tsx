"use client";

import { useState } from "react";
import { Home, Pause } from "lucide-react";
import type { DailyScheduleStaffRow } from "@/lib/queries/schedule";
import {
  buildTimelineRange,
  getCurrentTimePercent,
  getTimelineHourMarks,
  isToday,
} from "@/lib/utils/schedule-timeline";
import type { LiveScheduleConflict } from "@/lib/schedule/live-schedule-conflict-types";
import { cn } from "@/lib/utils";
import { getShiftGroup, getStaffTypeLabel, type ShiftGroupKey } from "./daily-timeline-operations";
import { DailyTimelineStaffRow, type DailyTimelineStaffAction } from "./daily-timeline-staff-row";

const SHIFT_ORDER: ShiftGroupKey[] = ["opening", "regular", "closing", "off"];

type Props = {
  rows: DailyScheduleStaffRow[];
  date: string;
  now: Date | null;
  staffTypeById: Map<string, string | null>;
  conflicts: LiveScheduleConflict[];
  selectedStaffId: string | null;
  onStaffSelect: (staffId: string) => void;
  onStaffDetails?: (staffId: string) => void;
  onStaffAction?: (staffId: string, action: DailyTimelineStaffAction) => void;
  onBookingSelect: (staffId: string, bookingId: string) => void;
  onSlotClick?: (staffId: string, startTime: string) => void;
};

export function DailyTimelineBoard({
  rows,
  date,
  now,
  staffTypeById,
  conflicts,
  selectedStaffId,
  onStaffSelect,
  onStaffDetails,
  onStaffAction,
  onBookingSelect,
  onSlotClick,
}: Props) {
  const [displayMode, setDisplayMode] = useState<"fit" | "detail">("fit");

  if (rows.length === 0) {
    return (
      <div className="flex min-h-80 items-center justify-center rounded-2xl border border-dashed border-stone-200 bg-white px-6 text-center">
        <div>
          <span
            className="mx-auto flex size-10 items-center justify-center rounded-full bg-stone-100 text-sm font-bold text-stone-500"
            aria-hidden="true"
          >
            0
          </span>
          <p className="mt-3 text-sm font-semibold text-stone-900">No staff match these filters</p>
          <p className="mt-1 text-xs text-stone-500">
            Adjust the role group, shift, status, or search term.
          </p>
        </div>
      </div>
    );
  }

  const range = buildTimelineRange(rows);
  const hourMarks = getTimelineHourMarks(range);
  const timelineMinWidth =
    displayMode === "fit"
      ? Math.max(520, range.hourCount * 52)
      : Math.max(1080, range.hourCount * 112);

  const visibleHourMarks =
    displayMode === "detail"
      ? hourMarks
      : hourMarks.filter(
          (mark) =>
            mark.isBoundary ||
            ((mark.minutes - range.startMinutes) % 60 === 0 && range.hourCount <= 13) ||
            ((mark.minutes - range.startMinutes) % 120 === 0 &&
              range.endMinutes - mark.minutes >= 90)
        );
  const currentTimePercent = now && isToday(date, now) ? getCurrentTimePercent(range, now) : null;

  const orderedRows = SHIFT_ORDER.flatMap((groupKey) =>
    rows.filter((row) => getShiftGroup(row) === groupKey)
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {/* Calm Legend & Fit/Detail Toggle Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-0.5">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs font-medium text-stone-600">
          <span className="inline-flex items-center gap-2">
            <span className="size-3.5 rounded border border-stone-200 bg-white" />
            Available
          </span>

          <span className="inline-flex items-center gap-2">
            <span className="size-3.5 rounded border border-[#c4e6d2] bg-[#e6f5ec]" />
            Booked
          </span>

          <span className="inline-flex items-center gap-2">
            <span className="grid size-4 place-items-center rounded bg-[#006044] text-white">
              <Pause className="size-2.5" />
            </span>
            In Service (now)
          </span>

          <span className="inline-flex items-center gap-2">
            <span className="grid size-4 place-items-center rounded border border-[#c5ddf8] bg-[#e7f1fd] text-[#1d5fa3]">
              <Home className="size-2.5" />
            </span>
            Home Service
          </span>

          <span className="inline-flex items-center gap-2">
            <span
              className="size-3.5 rounded border border-stone-200"
              style={{
                backgroundColor: "#f2efe9",
                backgroundImage:
                  "repeating-linear-gradient(-45deg, transparent, transparent 3px, rgba(168,162,158,0.22) 3px, rgba(168,162,158,0.22) 6px)",
              }}
            />
            Blocked / Unavailable
          </span>
        </div>

        <div className="inline-flex shrink-0 rounded-xl border border-stone-200/90 bg-white p-0.5 shadow-2xs">
          {(["fit", "detail"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={displayMode === mode}
              onClick={() => setDisplayMode(mode)}
              className={cn(
                "rounded-lg px-3 py-1 text-xs font-semibold transition",
                displayMode === mode
                  ? "bg-[#006044] text-white"
                  : "text-stone-600 hover:text-stone-900"
              )}
            >
              {mode === "fit" ? "Fit Day" : "Detail"}
            </button>
          ))}
        </div>
      </div>

      {/* Full-Viewport Adaptive Timeline Container */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-stone-200/90 bg-white shadow-xs">
        <div
          role="region"
          aria-label="Scrollable staff schedule"
          tabIndex={0}
          className="h-[calc(100dvh-235px)] min-h-[480px] w-full min-w-0 overflow-auto overscroll-contain"
        >
          <div className="w-full" style={{ minWidth: 256 + timelineMinWidth }}>
            {/* Sticky Hour Header */}
            <div
              className="sticky top-0 z-30 grid h-10 bg-white"
              style={{ gridTemplateColumns: `256px minmax(${timelineMinWidth}px, 1fr)` }}
            >
              <div className="sticky left-0 z-40 flex items-center justify-between border-b border-r border-stone-200/80 bg-white px-3.5">
                <span className="text-xs font-bold text-stone-900">
                  Staff <span className="font-medium text-stone-400">({orderedRows.length})</span>
                </span>
              </div>
              <div
                className="relative border-b border-stone-200/80 bg-white"
                style={{ minWidth: timelineMinWidth }}
              >
                {visibleHourMarks.map((mark) => {
                  const isStart = mark.minutes === range.startMinutes;
                  const isEnd = mark.minutes === range.endMinutes;
                  return (
                    <span
                      key={mark.minutes}
                      className="absolute bottom-2 text-[11px] font-medium text-stone-500 tabular-nums"
                      style={{
                        left: isStart
                          ? 12
                          : isEnd
                            ? undefined
                            : `${((mark.minutes - range.startMinutes) / range.totalMinutes) * 100}%`,
                        right: isEnd ? 12 : undefined,
                        transform: isStart || isEnd ? undefined : "translateX(-50%)",
                      }}
                    >
                      {mark.label}
                    </span>
                  );
                })}
                {currentTimePercent !== null ? (
                  <span
                    className="absolute bottom-0 top-0 z-10 w-[1.5px] bg-[#006044]"
                    style={{ left: `${currentTimePercent}%` }}
                  >
                    <span className="absolute bottom-0 left-1/2 -translate-x-1/2 rounded-t-md bg-[#006044] px-2 py-0.5 text-[10px] font-bold text-white shadow-2xs">
                      Now
                    </span>
                  </span>
                ) : null}
              </div>
            </div>

            {/* Staff Rows */}
            <div>
              {orderedRows.map((row) => (
                <DailyTimelineStaffRow
                  key={row.staff_id}
                  row={row}
                  date={date}
                  now={now}
                  staffTypeLabel={getStaffTypeLabel(staffTypeById.get(row.staff_id))}
                  range={range}
                  hourMarks={hourMarks}
                  timelineMinWidth={timelineMinWidth}
                  selected={selectedStaffId === row.staff_id}
                  currentTimePercent={currentTimePercent}
                  conflicts={conflicts.filter((conflict) =>
                    conflict.affected_staff_ids.includes(row.staff_id)
                  )}
                  onStaffSelect={onStaffSelect}
                  onStaffDetails={onStaffDetails}
                  onStaffAction={onStaffAction}
                  onBookingSelect={onBookingSelect}
                  onSlotClick={onSlotClick}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
