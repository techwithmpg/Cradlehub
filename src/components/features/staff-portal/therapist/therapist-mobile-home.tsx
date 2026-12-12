"use client";

import Link from "@/components/features/staff-pwa/camera-boundary-link";
import { Activity, ArrowUpRight, Check, ChevronRight, Clock3, Home, MapPin, QrCode, Stethoscope } from "lucide-react";
import { formatTime } from "@/lib/utils";
import { getStaffDisplayName } from "@/lib/staff/display-name";
import type {
  StaffPortalBooking,
  StaffPortalStaff,
} from "@/components/features/staff-portal/types";
import type { TodayOverrideInfo, TodayScheduleInfo } from "@/app/(dashboard)/staff-portal/actions";
import type { StaffAttendanceData } from "@/lib/staff-portal/attendance";
import {
  resolveProviderPrimaryWork,
  resolveProviderShift,
  type ProviderPrimaryWork,
  type ProviderWorkspaceRuntime,
  type ResolvedShift,
} from "@/lib/staff-pwa/provider-model";
import { BookingProgressActions } from "@/components/features/staff-portal/booking-progress-actions";
import { StaffAttendanceClockOut } from "@/components/features/staff-portal/staff-attendance-clock-out";
import { TherapistHeader } from "./therapist-header";
import { StaffSnapshotRecorder } from "@/components/features/staff-pwa/safe-memory";
import { getTherapistShiftStatus, type TherapistShiftStatus } from "./therapist-greeting-card";
import { useServiceSessionCountdown } from "@/hooks/use-service-session-countdown";

type TherapistMobileHomeProps = {
  staff?: StaffPortalStaff;
  bookings?: StaffPortalBooking[];
  todaySchedule?: TodayScheduleInfo | null;
  todayOverride?: TodayOverrideInfo | null;
  attendanceData?: StaffAttendanceData | null;
  runtime?: ProviderWorkspaceRuntime | null;
};

function firstRelation<T>(value: T | T[] | null): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function formatDurationClock(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatAttendanceTime(
  value: string | null | undefined,
  timezone: string | undefined
): string {
  if (!value) return "—";

  return new Date(value).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone,
  });
}

function isClosedBooking(booking: StaffPortalBooking): boolean {
  return (
    booking.status === "completed" ||
    booking.status === "cancelled" ||
    booking.status === "no_show" ||
    booking.booking_progress_status === "completed"
  );
}

function isOperationallyActive(booking: StaffPortalBooking): boolean {
  return (
    booking.status === "in_progress" ||
    ["checked_in", "travel_started", "arrived", "session_started"].includes(
      booking.booking_progress_status
    )
  );
}

function serviceStateLabel(booking: StaffPortalBooking): string {
  switch (booking.booking_progress_status) {
    case "checked_in":
      return "Checked In";
    case "travel_started":
      return "Traveling";
    case "arrived":
      return "Arrived";
    case "session_started":
      return "In Progress";
    case "completed":
      return "Completed";
    default:
      return "Upcoming";
  }
}

function dutyLabel(
  status: TherapistShiftStatus,
  errors?: { schedule?: string; work?: string }
): string {
  if (status === "in_service") return "In Service";
  if (status === "traveling") return "Home Service";
  if (errors?.schedule) return "Shift unavailable";
  if (errors?.work) return "Work unavailable";
  switch (status) {
    case "on_duty":
      return "On Duty";
    case "day_off":
      return "Day Off";
    default:
      return "No Shift";
  }
}

