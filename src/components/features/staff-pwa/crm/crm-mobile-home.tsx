import Link from "@/components/features/staff-pwa/camera-boundary-link";
import { ChevronRight, ClipboardList, QrCode } from "lucide-react";
import { StaffNoticesBellLink } from "@/components/features/staff-portal/staff-notices-bell-link";
import { staffNotificationWorkspace } from "@/lib/staff-pwa/notice-policy";
import { UserAvatar } from "@/components/shared/user-avatar";
import { getStaffDisplayName } from "@/lib/staff/display-name";
import type { StaffPortalStaff } from "@/components/features/staff-portal/types";
import type { StaffAttendanceData } from "@/lib/staff-portal/attendance";
import type { StaffWorkResult } from "@/lib/staff-pwa/work-model";
import type { CrmMobileRuntime } from "@/lib/staff-pwa/crm-runtime";
import { crmBookingCounts } from "@/lib/staff-pwa/crm-model";
import {
  StaffCard,
  StaffEmptyState,
  StaffFeedback,
  StaffScreen,
  StaffStatTile,
} from "@/components/features/staff-pwa/native-foundation";
import { StaffSnapshotRecorder } from "@/components/features/staff-pwa/safe-memory";
import { CrmBookingRow } from "./crm-booking-row";

export function CrmMobileHome({
  staff,
  runtime,
  work,
  attendance,
}: {
  staff: StaffPortalStaff;
  runtime: CrmMobileRuntime | null;
  work: StaffWorkResult;
  attendance: StaffAttendanceData | null;
}) {
  const name = getStaffDisplayName(staff);
  const counts =
    runtime && !runtime.bookingError ? crmBookingCounts(runtime.bookings, runtime.date) : null;
  const noticeWorkspace = staffNotificationWorkspace(staff) ?? "staff";
  const todayBookings =
    runtime?.bookings.filter(
      (booking) => booking.date === runtime.date && booking.status !== "completed"
    ) ?? [];
  const dateLabel = runtime?.date ?? "Today";

  return (
    <StaffScreen>
      {runtime && counts && runtime.canViewBookings ? (
        <StaffSnapshotRecorder
          snapshot={{
            screen: "crmToday",
            label: "Front Desk today",
            counts: [
              { label: "Bookings shown", value: counts.today },
              { label: "Arrived", value: counts.arrived },
              { label: "In service", value: counts.inService },
              { label: "Needs review", value: counts.attention },
            ],
          }}
        />
      ) : null}
      <header className="sp-topbar -mx-[18px] mb-5 rounded-none border-b border-[#DEDFD5]">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="sp-brand-mark" aria-hidden="true">C</span>
          <div className="min-w-0">
            <div className="font-display text-[17px] leading-none text-[#163A2B]">CradleHub</div>
            <div className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-[#8F733D]">
              Staff · Front Desk
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <StaffNoticesBellLink
            staffId={staff.id}
            branchId={staff.branch_id ?? undefined}
            workspace={noticeWorkspace}
            href="/staff/notices"
            iconSize={18}
            badgeClassName="bg-[#9B1C20] text-white"
            className="grid size-10 place-items-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B] focus-visible:outline-2 focus-visible:outline-[#c8a96b]"
          />
          <UserAvatar
            name={name}
            imageUrl={staff.avatar_url}
            size="sm"
            className="size-9 border border-[#DEDFD5]"
            fallbackClassName="bg-[#163A2B] text-xs text-[#EEE3CA]"
          />
        </div>
      </header>

      <section className="mb-5">
        <p className="sp-kicker">{dateLabel}</p>
        <h1 className="font-display mt-1.5 break-words text-[clamp(24px,6.5vw,31px)] font-normal leading-[1.12] tracking-[-0.02em] text-[#163A2B]">
          Good day, {name}.
        </h1>
        <p className="mt-1.5 text-[13px] text-[#6B766E]">Your branch at a glance</p>
      </section>

      {runtime?.canViewBookings ? (
        <div className="mt-4 grid grid-cols-2 gap-2">
          <StaffStatTile value={counts?.today ?? "—"} label="Bookings shown" />
          <StaffStatTile value={counts?.arrived ?? "—"} label="Arrived" />
          <StaffStatTile value={counts?.inService ?? "—"} label="In service" />
          <StaffStatTile value={counts?.attention ?? "—"} label="Needs review" />
        </div>
      ) : null}

      {!runtime || runtime.bookingError ? (
        <StaffFeedback error className="mt-4">
          {runtime?.bookingError ??
            "Front Desk schedule is unavailable. Refresh when your connection returns."}
        </StaffFeedback>
      ) : null}
      {runtime?.truncated ? (
        <StaffFeedback className="mt-3">
          Showing the first 120 bookings in the next 14 days. Use the CRM workspace for the full
          list.
        </StaffFeedback>
      ) : null}
      {work.errors.map((error) => (
        <StaffFeedback key={error} error className="mt-3">
          {error}
        </StaffFeedback>
      ))}

      <Link
        href="/staff/work"
        className="mt-4 flex min-h-13 items-center justify-center gap-2 rounded-full bg-[#163A2B] px-5 text-sm font-semibold text-[#FFFDF8] focus-visible:outline-2 focus-visible:outline-[#c8a96b]"
      >
        <ClipboardList size={18} aria-hidden="true" />
        Review work
        {work.items.length ? (
          <span className="rounded-full bg-[#C8A96B]/25 px-2.5 py-0.5 font-mono text-xs text-[#EEE3CA]">
            {work.items.length}
          </span>
        ) : null}
        <ChevronRight size={18} aria-hidden="true" />
      </Link>

      {runtime?.canViewBookings && !runtime.bookingError ? (
        <>
          <div className="mt-6 mb-2.5 flex items-center justify-between gap-3">
            <h2 className="font-display text-[20px] font-normal text-[#163A2B]">Today’s bookings</h2>
            <Link
              href="/staff/work"
              className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-[#8F733D]"
            >
              View work <ChevronRight size={15} />
            </Link>
          </div>
          {todayBookings.length ? (
            <StaffCard className="overflow-hidden">
              {todayBookings.slice(0, 4).map((booking) => (
                <CrmBookingRow key={booking.id} booking={booking} />
              ))}
            </StaffCard>
          ) : (
            <StaffEmptyState
              title="No active bookings today"
              description="Today’s branch bookings appear here when available."
            />
          )}
        </>
      ) : null}

      <StaffCard className="mt-5 flex items-center gap-3 p-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#DFE8DF] text-[#163A2B]">
          <QrCode size={19} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-[#163A2B]">Attendance scan</div>
          <p className="text-xs text-[#6B766E]">
            The Staff scanner records attendance, not customer checkout.
          </p>
          {attendance ? (
            <p className="mt-1 text-xs font-medium text-[#163A2B]">
              {attendance.currentClockState === "clocked_in"
                ? "Clocked in"
                : attendance.currentClockState === "clocked_out"
                  ? "Clocked out"
                  : "Not clocked in"}
            </p>
          ) : null}
        </div>
        <Link
          href="/staff/scan"
          className="inline-flex min-h-11 items-center rounded-full border border-[#DEDFD5] px-3.5 text-xs font-semibold text-[#163A2B]"
        >
          Open
        </Link>
      </StaffCard>
    </StaffScreen>
  );
}
