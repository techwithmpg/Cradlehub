import Link from "@/components/features/staff-pwa/camera-boundary-link";
import { DriverConnectivity } from "./driver-connectivity";
import { DriverJourneyTasks } from "./driver-journey-tasks";
import type { DriverJourney } from "@/lib/driver/journey";
import { ArrowRight, ChevronRight, Clock3, MapPinned, QrCode, Route } from "lucide-react";
import {
  StaffEmptyState,
  StaffScreen,
} from "@/components/features/staff-pwa/native-foundation";
import { StaffSnapshotRecorder } from "@/components/features/staff-pwa/safe-memory";
import { StaffNoticesBellLink } from "@/components/features/staff-portal/staff-notices-bell-link";
import { DriverTripRow } from "./driver-trip-row";
import { DriverTripAlerts } from "./driver-trip-alerts";
import {
  getDriverPrimaryTrip,
  getDriverTripSummary,
  isDriverTripClosed,
} from "@/lib/staff-pwa/driver-ui-model";
import { formatTime12h } from "@/lib/utils/time-format";
import type { StaffPortalStaff } from "@/components/features/staff-portal/types";
import type { RealDispatchItem } from "@/lib/queries/dispatch-queries";
import type { StaffAttendanceData } from "@/lib/staff-portal/attendance";
import type { DriverShiftSummary } from "@/app/(dashboard)/staff-portal/actions";
import { StaffAttendanceClockOut } from "@/components/features/staff-portal/staff-attendance-clock-out";

/**
 * Trips are the sole primary task. Attendance remains reachable under a
 * separate collapsed shift section; never use its QR scan as a trip action.
 */
