import Link from "next/link";
import { StaffWorkList } from "@/components/features/staff-pwa/staff-work-list";
import { StaffNoticesBellLink } from "@/components/features/staff-portal/staff-notices-bell-link";
import { staffNotificationWorkspace } from "@/lib/staff-pwa/notice-policy";
import type { StaffWorkResult } from "@/lib/staff-pwa/work-model";
import {
  Activity,
  ChevronRight,
  ClipboardList,
  Clock3,
  Leaf,
  QrCode,
} from "lucide-react";
import { UserAvatar } from "@/components/shared/user-avatar";
import { getStaffDisplayName } from "@/lib/staff/display-name";
import type { StaffPortalStaff } from "@/components/features/staff-portal/types";
import type { StaffAttendanceData } from "@/lib/staff-portal/attendance";

export type GeneralStaffProfile =
  | "crm_general"
  | "utility";

type GeneralStaffDestinations = {
  workHref: string;
  scanHref: string;
  noticesHref: string;
  moreHref: string;
};

type GeneralStaffMobileHomeProps = {
  staff: StaffPortalStaff;
  profile: GeneralStaffProfile;
  attendanceData?: StaffAttendanceData | null;
  destinations?: GeneralStaffDestinations;
  work?: StaffWorkResult;
};

function attendanceStateLabel(
  state: StaffAttendanceData["currentClockState"] | undefined
): string {
  if (state === "clocked_in") return "On Duty";
  if (state === "clocked_out") return "Shift Complete";
  return state ? "Off Duty" : "Attendance unavailable";
}

function attendanceStatusLabel(
  state: StaffAttendanceData["currentClockState"] | undefined
): string {
  if (state === "clocked_in") return "Clocked in";
  if (state === "clocked_out") return "Clocked out";
  return state ? "Not clocked in" : "Unavailable";
}

function roleCopy(profile: GeneralStaffProfile) {
  if (profile === "utility") {
    return {
      roleLabel: "Utility",
      greetingLine: "Ready to keep the workspace running smoothly.",
      workTitle: "Utility Work",
      workDescription:
        "Cleaning and turnover tasks are not connected to the Staff PWA yet.",
      workHref: "/staff/utility/work",
      scanHref: "/staff/scan",
      noticesHref: "/staff/utility/notices",
      moreHref: "/staff/utility/more",
    };
  }

  return {
    roleLabel: "CRM Staff",
    greetingLine: "Ready for a focused front-desk workday.",
    workTitle: "Operational Work",
    workDescription:
      "Review booking attention and open workflow items.",
    workHref: "/staff/work",
    scanHref: "/staff/scan",
    noticesHref: "/staff/notices",
    moreHref: "/staff/more",
  };
}

