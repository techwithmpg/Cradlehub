"use client";

import type { ReactNode } from "react";
import {
  BriefcaseBusiness,
  CalendarClock,
  CalendarDays,
  CarFront,
  ChevronLeft,
  ChevronRight,
  Leaf,
  Plus,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  addDaysToYmd,
  BRANCH_TIMEZONE,
  formatBranchYmd,
  getBranchTime,
} from "@/lib/engine/slot-time";
import { isToday as isScheduleToday } from "@/lib/utils/schedule-timeline";
import { cn } from "@/lib/utils";
import type { StaffGroupKey, TimelineFilters } from "./daily-timeline-operations";

const GROUP_ICONS = {
  all: Users,
  therapist: UserRound,
  front_desk: BriefcaseBusiness,
  salon: Sparkles,
  aesthetician: Leaf,
  utility: Wrench,
  driver: CarFront,
  managerial: Settings2,
  other: Users,
} satisfies Record<StaffGroupKey, typeof Users>;

type GroupOption = { key: StaffGroupKey; label: string; count: number };

type Props = {
  date: string;
  initialNow: string;
  onDateChange: (date: string) => void;
  onAddBooking: () => void;
  groups: GroupOption[];
  activeGroup: StaffGroupKey;
  filters: TimelineFilters;
  onGroupChange: (group: StaffGroupKey) => void;
  onFiltersChange: (filters: TimelineFilters) => void;
  onCheckAvailability: () => void;
  onBlockStaffTime: () => void;
  extraActions?: ReactNode;
};