export function DriverNativeHome({
  staff,
  items,
  businessDate,
  attendanceData,
  journeys = [],
  journeyError,
  verifiedAt,
  shiftSummary,
}: {
  staff: StaffPortalStaff;
  items: RealDispatchItem[];
  businessDate: string;
  attendanceData: StaffAttendanceData | null;
  journeys?: DriverJourney[];
  journeyError?: string;
  verifiedAt?: string;
  shiftSummary?: DriverShiftSummary | null;
}) {
  const name = staff.nickname?.trim() || staff.full_name?.trim() || "Driver";
  const summary = getDriverTripSummary(items);
  const primary = getDriverPrimaryTrip(items);
  const activeJourneyIds = new Set(
    journeys.filter((j) => j.stage !== "complete").map((j) => j.bookingId)
  );
  const later = items
    .filter(
      (item) =>
        item.id !== primary?.id && !activeJourneyIds.has(item.id) && !isDriverTripClosed(item)
    )
    .sort((a, b) =>
      `${a.bookingDate}T${a.startTime}`.localeCompare(`${b.bookingDate}T${b.startTime}`)
    );
  const isClockedIn = attendanceData ? attendanceData.currentClockState === "clocked_in" : undefined;

  return (
    <StaffScreen>
      <StaffSnapshotRecorder
        snapshot={{
          screen: "driverToday",
          label: "Driver today",
          counts: [
            { label: "Today", value: summary.today },
            { label: "Completed", value: summary.completed },
            { label: "Remaining", value: summary.remaining },
          ],
        }}
      />
      <header className="mb-4 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="sp-eyebrow mb-1.5">
            Driver workspace · {items[0]?.branchName ?? journeys[0]?.branchName ?? "Your branch"}
          </div>
          <h1
            className="break-words text-[clamp(24px,6.5vw,31px)] font-medium leading-[1.12] tracking-[-0.025em] text-[#0E2B20]"
            style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
          >
            Hello, {name.split(" ")[0]}
          </h1>
          <p className="mt-1.5 text-[13px] text-[#6C746D]">
            Shift: {attendanceData?.currentClockState.replaceAll("_", " ") ?? "status unavailable"}
            {shiftSummary?.status === "resolved" ? ` · ${shiftSummary.label}` : ""}
          </p>
        </div>
        <div className="mt-1 flex shrink-0 items-center gap-1.5">
          <StaffNoticesBellLink
            staffId={staff.id}
            branchId={staff.branch_id}
            workspace="driver"
            href="/staff/notices"
            className="grid size-10 place-items-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B] transition active:scale-95"
          />
          <Link
            href="/staff/driver/more"
            className="inline-flex min-h-[38px] shrink-0 items-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] px-3.5 text-xs font-bold text-[#163A2B] transition active:scale-95"
          >
            Account
          </Link>
        </div>
      </header>

      <DriverConnectivity verifiedAt={verifiedAt} />
      <DriverJourneyTasks
        journeys={journeys}
        error={journeyError}
        businessDate={businessDate}
        isClockedIn={isClockedIn}
        shiftLabel={shiftSummary?.status === "resolved" ? shiftSummary.label : null}
      />

      <DriverTripAlerts />

      {primary && !journeys.some((j) => j.bookingId === primary.id) ? (
        <section className="sp-hero-service mt-5">
          <div className="relative z-10 flex items-center justify-between gap-2">
            <span className="sp-eyebrow">Current journey</span>
            <span className="rounded-full bg-[#EEE3CA] px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.04em] text-[#785925]">
              {primary.bookingProgressStatus === "travel_started" ? "En route" : "Assigned trip"}
            </span>
          </div>
          <h2 className="sp-hero-title relative z-10">{primary.customerName}</h2>
          <p className="relative z-10 text-[13px] text-[#D1D9CF]">{primary.serviceName}</p>
          <div className="sp-hero-time relative z-10">{formatTime12h(primary.startTime)}</div>
          <div className="relative z-10 mb-4 space-y-1.5 text-xs text-[#D1D9CF]">
            <p>Therapist: {primary.therapistName ?? "Assigned provider"}</p>
            <p className="flex items-start gap-2">
              <MapPinned size={15} className="mt-0.5 shrink-0 text-[#C8A96B]" aria-hidden="true" />
              <span>{primary.formattedAddress ?? primary.area ?? "Destination pending"}</span>
            </p>
          </div>
          <a
            href={`/staff/driver/map?bookingId=${encodeURIComponent(primary.id)}&launch=native`}
            className="sp-primary-btn gold-btn relative z-10 w-full"
          >
            <Route size={19} aria-hidden="true" />
            {primary.bookingProgressStatus === "travel_started" ? "Resume navigation" : "Navigate"}
            <ArrowRight size={17} aria-hidden="true" />
          </a>
        </section>
      ) : !journeys.length && !journeyError ? (
        <div className="mt-5">
          <StaffEmptyState
            icon={<Route size={22} />}
            title="No assigned trips"
            description="New Home Service assignments will appear here."
          />
        </div>
      ) : null}

      <div className="sp-stat-row mt-6">
        <div className="sp-stat">
          <span className="sp-stat-value">{summary.today}</span>
          <span className="sp-stat-label">Today</span>
        </div>
        <div className="sp-stat">
          <span className="sp-stat-value">{summary.completed}</span>
          <span className="sp-stat-label">Completed</span>
        </div>
        <div className="sp-stat">
          <span className="sp-stat-value">{summary.remaining}</span>
          <span className="sp-stat-label">Open trips</span>
        </div>
      </div>

      {later.length ? (
        <section className="mt-7" aria-label="Later trips">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 className="text-[14px] font-bold text-[#0E2B20]">Route queue</h2>
            <Link
              href="/staff/driver/trips"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#6C746D] hover:text-[#163A2B]"
            >
              All trips <ChevronRight size={13} />
            </Link>
          </div>
          <div className="sp-divider-list">
            {later.slice(0, 3).map((item) => (
              <DriverTripRow key={item.id} item={item} />
            ))}
          </div>
        </section>
      ) : null}

      <details className="mt-6 rounded-[17px] border border-[#DEDFD5] bg-[#FFFDF8] px-4 py-3">
        <summary className="cursor-pointer py-1.5 text-xs font-bold uppercase tracking-[0.08em] text-[#6C746D]">
          Attendance and shift
        </summary>
        <p className="mt-2 text-xs text-[#6C746D]">
          Attendance scanning is separate from driver trips.
        </p>
        <div className="mt-3 flex flex-wrap gap-4">
          <Link
            href="/staff/scan"
            className="inline-flex min-h-10 items-center gap-2 text-xs font-bold text-[#163A2B]"
          >
            <QrCode size={16} /> Scan attendance
          </Link>
          <Link
            href="/staff/attendance"
            className="inline-flex min-h-10 items-center gap-1.5 text-xs font-bold text-[#163A2B] underline underline-offset-4"
          >
            <Clock3 size={15} /> Attendance records
          </Link>
        </div>
        {attendanceData ? (
          <p className="mt-2 text-xs text-[#6C746D]">
            Shift: {attendanceData.currentClockState.replaceAll("_", " ")}
          </p>
        ) : null}
        {attendanceData?.currentClockState === "clocked_in" && attendanceData.portalClockOut ? (
          <div className="mt-2">
            <StaffAttendanceClockOut
              availability={attendanceData.portalClockOut}
              timezone={attendanceData.todayState.timezone}
            />
          </div>
        ) : null}
      </details>

      <Link
        href="/staff/driver/trips"
        className="mt-4 block py-2 text-center text-xs font-semibold text-[#6C746D] underline underline-offset-4"
      >
        View all assigned trips for {businessDate}
      </Link>
    </StaffScreen>
  );
}
