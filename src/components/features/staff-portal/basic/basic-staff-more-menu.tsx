import Link from "next/link";
import type { ElementType } from "react";
import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  HelpCircle,
  LogOut,
  QrCode,
  Settings,
  Shield,
  User,
} from "lucide-react";
import { UserAvatar } from "@/components/shared/user-avatar";
import { getStaffDisplayName } from "@/lib/staff/display-name";
import { resolveStaffOperationalRole } from "@/components/features/staff-pwa/role-navigation";
import type { StaffAttendanceData } from "@/lib/staff-portal/attendance";
import {
  StaffMorePreferencesRows,
  StaffMoreRemoteClockOutSection,
} from "@/components/features/staff-pwa/staff-more-controls";

async function staffLogoutAction() {
  "use server";

  const [{ createClient }, { redirect }] = await Promise.all([
    import("@/lib/supabase/server"),
    import("next/navigation"),
  ]);

  const supabase = await createClient();
  await supabase.auth.signOut();

  redirect("/login");
}

type LinkRow = {
  kind: "link";
  label: string;
  description: string;
  href: string;
  icon: ElementType;
  disabled?: boolean;
};

type LogoutRow = {
  kind: "logout";
  label: string;
  description: string;
  icon: ElementType;
};

type MenuRowItem = LinkRow | LogoutRow;

type MenuSection = {
  title: string;
  items: MenuRowItem[];
};

type BasicStaffMoreMenuProps = {
  isCanonical?: boolean;
  attendance?: StaffAttendanceData | null;
};

export function getBasicStaffMoreSections(isCanonical: boolean): MenuSection[] {
  return [
    {
      title: "Account",
      items: [
        {
          kind: "link",
          label: "Profile",
          description: "View and edit your profile",
          href: isCanonical ? "/staff/profile" : "/staff-portal/profile",
          icon: User,
        },
        {
          kind: "link",
          label: "My Attendance",
          description: "View clock history and review status",
          href: isCanonical ? "/staff/attendance" : "/staff-portal/attendance",
          icon: ClipboardCheck,
        },
        {
          kind: "link",
          label: "Notifications",
          description: "Manage your notifications",
          href: isCanonical ? "/staff/notices" : "/staff-portal/notifications",
          icon: Bell,
        },
        {
          kind: "link",
          label: "Settings",
          description: "App preferences",
          href: isCanonical ? "/staff/notices" : "/staff-portal/notifications",
          icon: Settings,
          disabled: true,
        },
      ],
    },
    {
      title: "Support",
      items: [
        {
          kind: "link",
          label: "Help & Support",
          description: "Get help and contact support",
          href: isCanonical ? "/staff/notices" : "/staff-portal/notifications",
          icon: HelpCircle,
          disabled: true,
        },
        {
          kind: "link",
          label: "Privacy Policy",
          description: "Read our privacy policy",
          href: isCanonical ? "/staff/notices" : "/staff-portal/notifications",
          icon: Shield,
          disabled: true,
        },
        {
          kind: "logout",
          label: "Logout",
          description: "Sign out from your account",
          icon: LogOut,
        },
      ],
    },
  ];
}

type DisplayItem = {
  label: string;
  description: string;
  href?: string;
  icon: ElementType;
  status?: string;
  disabled?: boolean;
};

