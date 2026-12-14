"use client";

import React, { useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Banknote,
  CheckCircle2,
  ChevronRight,
  Clock,
  ExternalLink,
  ShieldAlert,
  UserCheck,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useHandoverCandidates } from "@/lib/cash-flow/use-handover-candidates";
import {
  clearPinnedIdempotencyKey,
  resolvePinnedIdempotencyKey,
  type PinnedAttemptState,
} from "@/lib/idempotency/pinned-attempt";
import { BRANCH_TIMEZONE } from "@/lib/engine/slot-time";
import type {
  FrontDeskReadinessEvaluation,
  HandoverMode,
  WorkstationRole,
} from "@/lib/queries/front-desk-readiness-contract";

export type StationTargetScope = WorkstationRole | "both";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branchId: string;
  branchName: string;
  currentStaffId: string | null;
  currentStaffName: string;
  currentRole: string;
  readiness: FrontDeskReadinessEvaluation | null;
  preferredStation: WorkstationRole;
  intent: "opening_reconciliation" | "shift_handover" | "manual";
  initialTargetScope: StationTargetScope;
  initialIncomingStaffId?: string;
  onAccepted: (updatedReadiness: FrontDeskReadinessEvaluation | null) => void;
  onRefreshReadiness: () => Promise<FrontDeskReadinessEvaluation | null>;
  onOpenFullCashAudit?: (sessionId: string) => void;
};

