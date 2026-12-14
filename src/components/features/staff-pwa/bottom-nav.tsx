"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { StaffBottomNavProps, StaffNavItem } from "./types";
import { emitMobileInstantNav } from "@/components/features/mobile-shell/mobile-retained-tab-host";
import { cn } from "@/lib/utils";

export function StaffBottomNav({
  items,
  activeKey,
  onScanClick,
  ariaLabel = "Staff navigation",
}: StaffBottomNavProps) {
  const pathname = usePathname();
  const router = useRouter();
  const isCanonicalStaff = pathname === "/staff" || pathname?.startsWith("/staff/");

  function isItemActive(item: StaffNavItem): boolean {
    if (activeKey) return activeKey === item.key;
    if (item.href === "/staff/") return pathname === "/staff" || pathname === "/staff/";

    const rootPaths = [
      "/staff",
      "/staff-portal",
      "/staff/driver",
      "/driver",
      "/staff/utility",
      "/utility",
    ];

    if (rootPaths.includes(item.href)) {
      return pathname === item.href || pathname === `${item.href}/`;
    }

    if (item.key === "more") {
      const moreAliases = [
        "/staff/more",
        "/staff/profile",
        "/staff/attendance",
        "/staff/shift-requests",
        "/staff/swaps",
        "/staff/enable-notifications",
      ];
      if (moreAliases.some((path) => pathname?.startsWith(path))) return true;
    }

    return pathname?.startsWith(item.href) ?? false;
  }

  function handlePrefetchOnPointerDown(href: string, active: boolean) {
    if (active) return;
    try {
      router.prefetch(href);
    } catch {
      // Best-effort prefetch
    }
  }

  function handleNavClick(href: string, active: boolean) {
    if (active) return;
    emitMobileInstantNav(href);
  }

  return (
    <nav
      aria-label={ariaLabel}
      className="fixed bottom-0 left-1/2 z-40 w-full max-w-[460px] -translate-x-1/2 border-t border-[#163A2B]/10 bg-[#FFFDF8]/96 backdrop-blur-xl md:bottom-4 md:rounded-b-[30px]"
      style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
    >
      <div
        className="mx-auto grid h-[74px] w-full items-center px-2"
        style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
      >
        {items.map((item) => {
          const active = isItemActive(item);
          const Icon = item.icon;

          if (item.isScan) {
            const scanInner = (
              <>
                <span className="-mt-6 grid h-[52px] w-[52px] place-items-center rounded-[19px] border-[5px] border-[#FFFDF8] bg-[#163A2B] text-[#EEE3CA] shadow-[0_7px_20px_rgba(22,58,43,0.22)] transition-transform duration-150 active:scale-95">
                  <Icon size={22} aria-hidden="true" />
                </span>
                <span className="-mt-0.5 text-[10px] font-semibold leading-none text-[#163A2B]">
                  {item.label}
                </span>
              </>
            );

            if (onScanClick) {
              return (
                <div key={item.key} className="flex h-full items-center justify-center">
                  <button
                    type="button"
                    onClick={onScanClick}
                    aria-label="Scan QR code"
                    className="flex min-h-[58px] flex-col items-center justify-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C8A96B]"
                  >
                    {scanInner}
                  </button>
                </div>
              );
            }

            return (
              <div key={item.key} className="flex h-full items-center justify-center">
                <a
                  href={item.href}
                  aria-label="Scan QR code"
                  aria-current={active ? "page" : undefined}
                  className="flex min-h-[58px] flex-col items-center justify-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C8A96B]"
                >
                  {scanInner}
                </a>
              </div>
            );
          }

          if (item.disabled) {
            return (
              <div
                key={item.key}
                title={item.blockedNotice ?? `${item.label} is unavailable`}
                className="flex h-full flex-col items-center justify-center opacity-40 select-none"
                aria-disabled="true"
              >
                <Icon size={20} className="text-[#858A82]" aria-hidden="true" />
                <span className="mt-1 text-[10px] font-semibold leading-none text-[#858A82]">
                  {item.label}
                </span>
              </div>
            );
          }

          if (item.documentNavigation) {
            return (
              <a
                key={item.key}
                href={item.href}
                aria-label={item.label === "Scan" ? "Scan QR code" : item.label}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex min-h-[58px] flex-col items-center justify-center gap-1 rounded-xl text-[10px] font-semibold transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C8A96B]",
                  active ? "text-[#163A2B]" : "text-[#858A82] hover:text-[#163A2B]"
                )}
              >
                <Icon size={20} aria-hidden="true" />
                <span className="leading-none">{item.label}</span>
                {active ? (
                  <span className="absolute bottom-1 h-1 w-1 rounded-full bg-[#C8A96B]" aria-hidden="true" />
                ) : null}
              </a>
            );
          }

          return (
            <Link
              key={item.key}
              href={item.href}
              prefetch={isCanonicalStaff ? "auto" : true}
              onPointerDown={isCanonicalStaff ? undefined : () => handlePrefetchOnPointerDown(item.href, active)}
              onClick={() => handleNavClick(item.href, active)}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex min-h-[58px] flex-col items-center justify-center gap-1 rounded-xl text-[10px] font-semibold transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#163A2B]",
                active ? "text-[#163A2B]" : "text-[#858A82] hover:text-[#163A2B]"
              )}
            >
              <Icon size={20} aria-hidden="true" />
              <span className="leading-none">{item.label}</span>
              {active ? (
                <span className="absolute bottom-1 h-1 w-1 rounded-full bg-[#C8A96B]" aria-hidden="true" />
              ) : null}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
