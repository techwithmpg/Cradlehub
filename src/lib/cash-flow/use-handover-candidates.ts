"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { BOOKINGS_CHANGED_EVENT } from "@/lib/bookings/bookings-client-events";
import { candidateError } from "./handover-errors";

type Candidate = { id: string; name: string };
type State = {
  scope: string;
  status: "ready" | "loading" | "error";
  rows: Candidate[];
  message?: string;
};

export function useHandoverCandidates(
  branchId: string | undefined,
  sessionScope: string,
  enabled: boolean
) {
  const supabase = useMemo(() => createClient(), []);
  const scope = JSON.stringify([branchId, sessionScope, enabled]);
  const [state, setState] = useState<State | null>(null);
  const sequence = useRef(0);
  const refreshRef = useRef<() => void>(() => {});
  const refresh = useCallback(() => refreshRef.current(), []);

  useEffect(() => {
    let active = true;
    const load = async () => {
      if (!enabled || !branchId) return;
      const request = ++sequence.current;
      setState({ scope, status: "loading", rows: [] });
      try {
        const { data, error } = await supabase.rpc("list_cash_handover_candidates", {
          p_branch_id: branchId,
        });
        if (!active || request !== sequence.current) return;
        if (error) setState({ scope, status: "error", rows: [], message: candidateError(error) });
        else if (!Array.isArray(data))
          setState({ scope, status: "error", rows: [], message: candidateError(null) });
        else setState({ scope, status: "ready", rows: data });
      } catch {
        if (active && request === sequence.current)
          setState({ scope, status: "error", rows: [], message: candidateError(null) });
      }
    };
    refreshRef.current = () => {
      void load();
    };
    if (!enabled || !branchId) {
      void Promise.resolve().then(() => {
        if (active) setState(null);
      });
      return () => {
        active = false;
      };
    }
    void load();
    const onRefresh = () => {
      void load();
    };
    const interval = window.setInterval(() => {
      // Changes arrive as events below; this only covers a lost one.
      if (document.visibilityState === "visible") onRefresh();
    }, 5 * 60_000);
    window.addEventListener("focus", onRefresh);
    window.addEventListener(BOOKINGS_CHANGED_EVENT, onRefresh);
    const channel =
      typeof supabase.channel === "function"
        ? supabase.channel(`cash-eligibility-${branchId}-${sessionScope}`)
        : null;
    if (channel) {
      for (const table of [
        "staff_shift_checkins",
        "staff_schedules",
        "schedule_overrides",
        "attendance_exceptions",
        "staff",
        "cash_sessions",
      ]) {
        channel.on("postgres_changes", { event: "*", schema: "public", table }, onRefresh);
      }
      channel.subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") onRefresh();
      });
    }
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", onRefresh);
      window.removeEventListener(BOOKINGS_CHANGED_EVENT, onRefresh);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [branchId, enabled, scope, sessionScope, supabase]);

  const current = enabled && state?.scope === scope ? state : null;
  return {
    status: current?.status ?? "loading",
    rows: current?.rows ?? [],
    message: current?.message,
    refresh,
  };
}
