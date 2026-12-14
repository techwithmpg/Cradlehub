const SHARED_STATION_LOCAL_KEYS = [
  "cradlehub:last_active_ts",
  "cradlehub:pc_station_role",
  "cradlehub:branch_station_assignments",
] as const;

const SHARED_STATION_LOCAL_PREFIXES = [
  "cradlehub:branch_station_assignments:",
  "cradlehub:handover_advisory_dismissed:",
] as const;

const SHARED_STATION_SESSION_KEYS = [
  "cradlehub:workspace_soft_locked",
] as const;

export const PC_STATION_ROLE_STORAGE_KEY = "cradlehub:pc_station_role";
export const STATION_ASSIGNMENT_CHANGED_EVENT = "cradlehub:station-assignment-changed";

export function notifyStationAssignmentChanged(detail?: {
  branchId?: string;
  businessDate?: string;
  intakeStaffName?: string | null;
  cashierStaffName?: string | null;
  source?: string;
}): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(STATION_ASSIGNMENT_CHANGED_EVENT, { detail }));
}

/**
 * Removes legacy browser-cached station assignment maps that could resurrect
 * stale employee names (such as a previous operator across logins/resets).
 * Keeps `cradlehub:pc_station_role` intact as terminal preference only.
 */
export function purgeLegacyStationOperatorCache(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem("cradlehub:branch_station_assignments");
    for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith("cradlehub:branch_station_assignments:")) {
        window.localStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage access errors in locked-down browsers.
  }
}

/** Clears shared-PC operator/station storage when signing out or switching operators. */
export function clearSharedStationClientState(): void {
  if (typeof window === "undefined") return;

  try {
    for (const key of SHARED_STATION_LOCAL_KEYS) {
      window.localStorage.removeItem(key);
    }
    for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
      const key = window.localStorage.key(i);
      if (key && SHARED_STATION_LOCAL_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        window.localStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage access errors in locked-down browsers.
  }

  try {
    for (const key of SHARED_STATION_SESSION_KEYS) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors in locked-down browsers.
  }
}
