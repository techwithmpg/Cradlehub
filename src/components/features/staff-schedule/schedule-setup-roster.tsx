"use client";

import { useMemo } from "react";
import { Search, Users, CheckCircle2, Circle, AlertTriangle, CalendarDays } from "lucide-react";

import { getStaffAdminName } from "@/lib/staff/display-name";
import { isCrmFrontDeskScheduleStaff } from "@/lib/schedule/shift-eligibility";

import {
  createDraftFromScheduleItem,
  getAllowedShiftKinds,
  validateAdjustScheduleDraft,
} from "@/components/features/schedule-adjustment/adjust-schedule-utils";

import type { StaffScheduleItem } from "./staff-schedule-types";

type Status = "configured" | "missing" | "review" | "conflict";

export type RosterFilter = {
  search: string;
  category: string;
  status: Status | "all";
};

export const initialRosterFilter: RosterFilter = {
  search: "",
  category: "All",
  status: "all",
};

function categoryOf(item: StaffScheduleItem) {
  if (isCrmFrontDeskScheduleStaff(item.staff)) {
    return "CRM / Front Desk";
  }

  const categories: Record<string, string> = {
    therapist: "Therapists",
    driver: "Drivers",
    nail_tech: "Nail Technicians",
    aesthetician: "Aestheticians",
    managerial: "Management",
    utility: "Utility",
    salon_head: "Salon",
  };

  const type = item.staff.staff_type ?? "other";

  return categories[type] ?? type.replaceAll("_", " ");
}

function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

const statusMeta = {
  configured: {
    label: "Configured",
    style: "bg-emerald-50 text-emerald-800",
    icon: CheckCircle2,
  },
  missing: {
    label: "No Schedule",
    style: "bg-stone-100 text-stone-600",
    icon: Circle,
  },
  review: {
    label: "Needs Review",
    style: "bg-amber-50 text-amber-800",
    icon: AlertTriangle,
  },
  conflict: {
    label: "Weekly Conflicts",
    style: "bg-red-50 text-red-800",
    icon: AlertTriangle,
  },
};

