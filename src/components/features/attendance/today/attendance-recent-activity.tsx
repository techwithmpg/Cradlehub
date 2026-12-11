import { AlertTriangle, CheckCircle2, CircleX } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  EmptyState,
  formatAttendanceDateTime,
} from "@/components/features/attendance/attendance-ui";
import { presentAttendanceScanEvent } from "@/lib/attendance/scan-event-presentation";
import type { AttendanceWorkspaceData } from "@/lib/attendance/types";

export function AttendanceRecentActivity({
  data,
  onViewHistory,
}: {
  data: AttendanceWorkspaceData;
  onViewHistory: () => void;
}) {
  const events = data.scanEvents.slice(0, 8);
  return (
    <section
      className="@container min-w-0 overflow-hidden rounded-xl border border-[var(--cs-border)] bg-white shadow-sm"
      aria-labelledby="recent-scan-heading"
    >
      <div className="flex items-center justify-between gap-3 border-b border-[var(--cs-border-soft)] px-4 py-3">
        <div>
          <h2 id="recent-scan-heading" className="text-base font-bold">
            Recent Scan Activity
          </h2>
          <p className="mt-0.5 text-xs text-[var(--cs-text-muted)]">
            Latest successful and blocked Attendance scans.
          </p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onViewHistory}>
          View all activity
        </Button>
      </div>
      {events.length === 0 ? (
        <div className="p-4">
          <EmptyState title="No scans yet" detail="Today’s Attendance scans will appear here." />
        </div>
      ) : (
        <div className="max-h-[min(250px,25dvh)] divide-y divide-[var(--cs-border-soft)] overflow-y-auto overscroll-contain">
          {events.map((event) => {
            const presentation = presentAttendanceScanEvent(event);
            const Icon =
              presentation.tone === "success"
                ? CheckCircle2
                : presentation.tone === "error"
                  ? CircleX
                  : AlertTriangle;
            const tone =
              presentation.tone === "success"
                ? "bg-emerald-50 text-emerald-700"
                : presentation.tone === "error"
                  ? "bg-red-50 text-red-700"
                  : "bg-amber-50 text-amber-700";
            return (
              <div
                key={event.id}
                className="grid min-w-0 grid-cols-[32px_minmax(0,1fr)] items-start gap-x-2.5 gap-y-1 px-3 py-2.5 @[360px]:grid-cols-[32px_minmax(0,1fr)_minmax(75px,auto)]"
              >
                <span className={`flex size-8 items-center justify-center rounded-full ${tone}`}>
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="whitespace-normal break-words text-sm font-semibold">
                    {event.staff_name ?? "Unknown phone"}
                  </div>
                  <div className="text-xs text-[var(--cs-text-muted)]">{presentation.label}</div>
                </div>
                <div className="col-start-2 break-words text-[0.68rem] tabular-nums text-[var(--cs-text-secondary)] @[360px]:col-start-3 @[360px]:row-start-1 @[360px]:text-right">
                  {formatAttendanceDateTime(event.created_at, data.timezone)}
                </div>
                <div className="col-start-2 break-words text-[0.68rem] text-[var(--cs-text-muted)]">
                  {event.point_label ?? data.branchName}
                </div>
                <details className="col-start-2 min-w-0 text-[0.68rem] text-[var(--cs-text-muted)] @[360px]:col-start-3 @[360px]:text-right">
                  <summary className="cursor-pointer font-semibold text-[var(--cs-text-secondary)]">
                    System details
                  </summary>
                  <div className="mt-1 break-words">
                    {event.reason_code ?? event.action} · {event.outcome}
                  </div>
                </details>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
