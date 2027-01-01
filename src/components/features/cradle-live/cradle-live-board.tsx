"use client";

import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Expand, MonitorUp, RefreshCw, Radio } from "lucide-react";
import { BOOKINGS_CHANGED_EVENT } from "@/lib/bookings/bookings-client-events";
import { OPTIMIZATION_CHANGED_EVENT } from "@/lib/optimization/client-events";
import { createClient } from "@/lib/supabase/client";
import { startLiveRefresh, type LiveRefresh } from "@/lib/realtime/live-refresh";
import type { LiveBoardData } from "@/lib/cradle-live/types";
import type { OperationalEvent } from "@/lib/notifications/operational-event-contract";
import { People, Rooms, Treatments, Alerts, Finance, Lifecycle } from "./board-panels";
import { Dispatch } from "./board-dispatch";
import { CradleLiveToastOverlay } from "./cradle-live-toast-overlay";
import {
  CRADLE_LIVE_EXTERNAL_URL,
  CRADLE_LIVE_WINDOW_CHANNEL,
  CRADLE_LIVE_WINDOW_NAME,
} from "./crm-dual-screen-launcher";
import s from "./cradle-live-board.module.css";

const timeFormat = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});
const dateFormat = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

export function CradleLiveBoard({
  initial,
  children,
}: {
  initial: LiveBoardData;
  children?: ReactNode;
}) {
  const router = useRouter(),
    rootRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.parse(initial.refreshedAt));
  const serverOffsetRef = useRef(0);
  const [expanded, setExpanded] = useState(false),
    [windowError, setWindowError] = useState<string | null>(null);
  const [online, setOnline] = useState(true),
    [timeoutAt, setTimeoutAt] = useState(0);
  const [eventsLost, setEventsLost] = useState(false);
  const [routeEvents, setRouteEvents] = useState<OperationalEvent[]>([]);
  const handleRouteSignal = useCallback((event: OperationalEvent) => {
    setRouteEvents((prev) => {
      const next = prev.filter((item) => item.dedupeKey !== event.dedupeKey);
      return [event, ...next].slice(0, 6);
    });
  }, []);
  const [isRefreshing, startRefresh] = useTransition();
  const pending = useRef<number | null>(null);
  const queued = useRef(false);
  const live = useRef<LiveRefresh | null>(null);
  const fixture = initial.scenario === "fixture";
  const refresh = useCallback(() => {
    if (fixture || document.hidden || !navigator.onLine) return;
    if (pending.current !== null) {
      queued.current = true;
      return;
    }
    pending.current = window.setTimeout(() => {
      setTimeoutAt(Date.now() + serverOffsetRef.current);
    }, 15000);
    // Keep the request in flight after the slow-feed warning fires.
    startRefresh(() => router.refresh());
  }, [router, fixture]);
  useEffect(() => {
    const parsedRefresh = Date.parse(initial.refreshedAt);
    if (!fixture && Number.isFinite(parsedRefresh)) {
      serverOffsetRef.current = parsedRefresh - Date.now();
      queueMicrotask(() => setNow(parsedRefresh));
    }
  }, [initial.refreshedAt, fixture]);

  useEffect(() => {
    if (isRefreshing || pending.current === null) return;
    clearTimeout(pending.current);
    pending.current = null;
    if (!queued.current) return;
    queued.current = false;
    const next = window.setTimeout(refresh, 0);
    return () => window.clearTimeout(next);
  }, [isRefreshing, refresh]);
  // Only events refresh the board: a change, a restored connection, or the tab shown again.
  useEffect(() => {
    if (fixture) return;
    const session = startLiveRefresh({ refresh, disconnectedEveryMs: Infinity });
    live.current = session;
    window.addEventListener(BOOKINGS_CHANGED_EVENT, session.changed);
    window.addEventListener(OPTIMIZATION_CHANGED_EVENT, session.changed);
    return () => {
      window.removeEventListener(BOOKINGS_CHANGED_EVENT, session.changed);
      window.removeEventListener(OPTIMIZATION_CHANGED_EVENT, session.changed);
      session.stop();
      live.current = null;
    };
  }, [refresh, fixture]);
  // A treatment running out of time changes no data, so the board wakes once for it.
  useEffect(() => {
    if (fixture) return;
    const from = Date.parse(initial.refreshedAt);
    const nextDue = Math.min(
      ...(initial.bookings ?? []).flatMap((booking) => {
        const due = booking.stage === "in_service" ? Date.parse(booking.dueAt ?? "") : NaN;
        return due > from ? [due] : [];
      })
    );
    if (!Number.isFinite(nextDue)) return;
    const wake = window.setTimeout(() => live.current?.changed(), nextDue - from + 1_000);
    return () => window.clearTimeout(wake);
  }, [initial.bookings, initial.refreshedAt, fixture]);
  useEffect(() => {
    const onFull = () => setExpanded(Boolean(document.fullscreenElement));
    const onNet = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) live.current?.refreshNow();
    };
    const onVisible = () => {
      if (!document.hidden) {
        if (!fixture) setNow(Date.now() + serverOffsetRef.current);
      }
    };
    const initialNetwork = window.setTimeout(() => setOnline(navigator.onLine), 0);
    const tick = window.setInterval(() => {
      if (!document.hidden && !fixture) setNow(Date.now() + serverOffsetRef.current);
    }, 1000);
    document.addEventListener("fullscreenchange", onFull);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onNet);
    window.addEventListener("offline", onNet);
    return () => {
      clearTimeout(initialNetwork);
      clearInterval(tick);
      if (pending.current !== null) {
        clearTimeout(pending.current);
        pending.current = null;
      }
      document.removeEventListener("fullscreenchange", onFull);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onNet);
      window.removeEventListener("offline", onNet);
    };
  }, [fixture]);
  useEffect(() => {
    if (fixture || !initial.branchId) return;
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) return;
    let disposed = false;
    const queueRefresh = () => {
      if (!disposed) live.current?.changed();
    };
    const supabase = createClient();
    const filter = `branch_id=eq.${initial.branchId}`;
    const channel = supabase
      .channel(`cradle-live-wallboard:${initial.branchId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "bookings", filter },
        queueRefresh
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "staff_shift_checkins", filter },
        queueRefresh
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "financial_transactions", filter },
        queueRefresh
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "workflow_tasks", filter },
        queueRefresh
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "attendance_exceptions", filter },
        queueRefresh
      )
      .subscribe((status) => {
        if (disposed) return;
        live.current?.setConnected(status === "SUBSCRIBED");
        setEventsLost(status !== "SUBSCRIBED");
      });
    return () => {
      disposed = true;
      live.current?.setConnected(false);
      void supabase.removeChannel(channel);
    };
  }, [fixture, initial.branchId]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
    const isExternalWindow =
      window.name === CRADLE_LIVE_WINDOW_NAME ||
      new URLSearchParams(window.location.search).get("external") === "1";
    if (!isExternalWindow) return;

    let ch: BroadcastChannel | null = null;
    try {
      ch = new BroadcastChannel(CRADLE_LIVE_WINDOW_CHANNEL);
      ch.postMessage({ type: "opened" });
    } catch {
      return;
    }

    const onMessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === "ping") {
        ch?.postMessage({ type: "pong" });
      }
    };
    const onBeforeUnload = () => {
      try {
        ch?.postMessage({ type: "closed" });
      } catch {
        // Ignore teardown postMessage failures.
      }
    };

    ch.addEventListener("message", onMessage);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      ch?.removeEventListener("message", onMessage);
      window.removeEventListener("beforeunload", onBeforeUnload);
      onBeforeUnload();
      ch?.close();
    };
  }, []);

  const snapshot = Date.parse(initial.refreshedAt),
    age = Math.max(0, Math.floor((now - snapshot) / 60000));
  const stale =
    !online ||
    timeoutAt > snapshot ||
    eventsLost ||
    initial.errors.length > 0 ||
    initial.issues === null;
  async function toggleFullScreen() {
    setWindowError(null);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await rootRef.current?.requestFullscreen();
    } catch {
      setWindowError("Fullscreen was blocked by the browser. Try F11.");
    }
  }
  // Popup created synchronously within the click handler to avoid popup blockers.
  // Window-management positioning is best-effort and always permission-gated.
  async function openExternal() {
    setWindowError(null);
    const targetUrl = (() => {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("external", "1");
        return url.toString();
      } catch {
        return CRADLE_LIVE_EXTERNAL_URL;
      }
    })();
    const popup = window.open(
      targetUrl,
      CRADLE_LIVE_WINDOW_NAME,
      "popup=yes,width=1500,height=900"
    );
    if (!popup) {
      setWindowError("Popup blocked. Allow popups, then retry.");
      return;
    }
    type Detailed = {
      isPrimary: boolean;
      availLeft: number;
      availTop: number;
      availWidth: number;
      availHeight: number;
    };
    const w = window as Window & { getScreenDetails?: () => Promise<{ screens: Detailed[] }> };
    if (!w.getScreenDetails) {
      setWindowError("Move the new window to the extended monitor, then select Fullscreen.");
      return;
    }
    try {
      const details = await w.getScreenDetails();
      const external = details.screens.find((screen) => !screen.isPrimary);
      if (!external) {
        setWindowError("No extended monitor detected. The wallboard opened in a separate window.");
        return;
      }
      popup.moveTo(external.availLeft, external.availTop);
      popup.resizeTo(external.availWidth, external.availHeight);
      popup.focus();
      setWindowError("Wallboard window opened. Select Fullscreen there to fill the monitor.");
    } catch {
      setWindowError(
        "Display permission was unavailable. Move the new window manually, then select Fullscreen."
      );
    }
  }

  return (
    <div ref={rootRef} className={s.wallboard}>
      <header className={s.header}>
        <div className={s.brand}>
          <b>C</b>
          <div>
            <h1>
              Cradle Live <em>2.0</em>
            </h1>
            <small>Cradle Wellness Living</small>
          </div>
        </div>
        <div className={s.branches}>{children ?? <span>{initial.branch}</span>}</div>
        <div className={s.headerAlerts}>
          {initial.issues ? (
            <>
              <b>{initial.issues.filter((i) => i.severity === "critical").length} critical</b>{" "}
              {initial.issues.filter((i) => i.severity === "warning").length} warning
            </>
          ) : (
            "Issues unavailable"
          )}
        </div>
        <div className={s.health} data-live={!fixture && !stale}>
          <Radio size={14} />
          <div>
            {fixture ? "Sample feed" : stale ? "Needs verification" : "Live"} ·{" "}
            {fixture ? "10 AM scenario" : age + " min ago"}
          </div>
        </div>
        <div className={s.clock}>
          <b>{timeFormat.format(now)}</b>
          <small>{dateFormat.format(now)} · PH</small>
        </div>
        <div className={s.tools}>
          {!fixture && (
            <button onClick={refresh} aria-label="Refresh dashboard" title="Refresh dashboard">
              <RefreshCw size={16} />
            </button>
          )}
          <button onClick={openExternal} aria-label="Extended screen" title="Extended screen">
            <MonitorUp size={16} />
          </button>
          <button
            onClick={toggleFullScreen}
            aria-label={expanded ? "Exit fullscreen" : "Fullscreen"}
            title="Fullscreen"
          >
            <Expand size={18} />
          </button>
        </div>
      </header>
      {windowError && (
        <div className={s.notice} role="status">
          {windowError}
        </div>
      )}
      {(initial.errors.length > 0 ||
        (!fixture && (!online || timeoutAt > snapshot || now - snapshot > 150000))) && (
        <div className={s.notice} role="alert">
          {!online
            ? "Offline: Live updates paused until network connection is restored."
            : timeoutAt > snapshot || now - snapshot > 150000
              ? `Live feed may be delayed (${age} min since last refresh). Verify connection or tap Refresh.`
              : initial.errors.join(" · ")}
        </div>
      )}
      <div className={s.main}>
        <div className={s.operations}>
          <div className={s.people}>
            <People data={initial} />
          </div>
          <div className={s.center}>
            <Dispatch data={initial} now={now} onRouteSignal={handleRouteSignal} />
            <Rooms data={initial} />
          </div>
          <div className={s.right}>
            <Treatments rows={initial.bookings} now={now} />
            <Alerts data={initial} />
          </div>
        </div>
        <div className={s.bottom}>
          <Lifecycle data={initial} now={now} />
          <Finance data={initial} />
        </div>
      </div>
      <CradleLiveToastOverlay
        events={[...(initial.operationalEvents ?? []), ...routeEvents]}
        nowMs={now}
        online={online}
        feedDegraded={!fixture && stale}
        branchId={initial.branchId ?? initial.branch}
      />
    </div>
  );
}