export function ScheduleSetupRoster({
  items,
  branchId,
  selectedStaffId,
  filter,
  onFilterChange,
  onSelect,
  disabled = false,
}: {
  items: StaffScheduleItem[];
  branchId: string;
  selectedStaffId: string;
  filter: RosterFilter;
  onFilterChange: (filter: RosterFilter) => void;
  onSelect: (staffId: string) => void;
  disabled?: boolean;
}) {
  const rows = useMemo(() => {
    return items
      .map((item) => {
        const draft = createDraftFromScheduleItem({ item, branchId });

        const issues = validateAdjustScheduleDraft({
          draft,
          allowedShiftKinds: getAllowedShiftKinds(item.staff),
        });

        const errors = issues.filter((issue) => issue.level === "error");

        const conflict = errors.some((issue) => issue.id.startsWith("overlap-"));

        const status: Status = conflict
          ? "conflict"
          : errors.length
            ? "review"
            : item.schedules.length === 0
              ? "missing"
              : "configured";

        return {
          item,
          name: getStaffAdminName(item.staff),
          category: categoryOf(item),
          status,
          workingDays: draft.days.filter((day) => day.mode === "working" && day.windows.length > 0)
            .length,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [items, branchId]);

  const categories = ["All", ...Array.from(new Set(rows.map((row) => row.category))).sort()];

  const categoryRows = rows.filter(
    (row) => filter.category === "All" || row.category === filter.category
  );

  const query = filter.search.trim().toLowerCase();

  const searchedRows = categoryRows.filter((row) =>
    [row.name, row.item.staff.full_name, row.item.staff.nickname ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(query)
  );

  const visibleRows = searchedRows.filter(
    (row) => filter.status === "all" || row.status === filter.status
  );

  const statuses: Array<Status | "all"> = ["all", "configured", "missing", "review", "conflict"];

  return (
    <section className="min-w-0 overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm">
      <div className="border-b border-stone-100 p-4">
        <div className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-xl bg-emerald-50 text-emerald-800">
            <Users className="size-5" />
          </div>

          <div>
            <h2 className="text-sm font-bold text-stone-900">Staff Roster</h2>
            <p className="text-xs text-stone-500">{rows.length} staff profiles</p>
          </div>
        </div>

        <div className="relative mt-4">
          <Search className="absolute left-3 top-3 size-4 text-stone-400" />

          <input
            value={filter.search}
            onChange={(event) =>
              onFilterChange({
                ...filter,
                search: event.target.value,
              })
            }
            placeholder="Search staff or nickname"
            aria-label="Search staff"
            className="h-10 w-full rounded-lg border border-stone-200 bg-stone-50 pl-9 pr-3 text-sm outline-none focus:border-emerald-600"
          />
        </div>

        <label className="mt-3 block text-xs font-semibold text-stone-700">
          Staff category
          <select
            aria-label="Filter staff category"
            value={filter.category}
            onChange={(event) =>
              onFilterChange({
                ...filter,
                category: event.target.value,
              })
            }
            className="mt-1.5 h-9 w-full rounded-lg border border-stone-200 bg-white px-2 text-xs font-medium text-stone-800"
          >
            {categories.map((category) => (
              <option key={category} value={category}>
                {category} (
                {category === "All"
                  ? rows.length
                  : rows.filter((row) => row.category === category).length}
                )
              </option>
            ))}
          </select>
        </label>
        <p className="mb-2 mt-4 text-xs font-semibold text-stone-600">Schedule status</p>

        <div className="flex flex-wrap gap-1.5">
          {statuses.map((status) => {
            const count =
              status === "all"
                ? searchedRows.length
                : searchedRows.filter((row) => row.status === status).length;

            return (
              <button
                key={status}
                type="button"
                aria-pressed={filter.status === status}
                onClick={() => onFilterChange({ ...filter, status })}
                className={`rounded-md px-2 py-1.5 text-[11px] font-semibold ${
                  filter.status === status
                    ? "bg-stone-900 text-white"
                    : "bg-stone-100 text-stone-600 hover:bg-stone-200"
                }`}
              >
                {status === "all" ? "All" : statusMeta[status].label} {count}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between bg-stone-50 px-4 py-2.5">
        <span className="text-xs font-semibold text-stone-700">Staff ({visibleRows.length})</span>
        <span className="text-[11px] text-stone-500">A-Z</span>
      </div>

      {!visibleRows.some((row) => row.item.staff.id === selectedStaffId) && selectedStaffId && (
        <p className="border-b border-stone-100 px-4 py-2 text-[11px] text-stone-500">
          The selected staff member is outside the current filters.
        </p>
      )}

      <div className="max-h-[min(560px,60vh)] overflow-y-auto p-2">
        {visibleRows.map((row) => {
          const active = row.item.staff.id === selectedStaffId;
          const meta = statusMeta[row.status];
          const Icon = meta.icon;

          return (
            <button
              key={row.item.staff.id}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              onClick={() => onSelect(row.item.staff.id)}
              className={`mb-1.5 flex w-full items-start gap-2.5 rounded-xl border p-2.5 text-left transition disabled:opacity-60 ${
                active
                  ? "border-emerald-400 bg-emerald-50"
                  : "border-transparent hover:border-stone-200 hover:bg-stone-50"
              }`}
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-stone-100 text-xs font-bold text-stone-700">
                {initials(row.name)}
              </span>

              <div className="min-w-0 flex-1">
                <p className="break-words text-xs font-semibold text-stone-900">{row.name}</p>

                <p className="mt-0.5 text-[11px] text-stone-500">
                  {row.category}
                  {!row.item.staff.is_active ? " - Inactive" : ""}
                </p>

                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] font-medium ${meta.style}`}
                  >
                    <Icon className="size-3" />
                    {meta.label}
                  </span>

                  <span className="inline-flex items-center gap-1 text-[10px] text-stone-500">
                    <CalendarDays className="size-3" />
                    {row.workingDays} days
                  </span>
                </div>
              </div>
            </button>
          );
        })}

        {visibleRows.length === 0 && (
          <p className="px-3 py-8 text-center text-sm text-stone-500">
            No staff match these filters.
          </p>
        )}
      </div>
    </section>
  );
}
