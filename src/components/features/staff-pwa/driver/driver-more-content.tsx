import Link from "next/link";
import {
  Bell,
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
import { DriverNativeStatus } from "./driver-native-status";
import type { StaffPortalStaff } from "@/components/features/staff-portal/types";

const links = [
  { label: "Attendance and shift", href: "/staff/attendance", icon: CalendarCheck2 },
  { label: "Trip history", href: "/staff/driver/trips", icon: ClipboardList },
  { label: "Notifications", href: "/staff/notices", icon: Bell },
  { label: "Driver profile", href: "/staff/driver/profile", icon: UserRound },
  { label: "Scan attendance QR", href: "/staff/scan", icon: QrCode },
  { label: "Download Driver App", href: "/staff/driver/app", icon: Smartphone },
];

export function DriverMoreContent({
  staff,
  logoutAction,
}: {
  staff: StaffPortalStaff;
  logoutAction: () => Promise<void>;
}) {
  const name = staff.nickname?.trim() || staff.full_name?.trim() || "Driver";
  const initials = name
    .split(/\s+/)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .slice(0, 2)
    .join("");

  return (
    <StaffScreen>
      <div className="sp-eyebrow mb-2">Driver</div>
      <StaffScreenHeader title="More" subtitle="Account, shift and workspace controls." />

      <Link
        href="/staff/driver/profile"
        className="sp-info-panel soft flex items-center gap-3.5 transition active:scale-[0.99]"
      >
        <div className="grid size-[52px] shrink-0 place-items-center rounded-full bg-[#163A2B] text-sm font-bold text-[#F7F3EB]">
          {initials || "DR"}
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[16px] font-bold text-[#1B2821]">{name}</h2>
          <p className="mt-0.5 text-xs text-[#6C746D]">Driver · CradleHub</p>
        </div>
        <ChevronRight size={18} className="shrink-0 text-[#6C746D]" />
      </Link>

      <div className="sp-divider-list mt-6">
        {links.map(({ label, href, icon: Icon }) => {
          const ItemLink = href === "/staff/scan" ? "a" : Link;
          return (
            <ItemLink
              key={href}
              href={href}
              className="sp-list-row focus-visible:outline-2 focus-visible:outline-[#C8A96B]"
            >
              <div className="sp-round-icon">
                <Icon size={18} aria-hidden="true" />
              </div>
              <span className="flex-1 text-[14px] font-bold text-[#1B2821]">{label}</span>
              <ChevronRight size={16} className="text-[#8B9189]" aria-hidden="true" />
            </ItemLink>
          );
        })}
      </div>

      <div className="mt-5">
        <DriverNativeStatus />
      </div>

      <div className="sp-info-panel mt-5">
        <h2 className="text-[13px] font-bold text-[#1B2821]">Connection and help</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-[#6C746D]">
          If a trip or collection cannot be confirmed, reconnect and refresh before acting. Your
          branch CRM handles assignment changes. Live voice guidance runs in the Android app;
          attendance remains separate.
        </p>
      </div>

      <form action={logoutAction} className="mt-6">
        <StaffButton type="submit" variant="destructive" className="w-full">
          <LogOut size={16} aria-hidden="true" />
          Sign out
        </StaffButton>
      </form>
    </StaffScreen>
  );
}