function formatPeso(value: number): string {
  return `₱${value.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function StationHandoverModal({
  open,
  onOpenChange,
  branchId,
  branchName,
  currentStaffId,
  currentStaffName,
  currentRole,
  readiness,
  preferredStation,
  intent,
  initialTargetScope,
  initialIncomingStaffId = "",
  onAccepted,
  onRefreshReadiness,
  onOpenFullCashAudit,
}: Props) {
  const isOpeningMode =
    intent === "opening_reconciliation" || readiness?.requiredAction === "opening_reconciliation";
  const isConciseOpening = Boolean(
    isOpeningMode && readiness?.operationalSummary.isConciseOpeningEligible
  );

  // When an incoming CSR enters CRM to claim an unassigned/occupied station for themselves vs outgoing manual handoff
  const isSelfAcceptanceFlow = Boolean(
    currentStaffId &&
      readiness &&
      (intent === "opening_reconciliation" ||
        (intent === "shift_handover" &&
          readiness.requiredAction === "shift_handover" &&
          !initialIncomingStaffId))
  );

  const [step, setStep] = useState<1 | 2 | 3>(() => (isConciseOpening ? 3 : 1));
  const [targetScope, setTargetScope] = useState<StationTargetScope>(initialTargetScope);
  const [incomingStaffId, setIncomingStaffId] = useState<string>(() =>
    initialIncomingStaffId || (isSelfAcceptanceFlow && currentStaffId ? currentStaffId : "")
  );
  const [countedCashInput, setCountedCashInput] = useState("");
  const [notes, setNotes] = useState("");
  const [acknowledgedItems, setAcknowledgedItems] = useState(isConciseOpening);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const idempotencyRef = useRef<PinnedAttemptState | null>(null);
  const inFlightRef = useRef(false);

  const activeSession = readiness?.activeCashSession ?? null;
  const candidates = useHandoverCandidates(
    branchId,
    `${activeSession?.id ?? "none"}:${activeSession?.custodianId ?? "none"}`,
    open && !isSelfAcceptanceFlow
  );

  const targetRoles: WorkstationRole[] = useMemo(() => {
    if (targetScope === "both") return ["intake", "cashier"];
    return [targetScope];
  }, [targetScope]);

  const cashCustodianId = activeSession?.custodianId ?? null;
  const effectiveIncomingId = useMemo(() => {
    if (isSelfAcceptanceFlow && currentStaffId) return currentStaffId;
    return incomingStaffId;
  }, [currentStaffId, incomingStaffId, isSelfAcceptanceFlow]);

  const incomingStaffList = useMemo(
    () =>
      candidates.rows.filter(
        (staff) => targetScope === "intake" || !cashCustodianId || staff.id !== cashCustodianId
      ),
    [candidates.rows, cashCustodianId, targetScope]
  );

  const selectedCandidate = incomingStaffList.find((s) => s.id === effectiveIncomingId);
  const effectiveIncomingName = isSelfAcceptanceFlow
    ? currentStaffName
    : (selectedCandidate?.name ?? "");

  const transfersCashCustody = Boolean(
    activeSession &&
      targetRoles.includes("cashier") &&
      cashCustodianId &&
      effectiveIncomingId !== cashCustodianId
  );

  const expectedCash = activeSession?.expectedCash ?? 0;
  const parsedCounted = Number(countedCashInput);
  const hasValidCashCount =
    countedCashInput.trim() !== "" && Number.isFinite(parsedCounted) && parsedCounted >= 0;
  const cashVariance = hasValidCashCount ? Number((parsedCounted - expectedCash).toFixed(2)) : 0;

  if (!open) return null;

  const summary = readiness?.operationalSummary;
  const priorityItems = summary?.priorityItems ?? [];
  const unresolvedCount =
    (summary?.carriedForwardBookingsCount ?? 0) +
    (summary?.historicalOpenCashSessionsCount ?? 0) +
    (summary?.activeServicesCount ?? 0) +
    (summary?.pendingHomeServiceDispatchesCount ?? 0) +
    (summary?.pendingCustomerRequestsCount ?? 0) +
    (summary?.outstandingPaymentsCount ?? 0) +
    (summary?.unresolvedTasksCount ?? 0);

  const outgoingLabel =
    readiness?.outgoingOperator?.staffName ??
    (targetScope === "cashier"
      ? (readiness?.stations.cashier.activeStaffName ?? "Unassigned")
      : targetScope === "intake"
        ? (readiness?.stations.intake.activeStaffName ?? "Unassigned")
        : (readiness?.stations.intake.activeStaffName ??
            readiness?.stations.cashier.activeStaffName ??
            "Unassigned"));

  const isUnattendedTakeover = Boolean(readiness?.outgoingOperator?.unattendedTakeover);
  const isBlockedClockIn = Boolean(
    isSelfAcceptanceFlow && currentRole === "crm" && readiness && !readiness.isCheckedIn
  );
  const needsDiscrepancyNote = transfersCashCustody && Math.abs(cashVariance) >= 0.01;

  const modeToSubmit: HandoverMode = isOpeningMode
    ? "opening"
    : targetRoles.length === 2
      ? "dual_duty"
      : isUnattendedTakeover
        ? "unattended_takeover"
        : "handover";

  const canConfirmFinal =
    !submitting &&
    !isBlockedClockIn &&
    Boolean(effectiveIncomingId) &&
    (isSelfAcceptanceFlow || candidates.status === "ready") &&
    (!transfersCashCustody || hasValidCashCount) &&
    (!needsDiscrepancyNote || notes.trim().length >= 3);

  const stationScopeLabel =
    targetScope === "both"
      ? "PC 1 (Cradle Intake) & PC 2 (Cashier POS)"
      : targetScope === "intake"
        ? "PC 1 · Cradle Intake"
        : "PC 2 · Cashier POS";

  const nowManilaLabel = new Intl.DateTimeFormat("en-PH", {
    timeZone: BRANCH_TIMEZONE,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date());

  const handleSubmit = async () => {
    if (!canConfirmFinal || !effectiveIncomingId || inFlightRef.current) return;
    setErrorMessage(null);

    if (transfersCashCustody && !hasValidCashCount) {
      setErrorMessage("Enter the physical cash count before assuming Cashier drawer custody.");
      return;
    }

    if (needsDiscrepancyNote && notes.trim().length < 3) {
      setErrorMessage("Please enter a brief explanation for the cash variance.");
      return;
    }

    const expectedVersions = targetRoles.map((role) =>
      role === "intake"
        ? (readiness?.stations.intake.version ?? 1)
        : (readiness?.stations.cashier.version ?? 1)
    );
    const businessDate =
      readiness?.businessDate ??
      new Intl.DateTimeFormat("en-CA", { timeZone: BRANCH_TIMEZONE }).format(new Date());
    const dutySessionKey =
      readiness?.dutySessionKey ?? `staff:${effectiveIncomingId}:${branchId}:${businessDate}`;

    const idempotencyKey = resolvePinnedIdempotencyKey(idempotencyRef, "crm_station_handover", {
      branchId,
      targetRoles,
      businessDate,
      dutySessionKey,
      incomingStaffId: effectiveIncomingId,
      countedCash: transfersCashCustody ? parsedCounted : null,
      notes: notes.trim() || null,
    });

    inFlightRef.current = true;
    setSubmitting(true);

    try {
      const response = await fetch("/api/crm/station-handover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "accept",
          branchId,
          stationRoles: targetRoles,
          businessDate,
          dutySessionKey,
          expectedVersions,
          mode: modeToSubmit,
          incomingStaffId: effectiveIncomingId,
          shiftLabel: readiness?.shiftLabel ?? null,
          cashSessionId: transfersCashCustody ? activeSession?.id ?? null : null,
          countedCash: transfersCashCustody ? parsedCounted : null,
          notes: notes.trim() || null,
          preferredStationRole: preferredStation,
          reviewedSummary: {
            unresolvedCount,
            previousDayClosingStatus: summary?.previousDayClosingStatus ?? "no_prior_activity",
            acknowledgedItems,
            targetRoles,
          },
          idempotencyKey,
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        code?: string;
        cashTransferred?: boolean;
        readiness?: FrontDeskReadinessEvaluation | null;
      } | null;

      if (!response.ok || !payload?.ok) {
        const msg = payload?.error ?? "Unable to confirm workstation handover.";
        setErrorMessage(msg);
        toast.error(msg);
        if (payload?.code === "STATION_VERSION_CONFLICT" && payload.readiness) {
          clearPinnedIdempotencyKey(idempotencyRef);
          onAccepted(payload.readiness);
        } else if (!isSelfAcceptanceFlow) {
          candidates.refresh();
          void onRefreshReadiness();
        }
        return;
      }

      clearPinnedIdempotencyKey(idempotencyRef);
      onAccepted(payload.readiness ?? null);
      onOpenChange(false);
      toast.success(
        payload.cashTransferred
          ? `Workstation & cash custody confirmed for ${effectiveIncomingName}.`
          : `${stationScopeLabel} confirmed under ${effectiveIncomingName}.`
      );
    } catch {
      const netMsg =
        "Network interruption while confirming handover. Station ownership was not marked accepted — retry safely with your current details.";
      setErrorMessage(netMsg);
      toast.error(netMsg);
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isOpeningMode ? "Front Desk Opening Reconciliation" : "CRM Station & Shift Handover Wizard"}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-[#E5DED5] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#EFEAE4] bg-[#FAF8F5] px-5 py-4">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#164B36]">
              {isConciseOpening
                ? `Opening Reconciliation · ${branchName}`
                : `Step ${step} of 3 · ${branchName}`}
            </span>
            <h3 className="text-base font-bold text-[#1E1916]">
              {isOpeningMode
                ? "Beginning-of-Day Workstation Opening"
                : "CRM Station & Shift Handover Wizard"}
            </h3>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
            aria-label="Close workstation dialog"
            className="rounded-lg p-1 text-[#786D61] hover:bg-[#EFEAE4] disabled:opacity-50"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Body */}
        <div className="max-h-[70dvh] space-y-4 overflow-y-auto p-5 text-xs">
          {isBlockedClockIn ? (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950"
            >
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-700" />
              <div>
                <p className="font-bold">Attendance clock-in required</p>
                <p className="mt-0.5 text-[11px]">{readiness?.eligibilityBlockedReason}</p>
              </div>
            </div>
          ) : null}

          {errorMessage ? (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-3 font-medium text-rose-900"
            >
              {errorMessage}
            </div>
          ) : null}

          {/* Concise or Full Step 1: Review operational status */}
          {step === 1 ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EAE4DC] bg-[#FAF8F5] p-3">
                <div>
                  <span className="text-[10px] font-semibold uppercase text-[#786D61]">
                    {isOpeningMode ? "Opening Operator" : "Handover Transition"}
                  </span>
                  <p className="mt-0.5 font-bold text-[#1E1916]">
                    {isOpeningMode ? (
                      effectiveIncomingName || currentStaffName
                    ) : (
                      <>
                        {outgoingLabel} → {effectiveIncomingName || "Select incoming operator"}
                      </>
                    )}
                  </p>
                </div>
                {isUnattendedTakeover ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[10px] font-bold text-amber-900">
                    <Clock className="size-3" />
                    Unattended takeover
                  </span>
                ) : null}
              </div>

              <div>
                <p className="mb-1.5 font-semibold text-[#493F37]">
                  Step 1 — Select Workstation & Review Operational Status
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
                      onClick={() => setTargetScope(key)}
                      className={`rounded-xl border p-2.5 text-center font-bold transition ${
                        targetScope === key
                          ? "border-[#164B36] bg-[#EAF5EE] text-[#164B36]"
                          : "border-[#E5DED5] bg-white text-[#5C5349] hover:bg-[#FAF8F5]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {summary ? (
                <div className="space-y-2.5">
                  <div
                    className={`rounded-xl border p-3 ${
                      summary.previousDayClosingStatus === "closed_clean" ||
                      summary.previousDayClosingStatus === "no_prior_activity"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                        : "border-amber-300 bg-amber-50 text-amber-950"
                    }`}
                  >
                    <p className="font-bold">
                      Previous day ({summary.previousBusinessDate}):{" "}
                      {summary.previousDayClosingStatus === "closed_clean"
                        ? "Properly closed"
                        : summary.previousDayClosingStatus === "no_prior_activity"
                          ? "Clean start (no open carry-overs)"
                          : summary.previousDayClosingStatus === "discrepancy"
                            ? `Closed with cash variance (${formatPeso(summary.previousCashVariance)})`
                            : "Unclosed or unresolved items carried forward"}
                    </p>
                  </div>

                  {priorityItems.length > 0 ? (
                    <div className="space-y-1.5">
                      <p className="font-semibold text-[#493F37]">
                        Operational Priorities ({priorityItems.length})
                      </p>
                      <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                        {priorityItems.map((item) => (
                          <div
                            key={item.id}
                            className={`flex items-start justify-between gap-2 rounded-xl border p-2.5 ${
                              item.priority === "critical"
                                ? "border-rose-200 bg-rose-50/70 text-rose-950"
                                : item.priority === "high"
                                  ? "border-amber-200 bg-amber-50/70 text-amber-950"
                                  : "border-[#EAE4DC] bg-[#FAF8F5] text-[#3A322B]"
                            }`}
                          >
                            <div>
                              <p className="font-bold">{item.title}</p>
                              <p className="mt-0.5 text-[11px] opacity-90">{item.detail}</p>
                            </div>
                            <Link
                              href={item.href}
                              onClick={() => onOpenChange(false)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-current/20 bg-white px-2 py-1 text-[10px] font-bold hover:bg-[#FAF8F5]"
                            >
                              <span>Open</span>
                              <ExternalLink className="size-2.5" />
                            </Link>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-950">
                      All queues clear — no carried-forward bookings, open services, or unpaid
                      sessions require attention.
                    </div>
                  )}
                </div>
              ) : null}
            </>
          ) : null}

          {/* Step 2: Reconcile responsibilities */}
          {step === 2 ? (
            <>
              <p className="text-[#5C5349]">
                <strong>Step 2 — Reconcile Responsibilities:</strong> Confirm operational queue and
                {targetScope === "intake"
                  ? " leave any station notes."
                  : " reconcile cashier custody if an open drawer transfers."}
              </p>

              {!transfersCashCustody ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-950">
                  <p className="font-bold">
                    {targetScope === "intake"
                      ? "Intake-only handover"
                      : "No active drawer custody transfer required"}
                  </p>
                  <p className="mt-0.5 text-[11px]">
                    {targetScope === "intake"
                      ? "No physical cash count is required for PC 1 (Intake) handover."
                      : "No open cash drawer belongs to another custodian right now."}
                  </p>
                </div>
              ) : (
                <div className="space-y-3 rounded-xl border border-[#EAE4DC] bg-[#FAF8F5] p-3.5">
                  <div className="flex items-center gap-2 font-bold text-[#1E1916]">
                    <Banknote className="size-4 text-[#164B36]" />
                    <span>Cashier Custody Reconciliation ({activeSession?.cashDrawerName})</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div>
                      <span className="text-[#6B5D52]">Outgoing Custodian</span>
                      <p className="font-bold text-[#1E1916]">
                        {activeSession?.custodianName ?? outgoingLabel}
                      </p>
                    </div>
                    <div>
                      <span className="text-[#6B5D52]">Expected Drawer Cash</span>
                      <p className="font-bold tabular-nums text-[#164B36]">
                        {formatPeso(expectedCash)}
                      </p>
                    </div>
                  </div>
                  <label className="block font-bold text-[#493F37]">
                    Physical Drawer Cash Counted (PHP) <span className="text-rose-600">*</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      inputMode="decimal"
                      value={countedCashInput}
                      onChange={(e) => setCountedCashInput(e.target.value)}
                      placeholder="0.00"
                      className="mt-1 h-10 w-full rounded-xl border border-[#DCD4CA] bg-white px-3 text-sm font-bold tabular-nums"
                    />
                  </label>
                  {hasValidCashCount ? (
                    <div
                      className={`flex items-center justify-between rounded-lg border p-2.5 font-semibold ${
                        cashVariance === 0
                          ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                          : "border-amber-300 bg-amber-50 text-amber-950"
                      }`}
                    >
                      <span>
                        {cashVariance === 0
                          ? "Balanced (Matches Expected)"
                          : cashVariance > 0
                            ? "Cash Overage (+)"
                            : "Cash Shortage (-)"}
                      </span>
                      <span className="tabular-nums">
                        {cashVariance > 0
                          ? `+${formatPeso(cashVariance)}`
                          : formatPeso(cashVariance)}
                      </span>
                    </div>
                  ) : null}
                </div>
              )}

              <label className="flex items-start gap-2 rounded-xl border border-[#E5DED5] bg-white p-3">
                <input
                  type="checkbox"
                  checked={acknowledgedItems}
                  onChange={(e) => setAcknowledgedItems(e.target.checked)}
                  className="mt-0.5 size-4 accent-[#164B36]"
                />
                <span className="text-[#3A322B]">
                  I have reviewed active services, pending bookings, and operational items for{" "}
                  <strong>{branchName}</strong>.
                </span>
              </label>

              <label className="block font-bold text-[#493F37]">
                {needsDiscrepancyNote
                  ? "Discrepancy Explanation (Required)"
                  : "Handover / Shift Notes (Optional)"}
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={
                    needsDiscrepancyNote
                      ? "Explain cash variance reason..."
                      : "Any pending guest instructions or drawer notes..."
                  }
                  className="mt-1 h-9 w-full rounded-xl border border-[#DCD4CA] bg-white px-3 text-xs"
                />
              </label>
            </>
          ) : null}

          {/* Step 3: Accept workstation (also used directly for Concise Beginning-of-Day Opening) */}
          {step === 3 ? (
            <>
              {isConciseOpening ? (
                <div className="space-y-3">
                  <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-950">
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-700" />
                    <div>
                      <p className="font-bold">
                        Previous business day closed cleanly · 0 unresolved carry-overs
                      </p>
                      <p className="mt-0.5 text-[11px]">
                        Confirm workstation responsibility for {branchName} to begin today&apos;s
                        operations.
                      </p>
                    </div>
                  </div>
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
                        onClick={() => setTargetScope(key)}
                        className={`rounded-xl border p-2 text-center font-bold transition ${
                          targetScope === key
                            ? "border-[#164B36] bg-[#EAF5EE] text-[#164B36]"
                            : "border-[#E5DED5] bg-white text-[#5C5349]"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {!isSelfAcceptanceFlow ? (
                <div className="space-y-2">
                  <label className="block font-bold text-[#493F37]">
                    Incoming CRM Operator
                    <select
                      aria-label="Incoming CRM Operator"
                      disabled={submitting || candidates.status !== "ready"}
                      value={selectedCandidate?.id ?? ""}
                      onChange={(e) => setIncomingStaffId(e.target.value)}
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
                    <p className="text-xs text-amber-800">
                      No other eligible incoming CSR is currently clocked in at this branch.
                    </p>
                  ) : null}
                  <button
                    type="button"
                    disabled={submitting || candidates.status === "loading"}
                    onClick={candidates.refresh}
                    className="text-xs underline"
                  >
                    Refresh eligibility
                  </button>
                </div>
              ) : null}

              <div className="rounded-xl border border-[#EAE4DC] bg-[#FAF8F5] p-3.5 space-y-2">
                <div className="flex items-center gap-1.5 font-bold text-[#164B36]">
                  <UserCheck className="size-4" />
                  <span>Handover Summary</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#6B5D52]">Incoming Operator:</span>
                  <strong className="text-[#1E1916]">
                    {effectiveIncomingName || "Not selected"}
                  </strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#6B5D52]">Workstation:</span>
                  <strong className="text-[#1E1916]">{stationScopeLabel}</strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#6B5D52]">Reviewed Responsibilities:</span>
                  <strong>{acknowledgedItems ? "Reviewed" : `${priorityItems.length} listed`}</strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#6B5D52]">Remaining Unresolved Items:</span>
                  <strong>{unresolvedCount}</strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#6B5D52]">Financial Custody:</span>
                  <strong className="tabular-nums">
                    {transfersCashCustody
                      ? `Counted ${formatPeso(hasValidCashCount ? parsedCounted : 0)} (Var ${formatPeso(cashVariance)})`
                      : "No drawer transfer"}
                  </strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#6B5D52]">Timestamp:</span>
                  <strong>{nowManilaLabel}</strong>
                </div>
              </div>
            </>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[#EFEAE4] bg-[#FAF8F5] px-5 py-3.5 text-xs">
          {step > 1 && !isConciseOpening ? (
            <button
              type="button"
              disabled={submitting}
              onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
              className="rounded-xl border border-[#DCD4CA] bg-white px-3.5 py-2 font-semibold text-[#5C5349]"
            >
              Back
            </button>
          ) : isConciseOpening ? (
            <button
              type="button"
              disabled={submitting}
              onClick={() => setStep(1)}
              className="rounded-xl border border-[#DCD4CA] bg-white px-3 py-2 font-semibold text-[#5C5349]"
            >
              Inspect Details
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            {step < 3 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
                className="inline-flex items-center gap-1 rounded-xl bg-[#164B36] px-4 py-2 font-bold text-white"
              >
                <span>Next Step</span>
                <ChevronRight className="size-3.5" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={!canConfirmFinal}
                  onClick={() => void handleSubmit()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#164B36] px-4 py-2 font-bold text-white disabled:opacity-50"
                >
                  <CheckCircle2 className="size-4" />
                  <span>
                    {submitting ? "Confirming…" : "Accept handover & begin operations"}
                  </span>
                </button>
                {activeSession && onOpenFullCashAudit ? (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenChange(false);
                      onOpenFullCashAudit(activeSession.id);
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
  );
}
