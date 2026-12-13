"use client";

import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { OpenAdministrativeBookingButton } from "@/components/features/bookings/administrative-booking-modal-provider";
import { CrmPageHeader } from "@/components/features/crm/shared/crm-page-header";
import { addDaysToYmd, BRANCH_TIMEZONE, formatBranchYmd, getBranchTime } from "@/lib/engine/slot-time";
import { isToday as isScheduleToday } from "@/lib/utils/schedule-timeline";

export function ScheduleWorkspaceHeader({
  branchName,
  date,
  initialNow,
  onDateChange,
  compact = false,
}: {
  branchName: string;
  date: string;
  initialNow: string;
  onDateChange: (date: string) => void;
  compact?: boolean;
}) {
  if (compact) return null;

  const now = new Date(initialNow);
  const dateLabel = formatBranchYmd(date, {
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: BRANCH_TIMEZONE,
  });
  const isToday = isScheduleToday(date, now);

  function shiftDate(days: number) {
    onDateChange(addDaysToYmd(date, days));
  }

  return (
    <CrmPageHeader
      eyebrow={branchName}
      title="Schedule"
      description="Manage staff availability, bookings, and resources for today."
      className="mb-4"
      actions={
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap">
          <div className="inline-flex min-w-0 flex-1 items-center justify-between gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 sm:flex-none">
            <button
              type="button"
              onClick={() => shiftDate(-1)}
              aria-label="Previous day"
              className="inline-flex size-6 items-center justify-center rounded-lg text-stone-400 transition hover:bg-stone-100 hover:text-stone-800"
            >
              <ChevronLeft size={14} />
            </button>
            <span className="inline-flex min-w-0 items-center justify-center gap-1.5 text-xs font-semibold text-stone-800">
              <CalendarDays size={14} className="shrink-0 text-[#006044]" />
              <span className="truncate">{dateLabel}</span>
            </span>
            <button
              type="button"
              onClick={() => shiftDate(1)}
              aria-label="Next day"
              className="inline-flex size-6 items-center justify-center rounded-lg text-stone-400 transition hover:bg-stone-100 hover:text-stone-800"
            >
              <ChevronRight size={14} />
            </button>
          </div>

          {!isToday && (
            <button
              type="button"
              onClick={() => onDateChange(getBranchTime(now, BRANCH_TIMEZONE).ymd)}
              className="h-9 rounded-xl border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
            >
              Today
            </button>
          )}

          <OpenAdministrativeBookingButton
            mode="standard_future"
            date={date}
            label="New Booking"
            showIcon={true}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#006044] px-4 text-xs font-bold text-white shadow-xs transition hover:bg-[#004d37]"
          />
        </div>
      }
    />
  );
}
