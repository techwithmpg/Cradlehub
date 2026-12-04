"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { UserAvatar } from "@/components/shared/user-avatar";
import { getStaffDisplayName } from "@/lib/staff/display-name";
import { STAFF_TYPE_LABELS } from "@/constants/staff";
import type { StaffPortalStaff } from "@/components/features/staff-portal/types";
import { StaffNoticesBellLink } from "../staff-notices-bell-link";

type TherapistHeaderProps = {
  staff: StaffPortalStaff;
};

export function TherapistHeader({ staff }: TherapistHeaderProps) {
  const pathname = usePathname();
  const isCanonical = pathname === "/staff" || pathname?.startsWith("/staff/") || false;
  const notificationsHref = isCanonical ? "/staff/notices" : "/staff-portal/notifications";
  const profileHref = isCanonical ? "/staff/profile" : "/staff-portal/profile";

  const typeLabel =
    STAFF_TYPE_LABELS[staff.staff_type as keyof typeof STAFF_TYPE_LABELS] ?? "Therapist";

  const displayName = getStaffDisplayName(staff);

  return (
    <header
      className="sticky top-0 z-30 border-b border-[#163A2B]/8 bg-[#F7F3EB]/92 backdrop-blur-lg"
      style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}
    >
      <div className="mx-auto flex h-16 max-w-[460px] items-center justify-between px-4">
        <div className="flex items-center gap-2.5">
          <div
            className="grid h-[30px] w-[30px] place-items-center rounded-full border border-[#C8A96B] text-[17px] font-semibold text-[#C8A96B]"
            style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
            aria-hidden="true"
          >
            C
          </div>

          <div className="leading-none">
            <div
              className="text-[18px] font-semibold tracking-[-0.03em] text-[#163A2B]"
              style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
            >
              CradleHub
            </div>
            <div className="mt-1 text-[7.5px] font-bold uppercase tracking-[0.26em] text-[#6C746D]">
              Staff · {typeLabel}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <StaffNoticesBellLink
            staffId={staff.id}
            branchId={staff.branch_id}
            workspace="staff"
            href={notificationsHref}
            className="grid size-11 place-items-center rounded-full text-[#163A2B] transition hover:bg-[#163A2B]/6 active:scale-95"
          />

          <Link
            href={profileHref}
            aria-label="Profile"
            className="grid size-11 place-items-center rounded-full active:scale-95"
          >
            <UserAvatar
              name={displayName}
              imageUrl={staff.avatar_url}
              size="sm"
              className="size-[38px] border border-[#C8A96B]/55 bg-[#163A2B] text-[#EEE3CA]"
              fallbackClassName="bg-[#163A2B] text-xs text-[#EEE3CA]"
            />
          </Link>
        </div>
      </div>
    </header>
  );
}
