import Link from "next/link";
import { redirect } from "next/navigation";
import type { ElementType } from "react";
import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  BookOpen,
  ChevronRight,
  ClipboardCheck,
  Clock,
  HelpCircle,
  History,
  LogOut,
  MapPin,
  QrCode,
  Settings,
  Shield,
  User,
} from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { UserAvatar } from "@/components/shared/user-avatar";
import { getStaffDisplayName } from "@/lib/staff/display-name";
import { STAFF_TYPE_LABELS } from "@/constants/staff";
import type { StaffPortalStaff } from "@/components/features/staff-portal/types";
import type { StaffAttendanceData } from "@/lib/staff-portal/attendance";
import {
  StaffCard,
  StaffScreen,
  StaffScreenHeader,
} from "@/components/features/staff-pwa/native-foundation";
import {
  StaffMorePreferencesRows,
  StaffMoreRemoteClockOutSection,
} from "@/components/features/staff-pwa/staff-more-controls";

async function therapistLogoutAction(formData: FormData) {
  "use server";

  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect(formData.get("staffPwa") === "1" ? "/staff/login" : "/login");
}

type TherapistMoreMenuProps = {
  isCanonical?: boolean;
  staff?: StaffPortalStaff | null;
  attendance?: StaffAttendanceData | null;
};

type MenuItem = {
  label: string;
  description: string;
  href: string;
  icon: ElementType;
};

type TherapistMoreLinkRow = {
  kind: "link";
  label: string;
  description: string;
  href: string;
  icon: ElementType;
  disabled?: boolean;
};

type TherapistMoreLogoutRow = {
  kind: "logout";
  label: string;
  description: string;
  icon: ElementType;
};

type TherapistMoreSectionItem = TherapistMoreLinkRow | TherapistMoreLogoutRow;

type TherapistMoreSection = {
  title: string;
  items: TherapistMoreSectionItem[];
};

/**
 * Preserved C6 compatibility contract.
 *
 * Canonical Provider destinations remain inside /staff/*.
 * The redesigned More UI does not have to render this structure directly,
 * but accepted PWA foundation consumers/tests still rely on the contract.
 */
export function getTherapistMoreSections(isCanonical: boolean): TherapistMoreSection[] {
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
      title: "Work",
      items: [
        {
          kind: "link",
          label: "My Attendance",
          description: "View clock history and review status",
          href: isCanonical ? "/staff/attendance" : "/staff-portal/attendance",
          icon: ClipboardCheck,
        },
        {
          kind: "link",
          label: "My Week",
          description: "Weekly schedule overview",
          href: isCanonical ? "/staff/schedule" : "/staff-portal/week",
          icon: Clock,
        },
        {
          kind: "link",
          label: "Dispatch & Home Service",
          description: "Home service assignments",
          href: isCanonical ? "/staff/schedule" : "/staff-portal/dispatch",
          icon: MapPin,
        },
        {
          kind: "link",
          label: "Service History",
          description: "Past completed services",
          href: isCanonical ? "/staff/progress" : "/staff-portal/service-progress",
          icon: BookOpen,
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

export function TherapistMoreMenu({
  isCanonical = false,
  staff = null,
  attendance = null,
}: TherapistMoreMenuProps) {
  const displayName = staff ? getStaffDisplayName(staff) : "Staff Member";

  const roleLabel = staff?.staff_type
    ? (STAFF_TYPE_LABELS[staff.staff_type as keyof typeof STAFF_TYPE_LABELS] ?? "Therapist")
    : "Therapist";

  const workItems: MenuItem[] = [
    {
      label: "My Attendance",
      description: "Clock records, shift rules and attendance status",
      href: isCanonical ? "/staff/attendance" : "/staff-portal/attendance",
      icon: ClipboardCheck,
    },
    {
      label: "Shift Requests",
      description: "Request coverage or swap shifts on working dates",
      href: "/staff/shift-requests",
      icon: ArrowLeftRight,
    },
    {
      label: "My Statistics",
      description: "Monthly service volume and completion rate",
      href: isCanonical ? "/staff/stats" : "/staff-portal/stats",
      icon: BarChart3,
    },
    {
      label: "Service History",
      description: "Completed service records",
      href: isCanonical ? "/staff/progress" : "/staff-portal/service-progress",
      icon: History,
    },
  ];

  const accountItems: MenuItem[] = [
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

  const noticesHref = isCanonical ? "/staff/notices" : "/staff-portal/notifications";

  return (
    <div className="staff-pwa-scope bg-[#F7F3EB]">
      <StaffScreen>
        <StaffScreenHeader title="More" subtitle="Work records, account and preferences" />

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

        {/* Section 1: Work and records */}
        <section className="mt-5" aria-label="Work and records">
          <h2 className="sp-eyebrow mb-2 px-1">Work and records</h2>
          <StaffCard className="overflow-hidden">
            {workItems.map((item, index) => {
              const Icon = item.icon;
              return (
                <div key={item.label}>
                  {index > 0 ? <div className="ml-16 h-px bg-[#DEDFD5]/75" /> : null}
                  <Link
                    href={item.href}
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
          </StaffCard>

          <div className="mt-3">
            <StaffMoreRemoteClockOutSection
              clockState={attendance?.currentClockState}
              portalClockOut={attendance?.portalClockOut}
              timezone={attendance?.todayState.timezone}
            />
          </div>
        </section>

        {/* Section 2: Account and preferences */}
        <section className="mt-5" aria-label="Account and preferences">
          <h2 className="sp-eyebrow mb-2 px-1">Account and preferences</h2>
          <StaffCard className="overflow-hidden">
            {accountItems.map((item, index) => {
              const Icon = item.icon;
              return (
                <div key={item.label}>
                  {index > 0 ? <div className="ml-16 h-px bg-[#DEDFD5]/75" /> : null}
                  <Link
                    href={item.href}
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
          </StaffCard>
        </section>

        {/* Section 3: Application */}
        <section className="mt-5" aria-label="Application">
          <h2 className="sp-eyebrow mb-2 px-1">Application</h2>
          <form action={therapistLogoutAction}>
            {isCanonical ? <input type="hidden" name="staffPwa" value="1" /> : null}
            <button
              type="submit"
              className="flex min-h-13 w-full items-center justify-center gap-2 rounded-full border border-[#DFC2BD] bg-[#FAF0EE] text-[14px] font-semibold text-[#A44B3F] transition active:scale-[0.99]"
            >
              <LogOut size={18} aria-hidden="true" />
              Sign out
            </button>
          </form>

          <p className="mt-3 text-center text-[11px] text-[#6B766E]">
            Signing out ends your app session. Clocking out of attendance uses QR or authorized Remote Clock-out.
          </p>
        </section>
      </StaffScreen>
    </div>
  );
}
