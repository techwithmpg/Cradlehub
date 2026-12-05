const SHARED_STATION_LOCAL_KEYS = [
  "cradlehub:last_active_ts",
  "cradlehub:pc_station_role",
  "cradlehub:branch_station_assignments",
] as const;

const SHARED_STATION_LOCAL_PREFIXES = [
  "cradlehub:branch_station_assignments:",
] as const;

const SHARED_STATION_SESSION_KEYS = [
  "cradlehub:workspace_soft_locked",
] as const;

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
