"use client";

import { CalendarClock, CalendarDays, ChevronDown } from "lucide-react";

import { IndividualScheduleEditor } from "./individual-schedule-window-editor";
import { ScheduleOverridesView } from "./schedule-overrides-view";
import type { StaffScheduleItem } from "./staff-schedule-types";
import styles from "./schedule-setup-layout.module.css";

type Props = {
  items: StaffScheduleItem[];
  branchId: string;
  onDataRefresh?: () => void;
};

export function ScheduleSetupWorkspace({ items, branchId, onDataRefresh }: Props) {
  const overrideCount = items.reduce((total, item) => total + item.overrides.length, 0);

  const blockCount = items.reduce((total, item) => total + item.blockedTimes.length, 0);

  return (
    <div
      data-cradle-schedule-setup
      className={`${styles.shell} w-full min-w-0 rounded-xl bg-[#f8f4ee] p-2 lg:p-3`}
    >
      <div className="mb-3 flex items-center gap-2">
        <CalendarClock className="size-4 text-emerald-800" />
        <h2 className="text-sm font-bold text-stone-900">Weekly Pattern</h2>
      </div>

      <details data-cradle-setup-tools className={`${styles.tools} mb-3 min-w-0`}>
        <summary>
          <span className="flex items-center gap-2">
            <CalendarDays className="size-4" />
            Exceptions &amp; blocked time
          </span>

          <span className="flex items-center gap-2 text-[11px] text-stone-500">
            {overrideCount} overrides
            <span aria-hidden="true">/</span>
            {blockCount} blocks
            <ChevronDown className="size-4" />
          </span>
        </summary>

        <div className="mt-2 max-h-[420px] overflow-y-auto">
          <ScheduleOverridesView items={items} />
        </div>
      </details>

      <IndividualScheduleEditor
        branchId={branchId}
        branchName="Assigned branch"
        items={items}
        onDataRefresh={onDataRefresh}
      />
    </div>
  );
}