function AttendanceStrip({
  attendanceData,
  shift,
}: {
  attendanceData: StaffAttendanceData;
  shift: ResolvedShift;
}) {
  const record = attendanceData.currentRecord;
  const clocked =
    attendanceData.currentClockState === "clocked_in" ||
    attendanceData.currentClockState === "clocked_out";

  const clockText =
    attendanceData.currentClockState === "clocked_in"
      ? "Clocked in"
      : attendanceData.currentClockState === "clocked_out"
        ? "Clocked out"
        : shift.kind === "day_off"
          ? "Day off today"
          : shift.kind === "none"
            ? "No shift scheduled"
            : "Not clocked in yet";

  const latestTime =
    attendanceData.currentClockState === "clocked_out"
      ? formatAttendanceTime(record?.checkedOutAt, attendanceData.todayState.timezone)
      : formatAttendanceTime(record?.checkedInAt, attendanceData.todayState.timezone);

  const shiftLabel =
    shift.kind === "shift"
      ? `${formatTime(shift.startTime)}–${formatTime(shift.endTime)}`
      : shift.kind === "day_off"
        ? "Day off"
        : "Unscheduled";

  const subText = clocked && latestTime !== "—"
    ? `Branch QR · ${latestTime}`
    : shift.kind === "day_off" || shift.kind === "none"
      ? "Attendance records available"
      : `${shiftLabel} · Scan at branch`;

  return (
    <div className="mt-3 flex items-center gap-3 border-y border-[#DEDFD5] py-3">
      <div className="grid size-9 shrink-0 place-items-center rounded-full border border-[#CDD5CA] text-[#163A2B]">
        {clocked ? <Check size={16} /> : <QrCode size={16} />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-xs font-bold text-[#1B2821]">{clockText}</div>
        <div className="mt-0.5 truncate text-[11px] text-[#6C746D]">
          {subText}
        </div>
      </div>
      <Link
        href={clocked || shift.kind !== "shift" ? "/staff/attendance" : "/staff/scan"}
        className="shrink-0 py-1.5 text-xs font-bold text-[#163A2B] underline-offset-4 hover:underline"
      >
        {clocked || shift.kind !== "shift" ? "View" : "Scan"}
      </Link>
    </div>
  );
}

function HeroServiceCard({ booking }: { booking: StaffPortalBooking }) {
  const service = firstRelation(booking.services);
  const customer = firstRelation(booking.customers);
  const isHome = booking.delivery_type === "home_service";
  const active = isOperationallyActive(booking);
  const inSession = booking.booking_progress_status === "session_started";
  const address =
    (booking.metadata?.address as string | undefined) ??
    (booking.metadata?.home_address as string | undefined) ??
    null;

  const countdown = useServiceSessionCountdown({
    status: booking.status,
    progressStatus: booking.booking_progress_status,
    sessionStartedAt: booking.session_started_at,
    sessionDueAt: booking.session_due_at,
    durationMinutes: service?.duration_minutes ?? 60,
  });

  return (
    <section className="sp-hero-service mt-5">
      <div className="relative z-10 flex items-center justify-between gap-2">
        <span className="sp-eyebrow">
          {active ? (isHome ? "Current home service" : "Current service") : "Up next"}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[#EEE3CA] px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.04em] text-[#785925]">
          {inSession ? (
            <span
              className="h-1.5 w-1.5 rounded-full bg-current shadow-[0_0_0_3px_rgba(255,255,255,0.2)]"
              aria-hidden="true"
            />
          ) : null}
          {serviceStateLabel(booking)}
        </span>
      </div>

      <h2 className="sp-hero-title relative z-10 max-w-[290px]">
        {customer?.full_name ?? service?.name ?? "Assigned Guest"}
      </h2>
      <p className="relative z-10 text-[13px] text-[#D1D9CF]">
        <span>{service?.name ?? "Service"}</span>
        {service?.duration_minutes ? <span>{` · ${service.duration_minutes} min`}</span> : null}
      </p>

      <div className="sp-hero-time relative z-10">
        {inSession && countdown.ready ? (
          countdown.overtime ? (
            <span className="text-[#EEE3CA]">+{formatDurationClock(countdown.overtimeSeconds)}</span>
          ) : (
            formatDurationClock(countdown.remainingSeconds)
          )
        ) : (
          formatTime(booking.start_time)
        )}
      </div>

      <div className="relative z-10 mb-4 flex items-start gap-1.5 text-xs text-[#D1D9CF]">
        {isHome ? (
          <Home size={14} className="mt-0.5 shrink-0 text-[#C8A96B]" />
        ) : (
          <MapPin size={14} className="mt-0.5 shrink-0 text-[#C8A96B]" />
        )}
        <span className="line-clamp-2">
          {isHome
            ? address || "Home Service"
            : booking.branch_resources?.name || "Treatment suite"}
        </span>
      </div>

      <div className="relative z-10 space-y-2.5 border-t border-white/15 pt-3.5">
        <div className="rounded-[15px] bg-[#FFFDF8] p-2.5 text-[#1B2821]">
          <BookingProgressActions booking={booking} />
        </div>

        <div className="flex gap-2">
          <Link
            href="/staff/progress"
            className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-[14px] border border-white/25 px-4 text-xs font-bold text-[#F7F3EB] transition hover:bg-white/10 active:scale-[0.98]"
          >
            <span>{isHome ? "Open Job" : "View Service Details"}</span>
            <ArrowUpRight size={16} />
          </Link>
        </div>
      </div>
    </section>
  );
}

function PrimaryServiceCard({ work }: { work: ProviderPrimaryWork }) {
  if (work.kind === "load_error") {
    return (
      <section className="mt-5 rounded-[20px] bg-[#F6E7E1] p-4 text-[#783E35]">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-full bg-[#F3DFD8] text-[#A44B3F]">
              <Stethoscope size={19} />
            </div>

            <div className="min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#944438]">
                Work unavailable
              </div>
              <div className="mt-0.5 text-[14px] font-bold text-[#1B2821]">
                Could not load assigned service
              </div>
              <div className="mt-1 text-[12px] text-[#783E35]">
                {work.error || "Please check your network and refresh."}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => window.location.reload()}
            className="shrink-0 rounded-[12px] border border-[#D9B5AE] bg-[#FFFDF8] px-3 py-1.5 text-xs font-bold text-[#A44B3F] active:scale-95"
          >
            Retry
          </button>
        </div>
      </section>
    );
  }

  if (!work.booking) {
    return (
      <section className="mt-4 rounded-[20px] border border-[#DEDFD5] bg-[#FFFDF8]/85 px-5 py-5 text-center">
        <div className="mx-auto mb-2.5 grid size-10 place-items-center rounded-full bg-[#DFE8DF] text-[#163A2B]">
          <Check size={18} />
        </div>
        <h2
          className="text-[20px] font-medium text-[#163A2B]"
          style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
        >
          No services waiting
        </h2>
        <p className="mx-auto mt-1 max-w-[260px] text-xs leading-relaxed text-[#6C746D]">
          Assigned treatments appear here automatically.
        </p>
        <Link
          href="/staff/schedule"
          className="mt-3.5 inline-flex min-h-[40px] items-center justify-center rounded-full border border-[#CBD2C7] bg-[#FFFDF8] px-5 text-xs font-bold text-[#163A2B] transition active:scale-95"
        >
          View schedule
        </Link>
      </section>
    );
  }

  return <HeroServiceCard booking={work.booking} />;
}

export function TherapistMobileHome({
  staff,
  bookings = [],
  todaySchedule = null,
  todayOverride = null,
  attendanceData = null,
  runtime = null,
}: TherapistMobileHomeProps) {
  const currentStaff = runtime?.staff ?? staff;
  if (!currentStaff) return null;

  const currentBookings = runtime?.bookings ?? bookings;
  const currentSchedule = runtime?.todaySchedule ?? todaySchedule;
  const currentOverride = runtime?.todayOverride ?? todayOverride;
  const currentAttendance = runtime?.attendance ?? attendanceData;
  const shift = runtime?.shift ?? resolveProviderShift(currentSchedule, currentOverride);
  const primaryWork = runtime?.primaryWork ?? resolveProviderPrimaryWork(currentBookings);
  const primaryService = primaryWork.booking;
  const nextAppointments = [...currentBookings]
    .filter(
      (booking) =>
        !isClosedBooking(booking) &&
        !isOperationallyActive(booking) &&
        booking.id !== primaryService?.id
    )
    .sort((a, b) => a.start_time.localeCompare(b.start_time));
  const summary = runtime?.progressSummary;
  const businessDateLabel = runtime?.businessDate
    ? new Date(`${runtime.businessDate}T12:00:00`).toLocaleDateString("en-PH", {
        weekday: "long",
        month: "long",
        day: "numeric",
      })
    : null;

  const displayName = getStaffDisplayName(currentStaff);
  const status = getTherapistShiftStatus(currentBookings, currentSchedule, currentOverride);

  return (
    <div className="text-[#1B2821]">
      {summary && !runtime?.errors?.work ? (
        <StaffSnapshotRecorder
          snapshot={{
            screen: "today",
            label: "Today",
            counts: [
              { label: "Bookings", value: runtime.scheduleSummary.totalAssigned },
              { label: "Completed", value: summary.completedToday },
              { label: "In Service", value: summary.activeToday },
              { label: "Upcoming", value: summary.upcomingToday },
            ],
          }}
        />
      ) : null}
      <TherapistHeader staff={currentStaff} />

      <main className="mx-auto flex w-full max-w-[460px] flex-col px-5 pb-6 pt-3">
        <section className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="sp-eyebrow mb-1.5">{businessDateLabel ?? "Today's shift"}</div>
            <h1
              className="break-words text-[clamp(24px,6.5vw,31px)] font-medium leading-[1.12] tracking-[-0.025em] text-[#0E2B20]"
              style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
            >
              {getGreeting()}, {displayName}.
            </h1>
            <p className="mt-1.5 text-[13px] text-[#6C746D]">
              {shift.kind === "shift"
                ? `Scheduled shift: ${formatTime(shift.startTime)}–${formatTime(shift.endTime)} · ${shift.label}`
                : shift.kind === "day_off"
                  ? "Rest day on schedule"
                  : "No shift scheduled"}
            </p>
          </div>

          <span className="mt-1 inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#E0EADF] px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.04em] text-[#2F5C43]">
            <Activity size={12} />
            {dutyLabel(status, runtime?.errors)}
          </span>
        </section>

        {runtime?.errors?.attendance ? (
          <div className="mt-4 flex items-center gap-3 rounded-[17px] bg-[#F6E7E1] px-4 py-3 text-[#783E35]">
            <Clock3 size={18} className="shrink-0 text-[#A44B3F]" />
            <div className="min-w-0 flex-1 text-xs">
              <div className="font-bold">Attendance unavailable</div>
              <div className="opacity-85">Could not verify clock-in status</div>
            </div>
          </div>
        ) : currentAttendance ? (
          <div>
            <AttendanceStrip attendanceData={currentAttendance} shift={shift} />
            {currentAttendance.currentClockState === "clocked_in" && currentAttendance.portalClockOut ? (
              <div className="mt-2">
                <StaffAttendanceClockOut
                  availability={currentAttendance.portalClockOut}
                  timezone={currentAttendance.todayState.timezone}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        <PrimaryServiceCard work={primaryWork} />

        {summary && !runtime?.errors?.work ? (
          <div className="sp-stat-row mt-6">
            <div className="sp-stat">
              <span className="sp-stat-value">{runtime.scheduleSummary.totalAssigned}</span>
              <span className="sp-stat-label">Assigned today</span>
            </div>
            <div className="sp-stat">
              <span className="sp-stat-value">{summary.completedToday}</span>
              <span className="sp-stat-label">Completed</span>
            </div>
            <div className="sp-stat">
              <span className="sp-stat-value">
                {summary.activeToday > 0 ? summary.activeToday : summary.upcomingToday}
              </span>
              <span className="sp-stat-label">
                {summary.activeToday > 0 ? "In service" : "Upcoming"}
              </span>
            </div>
          </div>
        ) : null}

        <section className="mt-7">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 className="text-[14px] font-bold tracking-[-0.01em] text-[#0E2B20]">
              Next in your day
            </h2>
            <Link
              href="/staff/schedule"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#6C746D] hover:text-[#163A2B]"
            >
              My schedule
              <ChevronRight size={13} />
            </Link>
          </div>

          {nextAppointments.length > 0 ? (
            <div className="sp-divider-list">
              {nextAppointments.slice(0, 3).map((booking) => {
                const svc = firstRelation(booking.services);
                const guest = firstRelation(booking.customers);
                const isHome = booking.delivery_type === "home_service";
                return (
                  <Link key={booking.id} href="/staff/progress" className="sp-list-row">
                    <div className="w-12 shrink-0 font-mono text-[12px] font-bold text-[#163A2B]">
                      {formatTime(booking.start_time)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-bold text-[#1B2821]">
                        {guest?.full_name ?? svc?.name ?? "Service"}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-[#6C746D]">
                        {svc?.name ?? "Treatment"} · {isHome ? "Home service" : booking.branch_resources?.name ?? "In-spa"}
                      </span>
                    </div>
                    <span className="rounded-full bg-[#E8E9E3] px-2.5 py-1 text-[10px] font-bold uppercase text-[#636A63]">
                      {serviceStateLabel(booking)}
                    </span>
                    <ChevronRight size={15} className="shrink-0 text-[#8B9189]" />
                  </Link>
                );
              })}
            </div>
          ) : (
            <p className="border-t border-[#DEDFD5] py-5 text-xs text-[#6C746D]">
              Nothing else is waiting. You&apos;re all caught up.
            </p>
          )}
        </section>

        {shift.kind === "load_error" || runtime?.errors?.schedule ? (
          <section className="mt-5 flex items-center gap-3 rounded-[17px] bg-[#F6E7E1] px-4 py-3 text-[#783E35]">
            <Clock3 size={18} className="shrink-0 text-[#A44B3F]" />
            <div className="min-w-0 flex-1 text-xs">
              <div className="font-bold">Shift unavailable</div>
              <div className="opacity-85">Could not load shift schedule</div>
            </div>
          </section>
        ) : shift.kind === "shift" ? (
          <Link href="/staff/schedule" className="sp-info-panel soft mt-5 flex items-center gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-full bg-[#EEE3CA] text-[#80622F]">
              <Clock3 size={18} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-bold text-[#1B2821]">My Shift &amp; Swaps</div>
              <div className="mt-0.5 font-mono text-[12px] font-semibold text-[#163A2B]">
                {formatTime(shift.startTime)} – {formatTime(shift.endTime)}
              </div>
              <div className="mt-0.5 text-[11px] text-[#6C746D]">{shift.label}</div>
            </div>
            <ChevronRight size={17} className="shrink-0 text-[#6C746D]" />
          </Link>
        ) : null}
      </main>
    </div>
  );
}
