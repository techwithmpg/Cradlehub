import { CalendarClock, CalendarDays, Sparkles, UserRound } from "lucide-react";
import type { DailyScheduleBooking, DailyScheduleStaffRow } from "@/lib/queries/schedule";
import { databaseShiftToUi, getScheduleShiftLabel } from "@/lib/schedule/schedule-domain";
import { formatScheduleTime } from "@/lib/utils/schedule-timeline";
import {
  getScheduleDisplayLabel,
  getStaffTypeLabel,
  getTimelineStatus,
} from "./daily-timeline-operations";

type Props = {
  staff: DailyScheduleStaffRow | null;
  booking: DailyScheduleBooking | null;
  staffType: string | null;
  date: string;
  now: Date | null;
  onEditProfile: () => void;
  onEditCapabilities: () => void;
  onViewFullSchedule: () => void;
  onAdjustSchedule: () => void;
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

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-t border-[var(--cs-border-soft)] py-2 text-[11px]">
      <span className="shrink-0 text-[var(--cs-text-muted)]">{label}</span>
      <span className="min-w-0 break-words text-right font-semibold text-[var(--cs-text)]">
        {value}
      </span>
    </div>
  );
}

function formatWindow(window: DailyScheduleStaffRow["schedule_windows"][number]): string {
  const shiftKind = databaseShiftToUi(window.shiftType);
  const suffix = window.endsNextDay ? " +1 day" : "";
  return `${getScheduleShiftLabel(shiftKind)} ${formatScheduleTime(window.startTime)} - ${formatScheduleTime(window.endTime)}${suffix}`;
}

function getAttendanceLabel(staff: DailyScheduleStaffRow): string {
  const state = staff.attendance_presence?.state;
  if (state === "checked_in") return "Checked in";
  if (state === "checked_out") return "Checked out";
  if (state === "not_checked_in") return "Not checked in";
  return "Not expected";
}

export function DailyTimelineSelectionCard({
  staff,
  booking,
  staffType,
  date,
  now,
  onEditProfile,
  onEditCapabilities,
  onViewFullSchedule,
  onAdjustSchedule,
}: Props) {
  if (!staff) {
    return (
      <section className="rounded-lg border border-[var(--cs-border)] bg-white p-4 shadow-sm">
        <h3 className="text-sm font-bold text-[var(--cs-text)]">Selected Staff</h3>
        <p className="mt-3 text-xs font-semibold text-[var(--cs-text)]">No staff selected</p>
        <p className="mt-1 text-xs leading-5 text-[var(--cs-text-muted)]">
          Select a staff member to view and manage their profile, capabilities, and schedule.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled
            className="flex min-h-10 items-center justify-center gap-2 px-2 rounded-md bg-stone-50 text-[10px] font-semibold text-[var(--cs-text-muted)] disabled:opacity-60"
          >
            <UserRound className="size-3" />
            Edit Profile
          </button>
          <button
            type="button"
            disabled
            className="flex min-h-10 items-center justify-center gap-2 px-2 rounded-md bg-stone-50 text-[10px] font-semibold text-[var(--cs-text-muted)] disabled:opacity-60"
          >
            <Sparkles className="size-3" />
            Edit Capabilities
          </button>
          <button
            type="button"
            disabled
            className="flex min-h-10 items-center justify-center gap-2 px-2 rounded-md bg-stone-50 text-[10px] font-semibold text-[var(--cs-text-muted)] disabled:opacity-60"
          >
            <CalendarDays className="size-3" />
            View Full Schedule
          </button>
          <button
            type="button"
            disabled
            className="flex min-h-10 items-center justify-center gap-2 px-2 rounded-md bg-stone-50 text-[10px] font-semibold text-[var(--cs-text-muted)] disabled:opacity-60"
          >
            <CalendarClock className="size-3" />
            Adjust Schedule
          </button>
        </div>
      </section>
    );
  }

  const status = getTimelineStatus(staff, date, now);
  return (
    <section className="rounded-lg border border-[var(--cs-border)] bg-white p-4 shadow-sm">
      <h3 className="text-sm font-bold text-[var(--cs-text)]">
        {booking ? "Booking Overview" : "Staff Overview"}
      </h3>
      <div className="mt-3 flex items-center gap-2">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-amber-50 text-xs font-bold text-amber-900">
          {getInitials(staff.staff_name)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-semibold text-[var(--cs-text)]">
            {staff.staff_name}
          </p>
          <p className="break-words text-xs text-[var(--cs-text-muted)]">
            {getStaffTypeLabel(staffType)}
          </p>
        </div>
        <span className="rounded-full bg-emerald-50 px-2 py-1 text-[9px] font-bold capitalize text-emerald-800">
          {status}
        </span>
      </div>

      {booking ? (
        <div className="mt-3">
          <DetailRow label="Service" value={booking.service} />
          <DetailRow label="Customer" value={booking.customer} />
          <DetailRow
            label="Time"
            value={`${formatScheduleTime(booking.start_time)} - ${formatScheduleTime(booking.end_time)}`}
          />
          <DetailRow
            label="Status"
            value={<span className="capitalize">{booking.status.replaceAll("_", " ")}</span>}
          />
          {booking.resource_name ? <DetailRow label="Room" value={booking.resource_name} /> : null}
        </div>
      ) : (
        <div className="mt-3">
          <DetailRow
            label="Shift"
            value={
              staff.schedule_windows.length > 0
                ? staff.schedule_windows.map(formatWindow).join(", ")
                : getScheduleDisplayLabel(staff)
            }
          />
          <DetailRow label="Attendance" value={getAttendanceLabel(staff)} />
          <DetailRow label="Bookings" value={staff.bookings.length} />
          <DetailRow label="Blocked periods" value={staff.blocks.length} />
          <DetailRow
            label="Schedule source"
            value={<span className="capitalize">{staff.schedule_source}</span>}
          />
        </div>
      )}

      <div className="mt-3 grid gap-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onEditProfile}
            className="flex min-h-10 items-center justify-center gap-2 px-2 rounded-md bg-stone-50 text-[10px] font-semibold text-[var(--cs-text-secondary)] transition hover:bg-stone-100 hover:text-emerald-800"
          >
            <UserRound className="size-3" />
            Edit Profile
          </button>
          <button
            type="button"
            onClick={onEditCapabilities}
            className="flex min-h-10 items-center justify-center gap-2 px-2 rounded-md bg-stone-50 text-[10px] font-semibold text-[var(--cs-text-secondary)] transition hover:bg-stone-100 hover:text-emerald-800"
          >
            <Sparkles className="size-3" />
            Edit Capabilities
          </button>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onViewFullSchedule}
            className="flex min-h-10 items-center justify-center gap-2 px-2 rounded-md bg-stone-50 text-[10px] font-semibold text-[var(--cs-text-secondary)] transition hover:bg-stone-100 hover:text-emerald-800"
          >
            <CalendarDays className="size-3" />
            View Full Schedule
          </button>
          <button
            type="button"
            onClick={onAdjustSchedule}
            className="flex min-h-10 items-center justify-center gap-2 px-2 rounded-md bg-stone-50 text-[10px] font-semibold text-[var(--cs-text-secondary)] transition hover:bg-stone-100 hover:text-emerald-800"
          >
            <CalendarClock className="size-3" />
            Adjust Schedule
          </button>
        </div>
      </div>
    </section>
  );
}