export async function BasicStaffMoreMenu({
  isCanonical = false,
  attendance = null,
}: BasicStaffMoreMenuProps) {
  const { getGeneralStaffRuntimeData } = await import("@/lib/staff-pwa/general-staff-runtime");

  const { staff, attendanceData } = await getGeneralStaffRuntimeData();
  const effectiveAttendance = attendance ?? attendanceData;

  const opRole = staff
    ? resolveStaffOperationalRole({
        system_role: staff.system_role,
        staff_type: staff.staff_type,
      })
    : null;

  const isUtility = opRole === "utility";

  const displayName = staff ? getStaffDisplayName(staff) : "Staff Member";

  const roleLabel = isUtility ? "Utility" : "Front Desk / Staff";

  const noticesHref =
    isCanonical && isUtility
      ? "/staff/utility/notices"
      : isCanonical
        ? "/staff/notices"
        : "/staff-portal/notifications";

  const attendanceStatus =
    effectiveAttendance?.currentClockState === "clocked_in"
      ? "Clocked in"
      : effectiveAttendance?.currentClockState === "clocked_out"
        ? "Clocked out"
        : "Not clocked in";

  const workItems: DisplayItem[] = [
    {
      label: "My Attendance",
      description: "Clock records, shift rules and review status",
      href: isCanonical ? "/staff/attendance" : "/staff-portal/attendance",
      icon: ClipboardCheck,
      status: attendanceStatus,
    },
    {
      label: "Shift Requests",
      description: "Request coverage or swap shifts on working dates",
      href: "/staff/shift-requests",
      icon: ArrowLeftRight,
    },
    {
      label: "My Statistics",
      description: "Monthly attendance and schedule overview",
      href: isCanonical ? "/staff/stats" : "/staff-portal/stats",
      icon: BarChart3,
    },
    {
      label: isUtility ? "Turnover Tasks" : "Operational Work",
      description: isUtility ? "Active branch room turnovers" : "Branch work queue and updates",
      href: isUtility ? "/staff/utility/work" : isCanonical ? "/staff/work" : "/staff-portal",
      icon: ClipboardList,
    },
  ];

  const accountItems: DisplayItem[] = [
    {
      label: "My Profile",
      description: "Personal information and profile photo",
      href: isCanonical ? "/staff/profile" : "/staff-portal/profile",
      icon: User,
    },
    {
      label: "Device & Scanner Status",
      description: "Trusted attendance browser & QR setup",
      href: isCanonical ? "/staff/profile#attendance-phone" : "/staff-portal/profile#attendance-phone",
      icon: QrCode,
    },
  ];

  return (
    <div className={`staff-pwa-scope ${isCanonical ? "" : "min-h-dvh bg-[#F7F3EB]"}`}>
      <main className="mx-auto max-w-[460px] px-[18px] pb-8 pt-5">
        <p className="sp-kicker">Workspace Menu</p>
        <h1 className="font-display mb-4 mt-1 text-[28px] font-normal leading-tight text-[#163A2B]">
          More
        </h1>

        <Link
          href={isCanonical ? "/staff/profile" : "/staff-portal/profile"}
          className="sp-hero-service block transition active:scale-[0.99]"
        >
          <div className="relative flex items-center gap-4">
            <UserAvatar
              name={displayName}
              imageUrl={staff?.avatar_url}
              size="sm"
              className="size-16 border-2 border-[#C8A96B]/70"
              fallbackClassName="bg-[#0E2B20] text-base text-[#EEE3CA]"
            />

            <div className="min-w-0 flex-1">
              <div className="font-display truncate text-[22px] font-normal leading-tight text-[#FFFDF8]">
                {displayName}
              </div>

              <div className="mt-0.5 text-[13px] text-white/80">{roleLabel}</div>

              <span className="mt-2 inline-flex rounded-full border border-[#C8A96B]/30 bg-[#C8A96B]/18 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#EEE3CA]">
                Staff Workspace
              </span>
            </div>
            <ChevronRight size={18} className="shrink-0 text-[#C8A96B]" aria-hidden="true" />
          </div>
        </Link>

        {/* Work and records */}
        <section className="mt-5" aria-label="Work and records">
          <h2 className="sp-eyebrow mb-2 px-1">Work and records</h2>
          <div className="overflow-hidden rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8]">
            {workItems.map((item, index) => {
              const Icon = item.icon;
              return (
                <div key={item.label}>
                  {index > 0 ? <div className="ml-16 h-px bg-[#DEDFD5]/75" /> : null}
                  <Link
                    href={item.href ?? "#"}
                    className="flex min-h-[58px] items-center gap-3 px-4 transition active:bg-[#F7F3EB]"
                  >
                    <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#EDF0E7] text-[#163A2B]">
                      <Icon size={17} aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-semibold text-[#163A2B]">{item.label}</div>
                      <div className="mt-0.5 truncate text-[10.5px] text-[#6B766E]">
                        {item.description}
                      </div>
                    </div>
                    {item.status ? (
                      <span className="max-w-[96px] shrink-0 rounded-full bg-[#DFE8DF] px-2.5 py-0.5 text-center text-[10px] font-semibold text-[#163A2B]">
                        {item.status}
                      </span>
                    ) : null}
                    <ChevronRight size={17} className="shrink-0 text-[#8F733D]" aria-hidden="true" />
                  </Link>
                </div>
              );
            })}
          </div>
          <div className="mt-3">
            <StaffMoreRemoteClockOutSection
              clockState={effectiveAttendance?.currentClockState}
              portalClockOut={effectiveAttendance?.portalClockOut}
              timezone={effectiveAttendance?.todayState.timezone}
            />
          </div>
        </section>

        {/* Account and preferences */}
        <section className="mt-5" aria-label="Account and preferences">
          <h2 className="sp-eyebrow mb-2 px-1">Account and preferences</h2>
          <div className="overflow-hidden rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8]">
            {accountItems.map((item, index) => {
              const Icon = item.icon;
              return (
                <div key={item.label}>
                  {index > 0 ? <div className="ml-16 h-px bg-[#DEDFD5]/75" /> : null}
                  <Link
                    href={item.href ?? "#"}
                    className="flex min-h-[58px] items-center gap-3 px-4 transition active:bg-[#F7F3EB]"
                  >
                    <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#EDF0E7] text-[#163A2B]">
                      <Icon size={17} aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-semibold text-[#163A2B]">{item.label}</div>
                      <div className="mt-0.5 truncate text-[10.5px] text-[#6B766E]">
                        {item.description}
                      </div>
                    </div>
                    <ChevronRight size={17} className="shrink-0 text-[#8F733D]" aria-hidden="true" />
                  </Link>
                </div>
              );
            })}
            <div className="ml-16 h-px bg-[#DEDFD5]/75" />
            <StaffMorePreferencesRows noticesHref={noticesHref} role="staff" />
          </div>
        </section>

        {/* Application */}
        <section className="mt-5" aria-label="Application">
          <h2 className="sp-eyebrow mb-2 px-1">Application</h2>
          <form action={staffLogoutAction}>
            <button
              type="submit"
              className="flex min-h-13 w-full items-center justify-center gap-2 rounded-full border border-[#DFC2BD] bg-[#FAF0EE] text-[14px] font-semibold text-[#A44B3F] active:scale-[0.99]"
            >
              <LogOut size={18} aria-hidden="true" />
              Sign out
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
