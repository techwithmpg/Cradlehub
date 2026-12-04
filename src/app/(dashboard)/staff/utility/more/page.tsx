import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ArrowLeftRight,
  ChevronRight,
  ClipboardList,
  DoorOpen,
  LogOut,
  QrCode,
  UserRound,
  CalendarCheck2,
} from "lucide-react";
import { UserAvatar } from "@/components/shared/user-avatar";
import {
  StaffButton,
  StaffCard,
  StaffScreen,
  StaffScreenHeader,
} from "@/components/features/staff-pwa/native-foundation";
import { getUtilityStaffIdentity } from "@/lib/staff-pwa/utility-runtime";
import { getPureAttendanceSnapshot } from "@/lib/staff-portal/attendance";
import {
  StaffMorePreferencesRows,
  StaffMoreRemoteClockOutSection,
} from "@/components/features/staff-pwa/staff-more-controls";

export const metadata = { title: "More | CradleHub Utility" };

async function utilityLogoutAction() {
  "use server";
  const { createClient } = await import("@/lib/supabase/server");
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) await supabase.auth.signOut();
  redirect("/staff/login");
}

const workLinks = [
  { label: "My Attendance", href: "/staff/attendance", icon: CalendarCheck2 },
  { label: "Shift Requests", href: "/staff/shift-requests", icon: ArrowLeftRight },
  { label: "Turnover Tasks", href: "/staff/utility/work", icon: ClipboardList },
  { label: "Rooms", href: "/staff/utility/rooms", icon: DoorOpen },
] as const;

const accountLinks = [
  { label: "My Profile", href: "/staff/profile", icon: UserRound },
  { label: "Device & Scanner Status", href: "/staff/profile#attendance-phone", icon: QrCode },
] as const;

export default async function StaffUtilityMorePage() {
  const [staff, attendance] = await Promise.all([
    getUtilityStaffIdentity(),
    getPureAttendanceSnapshot(1).catch(() => null),
  ]);
  if (!staff) redirect("/staff/");
  const name = staff.nickname?.trim() || staff.full_name?.trim() || "Utility staff";

  return (
    <StaffScreen>
      <StaffScreenHeader title="More" subtitle="Work records, account and preferences" />
      <Link
        href="/staff/profile"
        className="sp-hero-service flex items-center gap-4 transition active:scale-[0.99]"
      >
        <UserAvatar
          name={name}
          imageUrl={staff.avatar_url}
          size="sm"
          className="size-14 border-2 border-[#C8A96B]/70"
          fallbackClassName="bg-[#0E2B20] text-sm text-[#EEE3CA]"
        />
        <div className="min-w-0 flex-1">
          <h2 className="font-display truncate text-[21px] font-normal leading-tight text-[#FFFDF8]">
            {name}
          </h2>
          <p className="text-xs text-white/80">Utility / Housekeeping</p>
        </div>
        <ChevronRight size={18} className="shrink-0 text-[#C8A96B]" aria-hidden="true" />
      </Link>

      {/* Work and records */}
      <section className="mt-5" aria-label="Work and records">
        <h2 className="sp-eyebrow mb-2 px-1">Work and records</h2>
        <StaffCard className="overflow-hidden">
          {workLinks.map(({ label, href, icon: Icon }, index) => (
            <div key={href}>
              {index > 0 ? <div className="ml-16 h-px bg-[#DEDFD5]/75" /> : null}
              <Link
                href={href}
                className="flex min-h-14 items-center gap-3 px-4 transition active:bg-[#F7F3EB]"
              >
                <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#EDF0E7] text-[#163A2B]">
                  <Icon size={17} aria-hidden="true" />
                </div>
                <span className="flex-1 text-[13.5px] font-semibold text-[#163A2B]">{label}</span>
                <ChevronRight size={17} className="text-[#8F733D]" aria-hidden="true" />
              </Link>
            </div>
          ))}
        </StaffCard>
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
        <StaffCard className="overflow-hidden">
          {accountLinks.map(({ label, href, icon: Icon }, index) => (
            <div key={href}>
              {index > 0 ? <div className="ml-16 h-px bg-[#DEDFD5]/75" /> : null}
              <Link
                href={href}
                className="flex min-h-14 items-center gap-3 px-4 transition active:bg-[#F7F3EB]"
              >
                <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#EDF0E7] text-[#163A2B]">
                  <Icon size={17} aria-hidden="true" />
                </div>
                <span className="flex-1 text-[13.5px] font-semibold text-[#163A2B]">{label}</span>
                <ChevronRight size={17} className="text-[#8F733D]" aria-hidden="true" />
              </Link>
            </div>
          ))}
          <div className="ml-16 h-px bg-[#DEDFD5]/75" />
          <StaffMorePreferencesRows noticesHref="/staff/utility/notices" role="staff" />
        </StaffCard>
      </section>

      {/* Application */}
      <section className="mt-5" aria-label="Application">
        <h2 className="sp-eyebrow mb-2 px-1">Application</h2>
        <form action={utilityLogoutAction}>
          <StaffButton type="submit" variant="destructive" className="w-full">
            <LogOut size={17} aria-hidden="true" /> Sign out
          </StaffButton>
        </form>
      </section>
    </StaffScreen>
  );
}
