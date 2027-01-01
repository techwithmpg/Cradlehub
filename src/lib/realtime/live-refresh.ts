/**
 * Keeps a screen current from events instead of a fixed timer.
 *
 * - changed(): something happened. Bursts are joined into one refresh.
 * - setConnected(): whether the live connection is up. After it was lost, one
 *   refresh catches up on whatever was missed.
 * - While connected, nothing runs on a timer: events alone refresh the screen. A
 *   screen with a change that sends no event can ask for one with connectedEveryMs.
 * - While the connection is down no event can arrive, so a screen checks by itself
 *   until it is back. Infinity turns that off too.
 *
 * Hidden tabs do nothing; they catch up when shown again.
 */
export type LiveRefreshOptions = {
  refresh: () => void;
  connectedEveryMs?: number;
  disconnectedEveryMs?: number;
  joinMs?: number;
  maxJoinMs?: number;
};

export type LiveRefresh = {
  changed: () => void;
  refreshNow: () => void;
  setConnected: (connected: boolean) => void;
  stop: () => void;
};

const TICK_MS = 5_000;

export function startLiveRefresh({
  refresh,
  connectedEveryMs = Infinity,
  disconnectedEveryMs = 30_000,
  joinMs = 800,
  maxJoinMs = 3_000,
}: LiveRefreshOptions): LiveRefresh {
  let connected = false;
  let lost = false;
  let lastRefreshAt = Date.now();
  let missedWhileHidden = false;
  let joinTimer: ReturnType<typeof setTimeout> | null = null;
  let firstChangeAt = 0;

  const isHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

  const refreshNow = () => {
    if (joinTimer) clearTimeout(joinTimer);
    joinTimer = null;
    if (isHidden()) {
      missedWhileHidden = true;
      return;
    }
    missedWhileHidden = false;
    lastRefreshAt = Date.now();
    refresh();
  };

  const changed = () => {
    const now = Date.now();
    if (joinTimer) clearTimeout(joinTimer);
    else firstChangeAt = now;
    const wait = Math.max(0, Math.min(joinMs, firstChangeAt + maxJoinMs - now));
    joinTimer = setTimeout(refreshNow, wait);
  };

  const setConnected = (next: boolean) => {
    if (next && lost) changed();
    lost = !next;
    connected = next;
  };

  // Compares clocks only; it does not contact the server.
  const ticker = setInterval(() => {
    const limit = connected ? connectedEveryMs : disconnectedEveryMs;
    if (!isHidden() && Date.now() - lastRefreshAt >= limit) refreshNow();
  }, TICK_MS);

  const onVisibility = () => {
    if (isHidden()) return;
    if (missedWhileHidden || !connected) refreshNow();
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibility);
  }

  return {
    changed,
    refreshNow,
    setConnected,
    stop: () => {
      if (joinTimer) clearTimeout(joinTimer);
      clearInterval(ticker);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    },
  };
}
