import Link from "@/components/features/staff-pwa/camera-boundary-link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { QrCode } from "lucide-react";
import { getMyProfileAction } from "../../staff-portal/actions";
import LegacyAttendancePage from "../../staff-portal/attendance/page";
import { resolveStaffPwaOperationalGroup } from "@/lib/auth/workspace-access";
import { getPureAttendanceSnapshot } from "@/lib/staff-portal/attendance";
import { getOwnAttendancePhoneState } from "@/lib/attendance/device-registration";
import { ATTENDANCE_REGISTRATION_COOKIE_NAME } from "@/lib/attendance/scan-continuation";
import { DEVICE_COOKIE_NAME } from "@/lib/attendance/tokens";
import { AttendanceReadinessCard } from "@/components/features/staff-portal/attendance-readiness-card";
import { StaffAttendanceHistory } from "@/components/features/staff-portal/staff-attendance-history";
import { StaffAttendanceRealtime } from "@/components/features/staff-portal/staff-attendance-realtime";
import { StaffAttendanceClockOut } from "@/components/features/staff-portal/staff-attendance-clock-out";
import { StaffScreen, StaffScreenHeader } from "@/components/features/staff-pwa/native-foundation";

function formatLocalTime(value: string | null, timeZone: string): string {
  if (!value) return "—";
  return new Date(value).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
}

export default async function StaffPwaAttendancePage() {
  const profileResult = await getMyProfileAction().catch(() => null);
  const staff = profileResult && "staff" in profileResult ? profileResult.staff : null;
  if (resolveStaffPwaOperationalGroup(staff?.system_role, staff?.staff_type) !== "provider") {
    return <LegacyAttendancePage />;
  }

  const data = await getPureAttendanceSnapshot(90);
  if (!data) redirect("/staff/login");
  const cookieStore = await cookies();
  const phoneState = await getOwnAttendancePhoneState(
    cookieStore.get(DEVICE_COOKIE_NAME)?.value ??
      cookieStore.get(ATTENDANCE_REGISTRATION_COOKIE_NAME)?.value ??
      null
  ).catch(() => null);

  const tz = data.todayState.timezone;
  const current = data.currentRecord;
  const stateHeading =
    data.currentClockState === "clocked_in"
      ? "Checked in"
      : data.currentClockState === "clocked_out"
        ? "Checked out"
        : "Not checked in";

  return (
    <StaffScreen>
      <div className="sp-eyebrow mb-2">Attendance</div>
      <StaffScreenHeader
        title="My Attendance"
        subtitle="Actual, credited and reviewed time stay distinct."
      />

      <div className="space-y-6">
        <section aria-label="Today's Attendance" className="sp-hero-service">
          <span className="sp-eyebrow">Today · {data.staffName}</span>
          <h2 className="sp-hero-title">{stateHeading}</h2>
          <div className="sp-hero-time">
            {current?.checkedInAt
              ? formatLocalTime(current.checkedInAt, tz)
              : data.scheduleLabel}
          </div>
          <p className="text-[13px] text-[#D1D9CF]">{data.scheduleLabel}</p>
          {current?.checkedOutAt ? (
            <p className="mt-1 text-xs text-[#D1D9CF]">
              Clocked out at {formatLocalTime(current.checkedOutAt, tz)}
            </p>
          ) : null}
          {data.currentClockState === "not_clocked_in" ? (
            <Link
              href="/staff/scan"
              className="sp-primary-btn gold-btn mt-5 w-full"
            >
              <QrCode size={17} aria-hidden="true" />
              <span>Scan attendance QR</span>
            </Link>
          ) : null}
          {data.portalClockOut ? (
            <div className="mt-4">
              <StaffAttendanceClockOut availability={data.portalClockOut} timezone={tz} />
            </div>
          ) : null}
        </section>

        <AttendanceReadinessCard data={data} phoneState={phoneState} canonical />
        <StaffAttendanceHistory data={data} canonical />
      </div>
      <StaffAttendanceRealtime staffId={data.staffId} />
    </StaffScreen>
  );
}
