"use client";

import Image from "next/image";
import { Loader2 } from "lucide-react";

type StaffRoleResolutionSplashProps = {
  statusText?: string;
  fullscreen?: boolean;
};

export function StaffRoleResolutionSplash({
  statusText = "Opening your workspace…",
  fullscreen = true,
}: StaffRoleResolutionSplashProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={`flex flex-col items-center justify-center p-6 text-center ${
        fullscreen
          ? "fixed inset-0 z-50 bg-[#0E2B20] text-[#EEE3CA]"
          : "min-h-[360px] w-full rounded-[25px] bg-[#0E2B20] p-8 text-[#EEE3CA]"
      }`}
    >
      <div className="relative mb-5 grid h-16 w-16 place-items-center rounded-full border border-[#C8A96B] text-[#C8A96B] animate-pulse">
        <Image
          src="/staff-pwa-gold-emblem.png"
          alt="Cradle Hub"
          width={42}
          height={42}
          priority
          className="h-10 w-10 object-contain"
        />
      </div>

      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#C8A96B]">
        Cradle Hub · Team Workspace
      </p>

      <h1
        className="mt-2 text-[22px] font-medium text-[#EEE3CA]"
        style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
      >
        Preparing your shift
      </h1>

      <div className="mt-3 flex items-center gap-2 text-[11px] font-medium text-[#9AAFA1]">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#C8A96B]" aria-hidden="true" />
        <span>{statusText}</span>
      </div>

      <p className="mt-2 max-w-[270px] text-[11px] leading-5 text-[#9AAFA1]/80">
        Resolving staff access securely.
      </p>
    </div>
  );
}
