"use client";

import Link from "@/components/features/staff-pwa/camera-boundary-link";
import { ArrowLeft, Bell } from "lucide-react";
import type { StaffTopBarProps } from "./types";

function getInitials(name?: string | null): string {
  const parts = (name ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "ST";
  return parts
    .map((part) => part[0]?.toUpperCase() ?? "")
    .slice(0, 2)
    .join("");
}

export function StaffTopBar({
  title,
  brandTitle = "CradleHub",
  isToday = false,
  onBack,
  backHref,
  backLabel = "Go back",
  unreadNoticeCount = 0,
  onNoticeClick,
  noticeHref = "/staff/notices",
  userAvatarUrl,
  userName,
  roleChipLabel,
  branchName,
  businessDateLabel,
  rightAction,
}: StaffTopBarProps) {
  return (
    <header
      className="sticky top-0 z-30 w-full border-b border-[#163A2B]/8 bg-[#F7F3EB]/92 backdrop-blur-lg transition-colors"
      style={{
        paddingTop: "env(safe-area-inset-top, 0px)",
      }}
    >
      <div className="mx-auto flex h-16 max-w-[460px] items-center justify-between px-4">
        {isToday ? (
          <div className="flex items-center gap-2.5">
            <div
              className="grid h-8 w-8 place-items-center rounded-full border border-[#C8A96B] text-[#C8A96B] font-serif text-[17px] font-semibold"
              style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
              aria-hidden="true"
            >
              C
            </div>
            <div className="leading-none">
              <span
                className="block text-[18px] font-semibold tracking-[-0.03em] text-[#163A2B]"
                style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
                aria-label={brandTitle}
              >
                {brandTitle}
              </span>
              <span className="mt-1 block text-[7px] font-bold uppercase tracking-[0.28em] text-[#6C746D]">
                STAFF
              </span>
            </div>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-1.5">
            {backHref ? (
              <Link
                href={backHref}
                aria-label={backLabel}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#163A2B] transition hover:bg-[#163A2B]/6 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#163A2B]"
              >
                <ArrowLeft size={20} aria-hidden="true" />
              </Link>
            ) : onBack ? (
              <button
                type="button"
                onClick={onBack}
                aria-label={backLabel}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#163A2B] transition hover:bg-[#163A2B]/6 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#163A2B]"
              >
                <ArrowLeft size={20} aria-hidden="true" />
              </button>
            ) : null}
            {title ? (
              <h1 className="max-w-[220px] truncate text-[14px] font-bold tracking-[-0.01em] text-[#0E2B20]">
                {title}
              </h1>
            ) : null}
          </div>
        )}

        <div className="flex items-center gap-1.5">
          {rightAction ? (
            rightAction
          ) : isToday ? (
            <>
              {onNoticeClick ? (
                <button
                  type="button"
                  onClick={onNoticeClick}
                  aria-label={
                    unreadNoticeCount > 0 ? `${unreadNoticeCount} unread notices` : "Notices"
                  }
                  className="relative flex h-11 w-11 items-center justify-center rounded-full text-[#163A2B] transition hover:bg-[#163A2B]/6 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#163A2B]"
                >
                  <Bell size={19} aria-hidden="true" />
                  {unreadNoticeCount > 0 ? (
                    <span className="absolute right-2 top-2 grid min-h-[16px] min-w-[16px] place-items-center rounded-full bg-[#A44B3F] px-1 text-[9px] font-bold leading-none text-[#FFFDF8]">
                      {unreadNoticeCount > 99 ? "99+" : unreadNoticeCount}
                    </span>
                  ) : null}
                </button>
              ) : noticeHref ? (
                <Link
                  href={noticeHref}
                  aria-label={
                    unreadNoticeCount > 0 ? `${unreadNoticeCount} unread notices` : "Notices"
                  }
                  className="relative flex h-11 w-11 items-center justify-center rounded-full text-[#163A2B] transition hover:bg-[#163A2B]/6 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#163A2B]"
                >
                  <Bell size={19} aria-hidden="true" />
                  {unreadNoticeCount > 0 ? (
                    <span className="absolute right-2 top-2 grid min-h-[16px] min-w-[16px] place-items-center rounded-full bg-[#A44B3F] px-1 text-[9px] font-bold leading-none text-[#FFFDF8]">
                      {unreadNoticeCount > 99 ? "99+" : unreadNoticeCount}
                    </span>
                  ) : null}
                </Link>
              ) : null}

              <Link
                href="/staff/profile"
                title={userName ?? "Staff User"}
                aria-label={userName ? `Open profile of ${userName}` : "Open profile"}
                className="grid h-[38px] w-[38px] shrink-0 place-items-center overflow-hidden rounded-full bg-[#163A2B] text-[11px] font-bold tracking-[0.05em] text-[#F7F3EB] ring-1 ring-[#C8A96B]/40 transition active:scale-95"
              >
                {userAvatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={userAvatarUrl}
                    alt={userName ? `${userName}'s avatar` : "Staff Avatar"}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span>{getInitials(userName)}</span>
                )}
              </Link>
            </>
          ) : (
            <div className="w-9" aria-hidden="true" />
          )}
        </div>
      </div>

      {isToday && (userName || roleChipLabel || branchName || businessDateLabel) ? (
        <div className="mx-auto flex max-w-[460px] items-center justify-between gap-2 border-t border-[#DEDFD5]/80 px-5 py-2 text-[11px]">
          <div className="flex min-w-0 items-center gap-2">
            {branchName ? (
              <span className="truncate font-semibold text-[#1B2821]">{branchName}</span>
            ) : null}
            {businessDateLabel ? (
              <span className="truncate text-[#6C746D]">· {businessDateLabel}</span>
            ) : null}
          </div>
          {roleChipLabel ? (
            <span className="shrink-0 rounded-full bg-[#E0EADF] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.05em] text-[#2F5C43]">
              {roleChipLabel}
            </span>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
