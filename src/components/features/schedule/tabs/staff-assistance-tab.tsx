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
  type CrmShiftCoordinationItem,
  type CrmShiftCoordinationSnapshot,
} from "@/app/(dashboard)/crm/schedule/shift-coordination-actions";
import type { AssistanceRole, AssistanceVisitType } from "@/lib/staff/interbranch-assistance-contract";
import type { ShiftRequestKind, ShiftRequestLifecycleStatus } from "@/lib/schedule/shift-coordination";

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
        !coordRequester ||
        peer.systemRole.toLowerCase() === coordRequester.systemRole.toLowerCase()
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

  function decideAssistance(
    decision: "approve" | "decline" | "cancel",
    request: AssistanceView
  ) {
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

  return (
    <section
      className="min-w-0 space-y-4"
      aria-label="Assistance and shift request coordination"
    >
      {/* Unified Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-4 sm:p-5">
        <div>
          <div className="mb-1 inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-emerald-800">
            <ArrowLeftRight className="size-4" /> Schedule coordination
          </div>
          <h2 className="text-xl font-extrabold text-[var(--cs-text)]">
            Assistance &amp; Shift Requests
          </h2>
          <p className="mt-1 text-xs text-[var(--cs-text-muted)]">
            Coordinate within-branch shift swaps, day-off coverage, and temporary inter-branch staff assistance.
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

      {/* SECTION 1: SHIFT SWAPS & COVERAGE */}
      {section === "shift_requests" ? (
        <div className="space-y-4">
          <div
            role="note"
            className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950"
          >
            <ShieldCheck className="mt-0.5 size-4 shrink-0" />
            <p>
              Colleague consent is required before schedules change. When CRM initiates a swap or coverage request, the chosen colleague receives a push &amp; Staff PWA notice and decides independently.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Shift request filters"
              className="flex max-w-full gap-1 overflow-x-auto rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-1"
            >
              {shiftFilterOptions.map((option) => (
                <button
                  type="button"
                  key={option.key}
                  role="tab"
                  aria-selected={shiftFilter === option.key}
                  onClick={() => setShiftFilter(option.key)}
                  className={`whitespace-nowrap rounded-md px-3 py-2 text-xs font-semibold ${
                    shiftFilter === option.key
                      ? "bg-[#155f43] text-white"
                      : "text-[var(--cs-text-secondary)] hover:bg-[var(--cs-surface-warm)]"
                  }`}
                >
                  {option.label} <span className="ml-1 tabular-nums">{option.count}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setShiftLoading(true);
                void refreshShiftCoordination();
              }}
              className="min-h-9 rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] px-3 text-xs font-semibold"
            >
              Refresh
            </button>
          </div>

          {shiftLoading ? (
            <p className="rounded-lg bg-[var(--cs-surface)] p-6 text-sm text-[var(--cs-text-muted)]">
              Loading shift swap and coverage requests…
            </p>
          ) : shiftError ? (
            <p
              role="alert"
              className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
            >
              {shiftError}
            </p>
          ) : visibleShiftItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--cs-border-soft)] bg-[var(--cs-surface)] px-4 py-10 text-center">
              <ArrowLeftRight className="mx-auto mb-3 size-8 text-emerald-700" />
              <h3 className="text-sm font-bold">No shift requests in this view</h3>
              <p className="mt-1 text-xs text-[var(--cs-text-muted)]">
                Staff-submitted requests and CRM-assisted requests appear here with real-time acceptance status.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {visibleShiftItems.map((item) => {
                const statusBadge = SHIFT_STATUS_BADGE[item.lifecycleStatus];
                const isAwaiting = item.lifecycleStatus === "awaiting_colleague";
                return (
                  <article
                    key={item.notificationId}
                    className="flex flex-col gap-3 rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-bold text-stone-800">
                          {item.requestKind === "coverage" ? "Coverage" : "Shift Swap"}
                        </span>
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${statusBadge.className}`}
                        >
                          {statusBadge.label}
                        </span>
                        {item.initiatorMode === "crm_assisted" ? (
                          <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10.5px] font-semibold text-sky-800">
                            CRM-assisted ({item.crmCoordinatorName ?? "Front Desk"})
                          </span>
                        ) : null}
                      </div>

                      <div className="text-sm font-bold text-[var(--cs-text)]">
                        {item.requesterName}{" "}
                        <ArrowRight className="inline size-3.5 text-[var(--cs-text-muted)]" />{" "}
                        {item.colleagueName}
                      </div>

                      <p className="flex flex-wrap items-center gap-2 text-xs text-[var(--cs-text-secondary)]">
                        <Clock3 className="size-3.5" />
                        <span>{formatYmd(item.targetDate)}</span>
                        <span>· Requester: {item.requesterShiftSummary}</span>
                        <span>
                          · Colleague:{" "}
                          {item.requestKind === "coverage"
                            ? "Off Duty -> Covers Shift"
                            : item.colleagueShiftSummary}
                        </span>
                      </p>

                      {item.note ? (
                        <p className="text-xs text-[var(--cs-text-muted)]">Note: {item.note}</p>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {isAwaiting ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleCrmCancelShiftRequest(item)}
                          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                        >
                          <XCircle className="size-3.5" />
                          Cancel Request
                        </button>
                      ) : item.lifecycleStatus === "accepted" ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                          <CheckCircle2 className="size-4" />
                          Schedule Updated
                        </span>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {/* SECTION 2: INTERBRANCH ASSISTANCE (Strictly Preserved Backend & Domain Separation) */}
      {section === "interbranch_assistance" ? (
        !assistanceEnabled ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-950">
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" />
              <div>
                <p className="font-bold">Interbranch Assistance is disabled in this environment</p>
                <p className="mt-1">
                  Inter-branch borrowing (`staff_assistance_requests` / Stage C) activates when `CRADLEHUB_INTERBRANCH_ASSISTANCE_ENABLED` is enabled. Within-branch shift swaps and coverage remain active under Shift Swaps &amp; Coverage.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div
              role="note"
              className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950"
            >
              <ShieldCheck className="mt-0.5 size-4 shrink-0" />
              <p>
                Stage C active: approved staff receive a personal notice, clock out from their home branch, and scan this branch&apos;s attendance QR on arrival to become bookable for shifts and services.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                role="tablist"
                aria-label="Assistance request filters"
                className="flex max-w-full gap-1 overflow-x-auto rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-1"
              >
                {filterOptions.map((option) => (
                  <button
                    type="button"
                    key={option.key}
                    role="tab"
                    aria-selected={filter === option.key}
                    onClick={() => setFilter(option.key)}
                    className={`whitespace-nowrap rounded-md px-3 py-2 text-xs font-semibold ${
                      filter === option.key
                        ? "bg-[#155f43] text-white"
                        : "text-[var(--cs-text-secondary)] hover:bg-[var(--cs-surface-warm)]"
                    }`}
                  >
                    {option.label} <span className="ml-1 tabular-nums">{option.count}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  setLoading(true);
                  void refreshAssistance();
                }}
                className="min-h-9 rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] px-3 text-xs font-semibold"
              >
                Refresh
              </button>
            </div>

            {loading ? (
              <p className="rounded-lg bg-[var(--cs-surface)] p-6 text-sm text-[var(--cs-text-muted)]">
                Loading assistance requests…
              </p>
            ) : loadError ? (
              <p
                role="alert"
                className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900"
              >
                {loadError}
              </p>
            ) : visible.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--cs-border-soft)] bg-[var(--cs-surface)] px-4 py-10 text-center">
                <UsersRound className="mx-auto mb-3 size-8 text-emerald-700" />
                <h3 className="text-sm font-bold">No requests in this view</h3>
                <p className="mt-1 text-xs text-[var(--cs-text-muted)]">
                  Use Request Interbranch Staff whenever your branch needs temporary cross-branch coverage.
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {visible.map((request) => {
                  const canReview = Boolean(
                    isCrmStaff &&
                      request.lending_branch_id === branchId &&
                      request.status === "requested"
                  );
                  const canCancel =
                    request.requesting_branch_id === branchId && request.status === "requested";
                  return (
                    <article
                      key={request.id}
                      className="flex flex-col gap-3 rounded-xl border border-[var(--cs-border-soft)] bg-[var(--cs-surface)] p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="text-sm text-[var(--cs-text)]">
                            {request.quantity} {ROLE_LABEL[request.requested_role]}
                            {request.quantity > 1 ? "s" : ""} needed
                          </strong>
                          <span
                            className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${badgeClass(request.status)}`}
                          >
                            {STATUS_LABEL[request.status]}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--cs-text-secondary)]">
                          {request.requesting_branch_name}{" "}
                          <ArrowRight className="inline size-3" /> requesting from{" "}
                          {request.lending_branch_name}
                        </p>
                        <p className="flex flex-wrap items-center gap-2 text-xs text-[var(--cs-text-muted)]">
                          <Clock3 className="size-3.5" /> {period(request)}
                          <span>
                            · {request.visit_type === "home_service" ? "Home Service" : "In-spa"}
                          </span>
                        </p>
                        {request.notes && (
                          <p className="text-xs text-[var(--cs-text-muted)]">
                            Note: {request.notes}
                          </p>
                        )}
                        {request.assignments && request.assignments.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            {request.assignments.map((a) => {
                              const badge = ASSIGNMENT_STATUS_BADGE[a.status];
                              return (
                                <span
                                  key={a.staff_id}
                                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badge.className}`}
                                >
                                  <span>{a.staff_name}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>{badge.label}</span>
                                </span>
                              );
                            })}
                          </div>
                        ) : request.selected_staff_names.length > 0 ? (
                          <p className="text-xs font-semibold text-emerald-800">
                            Selected: {request.selected_staff_names.join(", ")}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {canReview && (
                          <button
                            type="button"
                            onClick={() => void openReview(request)}
                            className="min-h-9 rounded-lg bg-[#155f43] px-4 text-xs font-bold text-white"
                          >
                            Review Request
                          </button>
                        )}
                        {canCancel && (
                          <button
                            type="button"
                            onClick={() => decideAssistance("cancel", request)}
                            disabled={busy}
                            className="min-h-9 rounded-lg border border-[var(--cs-border-soft)] px-3 text-xs font-semibold text-[var(--cs-text-secondary)]"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )
      ) : null}

      {/* CRM-ASSISTED SHIFT SWAP / COVERAGE DIALOG */}
      <Dialog open={coordOpen} onOpenChange={setCoordOpen}>
        <DialogContent className="max-h-[92dvh] w-[min(96vw,540px)] max-w-none overflow-y-auto rounded-2xl p-5 sm:max-w-[540px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-lg">
              <ArrowLeftRight className="size-5 text-emerald-700" />
              Coordinate Shift Swap or Coverage
            </DialogTitle>
            <DialogDescription>
              Initiate a branch shift request without changing schedules until the colleague accepts.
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
              No consent is bypassed: the selected colleague must still tap Accept on their Staff PWA before schedule overrides or attendance eligibility update.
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
              The lending branch CSR confirms the requested duty period with the staff member. An end time earlier than the start time means the next day.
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
              CSR at the lending branch selects and approves staff. Once approved, selected staff must clock out at their home branch and scan your attendance QR upon arrival to become bookable.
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
                Verify each person&apos;s shift, qualifications and your own branch coverage before approving. Selected staff will be notified and become bookable at the receiving branch once they scan its attendance QR.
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
                <label htmlFor="assistance-decision-note" className="mb-1 block text-xs font-semibold">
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
