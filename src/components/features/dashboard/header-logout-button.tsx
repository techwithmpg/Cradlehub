"use client";

import { LogOut } from "lucide-react";
import {
  markGoogleOneTapSuppressed,
  revokeGoogleAutoSelect,
} from "@/lib/auth/google-identity";
import { clearSharedStationClientState } from "@/lib/station/client-storage";
import { clearCrmTemporalDb } from "@/lib/workspace/crm-temporal-db";
import { clearDesktopPwaWindowSession } from "@/lib/pwa/desktop-pwa-session";

export function HeaderLogoutSubmitButton() {
  return (
    <button
      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-[var(--cs-text-muted)] transition hover:bg-[var(--cs-surface-warm)] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-[var(--cs-sand)]/30"
      type="submit"
      onClick={() => {
        clearDesktopPwaWindowSession();
        clearSharedStationClientState();
        void clearCrmTemporalDb();
        markGoogleOneTapSuppressed("logout");
        revokeGoogleAutoSelect();
      }}
    >
      <LogOut className="size-4" />
      Logout
    </button>
  );
}
