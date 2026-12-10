import Link from "next/link";
import {
  ArrowLeftRight,
  CalendarCheck2,
  ClipboardList,
  ChevronRight,
  LogOut,
  QrCode,
  Smartphone,
  UserRound,
} from "lucide-react";
import {
  StaffScreen,
  StaffScreenHeader,
  StaffButton,
} from "@/components/features/staff-pwa/native-foundation";
import {
  StaffMorePreferencesRows,
  StaffMoreRemoteClockOutSection,
} from "@/components/features/staff-pwa/staff-more-controls";
import {
  StaffMoreProfileReadinessCard,
  StaffSystemReadinessCard,
} from "@/components/features/staff-pwa/staff-profile-readiness-card";
import { DriverNativeStatus } from "./driver-native-status";
import type { StaffPortalStaff } from "@/components/features/staff-portal/types";
import type { StaffAttendanceData } from "@/lib/staff-portal/attendance";
import type { StaffMoreReadinessData } from "@/lib/staff-pwa/profile-readiness-server";

export function DriverMoreContent({
  staff,
  attendance = null,
  readiness = null,
  logoutAction,
}: {
  staff: StaffPortalStaff;
  attendance?: StaffAttendanceData | null;
  readiness?: StaffMoreReadinessData | null;
  logoutAction: () => Promise<void>;
}) {
  const workLinks = [
    { label: "My Attendance", href: "/staff/attendance", icon: CalendarCheck2 },
    { label: "Shift Requests", href: "/staff/shift-requests", icon: ArrowLeftRight },
    { label: "Trip History", href: "/staff/driver/trips", icon: ClipboardList },
  ];

  const accountLinks = [
    { label: "My Profile", href: "/staff/driver/profile", icon: UserRound },
    { label: "Scan attendance QR", href: "/staff/scan", icon: QrCode },
    {
      label: "Device & Scanner Status",
      href: "/staff/driver/profile#attendance-phone",
      icon: QrCode,
    },
  ];

  return (
    <StaffScreen>
      <div className="sp-eyebrow mb-2">Driver</div>
      <StaffScreenHeader title="More" subtitle="Work records, account and application controls." />

      <StaffMoreProfileReadinessCard
        readiness={readiness}
        fallbackStaff={staff}
        roleLabel="Driver"
        profileHref="/staff/driver/profile"
      />

      {/* Work and records */}
      <section className="mt-5" aria-label="Work and records">
        <h2 className="sp-eyebrow mb-2 px-1">Work and records</h2>
        <div className="sp-divider-list">
          {workLinks.map(({ label, href, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              className="sp-list-row focus-visible:outline-2 focus-visible:outline-[#C8A96B]"
            >
              <div className="sp-round-icon">
                <Icon size={18} aria-hidden="true" />
              </div>
              <span className="flex-1 text-[13.5px] font-semibold text-[#163A2B]">{label}</span>
              <ChevronRight size={16} className="text-[#8F733D]" aria-hidden="true" />
            </Link>
          ))}
        </div>
        <div className="mt-3">
          <StaffMoreRemoteClockOutSection
            clockState={attendance?.currentClockState}
            portalClockOut={attendance?.portalClockOut}
            timezone={attendance?.todayState.timezone}
          />
        </div>
      </section>

      {/* Account and preferences */}
      <section className="mt-5" aria-label="Account and preferences">
        <h2 className="sp-eyebrow mb-2 px-1">Account and preferences</h2>
        <div className="sp-divider-list">
          {accountLinks.map(({ label, href, icon: Icon }) => {
            const ItemTag = href === "/staff/scan" ? "a" : Link;
            return (
              <ItemTag
                key={href}
                href={href}
                className="sp-list-row focus-visible:outline-2 focus-visible:outline-[#C8A96B]"
              >
                <div className="sp-round-icon">
                  <Icon size={18} aria-hidden="true" />
                </div>
                <span className="flex-1 text-[13.5px] font-semibold text-[#163A2B]">{label}</span>
                <ChevronRight size={16} className="text-[#8F733D]" aria-hidden="true" />
              </ItemTag>
            );
          })}
          <div className="border-t border-[#DEDFD5]/75">
            <StaffMorePreferencesRows noticesHref="/staff/notices" role="staff" />
          </div>
        </div>
      </section>

      <div className="mt-5">
        <StaffSystemReadinessCard readiness={readiness} role={staff.system_role} isDriver />
      </div>

      <div className="mt-5">
        <DriverNativeStatus />
      </div>

      {/* Application */}
      <section className="mt-5 space-y-3" aria-label="Application">
        <h2 className="sp-eyebrow px-1">Application</h2>
        <div className="sp-divider-list">
          <Link
            href="/staff/driver/app"
            className="sp-list-row focus-visible:outline-2 focus-visible:outline-[#C8A96B]"
          >
            <div className="sp-round-icon">
              <Smartphone size={18} aria-hidden="true" />
            </div>
            <span className="flex-1 text-[13.5px] font-semibold text-[#163A2B]">
              Download Driver Android App
            </span>
            <ChevronRight size={16} className="text-[#8F733D]" aria-hidden="true" />
          </Link>
        </div>

        <div className="sp-info-panel">
          <h3 className="text-[13px] font-bold text-[#1B2821]">Connection and support</h3>
          <p className="mt-1.5 text-xs leading-relaxed text-[#6C746D]">
            Your branch CRM handles route assignment changes. Voice turn-by-turn navigation runs in
            the Android app; branch attendance remains separate.
          </p>
        </div>

        <form action={logoutAction}>
          <StaffButton type="submit" variant="destructive" className="w-full">
            <LogOut size={16} aria-hidden="true" />
            Sign out
          </StaffButton>
        </form>
      </section>
    </StaffScreen>
  );
}
