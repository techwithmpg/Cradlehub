import Link from "next/link";
import type { ElementType } from "react";
import {
  Bell,
  ChevronRight,
  ClipboardCheck,
  HelpCircle,
  Info,
  LogOut,
  Settings,
  Shield,
  Smartphone,
  User,
} from "lucide-react";
import { UserAvatar } from "@/components/shared/user-avatar";
import { getStaffDisplayName } from "@/lib/staff/display-name";
import { resolveStaffOperationalRole } from "@/components/features/staff-pwa/role-navigation";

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

export async function BasicStaffMoreMenu({ isCanonical = false }: BasicStaffMoreMenuProps) {
  const { getGeneralStaffRuntimeData } = await import("@/lib/staff-pwa/general-staff-runtime");

  const { staff, attendanceData } = await getGeneralStaffRuntimeData();

  const opRole = staff
    ? resolveStaffOperationalRole({
        system_role: staff.system_role,
        staff_type: staff.staff_type,
      })
    : null;

  const isUtility = opRole === "utility";

  const displayName = staff ? getStaffDisplayName(staff) : "Staff Member";

  const roleLabel = isUtility ? "Utility" : "CRM Staff";

  const noticesHref =
    isCanonical && isUtility
      ? "/staff/utility/notices"
      : isCanonical
        ? "/staff/notices"
        : "/staff-portal/notifications";

  const attendanceStatus =
    attendanceData?.currentClockState === "clocked_in"
      ? "Clocked in"
      : attendanceData?.currentClockState === "clocked_out"
        ? "Clocked out"
        : "Not clocked in";

  const items: DisplayItem[] = [
    {
      label: "My Profile",
      description: "Personal information",
      href: isCanonical ? "/staff/profile" : "/staff-portal/profile",
      icon: User,
    },
    {
      label: "Attendance",
      description: "Clock history and review status",
      href: isCanonical ? "/staff/attendance" : "/staff-portal/attendance",
      icon: ClipboardCheck,
      status: attendanceStatus,
    },
    {
      label: "Notices",
      description: "Announcements and staff updates",
      href: noticesHref,
      icon: Bell,
    },
    ...(!isCanonical
      ? [
          {
            label: "Device / Scan Status",
            description: "Scanner configuration",
            icon: Smartphone,
            disabled: true,
            status: "Managed",
          },
          {
            label: "Help & Support",
            description: "Support resources",
            icon: HelpCircle,
            disabled: true,
            status: "Soon",
          },
          {
            label: "About CradleHub",
            description: "Staff workspace information",
            icon: Info,
            disabled: true,
            status: "Soon",
          },
        ]
      : []),
  ];

  return (
    <div className={`staff-pwa-scope ${isCanonical ? "" : "min-h-dvh bg-[#F7F3EB]"}`}>
      <main className="mx-auto max-w-[460px] px-[18px] pb-6 pt-5">
        <p className="sp-kicker">Workspace Menu</p>
        <h1 className="font-display mb-4 mt-1 text-[28px] font-normal leading-tight text-[#163A2B]">More</h1>

        <section className="sp-hero-service">
          <div className="relative flex items-center gap-4">
            <UserAvatar
              name={displayName}
              imageUrl={staff?.avatar_url}
              size="sm"
              className="size-16 border-2 border-[#C8A96B]/70"
            />

            <div className="min-w-0">
              <div className="font-display truncate text-[22px] font-normal leading-tight text-[#FFFDF8]">{displayName}</div>

              <div className="mt-0.5 text-[13px] text-white/80">{roleLabel}</div>

              <span className="mt-2 inline-flex rounded-full border border-[#C8A96B]/30 bg-[#C8A96B]/18 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#EEE3CA]">
                Staff Workspace
              </span>
            </div>
          </div>
        </section>

        <section className="mt-4 overflow-hidden rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8]">
          {items.map((item, index) => {
            const Icon = item.icon;

            const content = (
              <div
                className={
                  item.disabled
                    ? "flex min-h-[60px] items-center gap-3 px-4 opacity-55"
                    : "flex min-h-[60px] items-center gap-3 px-4 transition active:bg-[#F7F3EB]"
                }
              >
                <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#EDF0E7] text-[#163A2B]">
                  <Icon size={17} />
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

                {!item.disabled ? (
                  <ChevronRight size={17} className="shrink-0 text-[#8F733D]" />
                ) : null}
              </div>
            );

            return (
              <div key={item.label}>
                {index > 0 ? <div className="ml-16 h-px bg-[#DEDFD5]/75" /> : null}

                {item.href && !item.disabled ? (
                  <Link href={item.href} className="block">
                    {content}
                  </Link>
                ) : (
                  <div aria-disabled={item.disabled}>{content}</div>
                )}
              </div>
            );
          })}
        </section>

        <form action={staffLogoutAction} className="mt-4">
          <button
            type="submit"
            className="flex min-h-13 w-full items-center justify-center gap-2 rounded-full border border-[#DFC2BD] bg-[#FAF0EE] text-[14px] font-semibold text-[#A44B3F] active:scale-[0.99]"
          >
            <LogOut size={18} />
            Logout
          </button>
        </form>
      </main>
    </div>
  );
}
