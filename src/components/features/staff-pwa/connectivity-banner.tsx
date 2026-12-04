"use client";

import { useNetworkStatus } from "@/hooks/use-network-status";
import { AlertCircle, RefreshCw, Wifi, WifiOff } from "lucide-react";
import type { ConnectivityState } from "./types";

type ConnectivityBannerProps = {
  explicitState?: ConnectivityState;
  onRetry?: () => void;
};

export function StaffConnectivityBanner({
  explicitState,
  onRetry,
}: ConnectivityBannerProps) {
  const { isOffline, wasOffline, isOnline } = useNetworkStatus();

  if (explicitState === "REQUEST_FAILED") {
    return (
      <div
        role="alert"
        aria-live="assertive"
        className="mx-auto flex w-full max-w-[460px] items-center justify-between gap-2 bg-[#F6E7E1] px-4 py-2.5 text-xs font-semibold text-[#783E35]"
      >
        <div className="flex items-center gap-2">
          <AlertCircle size={14} aria-hidden="true" />
          <span>Request failed. Actions were not recorded. Check your connection.</span>
        </div>
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-lg border border-[#D9B5AE] bg-[#FFFDF8] px-2.5 py-1 text-xs font-bold text-[#A44B3F] active:scale-95"
          >
            Retry
          </button>
        ) : null}
      </div>
    );
  }

  if (explicitState === "NOT_RECORDED") {
    return (
      <div
        role="alert"
        aria-live="assertive"
        className="mx-auto flex w-full max-w-[460px] items-center gap-2 bg-[#F6E7E1] px-4 py-2.5 text-xs font-semibold text-[#783E35]"
      >
        <AlertCircle size={14} aria-hidden="true" />
        <span>Action not recorded by server. Check connectivity before retrying.</span>
      </div>
    );
  }

  if (explicitState === "RECONNECTING") {
    return (
      <div
        role="status"
        aria-live="polite"
        className="mx-auto flex w-full max-w-[460px] items-center justify-center gap-2 bg-[#EDE0C3] px-4 py-2 text-[11px] font-semibold text-[#71582D]"
      >
        <RefreshCw size={13} className="animate-spin" aria-hidden="true" />
        <span>Reconnecting to CradleHub server…</span>
      </div>
    );
  }

  if (isOffline || explicitState === "OFFLINE") {
    return (
      <div
        role="alert"
        aria-live="assertive"
        className="mx-auto flex w-full max-w-[460px] items-center justify-center gap-2 bg-[#EDE0C3] px-4 py-2 text-[11px] font-semibold text-[#71582D]"
      >
        <WifiOff size={14} className="shrink-0" aria-hidden="true" />
        <span>Offline · actions that write data are disabled</span>
      </div>
    );
  }

  if (wasOffline && isOnline) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="mx-auto flex w-full max-w-[460px] items-center justify-center gap-2 bg-[#E0EADF] px-4 py-2 text-[11px] font-semibold text-[#2F5C43]"
      >
        <Wifi size={14} className="shrink-0" aria-hidden="true" />
        <span>Back online · refreshing workspace</span>
      </div>
    );
  }

  return null;
}
