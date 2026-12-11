"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Plus,
  Send,
  ShieldAlert,
  ShieldCheck,
  UsersRound,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  decideStaffAssistanceAction,
  loadStaffAssistanceAction,
  loadStaffAssistanceCandidatesAction,
  submitStaffAssistanceAction,
  type AssistanceCandidateView,
  type AssistanceDashboard,
  type AssistanceView,
} from "@/app/(dashboard)/crm/schedule/assistance-actions";
import {
  cancelCrmShiftRequestAction,
  initiateCrmAssistedShiftRequestAction,
  loadCrmShiftCoordinationAction,
} from "@/app/(dashboard)/crm/schedule/shift-coordination-actions";
import type {
  AssistanceRole,
  AssistanceVisitType,
} from "@/lib/staff/interbranch-assistance-contract";
import type {
  CrmShiftCoordinationItem,
  CrmShiftCoordinationSnapshot,
  ShiftRequestKind,
  ShiftRequestLifecycleStatus,
} from "@/lib/schedule/shift-coordination";

type SectionMode = "shift_requests" | "interbranch_assistance";
type ShiftFilter = "all" | "pending_swaps" | "pending_coverage" | "completed" | "closed";
type AssistanceFilter = "all" | "outgoing" | "incoming" | "active" | "completed";

const STATUS_LABEL: Record<AssistanceView["status"], string> = {
  requested: "Awaiting Approval",
  approved_pending_arrival: "Approved · Not Yet Bookable",
  declined: "Declined",
  cancelled: "Cancelled",
};

const ASSIGNMENT_STATUS_BADGE: Record<
  NonNullable<AssistanceView["assignments"]>[number]["status"],
  { label: string; className: string }