export function DailyTimelineToolbar({
  date,
  initialNow,
  onDateChange,
  onAddBooking,
  groups,
  activeGroup,
  filters,
  onGroupChange,
  onFiltersChange,
  onCheckAvailability,
  onBlockStaffTime,
  extraActions,
}: Props) {
  const now = new Date(initialNow);
  const isToday = isScheduleToday(date, now);
  const dateLabel = formatBranchYmd(date, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: BRANCH_TIMEZONE,
  });

  const activeFilterCount =
    (activeGroup !== "all" ? 1 : 0) +
    (filters.shift !== "all" ? 1 : 0) +
    (filters.status !== "all" ? 1 : 0);

  const setFilter = <Key extends keyof TimelineFilters>(key: Key, value: TimelineFilters[Key]) => {
    onFiltersChange({ ...filters, [key]: value });
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {/* Left: Date Navigation & Today Pill */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-stone-200/90 bg-white px-2 shadow-2xs">
          <button
            type="button"
            onClick={() => onDateChange(addDaysToYmd(date, -1))}
            aria-label="Previous day"
            className="grid size-7 place-items-center rounded-lg text-stone-500 transition hover:bg-stone-100 hover:text-stone-900"
          >
            <ChevronLeft className="size-4" />
          </button>
          <span className="inline-flex items-center gap-2 px-1.5 text-sm font-bold text-stone-900">
            <CalendarDays className="size-4 text-stone-500" />
            <span>{dateLabel}</span>
          </span>
          <button
            type="button"
            onClick={() => onDateChange(addDaysToYmd(date, 1))}
            aria-label="Next day"
            className="grid size-7 place-items-center rounded-lg text-stone-500 transition hover:bg-stone-100 hover:text-stone-900"
          >
            <ChevronRight className="size-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => onDateChange(getBranchTime(now, BRANCH_TIMEZONE).ymd)}
          className={cn(
            "h-10 rounded-xl border px-3.5 text-xs font-semibold transition",
            isToday
              ? "border-[#bfe0ce] bg-[#e6f5ec] text-[#006044]"
              : "border-stone-200/90 bg-white text-stone-700 hover:bg-stone-50"
          )}
        >
          Today
        </button>

        {activeGroup !== "all" ? (
          <span className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#bfe0ce] bg-[#eef8f3] px-3 text-xs font-semibold text-[#006044]">
            {groups.find((g) => g.key === activeGroup)?.label}
            <button
              type="button"
              onClick={() => onGroupChange("all")}
              aria-label="Clear role filter"
              className="rounded-full p-0.5 hover:bg-[#006044]/10"
            >
              <X className="size-3" />
            </button>
          </span>
        ) : null}
      </div>

      {/* Right: Search, Filters Popover, Quick Tools & + New Booking */}
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative block min-w-[220px] sm:w-64" htmlFor="daily-timeline-search">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-stone-400" />
          <input
            id="daily-timeline-search"
            value={filters.query}
            onChange={(event) => setFilter("query", event.target.value)}
            placeholder="Search staff, client, or booking #"
            className="h-10 w-full rounded-xl border border-stone-200/90 bg-white pl-9 pr-3 text-xs text-stone-900 shadow-2xs outline-none transition placeholder:text-stone-400 focus:border-[#006044] focus:ring-2 focus:ring-[#006044]/10"
          />
        </label>

        <Popover>
          <PopoverTrigger
            type="button"
            className={cn(
              "inline-flex h-10 items-center gap-2 rounded-xl border px-3.5 text-xs font-semibold shadow-2xs transition",
              activeFilterCount > 0
                ? "border-[#006044] bg-[#eef8f3] text-[#006044]"
                : "border-stone-200/90 bg-white text-stone-700 hover:bg-stone-50"
            )}
          >
            <SlidersHorizontal className="size-3.5" />
            <span>Filters</span>
            {activeFilterCount > 0 ? (
              <span className="rounded-full bg-[#006044] px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
                {activeFilterCount}
              </span>
            ) : null}
          </PopoverTrigger>

          <PopoverContent
            align="end"
            className="w-[min(360px,calc(100vw-2rem))] space-y-4 rounded-2xl border-stone-200/90 bg-white p-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-stone-400">
                Filter & Tools
              </span>
              {activeFilterCount > 0 || filters.query ? (
                <button
                  type="button"
                  onClick={() => {
                    onGroupChange("all");
                    onFiltersChange({ query: "", shift: "all", status: "all" });
                  }}
                  className="text-xs font-semibold text-[#006044] hover:underline"
                >
                  Reset all
                </button>
              ) : null}
            </div>

            {/* Staff Role Groups */}
            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-stone-700">Team Role</span>
              <div className="flex flex-wrap gap-1.5">
                {groups.map((group) => {
                  const Icon = GROUP_ICONS[group.key];
                  const selected = activeGroup === group.key;
                  return (
                    <button
                      key={group.key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onGroupChange(group.key)}
                      className={cn(
                        "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition",
                        selected
                          ? "border-[#006044] bg-[#eef8f3] font-semibold text-[#006044]"
                          : "border-stone-200 bg-white text-stone-600 hover:bg-stone-50"
                      )}
                    >
                      <Icon className="size-3.5" />
                      <span>{group.label}</span>
                      <span className="text-[10px] opacity-70 tabular-nums">({group.count})</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Shift & Status Selects */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="daily-timeline-shift"
                  className="mb-1 block text-xs font-semibold text-stone-700"
                >
                  Shift
                </label>
                <select
                  id="daily-timeline-shift"
                  value={filters.shift}
                  onChange={(event) =>
                    setFilter("shift", event.target.value as TimelineFilters["shift"])
                  }
                  className="h-9 w-full rounded-xl border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-800 outline-none focus:border-[#006044]"
                >
                  <option value="all">All Shifts</option>
                  <option value="opening">Opening</option>
                  <option value="regular">Regular</option>
                  <option value="closing">Closing</option>
                  <option value="off">Day Off</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="daily-timeline-status"
                  className="mb-1 block text-xs font-semibold text-stone-700"
                >
                  Status
                </label>
                <select
                  id="daily-timeline-status"
                  value={filters.status}
                  onChange={(event) =>
                    setFilter("status", event.target.value as TimelineFilters["status"])
                  }
                  className="h-9 w-full rounded-xl border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-800 outline-none focus:border-[#006044]"
                >
                  <option value="all">All Statuses</option>
                  <option value="available">Available Now</option>
                  <option value="busy">In Service / Busy</option>
                  <option value="scheduled">Scheduled</option>
                  <option value="off">Off Today</option>
                </select>
              </div>
            </div>

            {/* Quick Operational Tools */}
            <div className="border-t border-stone-100 pt-3">
              <span className="mb-2 block text-xs font-semibold text-stone-700">
                Schedule Utilities
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={onCheckAvailability}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-stone-50/70 px-2.5 text-xs font-semibold text-stone-700 transition hover:border-[#006044] hover:bg-[#eef8f3] hover:text-[#006044]"
                >
                  <Search className="size-3.5" />
                  Check Availability
                </button>
                <button
                  type="button"
                  onClick={onBlockStaffTime}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-stone-50/70 px-2.5 text-xs font-semibold text-stone-700 transition hover:border-[#006044] hover:bg-[#eef8f3] hover:text-[#006044]"
                >
                  <CalendarClock className="size-3.5" />
                  Block Staff Time
                </button>
              </div>
            </div>
          </PopoverContent>
        </Popover>

        {extraActions}

        <button
          type="button"
          onClick={onAddBooking}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#006044] px-4 text-xs font-bold text-white shadow-xs transition hover:bg-[#004d37]"
        >
          <Plus className="size-4" />
          <span>New Booking</span>
        </button>
      </div>
    </div>
  );
}
