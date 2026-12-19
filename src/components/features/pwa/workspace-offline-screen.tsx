"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { RefreshCw, ShieldAlert, Wifi, WifiOff } from "lucide-react";
import {
  WORKSPACE_PWA_CONFIG,
  type DesktopPwaWorkspace,
} from "@/lib/pwa/workspace-pwa-config";

export function WorkspaceOfflineScreen({
  workspace,
}: {
  workspace: DesktopPwaWorkspace;
}) {
  const cfg = WORKSPACE_PWA_CONFIG[workspace];
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? false : navigator.onLine
  );

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#F5F2EE] p-6 text-[#1E1916]">
      <section className="w-full max-w-lg rounded-2xl border border-[#EAE4DC] bg-white p-8 shadow-[0_12px_36px_rgba(30,25,22,0.09)]">
        <div className="flex items-center gap-4">
          <Image
            src={cfg.icons.icon192}
            alt={cfg.name}
            width={56}
            height={56}
            className="size-14 shrink-0 rounded-2xl border border-[#EAE4DC] shadow-xs"
            priority
          />
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#8A6347]">
              {cfg.shortName}
            </p>
            <h1 className="font-display text-2xl font-semibold text-[#1E1916]">
              Connection unavailable
            </h1>
          </div>
        </div>

        <div
          role="status"
          aria-live="polite"
          className={`mt-6 flex items-start gap-3 rounded-xl border p-4 text-sm ${
            online
              ? "border-emerald-200 bg-emerald-50 text-emerald-950"
              : "border-amber-200 bg-amber-50 text-amber-950"
          }`}
        >
          {online ? (
            <Wifi className="mt-0.5 size-4 shrink-0 text-emerald-700" />
          ) : (
            <WifiOff className="mt-0.5 size-4 shrink-0 text-amber-700" />
          )}
          <div>
            <p className="font-semibold">
              {online
                ? "Network connection detected."
                : "You are currently offline."}
            </p>
            <p className="mt-1 text-xs leading-relaxed opacity-90">
              {online
                ? "Click retry below to load the latest server-verified workspace state."
                : "Live bookings, cashier payments, attendance scans, dispatch routes, and owner ledgers remain server-authoritative and are never served from stale cache or queued offline."}
            </p>
          </div>
        </div>

        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-[#F0ECE5] bg-[#FAF8F5] p-3.5 text-xs text-[#6B5D52]">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-[#A67B5B]" />
          <span>
            No unconfirmed changes were saved locally. Once internet access is
            restored, verify live bookings and payment status directly from the
            server.
          </span>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => window.location.assign(cfg.startUrl)}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#163A2B] px-4 text-sm font-semibold text-white transition hover:bg-[#10261D] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#163A2B]"
          >
            <RefreshCw className="size-4" />
            Retry Connection
          </button>
          <Link
            href={cfg.loginPath}
            className="inline-flex h-10 items-center rounded-lg border border-[#EAE4DC] bg-white px-4 text-sm font-medium text-[#6B5D52] transition hover:bg-[#FAF8F5]"
          >
            Go to Sign In
          </Link>
        </div>
      </section>
    </main>
  );
}
