"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";
import {
  AlertTriangle,
  ArrowLeftRight,
  Banknote,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Lock,
  Monitor,
  ShieldAlert,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { createCoalescedRefresh } from "@/lib/crm/coalesced-refresh";
import { notifyBookingsChanged } from "@/lib/bookings/bookings-client-events";
import { canonicalizeSystemRole } from "@/constants/staff";
import type { LiveStationDutySignalsResponse } from "@/app/api/crm/station-duty/route";
import {
  clearPinnedIdempotencyKey,
  resolvePinnedIdempotencyKey,
  type PinnedAttemptState,
} from "@/lib/idempotency/pinned-attempt";
import type {
  FrontDeskReadinessEvaluation,
  WorkstationRole,
} from "@/lib/queries/front-desk-readiness-contract";
import {
  notifyStationAssignmentChanged,
  PC_STATION_ROLE_STORAGE_KEY,
  purgeLegacyStationOperatorCache,
  STATION_ASSIGNMENT_CHANGED_EVENT,
} from "@/lib/station/client-storage";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { StationHandoverModal, type StationTargetScope } from "./station-handover-modal";

export type StationRole = WorkstationRole;

type StationControlProps = {
  branchId: string;
  branchName: string;
  currentUserId?: string;
  currentStaffId?: string;
  currentStaffName: string;
  role: string;
};

const desktopHeaderQuery = "(min-width: 768px)";

function subscribeToHeaderVisibility(onChange: () => void) {
  const media = window.matchMedia(desktopHeaderQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function getStationHeader() {
  return window.matchMedia(desktopHeaderQuery).matches
    ? document.getElementById("crm-station-header")
    : null;
}

function getStationLockHeader() {
  return window.matchMedia(desktopHeaderQuery).matches
    ? document.getElementById("crm-station-lock")
    : null;
}

export function CrmStationControlBar(props: StationControlProps) {
  const pathname = usePathname();
  if (pathname.startsWith("/crm/live-operations")) return null;
  return <StationControls key={props.branchId} {...props} />;
}

function StationControls({
  branchId,
  branchName,
  currentStaffId,
  currentStaffName,
  role,
}: StationControlProps) {
  const header = useSyncExternalStore(subscribeToHeaderVisibility, getStationHeader, () => null);
  const lockHeader = useSyncExternalStore(
    subscribeToHeaderVisibility,
    getStationLockHeader,
    () => null
  );
  const pathname = usePathname();
  const router = useRouter();

  const supabase = useMemo(
    () =>
      createBrowserClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
      ),
    []
  );

  // Terminal role preference only ("intake" | "cashier"), never binds operator identity
  const [thisPcStation, setThisPcStation] = useState<StationRole>(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = window.localStorage.getItem(PC_STATION_ROLE_STORAGE_KEY);
        if (saved === "intake" || saved === "cashier") return saved;
      } catch {
        // ignore storage errors
      }
    }
    return pathname.startsWith("/crm/cash-flow") || pathname.startsWith("/crm/reconciliation")
      ? "cashier"
      : "intake";
  });

  // Authoritative station operators — always initialized unassigned until server/DB confirms
  const [intakeOperator, setIntakeOperator] = useState<string | null>(null);
  const [cashierOperator, setCashierOperator] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<FrontDeskReadinessEvaluation | null>(null);

  // Handover / Opening Reconciliation modal state
  const [handoverWizardOpen, setHandoverWizardOpen] = useState(false);
  const [handoverIntent, setHandoverIntent] = useState<
    "opening_reconciliation" | "shift_handover" | "manual"
  >("manual");
  const [targetScopeForModal, setTargetScopeForModal] = useState<StationTargetScope>("both");
  const [initialIncomingStaffId, setInitialIncomingStaffId] = useState("");
  const [modalSeed, setModalSeed] = useState(0);

  // Advisory dismissal (non-blocking advisories only; mandatory custody blocks stay sticky)
  const [dismissedAdvisoryKey, setDismissedAdvisoryKey] = useState<string | null>(null);
  const autoPromptedKeysRef = useRef<Set<string>>(new Set());
  const snapshotSequence = useRef(0);
  const dutySequence = useRef(0);
  const dayCloseKeyRef = useRef<PinnedAttemptState | null>(null);

  // Day Close Wizard state
  const [activeCashSessionId, setActiveCashSessionId] = useState<string | null>(null);
  const [dayCloseWizardOpen, setDayCloseWizardOpen] = useState(false);
  const [dayCloseStep, setDayCloseStep] = useState<1 | 2 | 3>(1);
  const [dayCloseCashCount, setDayCloseCashCount] = useState("");
  const [dayCloseNotes, setDayCloseNotes] = useState("");
  const [queueAuditAvailable, setQueueAuditAvailable] = useState(false);
  const [queueAudit, setQueueAudit] = useState({
    inServiceCount: 0,
    unpaidCompletedCount: 0,
  });
  const [busy, setBusy] = useState(false);

  const [workstationOpenPath, setWorkstationOpenPath] = useState<string | null>(null);
  const workstationOpen =
    workstationOpenPath === pathname && !handoverWizardOpen && !dayCloseWizardOpen;

  const applyReadinessSnapshot = useCallback((next: FrontDeskReadinessEvaluation | null) => {
    if (!next) return;
    setReadiness(next);
    setIntakeOperator(next.stations.intake.activeStaffName ?? null);
    setCashierOperator(next.stations.cashier.activeStaffName ?? null);
    setActiveCashSessionId(next.activeCashSession?.id ?? null);
  }, []);

  const loadOperationalSnapshot = useCallback(async () => {
    const request = ++snapshotSequence.current;
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const [bookingsRes, cashSessionRes] = await Promise.all([
      supabase
        .from("bookings")
        .select("id, status, booking_progress_status, payment_status")
        .eq("branch_id", branchId)
        .eq("booking_date", today),
      supabase
        .from("cash_sessions")
        .select("id, business_date, status")
        .eq("branch_id", branchId)
        .eq("status", "open")
        .order("opened_at", { ascending: false })
        .limit(10),
    ]);
    if (request !== snapshotSequence.current) return;
    setQueueAuditAvailable(!bookingsRes.error && Array.isArray(bookingsRes.data));
    const bList = bookingsRes.data ?? [];
    setQueueAudit({
      inServiceCount: bList.filter((b) => b.booking_progress_status === "session_started").length,
      unpaidCompletedCount: bList.filter(
        (b) =>
          (b.booking_progress_status === "completed" || b.status === "completed") &&
          b.payment_status !== "paid"
      ).length,
    });
    const openDrawers = (cashSessionRes.data ?? []) as Array<{
      id: string;
      business_date?: string | null;
    }>;
    const openDrawer =
      openDrawers.find((d) => !d.business_date || d.business_date >= today) ?? null;
    if (openDrawer) {
      setActiveCashSessionId(openDrawer.id);
    }
  }, [branchId, supabase]);

  const evaluateLiveDutySignals = useCallback(
    async (stationOverride?: StationRole): Promise<FrontDeskReadinessEvaluation | null> => {
      if (typeof fetch !== "function") return null;
      const request = ++dutySequence.current;
      const stationParam = stationOverride ?? thisPcStation;
      let res: LiveStationDutySignalsResponse | null = null;
      try {
        const response = await fetch(
          `/api/crm/station-duty?branchId=${encodeURIComponent(branchId)}&preferredStation=${encodeURIComponent(stationParam)}`,
          { cache: "no-store" }
        );
        if (!response.ok) return null;
        const parsed = (await response.json()) as Partial<LiveStationDutySignalsResponse>;
        if (!parsed.ok || !parsed.signal) return null;
        res = parsed as LiveStationDutySignalsResponse;
      } catch {
        return null;
      }

      if (request !== dutySequence.current) return null;

      if (res.readiness) {
        applyReadinessSnapshot(res.readiness);

        if (res.readiness.autoPrompt && res.readiness.requiredAction !== "none") {
          const promptKey = `${branchId}:${res.readiness.businessDate}:${res.readiness.dutySessionKey ?? "anon"}:${res.readiness.requiredAction}:${stationParam}`;
          if (!autoPromptedKeysRef.current.has(promptKey)) {
            autoPromptedKeysRef.current.add(promptKey);
            setHandoverIntent(res.readiness.requiredAction);
            setTargetScopeForModal(
              res.readiness.defaultTargetRoles.length === 2
                ? "both"
                : (res.readiness.defaultTargetRoles[0] ?? stationParam)
            );
            setInitialIncomingStaffId("");
            setModalSeed((n) => n + 1);
            setHandoverWizardOpen(true);
          }
        }
        return res.readiness;
      }

      if (res.activeCashSession?.custodianName) {
        setCashierOperator(res.activeCashSession.custodianName);
        setActiveCashSessionId(res.activeCashSession.id);
      } else {
        setActiveCashSessionId(null);
      }
      return null;
    },
    [applyReadinessSnapshot, branchId, thisPcStation]
  );

  // Coalesce realtime bursts without delaying explicit operator actions.
  useEffect(() => {
    purgeLegacyStationOperatorCache();
    let pendingAudit = false;
    let pendingDuty = false;
    const refresh = createCoalescedRefresh(async () => {
      const audit = pendingAudit;
      const duty = pendingDuty;
      pendingAudit = false;
      pendingDuty = false;
      await Promise.allSettled([
        ...(audit ? [loadOperationalSnapshot()] : []),
        ...(duty ? [evaluateLiveDutySignals()] : []),
      ]);
    });

    const queue = (audit: boolean, duty: boolean, immediate = false) => {
      pendingAudit ||= audit;
      pendingDuty ||= duty;
      refresh.request(immediate);
    };
    const syncAll = () => queue(true, true);
    queue(true, true, true);

    const onExternalRefresh = (event: Event) => {
      const detail = (event as CustomEvent<{ source?: string }>).detail;
      if (detail?.source === "station-control-bar") return;
      syncAll();
    };
    window.addEventListener(STATION_ASSIGNMENT_CHANGED_EVENT, onExternalRefresh);

    const channel = supabase.channel(`crm-shift-handover-${branchId}`);
    const subscribeStatus = (status: string) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        syncAll();
      }
    };

    const firstSub = channel.on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "crm_station_assignments",
        filter: `branch_id=eq.${branchId}`,
      },
      syncAll
    );

    if (typeof (firstSub as { on?: unknown }).on === "function") {
      (firstSub as typeof channel)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "staff_shift_checkins",
            filter: `branch_id=eq.${branchId}`,
          },
          syncAll
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "cash_sessions",
            filter: `branch_id=eq.${branchId}`,
          },
          syncAll
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "daily_cash_reconciliations",
            filter: `branch_id=eq.${branchId}`,
          },
          syncAll
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "schedule_overrides",
          },
          () => queue(false, true)
        )
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "financial_transactions",
            filter: `branch_id=eq.${branchId}`,
          },
          () => queue(true, false)
        )
        .subscribe(subscribeStatus);
    } else {
      firstSub.subscribe(subscribeStatus);
    }

    return () => {
      refresh.dispose();
      window.removeEventListener(STATION_ASSIGNMENT_CHANGED_EVENT, onExternalRefresh);
      void supabase.removeChannel(channel);
    };
  }, [branchId, evaluateLiveDutySignals, loadOperationalSnapshot, supabase]);

  // Switch local terminal hardware role preference ONLY; never claims server ownership without acceptance
  const handleSelectTerminalRole = async (stationRole: StationRole) => {
    setThisPcStation(stationRole);
    try {
      window.localStorage.setItem(PC_STATION_ROLE_STORAGE_KEY, stationRole);
    } catch {
      // ignore storage errors
    }
    const updated = await evaluateLiveDutySignals(stationRole);
    toast.info(
      stationRole === "intake"
        ? "Terminal preference set to PC 1 · Intake."
        : "Terminal preference set to PC 2 · Cashier."
    );
    if (updated?.autoPrompt && updated.requiredAction !== "none") {
      setHandoverIntent(updated.requiredAction);
      setTargetScopeForModal(stationRole);
      setInitialIncomingStaffId("");
      setModalSeed((n) => n + 1);
      setHandoverWizardOpen(true);
    }
  };

  const openManualHandoverModal = (preselectedIncomingId = "") => {
    const resolvedIntent =
      readiness?.requiredAction && readiness.requiredAction !== "none"
        ? readiness.requiredAction
        : "manual";
    setHandoverIntent(resolvedIntent);
    setTargetScopeForModal(
      resolvedIntent === "opening_reconciliation" && readiness?.canOperateSoleDualDuty
        ? "both"
        : thisPcStation
    );
    setInitialIncomingStaffId(preselectedIncomingId);
    setModalSeed((n) => n + 1);
    setWorkstationOpenPath(null);
    void loadOperationalSnapshot();
    void evaluateLiveDutySignals();
    setHandoverWizardOpen(true);
  };

  const handleModalAccepted = (updatedReadiness: FrontDeskReadinessEvaluation | null) => {
    dutySequence.current += 1;
    if (updatedReadiness) {
      applyReadinessSnapshot(updatedReadiness);
      notifyStationAssignmentChanged({
        branchId,
        businessDate: updatedReadiness.businessDate,
        intakeStaffName: updatedReadiness.stations.intake.activeStaffName,
        cashierStaffName: updatedReadiness.stations.cashier.activeStaffName,
        source: "station-control-bar",
      });
    } else {
      void evaluateLiveDutySignals();
      notifyStationAssignmentChanged({ branchId, source: "station-control-bar" });
    }
    notifyBookingsChanged();
    router.refresh();
  };

  const handleCompleteDayCloseWizard = async () => {
    setBusy(true);
    try {
      const businessDate =
        readiness?.businessDate ??
        new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

      let counted: number | null = null;
      if (activeCashSessionId) {
        const parsedCount = Number(dayCloseCashCount);
        if (dayCloseCashCount.trim() === "" || !Number.isFinite(parsedCount) || parsedCount < 0) {
          toast.error("Enter a valid non-negative physical closing cash count.");
          return;
        }
        counted = parsedCount;
      }

      const closeKey = resolvePinnedIdempotencyKey(dayCloseKeyRef, "station_day_close", {
        branchId,
        businessDate,
        sessionId: activeCashSessionId,
        countedCash: counted,
        closingNote: dayCloseNotes.trim() || null,
      });

      const response = await fetch("/api/crm/station-handover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "day_close",
          branchId,
          businessDate,
          cashSessionId: activeCashSessionId,
          countedCash: counted,
          closingNote: dayCloseNotes.trim() || null,
          preferredStationRole: thisPcStation,
          idempotencyKey: closeKey,
        }),
      });

      const result = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        readiness?: FrontDeskReadinessEvaluation | null;
      } | null;

      if (!response.ok || !result?.ok) {
        toast.error(result?.error ?? "Unable to complete Day Close.");
        return;
      }

      clearPinnedIdempotencyKey(dayCloseKeyRef);
      if (result.readiness) {
        applyReadinessSnapshot(result.readiness);
      }
      setDayCloseWizardOpen(false);
      notifyStationAssignmentChanged({
        branchId,
        businessDate,
        intakeStaffName: null,
        cashierStaffName: null,
      });
      notifyBookingsChanged();
      toast.success(
        activeCashSessionId
          ? "Cash drawer closed and stations signed off. Review daily reconciliation next."
          : "Stations signed off cleanly. Proceed to daily reconciliation."
      );
      router.push("/crm/reconciliation");
    } finally {
      setBusy(false);
    }
  };

  const lockControl = (
    <button
      type="button"
      onClick={() => {
        window.sessionStorage.setItem("cradlehub:workspace_soft_locked", "1");
        window.dispatchEvent(new KeyboardEvent("keydown", { altKey: true, key: "l" }));
      }}
      title="Lock screen in-place (Alt+L) — preserves your current page"
      className="inline-flex h-7 items-center gap-1 rounded-full border border-[#E2DDD5] bg-white px-2.5 text-[11px] font-semibold text-[#5C5349] transition hover:border-[#C9C1B6] hover:bg-[#FAF8F5] hover:text-[#1E1916]"
    >
      <Lock className="size-3 shrink-0" />
      <span className="hidden 2xl:inline">Lock</span>
    </button>
  );

  const primaryAdvisory = readiness?.primaryAdvisory ?? null;
  const advisoryKey = primaryAdvisory
    ? `${primaryAdvisory.kind}:${primaryAdvisory.staffId ?? ""}:${readiness?.businessDate ?? ""}`
    : null;
  const showAdvisory = Boolean(
    primaryAdvisory &&
      (primaryAdvisory.blocking || dismissedAdvisoryKey !== advisoryKey)
  );
  const hasWorkstationAdvisory = Boolean(
    primaryAdvisory && primaryAdvisory.kind !== "handover_completed" && showAdvisory
  );

  const stationRoleSwitch = (
    <div
      role="group"
      aria-label="Active PC Station Role"
      className={
        header
          ? "inline-flex items-center gap-0.5 rounded-full border border-[#E2DDD5] bg-[#F7F4EF] p-0.5"
          : "grid w-full grid-cols-2 gap-1 rounded-lg border border-[#E2DDD5] bg-[#F7F4EF] p-1"
      }
    >
      <button
        type="button"
        aria-pressed={thisPcStation === "intake"}
        onClick={() => void handleSelectTerminalRole("intake")}
        className={
          header
            ? `inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-bold tracking-tight transition ${
                thisPcStation === "intake"
                  ? "bg-[#164B36] text-white shadow-2xs"
                  : "text-[#5C5349] hover:text-[#1E1916]"
              }`
            : `flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-2 text-[11px] font-bold tracking-tight transition ${
                thisPcStation === "intake"
                  ? "bg-[#164B36] text-white shadow-2xs"
                  : "text-[#5C5349] hover:text-[#1E1916]"
              }`
        }
        title="Set terminal view as PC 1: Cradle Intake (Walk-ins, Bookings & Session Tracking)"
      >
        <Monitor className="size-3 shrink-0" />
        <span>PC 1 · Intake</span>
      </button>
      <button
        type="button"
        aria-pressed={thisPcStation === "cashier"}
        onClick={() => void handleSelectTerminalRole("cashier")}
        className={
          header
            ? `inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-bold tracking-tight transition ${
                thisPcStation === "cashier"
                  ? "bg-[#164B36] text-white shadow-2xs"
                  : "text-[#5C5349] hover:text-[#1E1916]"
              }`
            : `flex min-w-0 items-center justify-center gap-1 rounded-md px-1.5 py-2 text-[11px] font-bold tracking-tight transition ${
                thisPcStation === "cashier"
                  ? "bg-[#164B36] text-white shadow-2xs"
                  : "text-[#5C5349] hover:text-[#1E1916]"
              }`
        }
        title="Set terminal view as PC 2: Cashier Station (Payments, Drawer, Boutique POS & Ledger)"
      >
        <Banknote className="size-3 shrink-0" />
        <span>PC 2 · Cashier</span>
      </button>
    </div>
  );

  const stationPanel = (
    <section
      data-cradle-workstation-panel
      aria-label="Front desk workstation"
      className={
        header
          ? "min-w-0 space-y-3 bg-white"
          : "min-w-0 space-y-2 rounded-xl border border-[#E6DFD5] bg-[#FAF8F5] p-3"
      }
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className={
            header ? "text-sm font-semibold text-[#26382E]" : "text-xs font-semibold text-[#493F37]"
          }
        >
          Workstation
        </span>

        {!lockHeader ? lockControl : null}
      </div>

      {!header ? stationRoleSwitch : null}

      <div className="space-y-2">
        <div className="grid min-w-0 gap-2 rounded-lg border border-[#E6DFD5] bg-[#FAF8F5] p-2.5 text-[11px] text-[#3A322B]">
          <span className="flex min-w-0 flex-wrap items-center gap-1">
            <span
              className={`size-1.5 shrink-0 rounded-full ${
                intakeOperator ? "bg-emerald-600" : "bg-stone-400"
              }`}
            />
            <span className="text-[#786D61]">Intake:</span>
            <strong
              data-testid="station-intake-operator"
              className={`min-w-0 break-words font-bold ${
                intakeOperator ? "text-[#164B36]" : "text-[#786D61]"
              }`}
            >
              {intakeOperator ?? "Unassigned"}
            </strong>
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-1">
            <span
              className={`size-1.5 shrink-0 rounded-full ${
                cashierOperator ? "bg-blue-600" : "bg-stone-400"
              }`}
            />
            <span className="text-[#786D61]">Cashier:</span>
            <strong
              data-testid="station-cashier-operator"
              className={`min-w-0 break-words font-bold ${
                cashierOperator ? "text-[#164B36]" : "text-[#786D61]"
              }`}
            >
              {cashierOperator ?? "Unassigned"}
            </strong>
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => openManualHandoverModal("")}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[#D8E5DD] bg-[#F3F8F5] px-2.5 text-[11px] font-bold text-[#164B36] transition hover:border-[#164B36]/40 hover:bg-[#E5F1EA]"
            title="Open 3-step Station & Shift Handover Wizard"
          >
            <ArrowLeftRight className="size-3 shrink-0" />
            <span>Handover</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void loadOperationalSnapshot();
              setDayCloseStep(1);
              setWorkstationOpenPath(null);
              setDayCloseWizardOpen(true);
            }}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-amber-300/80 bg-amber-50/90 px-2.5 text-[11px] font-bold text-amber-950 transition hover:border-amber-400 hover:bg-amber-100/90"
            title="Open End-of-Day Close & Drawer Sign-Off Wizard"
          >
            <ClipboardCheck className="size-3 shrink-0 text-amber-800" />
            <span>Day Close</span>
          </button>
        </div>
      </div>

      {primaryAdvisory && showAdvisory && primaryAdvisory.kind !== "handover_completed" ? (
        <div
          role={primaryAdvisory.blocking ? "alert" : "status"}
          className={
            header
              ? "mt-2 grid min-w-0 gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-950"
              : "fixed left-1/2 top-[58px] z-40 flex w-[min(92vw,760px)] -translate-x-1/2 flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50/95 px-4 py-2.5 text-xs text-amber-950 shadow-lg backdrop-blur-xs"
          }
        >
          <div className="flex items-center gap-2">
            {primaryAdvisory.kind === "incoming_not_clocked_in" ? (
              <ShieldAlert className="size-4 shrink-0 text-amber-700" />
            ) : primaryAdvisory.kind === "incoming_late" || primaryAdvisory.kind === "incoming_absent" ? (
              <Clock className="size-4 shrink-0 text-amber-700" />
            ) : (
              <AlertTriangle className="size-4 shrink-0 text-amber-700" />
            )}
            <span>
              <strong>{primaryAdvisory.title}:</strong> {primaryAdvisory.message}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                openManualHandoverModal(
                  primaryAdvisory.kind === "incoming_available" && primaryAdvisory.staffId
                    ? primaryAdvisory.staffId
                    : ""
                )
              }
              className="rounded-lg bg-[#164B36] px-3 py-1 font-bold text-white hover:bg-[#113A2A]"
            >
              {readiness?.requiredAction === "opening_reconciliation"
                ? "Open Desk"
                : "Review Handover"}
            </button>
            {!primaryAdvisory.blocking && advisoryKey ? (
              <button
                type="button"
                onClick={() => setDismissedAdvisoryKey(advisoryKey)}
                className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-[11px] font-semibold text-amber-900"
              >
                Dismiss
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );

  const controls = header ? (
    <>
      <style>{`
      [data-testid="workspace-sidebar"]:has(
        #crm-station-header [data-cradle-workstation-trigger]
      ) > [data-cradle-workspace-identity] {
        display: none;
      }

      #crm-station-header {
        margin: 10px 12px 12px;
      }

      [data-cradle-workstation-trigger] {
        min-height: 58px;
      }
    `}</style>

      {!lockHeader && header ? (
        <div className="mb-1 flex items-center justify-between gap-2">
          {stationRoleSwitch}
          {lockControl}
        </div>
      ) : null}

      <Popover
        open={workstationOpen}
        onOpenChange={(nextOpen) => setWorkstationOpenPath(nextOpen ? pathname : null)}
      >
        <PopoverTrigger
          type="button"
          data-cradle-workstation-trigger
          className="flex w-full min-w-0 items-center gap-2.5 rounded-xl border border-white/10 bg-[#343129] px-3 py-2.5 text-left transition hover:bg-[#403C34] focus-visible:outline-2 focus-visible:outline-emerald-400"
          aria-label={
            "Workstation controls: " +
            (thisPcStation === "intake" ? "PC1 Intake" : "PC2 Cashier") +
            (hasWorkstationAdvisory ? ", handover advisory available" : "")
          }
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white/10 text-[#D8E7DC]">
            <Monitor className="size-4" aria-hidden="true" />
          </span>

          <span className="min-w-0 flex-1">
            <span className="block text-xs font-semibold text-white">
              {thisPcStation === "intake" ? "PC1 · Intake" : "PC2 · Cashier"}
            </span>

            <span className="mt-1 block truncate text-[10px] text-[#B9B6AA]">
              {(thisPcStation === "intake" ? intakeOperator : cashierOperator) ?? "Unassigned"} ·{" "}
              Front Desk
            </span>
          </span>

          {hasWorkstationAdvisory ? (
            <span
              title="Handover advisory available"
              className="size-2 shrink-0 rounded-full bg-amber-400"
              aria-hidden="true"
            />
          ) : null}

          <ChevronRight className="size-3.5 shrink-0 text-[#C6C1B6]" aria-hidden="true" />
        </PopoverTrigger>

        <PopoverContent
          side="right"
          align="start"
          sideOffset={12}
          className="rounded-2xl border border-[#E5E1D9] bg-white p-4 shadow-xl"
          style={{
            width: "min(340px, calc(100vw - 24px))",
            maxHeight: "min(75dvh, 600px)",
            overflowY: "auto",
          }}
        >
          <div className="border-b border-[#EDE9E2] pb-3">
            <PopoverTitle className="text-base font-semibold text-[#26382E]">
              Front desk operations
            </PopoverTitle>

            <p className="mt-1 text-xs text-[#81796E]">{branchName}</p>
          </div>

          {stationPanel}
        </PopoverContent>
      </Popover>
    </>
  ) : (
    stationPanel
  );

  const floatingControls = (
    <>
      <StationHandoverModal
        key={`${handoverIntent}-${targetScopeForModal}-${modalSeed}`}
        open={handoverWizardOpen}
        onOpenChange={setHandoverWizardOpen}
        branchId={branchId}
        branchName={branchName}
        currentStaffId={currentStaffId ?? null}
        currentStaffName={currentStaffName}
        currentRole={canonicalizeSystemRole(role)}
        readiness={readiness}
        preferredStation={thisPcStation}
        intent={handoverIntent}
        initialTargetScope={targetScopeForModal}
        initialIncomingStaffId={initialIncomingStaffId}
        onAccepted={handleModalAccepted}
        onRefreshReadiness={() => evaluateLiveDutySignals()}
        onOpenFullCashAudit={(sessionId) => {
          router.push(`/crm/cash-flow?handover=${encodeURIComponent(sessionId)}`);
        }}
      />

      {dayCloseWizardOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-[#E5DED5] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#EFEAE4] bg-[#FAF8F5] px-5 py-4">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800">
                  End-of-Day Wizard · Step {dayCloseStep} of 3
                </span>
                <h3 className="text-base font-bold text-[#1E1916]">
                  Branch Day Close & Station Sign-Off
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDayCloseWizardOpen(false)}
                className="rounded-lg p-1 text-[#786D61] hover:bg-[#EFEAE4]"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="space-y-4 p-5 text-xs">
              {dayCloseStep === 1 ? (
                <>
                  <p className="text-[#5C5349]">
                    <strong>Step 1 — Unresolved Sessions & Unpaid Bookings Check:</strong> Ensure
                    all today&apos;s appointments are completed and settled before closing the day.
                  </p>
                  <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#EAE4DC] bg-[#FAF8F5] p-3.5">
                    <div>
                      <span className="text-[11px] text-[#786D61]">Still In-Service</span>
                      <p className="text-base font-extrabold text-[#1E1916]">
                        {queueAuditAvailable ? queueAudit.inServiceCount : "Unavailable"}
                      </p>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#786D61]">Unpaid Completed Sessions</span>
                      <p className="text-base font-extrabold text-rose-700">
                        {queueAuditAvailable ? queueAudit.unpaidCompletedCount : "Unavailable"}
                      </p>
                    </div>
                  </div>
                  {!queueAuditAvailable ? (
                    <div
                      role="alert"
                      className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-950"
                    >
                      <p className="font-semibold">Operational review unavailable</p>
                      <button
                        type="button"
                        onClick={() => void loadOperationalSnapshot()}
                        className="mt-2 rounded-lg border border-amber-300 bg-white px-3 py-2 font-semibold"
                      >
                        Refresh operational review
                      </button>
                    </div>
                  ) : queueAudit.inServiceCount > 0 || queueAudit.unpaidCompletedCount > 0 ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-950">
                      There are still open or unpaid sessions today. Settle them before Day Close or
                      note any approved rollover in Step 2.
                    </div>
                  ) : (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 font-semibold text-emerald-950">
                      No active services or unpaid completed bookings remain open today.
                    </div>
                  )}
                </>
              ) : null}

              {dayCloseStep === 2 ? (
                <>
                  <p className="text-[#5C5349]">
                    <strong>Step 2 — Final Cash Drawer Count:</strong>{" "}
                    {activeCashSessionId
                      ? "Enter the physical closing cash count. Ledger totals and variance history are preserved."
                      : "No open cash drawer is active; record closing notes below."}
                  </p>
                  {activeCashSessionId ? (
                    <label className="block font-bold text-[#493F37]">
                      Final Physical Cash Count (PHP)
                      <input
                        type="number"
                        step="0.01"
                        value={dayCloseCashCount}
                        onChange={(e) => setDayCloseCashCount(e.target.value)}
                        placeholder="0.00"
                        className="mt-1 h-10 w-full rounded-xl border border-[#DCD4CA] bg-white px-3 text-sm font-bold"
                      />
                    </label>
                  ) : null}
                  <label className="block font-bold text-[#493F37]">
                    Closing Notes / Variance Explanation
                    <input
                      type="text"
                      value={dayCloseNotes}
                      onChange={(e) => setDayCloseNotes(e.target.value)}
                      placeholder="End of day remarks..."
                      className="mt-1 h-9 w-full rounded-xl border border-[#DCD4CA] bg-white px-3 text-xs"
                    />
                  </label>
                </>
              ) : null}

              {dayCloseStep === 3 ? (
                <>
                  <p className="text-[#5C5349]">
                    <strong>Step 3 — Close Drawer & Sign Off Stations:</strong> Preserves daily
                    revenue totals, cash movements, and opens the Daily Reconciliation sheet.
                  </p>
                  <div className="rounded-xl border border-[#EAE4DC] bg-[#FAF8F5] p-3.5 space-y-1.5">
                    <div className="flex justify-between">
                      <span>Intake Operator:</span>
                      <strong>{intakeOperator ?? "Unassigned"}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span>Cashier Operator:</span>
                      <strong>{cashierOperator ?? "Unassigned"}</strong>
                    </div>
                    {activeCashSessionId ? (
                      <div className="flex justify-between">
                        <span>Counted Closing Cash:</span>
                        <strong className="text-[#164B36]">
                          ₱
                          {Number(dayCloseCashCount || 0).toLocaleString("en-PH", {
                            minimumFractionDigits: 2,
                          })}
                        </strong>
                      </div>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>

            <div className="flex items-center justify-between border-t border-[#EFEAE4] bg-[#FAF8F5] px-5 py-3.5 text-xs">
              {dayCloseStep > 1 ? (
                <button
                  type="button"
                  onClick={() => setDayCloseStep((s) => (s === 3 ? 2 : 1))}
                  className="rounded-xl border border-[#DCD4CA] bg-white px-3.5 py-2 font-semibold text-[#5C5349]"
                >
                  Back
                </button>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-2">
                {dayCloseStep < 3 ? (
                  <button
                    type="button"
                    onClick={() => setDayCloseStep((s) => (s === 1 ? 2 : 3))}
                    className="inline-flex items-center gap-1 rounded-xl bg-[#164B36] px-4 py-2 font-bold text-white"
                  >
                    <span>Next Step</span>
                    <ChevronRight className="size-3.5" />
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleCompleteDayCloseWizard()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#164B36] px-4 py-2 font-bold text-white disabled:opacity-50"
                    >
                      <CheckCircle2 className="size-4" />
                      <span>
                        {busy
                          ? "Closing…"
                          : activeCashSessionId
                            ? "Close Drawer & Open Reconciliation"
                            : "Sign Off & Open Reconciliation"}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDayCloseWizardOpen(false);
                        router.push("/crm/reconciliation");
                      }}
                      className="rounded-xl border border-[#164B36] bg-white px-3 py-2 font-bold text-[#164B36]"
                    >
                      Open Reconciliation Sheet
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );

  return (
    <>
      {header ? createPortal(controls, header) : controls}

      {lockHeader
        ? createPortal(
            <div className="flex items-center gap-2">
              {stationRoleSwitch}
              {lockControl}
            </div>,
            lockHeader
          )
        : null}

      {header ? createPortal(floatingControls, document.body) : floatingControls}
    </>
  );
}
