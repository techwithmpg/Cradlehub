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
  ArrowLeftRight,
  Banknote,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Lock,
  Monitor,
  AlertTriangle,
  ChevronRight,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useHandoverCandidates } from "@/lib/cash-flow/use-handover-candidates";
import { notifyBookingsChanged } from "@/lib/bookings/bookings-client-events";
import { canonicalizeSystemRole } from "@/constants/staff";
import type { LiveHandoverSignal } from "@/lib/queries/front-desk-duty-contract";
import type { LiveStationDutySignalsResponse } from "@/app/api/crm/station-duty/route";
import {
  closeCashSessionAction,
  handoverCashSessionAction,
} from "@/lib/cash-flow/cash-flow-actions";
import {
  clearPinnedIdempotencyKey,
  resolvePinnedIdempotencyKey,
  type PinnedAttemptState,
} from "@/lib/idempotency/pinned-attempt";
import { Popover, PopoverTrigger, PopoverContent, PopoverTitle } from "@/components/ui/popover";

export type StationRole = "intake" | "cashier";

type ClockedInCrmStaff = {
  staffId: string;
  fullName: string;
  clockedInAt: string;
};

type LiveAdvisoryAlert = NonNullable<LiveHandoverSignal["recommendedAlert"]>;

const LOCAL_STATION_ROLE_KEY = "cradlehub:pc_station_role";
const LOCAL_STATION_ASSIGNMENTS_KEY = "cradlehub:branch_station_assignments";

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

  // PC's bound role ("intake" for PC 1 Cradle Intake, "cashier" for PC 2 Cashier)
  const [thisPcStation, setThisPcStation] = useState<StationRole>("intake");
  const [intakeOperator, setIntakeOperator] = useState<string>(currentStaffName);
  const [cashierOperator, setCashierOperator] = useState<string>(currentStaffName);

  // Shift Handover & Day Close Wizards
  const [handoverWizardOpen, setHandoverWizardOpen] = useState(false);
  const [handoverStep, setHandoverStep] = useState<1 | 2 | 3>(1);
  const [incomingClockInAlert, setIncomingClockInAlert] = useState<ClockedInCrmStaff | null>(null);
  const [liveAdvisoryAlert, setLiveAdvisoryAlert] = useState<LiveAdvisoryAlert | null>(null);
  const [dismissedAdvisoryKey, setDismissedAdvisoryKey] = useState<string | null>(null);
  const [targetStationForHandover, setTargetStationForHandover] = useState<StationRole | "both">(
    "both"
  );
  const [incomingStaffId, setIncomingStaffId] = useState("");
  const [drawerOpeningFloat, setDrawerOpeningFloat] = useState<number | null>(null);
  const [drawerCountedCash, setDrawerCountedCash] = useState<string>("");
  const [activeCashSessionId, setActiveCashSessionId] = useState<string | null>(null);
  const [activeCashCustodianId, setActiveCashCustodianId] = useState<string | null>(null);
  const [cashSnapshotAvailable, setCashSnapshotAvailable] = useState(false);
  const candidates = useHandoverCandidates(
    branchId,
    `${activeCashSessionId}:${activeCashCustodianId}`,
    handoverWizardOpen
  );
  const incomingStaffList = candidates.rows.filter(
    (staff) => targetStationForHandover === "intake" || staff.id !== activeCashCustodianId
  );
  const selectedIncomingStaff = incomingStaffList.find((staff) => staff.id === incomingStaffId);
  const incomingOperatorName = selectedIncomingStaff?.name ?? "";
  const [handoverNotes, setHandoverNotes] = useState("");
  const lastToastedSignalKeyRef = useRef<string | null>(null);
  const handoverKeyRef = useRef<PinnedAttemptState | null>(null);
  const handoverInFlight = useRef(false);
  const snapshotSequence = useRef(0);
  const dayCloseKeyRef = useRef<PinnedAttemptState | null>(null);
  const [queueAuditAvailable, setQueueAuditAvailable] = useState(false);

  const [queueAudit, setQueueAudit] = useState({
    inServiceCount: 0,
    waitingCount: 0,
    unpaidCompletedCount: 0,
    pendingConfirmationCount: 0,
  });

  // Day Close Wizard
  const [dayCloseWizardOpen, setDayCloseWizardOpen] = useState(false);
  const [dayCloseStep, setDayCloseStep] = useState<1 | 2 | 3>(1);
  const [dayCloseCashCount, setDayCloseCashCount] = useState("");
  const [dayCloseNotes, setDayCloseNotes] = useState("");
  const [busy, setBusy] = useState(false);

  // Load PC Station preference + active operators
  const loadStationState = useCallback(async () => {
    if (typeof window === "undefined") return;
    try {
      const savedPcRole = window.localStorage.getItem(LOCAL_STATION_ROLE_KEY) as StationRole | null;
      if (savedPcRole === "intake" || savedPcRole === "cashier") {
        setThisPcStation(savedPcRole);
      } else if (
        pathname.startsWith("/crm/cash-flow") ||
        pathname.startsWith("/crm/reconciliation")
      ) {
        setThisPcStation("cashier");
      }

      const localRaw = window.localStorage.getItem(`${LOCAL_STATION_ASSIGNMENTS_KEY}:${branchId}`);
      if (localRaw) {
        const parsed = JSON.parse(localRaw) as { intake?: string; cashier?: string };
        if (parsed.intake) setIntakeOperator(parsed.intake);
        if (parsed.cashier) setCashierOperator(parsed.cashier);
      }
    } catch {
      if (pathname.startsWith("/crm/cash-flow") || pathname.startsWith("/crm/reconciliation")) {
        setThisPcStation("cashier");
      }
    }
  }, [branchId, pathname]);

  // Load live operational counts & active cash drawer for Handover / Day Close wizards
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
        .select(
          "id, business_date, opening_float, opened_at, cash_drawer_account_id, current_custodian_id, opened_by"
        )
        .eq("branch_id", branchId)
        .eq("status", "open")
        .order("opened_at", { ascending: false })
        .limit(10),
    ]);
    if (request !== snapshotSequence.current) return;
    setCashSnapshotAvailable(!cashSessionRes.error && Array.isArray(cashSessionRes.data));

    setQueueAuditAvailable(!bookingsRes.error && Array.isArray(bookingsRes.data));

    const bList = bookingsRes.data ?? [];
    setQueueAudit({
      inServiceCount: bList.filter((b) => b.booking_progress_status === "session_started").length,
      waitingCount: bList.filter((b) => b.booking_progress_status === "checked_in").length,
      unpaidCompletedCount: bList.filter(
        (b) =>
          (b.booking_progress_status === "completed" || b.status === "completed") &&
          b.payment_status !== "paid"
      ).length,
      pendingConfirmationCount: bList.filter((b) =>
        ["pending", "pending_crm_confirmation"].includes(b.status)
      ).length,
    });

    const openDrawers = (cashSessionRes.data ?? []) as Array<{
      id: string;
      business_date?: string | null;
      opening_float: number | null;
      opened_at: string | null;
      cash_drawer_account_id: string | null;
      current_custodian_id: string | null;
      opened_by: string | null;
    }>;
    const openDrawer =
      openDrawers.find((d) => !d.business_date || d.business_date >= today) ?? null;
    if (openDrawer) {
      setActiveCashSessionId(openDrawer.id);
      setActiveCashCustodianId(openDrawer.current_custodian_id ?? openDrawer.opened_by ?? null);
      setDrawerOpeningFloat(Number(openDrawer.opening_float ?? 0));
    } else {
      setActiveCashSessionId(null);
      setActiveCashCustodianId(null);
      setDrawerOpeningFloat(null);
    }
  }, [branchId, supabase]);

  const evaluateLiveDutySignals = useCallback(async () => {
    if (typeof fetch !== "function") return;
    let res: LiveStationDutySignalsResponse | null = null;
    try {
      const response = await fetch(
        `/api/crm/station-duty?branchId=${encodeURIComponent(branchId)}`,
        { cache: "no-store" }
      );
      if (!response.ok) return;
      const parsed = (await response.json()) as Partial<LiveStationDutySignalsResponse>;
      if (!parsed.ok || !parsed.signal) return;
      res = parsed as LiveStationDutySignalsResponse;
    } catch {
      return;
    }

    if (res.activeCashSession) {
      const liveCustodianName = res.activeCashSession.custodianName ?? null;
      if (liveCustodianName) setCashierOperator(liveCustodianName);
      setActiveCashSessionId(res.activeCashSession.id);
      setActiveCashCustodianId(res.activeCashSession.custodianId);
    } else {
      setActiveCashSessionId(null);
      setActiveCashCustodianId(null);
    }

    const alert = res.signal.recommendedAlert;
    setLiveAdvisoryAlert(alert);

    if (alert?.kind === "incoming_clocked_in" && alert.staffId && alert.fullName) {
      const formattedTime = alert.checkedInAt
        ? new Date(alert.checkedInAt).toLocaleTimeString("en-PH", {
            hour: "numeric",
            minute: "2-digit",
          })
        : new Date().toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" });
      setIncomingClockInAlert({
        staffId: alert.staffId,
        fullName: alert.fullName,
        clockedInAt: formattedTime,
      });
      setIncomingStaffId(alert.staffId);
      const signalKey = `incoming:${alert.staffId}:${alert.checkedInAt ?? ""}`;
      if (lastToastedSignalKeyRef.current !== signalKey) {
        lastToastedSignalKeyRef.current = signalKey;
        toast.info(
          `Shift Change Detected: ${alert.fullName} is clocked in. Review & start Handover when ready.`
        );
      }
    } else if (!alert || alert.kind !== "incoming_clocked_in") {
      setIncomingClockInAlert(null);
    }
  }, [branchId]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      void loadStationState();
      void loadOperationalSnapshot();
      void evaluateLiveDutySignals();
    });
    const interval = window.setInterval(() => {
      if (!active || document.visibilityState !== "visible") return;
      void loadOperationalSnapshot();
      void evaluateLiveDutySignals();
    }, 60_000);
    const onFocus = () => {
      if (!active) return;
      void loadOperationalSnapshot();
      void evaluateLiveDutySignals();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [evaluateLiveDutySignals, loadOperationalSnapshot, loadStationState]);

  // Listen in realtime for CRM clock-ins, cash drawer custody changes, schedule overrides, and transactions
  useEffect(() => {
    const handleCheckinChange = async (payload: { new?: Record<string, unknown> }) => {
      const row = payload.new as {
        staff_id?: string;
        status?: string;
        checked_out_at?: string | null;
        checked_in_at?: string | null;
        is_test?: boolean | null;
      };
      if (!row?.staff_id || row.is_test || row.checked_out_at || row.status !== "checked_in") {
        void evaluateLiveDutySignals();
        return;
      }
      if (currentStaffId && row.staff_id === currentStaffId) {
        return;
      }

      const { data: staffRow } = await supabase
        .from("staff")
        .select("id, full_name, nickname, system_role")
        .eq("id", row.staff_id)
        .maybeSingle();

      if (
        staffRow &&
        ["crm", "manager", "store_manager", "assistant_manager"].includes(
          canonicalizeSystemRole(String(staffRow.system_role ?? ""))
        )
      ) {
        const incomingName = staffRow.nickname || staffRow.full_name;
        const isDifferentOperator = currentStaffId
          ? staffRow.id !== currentStaffId
          : incomingName !== currentStaffName;
        if (isDifferentOperator) {
          void loadOperationalSnapshot();
          void evaluateLiveDutySignals();
        }
      }
    };

    const channel = supabase.channel(`crm-shift-handover-${branchId}`);
    const firstSub = channel.on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "staff_shift_checkins",
        filter: `branch_id=eq.${branchId}`,
      },
      handleCheckinChange
    );

    const subscribeStatus = (status: string) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        void loadOperationalSnapshot();
        void evaluateLiveDutySignals();
      }
    };

    if (typeof (firstSub as { on?: unknown }).on === "function") {
      (firstSub as typeof channel)
        .on(
          "postgres_changes",
          {
            event: "UPDATE",
            schema: "public",
            table: "staff_shift_checkins",
            filter: `branch_id=eq.${branchId}`,
          },
          handleCheckinChange
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "cash_sessions",
            filter: `branch_id=eq.${branchId}`,
          },
          () => {
            void loadOperationalSnapshot();
            void evaluateLiveDutySignals();
          }
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "schedule_overrides",
          },
          () => {
            void evaluateLiveDutySignals();
          }
        )
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "financial_transactions",
            filter: `branch_id=eq.${branchId}`,
          },
          () => {
            void loadOperationalSnapshot();
          }
        )
        .subscribe(subscribeStatus);
    } else {
      firstSub.subscribe(subscribeStatus);
    }

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [
    branchId,
    currentStaffId,
    currentStaffName,
    evaluateLiveDutySignals,
    loadOperationalSnapshot,
    supabase,
  ]);

  const handleBindThisPc = async (stationRole: StationRole) => {
    setThisPcStation(stationRole);
    const nextIntake = stationRole === "intake" ? currentStaffName : intakeOperator;
    const nextCashier = stationRole === "cashier" ? currentStaffName : cashierOperator;
    if (stationRole === "intake") setIntakeOperator(currentStaffName);
    if (stationRole === "cashier") setCashierOperator(currentStaffName);

    try {
      window.localStorage.setItem(LOCAL_STATION_ROLE_KEY, stationRole);
      window.localStorage.setItem(
        `${LOCAL_STATION_ASSIGNMENTS_KEY}:${branchId}`,
        JSON.stringify({ intake: nextIntake, cashier: nextCashier })
      );
    } catch {
      // ignore storage restrictions
    }

    toast.success(
      stationRole === "intake"
        ? `This PC is now bound as PC 1 — Cradle Intake (${currentStaffName})`
        : `This PC is now bound as PC 2 — Cashier Station (${currentStaffName})`
    );
  };

  const handleCompleteHandoverWizard = async () => {
    if (busy || handoverInFlight.current || candidates.status !== "ready") return;
    if (targetStationForHandover !== "intake" && !cashSnapshotAvailable) {
      toast.error(
        "Cash session status could not be verified. Refresh the drawer before continuing."
      );
      return;
    }
    const incomingStaffMember = incomingStaffList.find((s) => s.id === incomingStaffId);
    if (!incomingStaffMember) {
      toast.error("Select an eligible, clocked-in incoming CRM operator.");
      return;
    }
    handoverInFlight.current = true;
    setBusy(true);
    try {
      const transfersCashCustody =
        Boolean(activeCashSessionId) &&
        (targetStationForHandover === "cashier" || targetStationForHandover === "both");
      if (transfersCashCustody && activeCashSessionId) {
        if (drawerCountedCash.trim() === "") {
          toast.error("Enter the physical cash count before transferring custody.");
          return;
        }
        const countedVal = Number(drawerCountedCash);
        if (!Number.isFinite(countedVal) || countedVal < 0) {
          toast.error(
            "Enter a valid non-negative physical cash count before transferring custody."
          );
          return;
        }
        if (activeCashCustodianId && incomingStaffMember.id === activeCashCustodianId) {
          toast.error(
            "Incoming custodian cannot be the same staff member already holding the drawer."
          );
          return;
        }
        const handoverKey = resolvePinnedIdempotencyKey(handoverKeyRef, "station_handover", {
          sessionId: activeCashSessionId,
          incomingCustodianId: incomingStaffMember.id,
          countedCash: countedVal,
          notes: handoverNotes.trim() || null,
        });
        const res = await handoverCashSessionAction({
          sessionId: activeCashSessionId,
          incomingCustodianId: incomingStaffMember.id,
          countedCash: countedVal,
          notes: handoverNotes.trim() || undefined,
          idempotencyKey: handoverKey,
        });
        if (!res.ok) {
          toast.error(res.error);
          candidates.refresh();
          return;
        }
        clearPinnedIdempotencyKey(handoverKeyRef);
      }

      const nextIntake =
        targetStationForHandover === "intake" || targetStationForHandover === "both"
          ? incomingOperatorName
          : intakeOperator;
      const nextCashier =
        targetStationForHandover === "cashier" || targetStationForHandover === "both"
          ? incomingOperatorName
          : cashierOperator;

      setIntakeOperator(nextIntake);
      setCashierOperator(nextCashier);

      try {
        window.localStorage.setItem(
          `${LOCAL_STATION_ASSIGNMENTS_KEY}:${branchId}`,
          JSON.stringify({ intake: nextIntake, cashier: nextCashier })
        );
      } catch {
        // ignore storage restrictions
      }

      setHandoverWizardOpen(false);
      setIncomingClockInAlert(null);
      setHandoverStep(1);
      toast.success(
        transfersCashCustody
          ? `Cash custody transferred to ${incomingOperatorName}. Local station display updated.`
          : `Local station display updated to ${incomingOperatorName}. Shared duty confirmation is not yet available.`
      );
      void loadOperationalSnapshot();
      notifyBookingsChanged();
    } catch {
      toast.error(
        "The handover could not be confirmed. Refresh the drawer to verify custody before retrying with the same details."
      );
      candidates.refresh();
    } finally {
      handoverInFlight.current = false;
      setBusy(false);
    }
  };

  const handleCompleteDayCloseWizard = async () => {
    setBusy(true);
    try {
      if (activeCashSessionId) {
        const counted = Number(dayCloseCashCount);
        if (dayCloseCashCount === "" || !Number.isFinite(counted) || counted < 0) {
          toast.error("Enter a valid non-negative physical closing cash count.");
          return;
        }
        const closeKey = resolvePinnedIdempotencyKey(dayCloseKeyRef, "station_day_close", {
          sessionId: activeCashSessionId,
          countedCash: counted,
          closingNote: dayCloseNotes.trim() || null,
        });
        const res = await closeCashSessionAction({
          sessionId: activeCashSessionId,
          countedCash: counted,
          closingNote: dayCloseNotes.trim() || undefined,
          idempotencyKey: closeKey,
        });
        if (!res.ok) {
          toast.error(res.error);
          return;
        }
        clearPinnedIdempotencyKey(dayCloseKeyRef);
      }
      setDayCloseWizardOpen(false);
      if (activeCashSessionId) {
        toast.success("Cash drawer closed. Review and submit the daily reconciliation next.");
      } else {
        toast.info(
          "No drawer closure was performed. Verify drawer status and continue to reconciliation."
        );
      }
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

  const [workstationOpenPath, setWorkstationOpenPath] = useState<string | null>(null);

  const workstationOpen =
    workstationOpenPath === pathname && !handoverWizardOpen && !dayCloseWizardOpen;

  const hasWorkstationAdvisory = Boolean(
    incomingClockInAlert ||
    (liveAdvisoryAlert &&
      (liveAdvisoryAlert.kind === "incoming_late" ||
        liveAdvisoryAlert.kind === "shift_ended_open_drawer") &&
      dismissedAdvisoryKey !== `${liveAdvisoryAlert.kind}:${liveAdvisoryAlert.staffId ?? ""}`)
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
        onClick={() => void handleBindThisPc("intake")}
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
        title="Bind this PC as PC 1: Cradle Intake (Walk-ins, Bookings & Session Tracking)"
      >
        <Monitor className="size-3 shrink-0" />
        <span>PC 1 · Intake</span>
      </button>
      <button
        type="button"
        aria-pressed={thisPcStation === "cashier"}
        onClick={() => void handleBindThisPc("cashier")}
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
        title="Bind this PC as PC 2: Cashier Station (Payments, Drawer, Boutique POS & Ledger)"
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
        <div className="space-y-2">
          <div className="grid min-w-0 gap-2 rounded-lg border border-[#E6DFD5] bg-[#FAF8F5] p-2.5 text-[11px] text-[#3A322B]">
            <span className="flex min-w-0 flex-wrap items-center gap-1">
              <span className="size-1.5 shrink-0 rounded-full bg-emerald-600" />
              <span className="text-[#786D61]">Intake:</span>
              <strong className="min-w-0 break-words font-bold text-[#164B36]">
                {intakeOperator}
              </strong>
            </span>
            <span className="hidden" aria-hidden="true" />
            <span className="flex min-w-0 flex-wrap items-center gap-1">
              <span className="size-1.5 shrink-0 rounded-full bg-blue-600" />
              <span className="text-[#786D61]">Cashier:</span>
              <strong className="min-w-0 break-words font-bold text-[#164B36]">
                {cashierOperator}
              </strong>
            </span>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                setDrawerCountedCash("");
                setIncomingStaffId("");
                void loadOperationalSnapshot();
                setHandoverStep(1);
                setWorkstationOpenPath(null);
                setHandoverWizardOpen(true);
              }}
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
      </div>

      {incomingClockInAlert ? (
        <div
          className={
            header
              ? "mt-2 grid min-w-0 gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-950"
              : "fixed left-1/2 top-[58px] z-40 flex w-[min(92vw,760px)] -translate-x-1/2 flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50/95 px-4 py-2.5 text-xs text-amber-950 shadow-lg backdrop-blur-xs"
          }
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0 text-amber-700" />
            <span>
              <strong>Shift Change Detected:</strong>{" "}
              <strong>{incomingClockInAlert.fullName}</strong> clocked in at{" "}
              {incomingClockInAlert.clockedInAt}. Transfer station custody when ready.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDrawerCountedCash("");
                setIncomingStaffId(incomingClockInAlert.staffId);
                setHandoverStep(1);
                setWorkstationOpenPath(null);
                setHandoverWizardOpen(true);
              }}
              className="rounded-lg bg-[#164B36] px-3 py-1 font-bold text-white hover:bg-[#113A2A]"
            >
              Start Handover
            </button>
            <button
              type="button"
              onClick={() => setIncomingClockInAlert(null)}
              className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-[11px] font-semibold text-amber-900"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : liveAdvisoryAlert &&
        (liveAdvisoryAlert.kind === "incoming_late" ||
          liveAdvisoryAlert.kind === "shift_ended_open_drawer") &&
        dismissedAdvisoryKey !== `${liveAdvisoryAlert.kind}:${liveAdvisoryAlert.staffId ?? ""}` ? (
        <div
          className={
            header
              ? "mt-2 grid min-w-0 gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-950"
              : "fixed left-1/2 top-[58px] z-40 flex w-[min(92vw,760px)] -translate-x-1/2 flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50/95 px-4 py-2.5 text-xs text-amber-950 shadow-lg backdrop-blur-xs"
          }
        >
          <div className="flex items-center gap-2">
            <Clock className="size-4 shrink-0 text-amber-700" />
            <span>
              <strong>Handover Advisory:</strong> {liveAdvisoryAlert.message}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDrawerCountedCash("");
                if (liveAdvisoryAlert.staffId && liveAdvisoryAlert.fullName) {
                  setIncomingStaffId(liveAdvisoryAlert.staffId);
                }
                setHandoverStep(1);
                setWorkstationOpenPath(null);
                setHandoverWizardOpen(true);
              }}
              className="rounded-lg bg-[#164B36] px-3 py-1 font-bold text-white hover:bg-[#113A2A]"
            >
              Review Queue / Handover
            </button>
            <button
              type="button"
              onClick={() =>
                setDismissedAdvisoryKey(
                  `${liveAdvisoryAlert.kind}:${liveAdvisoryAlert.staffId ?? ""}`
                )
              }
              className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-[11px] font-semibold text-amber-900"
            >
              Dismiss
            </button>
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

            <span className="mt-1 block text-[10px] text-[#B9B6AA]">Front Desk Workspace</span>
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
      {handoverWizardOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-[#E5DED5] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#EFEAE4] bg-[#FAF8F5] px-5 py-4">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#164B36]">
                  Step {handoverStep} of 3 · {branchName}
                </span>
                <h3 className="text-base font-bold text-[#1E1916]">
                  CRM Station & Shift Handover Wizard
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setHandoverWizardOpen(false)}
                className="rounded-lg p-1 text-[#786D61] hover:bg-[#EFEAE4]"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="space-y-4 p-5 text-xs">
              {handoverStep === 1 ? (
                <>
                  <p className="text-[#5C5349]">
                    <strong>Step 1 — Select Station & Audit Active Floor Queue:</strong> Review live
                    sessions before transferring station responsibility.
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        ["both", "Both Stations"],
                        ["intake", "PC 1: Intake Only"],
                        ["cashier", "PC 2: Cashier Only"],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setTargetStationForHandover(key)}
                        className={`rounded-xl border p-2.5 text-center font-bold transition ${
                          targetStationForHandover === key
                            ? "border-[#164B36] bg-[#EAF5EE] text-[#164B36]"
                            : "border-[#E5DED5] bg-white text-[#5C5349]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#EAE4DC] bg-[#FAF8F5] p-3.5">
                    <div>
                      <span className="text-[11px] text-[#786D61]">In-Service Sessions</span>
                      <p className="text-base font-extrabold text-[#1E1916]">
                        {queueAuditAvailable ? queueAudit.inServiceCount : "Unavailable"}
                      </p>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#786D61]">Checked-In / Waiting</span>
                      <p className="text-base font-extrabold text-[#1E1916]">
                        {queueAuditAvailable ? queueAudit.waitingCount : "Unavailable"}
                      </p>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#786D61]">Unpaid Completed</span>
                      <p className="text-base font-extrabold text-amber-800">
                        {queueAuditAvailable ? queueAudit.unpaidCompletedCount : "Unavailable"}
                      </p>
                    </div>
                    <div>
                      <span className="text-[11px] text-[#786D61]">Pending Online Requests</span>
                      <p className="text-base font-extrabold text-[#164B36]">
                        {queueAuditAvailable ? queueAudit.pendingConfirmationCount : "Unavailable"}
                      </p>
                    </div>
                  </div>
                </>
              ) : null}

              {handoverStep === 2 ? (
                <>
                  {targetStationForHandover === "intake" ? (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-950">
                      <p className="font-bold">Intake operational handover</p>
                      <p className="mt-1">
                        No cash custody transfer is required. Review outstanding customers and leave
                        any necessary instructions below.
                      </p>
                    </div>
                  ) : (
                    <>
                      <p className="text-[#5C5349]">
                        <strong>Step 2 — Cash Drawer & Pending Collections Check:</strong> Confirm
                        drawer cash before handing over custody.
                      </p>
                      <div className="rounded-xl border border-[#EAE4DC] bg-[#FAF8F5] p-3.5 space-y-2">
                        <div className="flex justify-between">
                          <span className="text-[#6B5D52]">Outgoing Operator:</span>
                          <strong className="text-[#1E1916]">{currentStaffName}</strong>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#6B5D52]">Opening Float:</span>
                          <strong className="text-[#164B36]">
                            {drawerOpeningFloat === null
                              ? "Unavailable"
                              : `₱${drawerOpeningFloat.toLocaleString()}`}
                          </strong>
                        </div>
                      </div>
                      <p className="text-xs text-[#6B5D52]">
                        Check Cash Flow for the expected balance, then enter the cash physically
                        counted in the drawer.
                      </p>
                      <label className="block font-bold text-[#493F37]">
                        Physical Drawer Cash Counted (PHP)
                        <input
                          type="number"
                          step="0.01"
                          value={drawerCountedCash}
                          onChange={(e) => {
                            setDrawerCountedCash(e.target.value);
                          }}
                          className="mt-1 h-10 w-full rounded-xl border border-[#DCD4CA] bg-white px-3 text-sm font-bold"
                        />
                      </label>
                    </>
                  )}

                  <label className="block font-bold text-[#493F37]">
                    Shift Handover Notes (Optional)
                    <input
                      type="text"
                      value={handoverNotes}
                      onChange={(e) => setHandoverNotes(e.target.value)}
                      placeholder="Any special guest instructions or change notes..."
                      className="mt-1 h-9 w-full rounded-xl border border-[#DCD4CA] bg-white px-3 text-xs"
                    />
                  </label>
                </>
              ) : null}

              {handoverStep === 3 ? (
                <>
                  <p className="text-[#5C5349]">
                    <strong>Step 3 — Confirm Incoming CRM Operator:</strong> Select the clocked-in
                    staff member taking over duty.
                  </p>
                  <label className="block font-bold text-[#493F37]">
                    Incoming CRM Operator
                    <select
                      disabled={busy || candidates.status !== "ready"}
                      value={selectedIncomingStaff?.id ?? ""}
                      onChange={(e) => {
                        const match = incomingStaffList.find((st) => st.id === e.target.value);
                        setIncomingStaffId(match?.id ?? "");
                      }}
                      className="mt-1 h-10 w-full rounded-xl border border-[#DCD4CA] bg-white px-3 text-sm font-bold text-[#1E1916]"
                    >
                      <option value="">Select a clocked-in operator</option>
                      {incomingStaffList.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {candidates.status === "loading" ? (
                    <p role="status">Checking current shift and attendance…</p>
                  ) : candidates.status === "error" ? (
                    <p role="alert">{candidates.message}</p>
                  ) : incomingStaffList.length === 0 ? (
                    <p className="text-sm text-amber-800">
                      No eligible incoming cashier is currently clocked in for an active shift at
                      this branch.
                    </p>
                  ) : null}
                  <button
                    type="button"
                    disabled={busy || candidates.status === "loading"}
                    onClick={candidates.refresh}
                    className="text-xs underline"
                  >
                    Refresh eligibility
                  </button>

                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-950">
                    <p className="font-bold">
                      {targetStationForHandover === "intake"
                        ? "Review Intake Transfer"
                        : "Review Station Transfer"}
                    </p>
                    <p className="mt-0.5 text-[11px]">
                      {targetStationForHandover === "both"
                        ? "Both PC 1 (Cradle Intake) and PC 2 (Cashier)"
                        : targetStationForHandover === "intake"
                          ? "PC 1 (Cradle Intake)"
                          : "PC 2 (Cashier Station)"}{" "}
                      will now be recorded under <strong>{incomingOperatorName}</strong>.
                    </p>
                  </div>
                </>
              ) : null}
            </div>

            <div className="flex items-center justify-between border-t border-[#EFEAE4] bg-[#FAF8F5] px-5 py-3.5 text-xs">
              {handoverStep > 1 ? (
                <button
                  type="button"
                  onClick={() => setHandoverStep((s) => (s === 3 ? 2 : 1))}
                  className="rounded-xl border border-[#DCD4CA] bg-white px-3.5 py-2 font-semibold text-[#5C5349]"
                >
                  Back
                </button>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-2">
                {handoverStep < 3 ? (
                  <button
                    type="button"
                    onClick={() => setHandoverStep((s) => (s === 1 ? 2 : 3))}
                    className="inline-flex items-center gap-1 rounded-xl bg-[#164B36] px-4 py-2 font-bold text-white"
                  >
                    <span>Next Step</span>
                    <ChevronRight className="size-3.5" />
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={
                        busy ||
                        candidates.status !== "ready" ||
                        (targetStationForHandover !== "intake" && !cashSnapshotAvailable) ||
                        !incomingStaffList.some((s) => s.id === incomingStaffId) ||
                        (Boolean(activeCashSessionId) &&
                          targetStationForHandover !== "intake" &&
                          drawerCountedCash.trim() === "")
                      }
                      onClick={() => void handleCompleteHandoverWizard()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#164B36] px-4 py-2 font-bold text-white disabled:opacity-50"
                    >
                      <CheckCircle2 className="size-4" />
                      <span>{busy ? "Saving…" : "Complete Station Handover"}</span>
                    </button>
                    {activeCashSessionId ? (
                      <button
                        type="button"
                        onClick={() => {
                          setHandoverWizardOpen(false);
                          router.push(
                            `/crm/cash-flow?handover=${encodeURIComponent(activeCashSessionId)}`
                          );
                        }}
                        className="rounded-xl border border-[#164B36] bg-white px-3 py-2 font-bold text-[#164B36]"
                      >
                        Full Drawer Audit
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}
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

                      <p className="mt-1">
                        Refresh the outstanding booking counts before confirming today&apos;s
                        operational status.
                      </p>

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
                      There are still open or unpaid sessions today. You can settle them in Cradle
                      Intake / Cash Flow or document a rollover reason in Step 2.
                    </div>
                  ) : (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 font-semibold text-emerald-950">
                      No active services or unpaid completed bookings were found in the loaded
                      review.
                    </div>
                  )}
                </>
              ) : null}

              {dayCloseStep === 2 ? (
                <>
                  <p className="text-[#5C5349]">
                    <strong>Step 2 — Final Cash Drawer Count:</strong> Enter the final physical cash
                    in the drawer before completing the cash-session closing operation.
                  </p>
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
                    <strong>Step 3 — Close Drawer & Continue to Reconciliation:</strong> Proceed to
                    final reconciliation review. Management approval is a separate step.
                  </p>
                  <div className="rounded-xl border border-[#EAE4DC] bg-[#FAF8F5] p-3.5 space-y-1.5">
                    <div className="flex justify-between">
                      <span>Intake Operator:</span>
                      <strong>{intakeOperator}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span>Cashier Operator:</span>
                      <strong>{cashierOperator}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span>Counted Closing Cash:</span>
                      <strong className="text-[#164B36]">
                        ₱
                        {Number(dayCloseCashCount || 0).toLocaleString("en-PH", {
                          minimumFractionDigits: 2,
                        })}
                      </strong>
                    </div>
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
                          ? "Closing Drawer…"
                          : activeCashSessionId
                            ? "Close Drawer & Open Reconciliation"
                            : "Open Reconciliation Sheet"}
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