function AttendanceCard({
  attendance,
}: {
  attendance: StaffAttendanceData | null | undefined;
}) {
  const state = attendance?.currentClockState;

  return (
    <section className="rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8] p-4">
      <div className="flex items-center gap-3">
        <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#DFE8DF] text-[#163A2B]">
          <Clock3 size={18} />
        </div>

        <div className="min-w-0 flex-1">
          <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#8F733D]">
            Attendance
          </div>

          <div className="mt-0.5 truncate text-[13px] font-semibold text-[#163A2B]">
            {attendance?.scheduleLabel ?? "Schedule unavailable"}
          </div>
        </div>

        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold ${
            state === "clocked_in"
              ? "bg-[#DFE8DF] text-[#163A2B]"
              : state === "clocked_out"
                ? "bg-[#EDF0E7] text-[#4A554E]"
                : "bg-[#EEE3CA] text-[#8F733D]"
          }`}
        >
          {attendanceStatusLabel(state)}
        </span>
      </div>

      <div className="mt-3.5 grid grid-cols-2 gap-2.5">
        <Link
          href="/staff/attendance"
          className="flex min-h-10 items-center justify-center gap-1.5 rounded-full border border-[#DEDFD5] bg-[#F7F3EB] px-3 text-[11px] font-semibold text-[#163A2B]"
        >
          View Attendance
          <ChevronRight size={13} />
        </Link>

        <a
          href="/staff/scan"
          className="flex min-h-10 items-center justify-center gap-1.5 rounded-full bg-[#163A2B] px-3 text-[11px] font-semibold text-[#FFFDF8]"
        >
          <QrCode size={14} />
          Scan
        </a>
      </div>
    </section>
  );
}

export function GeneralStaffMobileHome({
  staff,
  profile,
  attendanceData,
  destinations,
  work,
}: GeneralStaffMobileHomeProps) {
  const copy = roleCopy(profile);

  const routes =
    destinations ?? {
      workHref: copy.workHref,
      scanHref: copy.scanHref,
      noticesHref: copy.noticesHref,
      moreHref: copy.moreHref,
    };
  const displayName = getStaffDisplayName(staff);
  const firstName = displayName.split(" ")[0] ?? displayName;
  const noticeWorkspace = staffNotificationWorkspace(staff) ?? "staff";

  return (
    <div className="staff-pwa-scope bg-[#F7F3EB] text-[#163A2B]">
      <header className="sticky top-0 z-30 border-b border-[#DEDFD5] bg-[#F7F3EB]/92 backdrop-blur-md">
        <div className="mx-auto flex h-[60px] max-w-[460px] items-center justify-between px-[18px]">
          <div className="flex items-center gap-2.5">
            <span className="sp-brand-mark" aria-hidden="true">
              <Leaf size={15} />
            </span>

            <div>
              <div className="font-display text-[17px] leading-none text-[#163A2B]">
                CradleHub
              </div>

              <div className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-[#8F733D]">
                Staff · {copy.roleLabel}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <StaffNoticesBellLink
              staffId={staff.id}
              branchId={staff.branch_id}
              workspace={noticeWorkspace}
              href={routes.noticesHref}
              className="grid size-10 place-items-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B]"
            />

            <Link
              href={routes.moreHref}
              aria-label="Profile"
              className="rounded-full active:scale-95"
            >
              <UserAvatar
                name={displayName}
                imageUrl={staff.avatar_url}
                size="sm"
                className="size-9 border border-[#DEDFD5]"
                fallbackClassName="bg-[#163A2B] text-xs text-[#EEE3CA]"
              />
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[460px] flex-col gap-3.5 px-[18px] pb-4 pt-4">
        <section className="flex items-start justify-between gap-3 px-0.5 py-1">
          <div className="min-w-0 flex-1">
            <h1 className="font-display break-words text-[28px] font-normal leading-[1.12] tracking-[-0.02em] text-[#163A2B]">
              Good day, {displayName || firstName}.
            </h1>

            <p className="mt-1 truncate text-[12px] text-[#6B766E]">
              {copy.greetingLine}
            </p>
          </div>

          <div className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#DFE8DF] px-2.5 py-1.5 text-[10px] font-semibold text-[#163A2B]">
            <Activity size={12} />
            {attendanceStateLabel(
              attendanceData?.currentClockState
            )}
          </div>
        </section>

        <AttendanceCard attendance={attendanceData} />
        {work ? <StaffWorkList result={work} limit={4} /> : null}

        <Link
          href={routes.workHref}
          className="flex min-h-[96px] items-center gap-3 rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8] px-4 py-4"
        >
          <div className="grid size-11 shrink-0 place-items-center rounded-full bg-[#EEE3CA] text-[#8F733D]">
            <ClipboardList size={20} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold text-[#163A2B]">
              {copy.workTitle}
            </div>

            <div className="mt-1 line-clamp-2 text-[11px] leading-4 text-[#6B766E]">
              {copy.workDescription}
            </div>
          </div>

          <ChevronRight
            size={17}
            className="shrink-0 text-[#8F733D]"
          />
        </Link>
      </main>
    </div>
  );
}