> = {
  approved: { label: "Pending Arrival", className: "bg-amber-50 text-amber-800 border-amber-200" },
  home_clocked_out: {
    label: "Left Home Branch",
    className: "bg-sky-50 text-sky-800 border-sky-200",
  },
  arrived_clocked_in: {
    label: "Arrived · Bookable",
    className: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  completed: { label: "Completed", className: "bg-stone-100 text-stone-700 border-stone-200" },
  cancelled: { label: "Cancelled", className: "bg-stone-100 text-stone-600 border-stone-200" },
  expired: { label: "Expired", className: "bg-stone-100 text-stone-600 border-stone-200" },
  failed_arrival: { label: "No Arrival", className: "bg-rose-50 text-rose-800 border-rose-200" },
  exception: { label: "Exception", className: "bg-rose-50 text-rose-800 border-rose-200" },
};

const SHIFT_STATUS_BADGE: Record<
  ShiftRequestLifecycleStatus,
  { label: string; className: string }
> = {
  awaiting_colleague: {
    label: "Awaiting Colleague",
    className: "border-amber-200 bg-amber-50 text-amber-800",
  },
  accepted: {
    label: "Accepted · Applied",
    className: "border-emerald-200 bg-emerald-50 text-emerald-800",
  },
  declined: {
    label: "Declined",
    className: "border-rose-200 bg-rose-50 text-rose-800",
  },
  cancelled: {
    label: "Cancelled",
    className: "border-stone-200 bg-stone-100 text-stone-700",
  },
  expired: {
    label: "Expired",
    className: "border-stone-200 bg-stone-100 text-stone-600",
  },
};

const ROLE_LABEL: Record<AssistanceRole, string> = {
  therapist: "Therapist",
  nail_tech: "Nail Technician",
  aesthetician: "Aesthetician (Facialist)",
};

const fmt = (value: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", ...options }).format(new Date(value));

function formatYmd(ymd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(`${ymd}T12:00:00+08:00`));
}

function period(row: AssistanceView) {
  return `${fmt(row.start_at, { month: "short", day: "numeric" })} · ${fmt(row.start_at, { hour: "numeric", minute: "2-digit" })} – ${fmt(row.end_at, { hour: "numeric", minute: "2-digit" })}`;
}

function badgeClass(status: AssistanceView["status"]) {
  if (status === "approved_pending_arrival") return "bg-emerald-50 text-emerald-800";
  if (status === "requested") return "bg-amber-50 text-amber-800";
  return "bg-stone-100 text-stone-600";
}

export function StaffAssistanceTab({
  branchId,
  branchName,
  date,
  assistanceEnabled = true,
}: {
  branchId: string;
  branchName: string;
  date: string;
  assistanceEnabled?: boolean;
}) {
  const [section, setSection] = useState<SectionMode>("shift_requests");

  const [shiftSearch, setShiftSearch] = useState("");
  const [assistanceSearch, setAssistanceSearch] = useState("");

  const [selectedShiftId, setSelectedShiftId] = useState<string | null>(null);

  const [selectedAssistanceId, setSelectedAssistanceId] = useState<string | null>(null);

  const [busy, begin] = useTransition();

  // ── Shift Swaps & Coverage state ───────────────────────────────────────────
  const [shiftSnapshot, setShiftSnapshot] = useState<CrmShiftCoordinationSnapshot | null>(null);
  const [shiftError, setShiftError] = useState<string | null>(null);
  const [shiftLoading, setShiftLoading] = useState(true);
  const [shiftFilter, setShiftFilter] = useState<ShiftFilter>("all");
  const [coordOpen, setCoordOpen] = useState(false);
  const [coordKind, setCoordKind] = useState<ShiftRequestKind>("swap");
  const [coordDate, setCoordDate] = useState(date);
  const [coordRequesterId, setCoordRequesterId] = useState("");
  const [coordColleagueId, setCoordColleagueId] = useState("");
  const [coordNote, setCoordNote] = useState("");

  // ── Interbranch Assistance state ───────────────────────────────────────────
  const [snapshot, setSnapshot] = useState<AssistanceDashboard | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(assistanceEnabled);
  const [filter, setFilter] = useState<AssistanceFilter>("all");
  const [requestOpen, setRequestOpen] = useState(false);
  const [reviewing, setReviewing] = useState<AssistanceView | null>(null);
  const [candidates, setCandidates] = useState<AssistanceCandidateView[]>([]);
  const [candidateError, setCandidateError] = useState<string | null>(null);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [selectedStaff, setSelectedStaff] = useState<string[]>([]);
  const [decisionNote, setDecisionNote] = useState("");
  const [lendingBranch, setLendingBranch] = useState("");
  const [role, setRole] = useState<AssistanceRole>("therapist");
  const [quantity, setQuantity] = useState(1);
  const [visitType, setVisitType] = useState<AssistanceVisitType>("in_spa");
  const [requestDate, setRequestDate] = useState(date);
  const [startTime, setStartTime] = useState("15:00");
  const [endTime, setEndTime] = useState("22:00");
  const [notes, setNotes] = useState("");

  const refreshShiftCoordination = useCallback(async () => {
    try {
      const result = await loadCrmShiftCoordinationAction();
      if (!result.success) {
        setShiftError(result.error);
        setShiftSnapshot(null);
      } else {
        setShiftSnapshot(result.data);
        setShiftError(null);
        setCoordRequesterId((prev) => prev || result.data.staff[0]?.id || "");
        setCoordColleagueId((prev) => prev || result.data.staff[1]?.id || "");
      }
    } catch {
      setShiftError("Could not load shift swap and coverage requests.");
      setShiftSnapshot(null);
    } finally {
      setShiftLoading(false);
    }
  }, []);

  const refreshAssistance = useCallback(async () => {
    if (!assistanceEnabled) {
      setLoading(false);
      return;
    }
    try {
      const result = await loadStaffAssistanceAction();
      if (!result.success) {
        setLoadError(result.error);
        setSnapshot(null);
      } else {
        setSnapshot(result.data);
        setLoadError(null);
      }
    } catch {
      setLoadError("Staff Assistance is temporarily unavailable. Please refresh.");
      setSnapshot(null);
    } finally {
      setLoading(false);
    }
  }, [assistanceEnabled]);

  useEffect(() => {
    void Promise.all([
      Promise.resolve().then(refreshShiftCoordination),
      Promise.resolve().then(refreshAssistance),
    ]);
  }, [refreshShiftCoordination, refreshAssistance]);

  // ── Shift Swaps & Coverage derived lists ───────────────────────────────────
  const shiftItems = useMemo(() => shiftSnapshot?.items ?? [], [shiftSnapshot?.items]);
  const pendingSwaps = useMemo(
    () =>
      shiftItems.filter(
        (item) => item.requestKind === "swap" && item.lifecycleStatus === "awaiting_colleague"
      ),
    [shiftItems]
  );
  const pendingCoverage = useMemo(
    () =>
      shiftItems.filter(
        (item) => item.requestKind === "coverage" && item.lifecycleStatus === "awaiting_colleague"
      ),
    [shiftItems]
  );
  const completedShifts = useMemo(
    () => shiftItems.filter((item) => item.lifecycleStatus === "accepted"),
    [shiftItems]
  );
  const closedShifts = useMemo(
    () =>
      shiftItems.filter((item) =>
        ["declined", "cancelled", "expired"].includes(item.lifecycleStatus)
      ),
    [shiftItems]
  );

  const visibleShiftItems = useMemo(() => {
    switch (shiftFilter) {
      case "pending_swaps":
        return pendingSwaps;
      case "pending_coverage":
        return pendingCoverage;
      case "completed":
        return completedShifts;
      case "closed":
        return closedShifts;
      default:
        return shiftItems;
    }
  }, [shiftFilter, shiftItems, pendingSwaps, pendingCoverage, completedShifts, closedShifts]);

  const coordRequester = useMemo(
    () => shiftSnapshot?.staff.find((s) => s.id === coordRequesterId) ?? null,
    [shiftSnapshot?.staff, coordRequesterId]
  );

  const coordEligibleColleagues = useMemo(() => {
    if (!shiftSnapshot?.staff) return [];
    return shiftSnapshot.staff.filter((peer) => {
      if (peer.id === coordRequesterId) return false;
      if (coordRequester?.staffType && peer.staffType) {
        return coordRequester.staffType.toLowerCase() === peer.staffType.toLowerCase();
      }
      return (
        !coordRequester || peer.systemRole.toLowerCase() === coordRequester.systemRole.toLowerCase()
      );
    });
  }, [shiftSnapshot, coordRequesterId, coordRequester]);

  function handleCrmInitiateShiftRequest() {
    if (!coordRequesterId || !coordColleagueId) {
      toast.error("Choose both the requesting staff member and an eligible colleague.");
      return;
    }
    begin(async () => {
      try {
        const res = await initiateCrmAssistedShiftRequestAction({
          requesterStaffId: coordRequesterId,
          colleagueStaffId: coordColleagueId,
          targetDate: coordDate,
          requestKind: coordKind,
          note: coordNote.trim() || undefined,
        });
        if (!res.success) {
          toast.error(res.error);
          return;
        }
        toast.success(res.data.message);
        setCoordOpen(false);
        setCoordNote("");
        await refreshShiftCoordination();
      } catch {
        toast.error("Could not initiate shift request. Please retry.");
      }
    });
  }

  function handleCrmCancelShiftRequest(item: CrmShiftCoordinationItem) {
    begin(async () => {
      try {
        const res = await cancelCrmShiftRequestAction({
          notificationId: item.notificationId,
        });
        if (!res.success) {
          toast.error(res.error);
          return;
        }
        toast.success(res.data.message);
        await refreshShiftCoordination();
      } catch {
        toast.error("Could not cancel this shift request.");
      }
    });
  }

  // ── Interbranch Assistance derived lists ───────────────────────────────────
  const requests = useMemo(() => snapshot?.requests ?? [], [snapshot?.requests]);
  const outgoing = requests.filter((r) => r.requesting_branch_id === branchId);
  const incoming = requests.filter((r) => r.lending_branch_id === branchId);
  const pendingAssistanceIncoming = incoming.filter((r) => r.status === "requested");
  const approved = requests.filter((r) => r.status === "approved_pending_arrival");
  const visible = useMemo(() => {
    if (filter === "outgoing") return outgoing;
    if (filter === "incoming") return incoming;
    if (filter === "active") return approved;
    if (filter === "completed")
      return requests.filter((r) => ["cancelled", "declined"].includes(r.status));
    return requests;
  }, [filter, incoming, outgoing, requests, approved]);

  const otherBranches = (snapshot?.branches ?? []).filter((b) => b.id !== branchId);
  const selectedLender =
    otherBranches.find((b) => b.id === lendingBranch)?.id ?? otherBranches[0]?.id ?? "";
  const isCrmStaff = snapshot?.role === "crm";

  function handleRequestAssistance() {
    if (!selectedLender) {
      toast.error("No other active branch is available.");
      return;
    }
    const startAt = `${requestDate}T${startTime}:00+08:00`;
    const startMs = Date.parse(startAt);
    let endMs = Date.parse(`${requestDate}T${endTime}:00+08:00`);
    if (endMs <= startMs) endMs += 86400000;
    begin(async () => {
      try {
        const result = await submitStaffAssistanceAction({
          requestingBranchId: branchId,
          lendingBranchId: selectedLender,
          role,
          count: quantity,
          visitType,
          startAt,
          endAt: new Date(endMs).toISOString(),
          notes: notes.trim(),
        });
        if (!result.success) {
          toast.error(result.error);
          return;
        }
        setRequestOpen(false);
        setNotes("");
        toast.success("Request sent to the other branch.");
        await refreshAssistance();
        setFilter("outgoing");
      } catch {
        toast.error("Request could not be sent. Please retry.");
      }
    });
  }

  async function openReview(request: AssistanceView) {
    setReviewing(request);
    setSelectedStaff([]);
    setDecisionNote("");
    setCandidates([]);
    setCandidateError(null);
    setLoadingCandidates(true);
    try {
      const result = await loadStaffAssistanceCandidatesAction(request.id);
      if (result.success) setCandidates(result.data);
      else setCandidateError(result.error);
    } catch {
      setCandidateError("Staff could not be checked. Please reopen the request.");
    } finally {
      setLoadingCandidates(false);
    }
  }

  function decideAssistance(decision: "approve" | "decline" | "cancel", request: AssistanceView) {
    begin(async () => {
      try {
        const result = await decideStaffAssistanceAction({
          requestId: request.id,
          decision,
          staffIds: decision === "approve" ? selectedStaff : [],
          reason: decisionNote,
        });
        if (!result.success) {
          toast.error(result.error);
          return;
        }
        toast.success(
          decision === "approve"
            ? "Decision saved; staff are not yet bookable."
            : "Request updated."
        );
        setReviewing(null);
        await refreshAssistance();
      } catch {
        toast.error("The decision could not be saved. Please refresh and retry.");
      }
    });
  }

  const awaitingShiftCount = pendingSwaps.length + pendingCoverage.length;
  const shiftFilterOptions: Array<{ key: ShiftFilter; label: string; count: number }> = [
    { key: "all", label: "All", count: shiftItems.length },
    { key: "pending_swaps", label: "Pending Swaps", count: pendingSwaps.length },
    { key: "pending_coverage", label: "Pending Coverage", count: pendingCoverage.length },
    { key: "completed", label: "Completed Overrides", count: completedShifts.length },
    { key: "closed", label: "Closed / Expired", count: closedShifts.length },
  ];

  const filterOptions: Array<{ key: AssistanceFilter; label: string; count: number }> = [
    { key: "all", label: "All Requests", count: requests.length },
    { key: "outgoing", label: "Outgoing", count: outgoing.length },
    { key: "incoming", label: "Incoming", count: incoming.length },
    { key: "active", label: "Approved", count: approved.length },
    {
      key: "completed",
      label: "Closed",
      count: requests.filter((r) => ["cancelled", "declined"].includes(r.status)).length,
    },
  ];

  const isShiftSection = section === "shift_requests";

  const shiftQuery = shiftSearch.trim().toLowerCase();
  const assistanceQuery = assistanceSearch.trim().toLowerCase();

  const searchedShiftItems = visibleShiftItems.filter((item) =>
    [
      item.requesterName,
      item.colleagueName,
      item.requesterRoleLabel,
      item.colleagueRoleLabel,
      item.targetDate,
      formatYmd(item.targetDate),
      item.requestKind,
      item.requesterShiftSummary,
      item.colleagueShiftSummary,
      SHIFT_STATUS_BADGE[item.lifecycleStatus].label,
      item.note,
    ].some((value) =>
      String(value ?? "")
        .toLowerCase()
        .includes(shiftQuery)
    )
  );

  const searchedAssistanceItems = visible.filter((request) =>
    [
      request.requesting_branch_name,
      request.lending_branch_name,
      ROLE_LABEL[request.requested_role],
      STATUS_LABEL[request.status],
      period(request),
      request.notes,
      ...request.selected_staff_names,
    ].some((value) =>
      String(value ?? "")
        .toLowerCase()
        .includes(assistanceQuery)
    )
  );

  const selectedShift =
    searchedShiftItems.find((item) => item.notificationId === selectedShiftId) ??
    searchedShiftItems[0] ??
    null;

  const selectedAssistance =
    searchedAssistanceItems.find((request) => request.id === selectedAssistanceId) ??
    searchedAssistanceItems[0] ??
    null;

  const pendingInterbranchCount = requests.filter(
    (request) => request.status === "requested"
  ).length;

  const queueLoading = isShiftSection ? shiftLoading : loading;
  const queueError = isShiftSection ? shiftError : loadError;

  const queueCount = isShiftSection ? searchedShiftItems.length : searchedAssistanceItems.length;

  const shiftCountsAvailable = Boolean(shiftSnapshot) && !shiftLoading && !shiftError;

  const assistanceCountsAvailable =
    assistanceEnabled && Boolean(snapshot) && !loading && !loadError;

  const summaryCards = [
    {
      label: "Pending Swaps",
      value: shiftCountsAvailable ? pendingSwaps.length : "—",
      Icon: Clock3,
      tone: "bg-amber-50 text-amber-800",
    },
    {
      label: "Pending Coverage",
      value: shiftCountsAvailable ? pendingCoverage.length : "—",
      Icon: UsersRound,
      tone: "bg-sky-50 text-sky-800",
    },
    {
      label: "Pending Interbranch",
      value: assistanceCountsAvailable ? pendingInterbranchCount : "—",
      Icon: Building2,
      tone: "bg-violet-50 text-violet-800",
    },
    {
      label: "Completed Shifts",
      value: shiftCountsAvailable ? completedShifts.length : "—",
      Icon: CheckCircle2,
      tone: "bg-emerald-50 text-emerald-800",
    },
    {
      label: "Closed Shifts",
      value: shiftCountsAvailable ? closedShifts.length : "—",
      Icon: XCircle,
      tone: "bg-stone-100 text-stone-700",
    },
  ];

  return (
    <section
      className="w-full min-w-0 space-y-3"
      aria-label="Assistance and shift request coordination"
    >
      {/* Unified Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-4">
        <div>
          <div className="mb-1 inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-emerald-800">
            <ArrowLeftRight className="size-4" /> Schedule coordination
          </div>
          <h2 className="text-xl font-extrabold text-[var(--cs-text)]">
            Assistance &amp; Shift Requests
          </h2>
          <p className="mt-1 text-xs text-[var(--cs-text-muted)]">
            Coordinate within-branch shift swaps, day-off coverage, and temporary inter-branch staff
            assistance.
          </p>
          <p className="mt-1 text-xs text-[var(--cs-text-secondary)]">Your branch: {branchName}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setCoordOpen(true)}
            disabled={!shiftSnapshot || shiftSnapshot.staff.length < 2}
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-[#155f43] px-4 py-2 text-sm font-bold text-white hover:bg-[#104934] disabled:opacity-50"
          >
            <Plus className="size-4" /> Coordinate Swap / Coverage
          </button>
          {assistanceEnabled ? (
            <button
              type="button"
              onClick={() => {
                setSection("interbranch_assistance");
                setRequestOpen(true);
              }}
              disabled={!snapshot}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] px-4 py-2 text-sm font-semibold text-[var(--cs-text)] hover:bg-[var(--cs-surface-warm)] disabled:opacity-50"
            >
              <Building2 className="size-4" /> Request Interbranch Staff
            </button>
          ) : null}
        </div>
      </div>

      <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {summaryCards.map(({ label, value, Icon, tone }) => (
          <div
            key={label}
            className="flex min-w-0 items-center gap-3 rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-3 shadow-sm"
          >
            <span className={"grid size-10 shrink-0 place-items-center rounded-xl " + tone}>
              <Icon className="size-5" aria-hidden="true" />
            </span>

            <div className="min-w-0">
              <p className="text-xs font-medium text-[var(--cs-text-secondary)]">{label}</p>

              <p className="mt-0.5 text-2xl font-semibold leading-none tabular-nums text-[var(--cs-text)]">
                {value}
              </p>
            </div>
          </div>
        ))}
      </div>

      {/* Sub-module Switcher */}
      <div
        role="tablist"
        aria-label="Coordination workflows"
        className="inline-flex max-w-full gap-1 rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={section === "shift_requests"}
          onClick={() => setSection("shift_requests")}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
            section === "shift_requests"
              ? "bg-[#155f43] text-white"
              : "text-[var(--cs-text-secondary)] hover:bg-[var(--cs-surface-warm)]"
          }`}
        >
          <CalendarClock className="size-3.5" />
          Shift Swaps &amp; Coverage
          {awaitingShiftCount > 0 ? (
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                section === "shift_requests"
                  ? "bg-white/20 text-white"
                  : "bg-amber-100 text-amber-900"
              }`}
            >
              {awaitingShiftCount}
            </span>
          ) : null}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={section === "interbranch_assistance"}
          onClick={() => setSection("interbranch_assistance")}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
            section === "interbranch_assistance"
              ? "bg-[#155f43] text-white"
              : "text-[var(--cs-text-secondary)] hover:bg-[var(--cs-surface-warm)]"
          }`}
        >
          <Building2 className="size-3.5" />
          Interbranch Assistance
          {pendingAssistanceIncoming.length > 0 ? (
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                section === "interbranch_assistance"
                  ? "bg-white/20 text-white"
                  : "bg-amber-100 text-amber-900"
              }`}
            >
              {pendingAssistanceIncoming.length}
            </span>
          ) : null}
        </button>
      </div>

      <div data-cradle-coordination-workspace className="@container min-w-0">
        {!isShiftSection && !assistanceEnabled ? (
          <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
            <ShieldAlert className="size-5 shrink-0" />

            <div>
              <h3 className="font-semibold">
                Interbranch Assistance is disabled in this environment
              </h3>

              <p className="mt-1 text-xs">
                Inter-branch borrowing (<code>staff_assistance_requests</code> / Stage C) activates
                when <code>CRADLEHUB_INTERBRANCH_ASSISTANCE_ENABLED</code> is enabled. Shift swaps
                and within-branch coverage remain available.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {!isShiftSection ? (
              <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-950">
                <ShieldCheck className="mt-0.5 size-4 shrink-0" />
                <p>
                  Stage C active: approved staff receive a personal notice, clock out from their
                  home branch, and scan this branch&apos;s attendance QR on arrival to become
                  bookable for shifts and services.
                </p>
              </div>
            ) : null}
            <div className="grid min-w-0 items-start gap-3 @[900px]:grid-cols-[minmax(0,46fr)_minmax(0,54fr)]">
              {/* LEFT: REQUEST REGISTER */}

              <section
                aria-label="Request register"
                className="min-w-0 overflow-hidden rounded-2xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] shadow-sm"
              >
                <div className="space-y-3 border-b border-[var(--cs-border-soft)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base font-bold text-[var(--cs-text)]">
                      Requests ({queueLoading || queueError ? "—" : queueCount})
                    </h3>

                    <button
                      type="button"
                      disabled={queueLoading}
                      onClick={() => {
                        if (isShiftSection) {
                          setShiftLoading(true);
                          void refreshShiftCoordination();
                        } else {
                          setLoading(true);
                          void refreshAssistance();
                        }
                      }}
                      className="rounded-lg border border-[var(--cs-border-soft)] px-3 py-2 text-xs font-semibold hover:bg-stone-50 disabled:opacity-50"
                    >
                      Refresh
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="search"
                      aria-label="Search coordination requests"
                      placeholder="Search staff or requests..."
                      value={isShiftSection ? shiftSearch : assistanceSearch}
                      onChange={(event) => {
                        if (isShiftSection) {
                          setShiftSearch(event.target.value);
                        } else {
                          setAssistanceSearch(event.target.value);
                        }
                      }}
                      className="h-10 min-w-[150px] flex-1 rounded-lg border border-[var(--cs-border-soft)] bg-stone-50 px-3 text-sm focus-visible:outline-2 focus-visible:outline-emerald-700"
                    />

                    {isShiftSection ? (
                      <select
                        aria-label="Shift request filters"
                        value={shiftFilter}
                        onChange={(event) => setShiftFilter(event.target.value as ShiftFilter)}
                        className="h-10 max-w-full rounded-lg border border-[var(--cs-border-soft)] bg-white px-3 text-xs font-medium"
                      >
                        {shiftFilterOptions.map((option) => (
                          <option key={option.key} value={option.key}>
                            {option.label} ({option.count})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <select
                        aria-label="Assistance request filters"
                        value={filter}
                        onChange={(event) => setFilter(event.target.value as AssistanceFilter)}
                        className="h-10 max-w-full rounded-lg border border-[var(--cs-border-soft)] bg-white px-3 text-xs font-medium"
                      >
                        {filterOptions.map((option) => (
                          <option key={option.key} value={option.key}>
                            {option.label} ({option.count})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>

                <div
                  role="region"
                  aria-label="Coordination request list"
                  tabIndex={0}
                  className="max-h-[min(560px,60dvh)] min-w-0 space-y-1.5 overflow-y-auto overscroll-contain p-2"
                >
                  {queueLoading ? (
                    <p className="p-6 text-center text-sm text-[var(--cs-text-muted)]">
                      Loading requests...
                    </p>
                  ) : queueError ? (
                    <p role="alert" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">
                      {queueError}
                    </p>
                  ) : queueCount === 0 ? (
                    <div className="px-4 py-14 text-center">
                      <ArrowLeftRight className="mx-auto mb-3 size-7 text-emerald-700" />

                      <h3 className="text-sm font-semibold">No requests in this view</h3>

                      <p className="mt-1 text-xs text-[var(--cs-text-muted)]">
                        New requests will appear here.
                      </p>
                    </div>
                  ) : isShiftSection ? (
                    searchedShiftItems.map((item) => {
                      const status = SHIFT_STATUS_BADGE[item.lifecycleStatus];

                      const selected = selectedShift?.notificationId === item.notificationId;

                      return (
                        <button
                          key={item.notificationId}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setSelectedShiftId(item.notificationId)}
                          className={
                            "flex w-full min-w-0 items-start gap-3 rounded-xl border p-3 text-left transition focus-visible:outline-2 focus-visible:outline-emerald-700 " +
                            (selected
                              ? "border-emerald-300 bg-emerald-50"
                              : "border-transparent hover:border-stone-200 hover:bg-stone-50")
                          }
                        >
                          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-stone-100 text-xs font-bold text-stone-700">
                            {item.requesterName
                              .split(" ")
                              .filter(Boolean)
                              .slice(0, 2)
                              .map((part) => part[0])
                              .join("")}
                          </span>

                          <span className="min-w-0 flex-1 space-y-1">
                            <span className="block break-words text-sm font-semibold text-[var(--cs-text)]">
                              {item.requestKind === "coverage" ? "Coverage" : "Shift Swap"}
                              {" — "}
                              {item.requesterName}
                              {" → "}
                              {item.colleagueName}
                            </span>

                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--cs-text-secondary)]">
                              <CalendarClock className="size-3.5" />

                              {formatYmd(item.targetDate)}
                              <span>{item.requesterShiftSummary}</span>
                            </span>

                            <span className="block text-xs text-[var(--cs-text-muted)]">
                              {item.requesterRoleLabel}
                            </span>

                            <span className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={
                                  "inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold " +
                                  status.className
                                }
                              >
                                {status.label}
                              </span>

                              {item.initiatorMode === "crm_assisted" ? (
                                <span className="inline-flex rounded-full bg-sky-50 px-2 py-0.5 text-[10.5px] font-semibold text-sky-800">
                                  CRM-assisted ({item.crmCoordinatorName ?? "Front Desk"})
                                </span>
                              ) : null}
                            </span>
                          </span>

                          <ArrowRight
                            className="mt-2 size-4 shrink-0 text-stone-400"
                            aria-hidden="true"
                          />
                        </button>
                      );
                    })
                  ) : (
                    searchedAssistanceItems.map((request) => {
                      const selected = selectedAssistance?.id === request.id;

                      return (
                        <button
                          key={request.id}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setSelectedAssistanceId(request.id)}
                          className={
                            "flex w-full min-w-0 items-start gap-3 rounded-xl border p-3 text-left transition focus-visible:outline-2 focus-visible:outline-emerald-700 " +
                            (selected
                              ? "border-emerald-300 bg-emerald-50"
                              : "border-transparent hover:border-stone-200 hover:bg-stone-50")
                          }
                        >
                          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-stone-100 text-stone-700">
                            <Building2 className="size-4" />
                          </span>

                          <span className="min-w-0 flex-1 space-y-1">
                            <span className="block break-words text-sm font-semibold">
                              {request.quantity} {ROLE_LABEL[request.requested_role]}
                              {request.quantity > 1 ? "s" : ""}
                            </span>

                            <span className="block break-words text-xs text-[var(--cs-text-secondary)]">
                              {request.requesting_branch_name}
                              {" ← "}
                              {request.lending_branch_name}
                            </span>

                            <span className="block text-xs text-[var(--cs-text-muted)]">
                              {period(request)}
                            </span>

                            <span
                              className={
                                "inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold " +
                                badgeClass(request.status)
                              }
                            >
                              {STATUS_LABEL[request.status]}
                            </span>
                          </span>

                          <ArrowRight
                            className="mt-2 size-4 shrink-0 text-stone-400"
                            aria-hidden="true"
                          />
                        </button>
                      );
                    })
                  )}
                </div>
              </section>

              {/* RIGHT: SELECTED REQUEST DETAILS */}

              <section
                aria-label="Selected request details"
                className="@container min-w-0 overflow-hidden rounded-2xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] shadow-sm"
              >
                {queueLoading || queueError || queueCount === 0 ? (
                  <div className="px-5 py-16 text-center">
                    <CalendarClock className="mx-auto mb-3 size-8 text-stone-400" />

                    <h3 className="text-sm font-semibold">Request details</h3>

                    <p className="mt-1 text-xs text-[var(--cs-text-muted)]">
                      Select an available request to inspect its details.
                    </p>
                  </div>
                ) : isShiftSection && selectedShift ? (
                  <>
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--cs-border-soft)] p-4">
                      <div className="min-w-0">
                        <h3 className="text-lg font-bold text-[var(--cs-text)]">
                          {selectedShift.requestKind === "coverage"
                            ? "Coverage Request"
                            : "Shift Swap Request"}
                        </h3>

                        <p className="mt-1 break-words text-sm text-[var(--cs-text-secondary)]">
                          {selectedShift.requesterName}
                          {" ↔ "}
                          {selectedShift.colleagueName}
                        </p>
                      </div>

                      <span
                        className={
                          "rounded-full border px-3 py-1 text-xs font-semibold " +
                          SHIFT_STATUS_BADGE[selectedShift.lifecycleStatus].className
                        }
                      >
                        {selectedShift.lifecycleStatus === "awaiting_colleague"
                          ? "Pending peer confirmation"
                          : selectedShift.lifecycleStatus === "accepted"
                            ? "Active on schedule"
                            : SHIFT_STATUS_BADGE[selectedShift.lifecycleStatus].label}
                      </span>
                    </div>

                    <div className="max-h-[min(560px,60dvh)] min-w-0 space-y-5 overflow-y-auto overscroll-contain p-4">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[var(--cs-text-secondary)]">
                        <span className="inline-flex items-center gap-1.5">
                          <CalendarClock className="size-4" />
                          {formatYmd(selectedShift.targetDate)}
                        </span>

                        <span className="inline-flex items-center gap-1.5">
                          <Building2 className="size-4" />
                          {branchName}
                        </span>
                      </div>

                      <div>
                        <h4 className="mb-2 text-sm font-semibold">Shift Details</h4>

                        <div className="grid min-w-0 items-center gap-2 @[400px]:grid-cols-[minmax(0,1fr)_24px_minmax(0,1fr)]">
                          <div className="min-w-0 rounded-xl border border-stone-200 bg-stone-50 p-3">
                            <p className="text-[11px] text-stone-500">Requesting staff</p>

                            <p className="mt-1 break-words text-sm font-semibold">
                              {selectedShift.requesterName}
                            </p>

                            <p className="text-xs text-stone-500">
                              {selectedShift.requesterRoleLabel}
                            </p>

                            <p className="mt-3 flex items-start gap-2 text-sm font-medium">
                              <Clock3 className="mt-0.5 size-4 shrink-0" />
                              {selectedShift.requesterShiftSummary}
                            </p>
                          </div>

                          <ArrowLeftRight
                            className="mx-auto size-5 text-emerald-700"
                            aria-hidden="true"
                          />

                          <div className="min-w-0 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                            <p className="text-[11px] text-emerald-800">Recipient colleague</p>

                            <p className="mt-1 break-words text-sm font-semibold">
                              {selectedShift.colleagueName}
                            </p>

                            <p className="text-xs text-emerald-800">
                              {selectedShift.colleagueRoleLabel}
                            </p>

                            <p className="mt-3 flex items-start gap-2 text-sm font-medium">
                              <Clock3 className="mt-0.5 size-4 shrink-0" />

                              {selectedShift.requestKind === "coverage"
                                ? "Off duty → Covers shift"
                                : selectedShift.colleagueShiftSummary}
                            </p>
                          </div>
                        </div>
                      </div>

                      {selectedShift.note ? (
                        <div>
                          <h4 className="mb-2 text-sm font-semibold">Request Message</h4>

                          <p className="whitespace-pre-wrap break-words rounded-lg bg-stone-50 p-3 text-sm text-stone-700">
                            {selectedShift.note}
                          </p>
                        </div>
                      ) : null}

                      <div>
                        <h4 className="mb-3 text-sm font-semibold">Activity</h4>

                        <div className="ml-2 space-y-4 border-l border-stone-200 pl-4">
                          <div className="relative">
                            <span className="absolute -left-[21px] top-1 size-2.5 rounded-full bg-emerald-600 ring-4 ring-white" />

                            <p className="text-sm font-medium">Request submitted</p>

                            <p className="mt-0.5 text-xs text-[var(--cs-text-muted)]">
                              {selectedShift.initiatorMode === "crm_assisted"
                                ? (selectedShift.crmCoordinatorName ?? "Front Desk")
                                : selectedShift.requesterName}
                              {" · "}
                              {fmt(selectedShift.createdAt, {
                                month: "short",
                                day: "numeric",
                                hour: "numeric",
                                minute: "2-digit",
                              })}
                            </p>
                          </div>

                          <div className="relative">
                            <span
                              className={
                                "absolute -left-[21px] top-1 size-2.5 rounded-full ring-4 ring-white " +
                                (selectedShift.lifecycleStatus === "accepted"
                                  ? "bg-emerald-600"
                                  : "bg-stone-400")
                              }
                            />

                            <p className="text-sm font-medium">
                              {selectedShift.lifecycleStatus === "awaiting_colleague"
                                ? "Colleague response pending"
                                : selectedShift.lifecycleStatus === "accepted"
                                  ? "Schedule update applied"
                                  : SHIFT_STATUS_BADGE[selectedShift.lifecycleStatus].label}
                            </p>

                            {selectedShift.resolvedAt ? (
                              <p className="mt-0.5 text-xs text-[var(--cs-text-muted)]">
                                {fmt(selectedShift.resolvedAt, {
                                  month: "short",
                                  day: "numeric",
                                  hour: "numeric",
                                  minute: "2-digit",
                                })}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      {selectedShift.lifecycleStatus === "awaiting_colleague" ? (
                        <div className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
                          <ShieldCheck className="size-4 shrink-0" />

                          <p>
                            The recipient must accept through their Staff PWA before the schedule
                            changes.
                          </p>
                        </div>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--cs-border-soft)] p-3">
                      {selectedShift.lifecycleStatus === "awaiting_colleague" ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleCrmCancelShiftRequest(selectedShift)}
                          className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-rose-200 px-4 text-sm font-semibold text-rose-800 hover:bg-rose-50 disabled:opacity-50"
                        >
                          <XCircle className="size-4" />
                          Cancel Request
                        </button>
                      ) : selectedShift.lifecycleStatus === "accepted" ? (
                        <span className="inline-flex items-center gap-2 text-sm font-medium text-emerald-800">
                          <CheckCircle2 className="size-4" />
                          Schedule Updated
                        </span>
                      ) : (
                        <span className="text-xs text-stone-500">
                          {SHIFT_STATUS_BADGE[selectedShift.lifecycleStatus].label}
                        </span>
                      )}
                    </div>
                  </>
                ) : selectedAssistance ? (
                  <>
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--cs-border-soft)] p-4">
                      <div>
                        <h3 className="text-lg font-bold">Interbranch Assistance</h3>

                        <p className="mt-1 text-sm text-[var(--cs-text-secondary)]">
                          {selectedAssistance.quantity}{" "}
                          {ROLE_LABEL[selectedAssistance.requested_role]}
                          {selectedAssistance.quantity > 1 ? "s" : ""} required
                        </p>
                      </div>

                      <span
                        className={
                          "rounded-full px-3 py-1 text-xs font-semibold " +
                          badgeClass(selectedAssistance.status)
                        }
                      >
                        {STATUS_LABEL[selectedAssistance.status]}
                      </span>
                    </div>

                    <div className="max-h-[min(560px,60dvh)] min-w-0 space-y-4 overflow-y-auto overscroll-contain p-4">
                      <div className="grid gap-2 @[400px]:grid-cols-2">
                        <div className="rounded-xl border bg-stone-50 p-3">
                          <p className="text-xs text-stone-500">Requesting branch</p>

                          <p className="mt-1 break-words text-sm font-semibold">
                            {selectedAssistance.requesting_branch_name}
                          </p>
                        </div>

                        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                          <p className="text-xs text-emerald-800">Lending branch</p>

                          <p className="mt-1 break-words text-sm font-semibold">
                            {selectedAssistance.lending_branch_name}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-stone-200 p-3 text-sm">
                        <Clock3 className="size-4 text-emerald-700" />

                        {period(selectedAssistance)}

                        <span className="text-xs text-stone-500">
                          {selectedAssistance.visit_type === "home_service"
                            ? "Home Service"
                            : "In-spa"}
                        </span>
                      </div>

                      {selectedAssistance.notes ? (
                        <div>
                          <h4 className="mb-2 text-sm font-semibold">Request Message</h4>

                          <p className="whitespace-pre-wrap break-words rounded-lg bg-stone-50 p-3 text-sm">
                            {selectedAssistance.notes}
                          </p>
                        </div>
                      ) : null}

                      <div>
                        <h4 className="mb-2 text-sm font-semibold">Staff Assignments</h4>

                        {selectedAssistance.assignments?.length ? (
                          <div className="divide-y rounded-xl border">
                            {selectedAssistance.assignments.map((assignment) => {
                              const badge = ASSIGNMENT_STATUS_BADGE[assignment.status];

                              return (
                                <div
                                  key={assignment.staff_id}
                                  className="flex flex-wrap items-center justify-between gap-2 p-3"
                                >
                                  <span className="break-words text-sm font-medium">
                                    {assignment.staff_name}
                                  </span>

                                  <span
                                    className={
                                      "rounded-full border px-2 py-1 text-xs font-medium " +
                                      badge.className
                                    }
                                  >
                                    {badge.label}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        ) : selectedAssistance.selected_staff_names.length ? (
                          <p className="rounded-lg bg-stone-50 p-3 text-sm">
                            {selectedAssistance.selected_staff_names.join(", ")}
                          </p>
                        ) : (
                          <p className="text-sm text-stone-500">No staff assigned yet.</p>
                        )}
                      </div>

                      <div>
                        <h4 className="mb-2 text-sm font-semibold">Activity</h4>

                        <p className="text-sm text-stone-600">
                          Submitted{" "}
                          {fmt(selectedAssistance.created_at, {
                            month: "short",
                            day: "numeric",
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </p>

                        {selectedAssistance.reviewed_at ? (
                          <p className="mt-1 text-sm text-stone-600">
                            Reviewed{" "}
                            {fmt(selectedAssistance.reviewed_at, {
                              month: "short",
                              day: "numeric",
                              hour: "numeric",
                              minute: "2-digit",
                            })}
                          </p>
                        ) : null}

                        {selectedAssistance.decision_note ? (
                          <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-stone-50 p-3 text-xs">
                            {selectedAssistance.decision_note}
                          </p>
                        ) : null}
                      </div>

                      {selectedAssistance.status === "approved_pending_arrival" ? (
                        <div className="flex items-start gap-2 rounded-lg bg-emerald-50 p-3 text-xs text-emerald-900">
                          <ShieldCheck className="size-4 shrink-0" />

                          <p>
                            Assigned staff become bookable only after the required attendance
                            transition at the receiving branch.
                          </p>
                        </div>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--cs-border-soft)] p-3">
                      {isCrmStaff &&
                      selectedAssistance.lending_branch_id === branchId &&
                      selectedAssistance.status === "requested" ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void openReview(selectedAssistance)}
                          className="min-h-10 rounded-lg bg-[#155f43] px-4 text-sm font-semibold text-white disabled:opacity-50"
                        >
                          Review Request
                        </button>
                      ) : null}

                      {selectedAssistance.requesting_branch_id === branchId &&
                      selectedAssistance.status === "requested" ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => decideAssistance("cancel", selectedAssistance)}
                          className="min-h-10 rounded-lg border border-rose-200 px-4 text-sm font-semibold text-rose-800 disabled:opacity-50"
                        >
                          Cancel Request
                        </button>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <p className="p-8 text-center text-sm text-stone-500">
                    Select a request to continue.
                  </p>
                )}
              </section>
            </div>
          </div>
        )}
      </div>

      {/* CRM-ASSISTED SHIFT SWAP / COVERAGE DIALOG */}
      <Dialog open={coordOpen} onOpenChange={setCoordOpen}>
        <DialogContent className="max-h-[92dvh] w-[min(96vw,540px)] max-w-none overflow-y-auto rounded-2xl p-5 sm:max-w-[540px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <ArrowLeftRight className="size-5 text-emerald-700" />
              Coordinate Shift Swap or Coverage
            </DialogTitle>
            <DialogDescription>
              Initiate a branch shift request without changing schedules until the colleague
              accepts.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 pt-2">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setCoordKind("swap")}
                className={`rounded-xl border p-3 text-left text-xs ${
                  coordKind === "swap"
                    ? "border-[#155f43] bg-emerald-50 font-bold text-emerald-950"
                    : "border-[var(--cs-border-soft)] bg-white"
                }`}
              >
                Shift Swap
              </button>
              <button
                type="button"
                onClick={() => setCoordKind("coverage")}
                className={`rounded-xl border p-3 text-left text-xs ${
                  coordKind === "coverage"
                    ? "border-[#155f43] bg-emerald-50 font-bold text-emerald-950"
                    : "border-[var(--cs-border-soft)] bg-white"
                }`}
              >
                Day-Off Coverage
              </button>
            </div>

            <div>
              <label htmlFor="coord-date" className="mb-1 block text-xs font-semibold">
                Shift Date
              </label>
              <input
                id="coord-date"
                type="date"
                value={coordDate}
                onChange={(e) => setCoordDate(e.target.value)}
                className="min-h-10 w-full rounded-lg border px-3 text-sm"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="coord-requester" className="mb-1 block text-xs font-semibold">
                  Requester
                </label>
                <select
                  id="coord-requester"
                  value={coordRequesterId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setCoordRequesterId(nextId);
                    if (coordColleagueId === nextId) {
                      setCoordColleagueId("");
                    }
                  }}
                  className="min-h-10 w-full rounded-lg border px-3 text-sm"
                >
                  {(shiftSnapshot?.staff ?? []).map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.fullName} ({member.roleLabel})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="coord-colleague" className="mb-1 block text-xs font-semibold">
                  Recipient Colleague
                </label>
                <select
                  id="coord-colleague"
                  value={coordColleagueId}
                  onChange={(e) => setCoordColleagueId(e.target.value)}
                  className="min-h-10 w-full rounded-lg border px-3 text-sm"
                >
                  <option value="">Select colleague…</option>
                  {coordEligibleColleagues.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.fullName} ({member.roleLabel})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="coord-note" className="mb-1 block text-xs font-semibold">
                Note (optional)
              </label>
              <textarea
                id="coord-note"
                rows={2}
                maxLength={200}
                value={coordNote}
                onChange={(e) => setCoordNote(e.target.value)}
                placeholder="e.g. Requested over the front desk phone"
                className="w-full resize-none rounded-lg border p-2.5 text-sm"
              />
            </div>

            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              No consent is bypassed: the selected colleague must still tap Accept on their Staff
              PWA before schedule overrides or attendance eligibility update.
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCoordOpen(false)}
                className="min-h-10 rounded-lg border px-4 text-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !coordRequesterId || !coordColleagueId || !coordDate}
                onClick={handleCrmInitiateShiftRequest}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#155f43] px-4 text-sm font-semibold text-white disabled:opacity-50"
              >
                <Send className="size-4" />
                {busy ? "Sending…" : "Send Request"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* INTERBRANCH ASSISTANCE REQUEST DIALOG */}
      <Dialog open={requestOpen} onOpenChange={setRequestOpen}>
        <DialogContent className="max-h-[92dvh] w-[min(96vw,560px)] max-w-none overflow-y-auto rounded-2xl p-5 sm:max-w-[560px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <ArrowLeftRight className="size-5 text-emerald-700" /> Request Staff Assistance
            </DialogTitle>
            <DialogDescription>
              Request temporary service staff from the other branch.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold">Requesting branch</label>
                <div className="flex min-h-10 items-center gap-2 rounded-lg border bg-stone-50 px-3 text-sm">
                  <Building2 className="size-4 text-stone-500" /> {branchName}
                </div>
              </div>
              <div>
                <label htmlFor="assistance-lender" className="mb-1 block text-xs font-semibold">
                  Request from
                </label>
                <select
                  id="assistance-lender"
                  value={selectedLender}
                  onChange={(e) => setLendingBranch(e.target.value)}
                  className="min-h-10 w-full rounded-lg border px-3 text-sm"
                >
                  {otherBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="assistance-role" className="mb-1 block text-xs font-semibold">
                  Staff type
                </label>
                <select
                  id="assistance-role"
                  value={role}
                  onChange={(e) => setRole(e.target.value as AssistanceRole)}
                  className="min-h-10 w-full rounded-lg border px-2 text-sm"
                >
                  {Object.entries(ROLE_LABEL).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="assistance-qty" className="mb-1 block text-xs font-semibold">
                  Quantity
                </label>
                <select
                  id="assistance-qty"
                  value={quantity}
                  onChange={(e) => setQuantity(Number(e.target.value))}
                  className="min-h-10 w-full rounded-lg border px-3 text-sm"
                >
                  {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      {n} {n === 1 ? "person" : "people"}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label htmlFor="assistance-date" className="mb-1 block text-xs font-semibold">
                  Date
                </label>
                <input
                  id="assistance-date"
                  type="date"
                  value={requestDate}
                  onChange={(e) => setRequestDate(e.target.value)}
                  className="min-h-10 w-full rounded-lg border px-2 text-xs"
                />
              </div>
              <div>
                <label htmlFor="assistance-start" className="mb-1 block text-xs font-semibold">
                  From
                </label>
                <input
                  id="assistance-start"
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className="min-h-10 w-full rounded-lg border px-2 text-xs"
                />
              </div>
              <div>
                <label htmlFor="assistance-end" className="mb-1 block text-xs font-semibold">
                  Until
                </label>
                <input
                  id="assistance-end"
                  type="time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="min-h-10 w-full rounded-lg border px-2 text-xs"
                />
              </div>
            </div>
            <p className="text-[11px] text-[var(--cs-text-muted)]">
              The lending branch CSR confirms the requested duty period with the staff member. An
              end time earlier than the start time means the next day.
            </p>
            <fieldset className="rounded-lg border border-[var(--cs-border-soft)] p-3">
              <legend className="px-1 text-xs font-semibold">Work location</legend>
              <label className="flex items-center gap-2 py-1 text-sm">
                <input
                  type="radio"
                  checked={visitType === "in_spa"}
                  onChange={() => setVisitType("in_spa")}
                />{" "}
                In-spa at {branchName}
              </label>
              {snapshot?.branchAllowsHomeService && (
                <label className="flex items-center gap-2 py-1 text-sm">
                  <input
                    type="radio"
                    checked={visitType === "home_service"}
                    onChange={() => setVisitType("home_service")}
                  />{" "}
                  Home Service (Main only)
                </label>
              )}
            </fieldset>
            <div>
              <label htmlFor="assistance-note" className="mb-1 block text-xs font-semibold">
                Notes (optional)
              </label>
              <textarea
                id="assistance-note"
                value={notes}
                onChange={(e) => setNotes(e.target.value.slice(0, 200))}
                placeholder="e.g. Fully booked this afternoon"
                rows={3}
                className="w-full resize-none rounded-lg border p-3 text-sm"
              />
              <p className="text-right text-[11px] text-[var(--cs-text-muted)]">
                {notes.length}/200
              </p>
            </div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-950">
              CSR at the lending branch selects and approves staff. Once approved, selected staff
              must clock out at their home branch and scan your attendance QR upon arrival to become
              bookable.
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRequestOpen(false)}
                className="min-h-10 rounded-lg border px-4 text-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !selectedLender || !requestDate}
                onClick={handleRequestAssistance}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#155f43] px-4 text-sm font-semibold text-white disabled:opacity-50"
              >
                <Send className="size-4" /> {busy ? "Sending…" : "Send Request"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* INTERBRANCH ASSISTANCE REVIEW DIALOG */}
      <Dialog
        open={Boolean(reviewing)}
        onOpenChange={(open) => {
          if (!open) setReviewing(null);
        }}
      >
        <DialogContent className="max-h-[92dvh] w-[min(96vw,570px)] max-w-none overflow-y-auto rounded-2xl p-5 sm:max-w-[570px]">
          <DialogHeader>
            <DialogTitle>Review Assistance Request</DialogTitle>
            <DialogDescription>
              Only CSR at the lending branch can select and approve staff.
            </DialogDescription>
          </DialogHeader>
          {reviewing && (
            <div className="space-y-3 pt-2">
              <p className="text-sm font-semibold">
                {reviewing.requesting_branch_name} requests {reviewing.quantity}{" "}
                {ROLE_LABEL[reviewing.requested_role]}
                {reviewing.quantity > 1 ? "s" : ""}
              </p>
              <p className="text-xs text-[var(--cs-text-secondary)]">{period(reviewing)}</p>
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                Verify each person&apos;s shift, qualifications and your own branch coverage before
                approving. Selected staff will be notified and become bookable at the receiving
                branch once they scan its attendance QR.
              </div>
              <p className="text-xs font-bold">
                Select {reviewing.quantity} staff ({selectedStaff.length} selected)
              </p>
              {loadingCandidates ? (
                <p className="p-4 text-sm">Checking staff availability…</p>
              ) : candidateError ? (
                <p role="alert" className="text-sm text-red-700">
                  {candidateError}
                </p>
              ) : candidates.length === 0 ? (
                <p className="text-sm text-[var(--cs-text-muted)]">
                  No matching active staff at the lending branch.
                </p>
              ) : (
                <div className="max-h-52 space-y-1 overflow-y-auto rounded-lg border p-2">
                  {candidates.map((candidate) => {
                    const blocked = candidate.hasBookingConflict || candidate.hasAssistanceConflict;
                    const checked = selectedStaff.includes(candidate.id);
                    return (
                      <label
                        key={candidate.id}
                        className={`flex items-center gap-3 rounded-lg p-2 text-sm ${
                          blocked ? "opacity-60" : "hover:bg-stone-50"
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={
                            blocked || (!checked && selectedStaff.length >= reviewing.quantity)
                          }
                          checked={checked}
                          onChange={(e) =>
                            setSelectedStaff((ids) =>
                              e.target.checked
                                ? [...ids, candidate.id]
                                : ids.filter((id) => id !== candidate.id)
                            )
                          }
                        />
                        <span className="flex-1">{candidate.name}</span>
                        <span className="text-[11px] text-[var(--cs-text-muted)]">
                          {candidate.hasBookingConflict
                            ? "Booking conflict"
                            : candidate.hasAssistanceConflict
                              ? "Already requested"
                              : "No booking conflict found"}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
              <div>
                <label
                  htmlFor="assistance-decision-note"
                  className="mb-1 block text-xs font-semibold"
                >
                  CSR note (optional)
                </label>
                <textarea
                  id="assistance-decision-note"
                  value={decisionNote}
                  onChange={(e) => setDecisionNote(e.target.value.slice(0, 200))}
                  rows={2}
                  className="w-full resize-none rounded-lg border p-2 text-sm"
                  placeholder="Optional reason or instructions"
                />
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReviewing(null)}
                  className="min-h-10 rounded-lg border px-3 text-sm"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => decideAssistance("decline", reviewing)}
                  className="min-h-10 rounded-lg border border-amber-300 px-3 text-sm font-semibold text-amber-900"
                >
                  Decline
                </button>
                <button
                  type="button"
                  disabled={
                    busy ||
                    loadingCandidates ||
                    Boolean(candidateError) ||
                    selectedStaff.length !== reviewing.quantity
                  }
                  onClick={() => decideAssistance("approve", reviewing)}
                  className="min-h-10 rounded-lg bg-[#155f43] px-3 text-sm font-semibold text-white disabled:opacity-50"
                >
                  Approve Staff
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
