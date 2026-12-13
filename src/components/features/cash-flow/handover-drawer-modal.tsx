"use client";

import React, { useRef, useState } from "react";
import { useHandoverCandidates } from "@/lib/cash-flow/use-handover-candidates";
import {
  clearPinnedIdempotencyKey,
  resolvePinnedIdempotencyKey,
  type PinnedAttemptState,
} from "@/lib/idempotency/pinned-attempt";
import { notifyBookingsChanged } from "@/lib/bookings/bookings-client-events";
import { ArrowLeftRight, Loader2, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { handoverCashSessionAction } from "@/lib/cash-flow/cash-flow-actions";
import type { CashSessionSummary, StaffOption } from "@/lib/cash-flow/cash-flow-types";

interface HandoverDrawerModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: CashSessionSummary | null;
  staffOptions: StaffOption[];
  preferredIncomingStaffId?: string | null;
  onSuccess: (handoverId?: string) => void;
}

export function HandoverDrawerModal(props: HandoverDrawerModalProps) {
  if (!props.open || !props.session) return null;
  return (
    <HandoverDrawerContent
      key={`${props.session.branchId}:${props.session.id}:${props.session.currentCustodianId ?? props.session.openedBy}`}
      {...props}
    />
  );
}

function HandoverDrawerContent({
  open,
  onOpenChange,
  session,
  preferredIncomingStaffId,
  onSuccess,
}: HandoverDrawerModalProps) {
  const currentCustodianId = session?.currentCustodianId || session?.openedBy || "";
  const currentCustodianName = session?.currentCustodianName || session?.openedByName || "Staff";
  const candidates = useHandoverCandidates(
    session?.branchId,
    `${session?.id}:${currentCustodianId}`,
    open
  );
  const eligibleStaff = candidates.rows.filter((member) => member.id !== currentCustodianId);

  const [nextStaffId, setNextStaffId] = useState("");
  const selectedStaffId = eligibleStaff.some((member) => member.id === nextStaffId)
    ? nextStaffId
    : (eligibleStaff.find((member) => member.id === preferredIncomingStaffId)?.id ?? "");
  const [physicalCount, setPhysicalCount] = useState("");
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const attempt = useRef<PinnedAttemptState | null>(null);
  const submitting = useRef(false);

  if (!open || !session) return null;

  const counted = Number(physicalCount);
  const hasCount = physicalCount.trim() !== "" && Number.isFinite(counted) && counted >= 0;
  const variance = hasCount ? counted - session.expectedCash : 0;

  const canSubmit =
    candidates.status === "ready" && !!session.id && !!selectedStaffId && hasCount && !isSubmitting;

  const formatPeso = (val: number) =>
    `₱${val.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit || submitting.current) return;
    submitting.current = true;

    setError(null);
    setIsSubmitting(true);

    try {
      const payload = {
        sessionId: session.id,
        incomingCustodianId: selectedStaffId,
        countedCash: counted,
        notes: notes.trim() || undefined,
      };
      const result = await handoverCashSessionAction({
        ...payload,
        idempotencyKey: resolvePinnedIdempotencyKey(attempt, "drawer_handover", payload),
      });

      if (!result.ok) {
        setError(result.error || "Unable to complete handover.");
        candidates.refresh();
        return;
      }

      clearPinnedIdempotencyKey(attempt);
      notifyBookingsChanged();
      onOpenChange(false);
      onSuccess(result.handover?.id);
    } catch {
      setError(
        "The handover could not be confirmed. Refresh the drawer to verify custody before retrying with the same details."
      );
      candidates.refresh();
    } finally {
      setIsSubmitting(false);
      submitting.current = false;
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!isSubmitting) onOpenChange(nextOpen);
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="w-full max-w-md sm:max-w-md gap-0 overflow-hidden rounded-2xl border border-[#E5DED5] bg-white p-0 shadow-2xl"
      >
        <div className="flex items-start justify-between border-b border-[#EFEAE4] px-5 py-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
              <ArrowLeftRight className="h-5 w-5" />
            </div>

            <div>
              <DialogTitle className="text-base font-bold text-[#1E1916]">
                Hand over drawer
              </DialogTitle>

              <DialogDescription className="mt-0.5 text-xs text-[#7B6D61]">
                {session.cashDrawerName} · Shift custody handover
              </DialogDescription>
            </div>
          </div>

          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onOpenChange(false)}
            className="rounded-lg p-1.5 text-[#7B6D61] transition hover:bg-[#F5F2EE] disabled:opacity-50"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {/* Current Custodian & Expected Cash Info */}
          <div className="rounded-xl border border-[#EAE4DC] bg-[#FAF8F5] p-3.5 space-y-2">
            <div className="flex justify-between items-center text-xs">
              <span className="text-[#6B5D52]">Current custodian:</span>
              <span className="font-semibold text-[#1E1916]">{currentCustodianName}</span>
            </div>
            <div className="flex justify-between items-center text-xs">
              <span className="text-[#6B5D52]">Expected drawer cash:</span>
              <span className="font-bold text-[#163E32] tabular-nums text-sm">
                {formatPeso(session.expectedCash)}
              </span>
            </div>
          </div>

          {/* Physical Count Input */}
          <div>
            <label
              htmlFor="handover-physical-count"
              className="mb-1.5 block text-xs font-semibold text-[#493F37]"
            >
              Physical count <span className="text-rose-500">*</span>
            </label>

            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-[#6B5D52]">
                ₱
              </span>

              <input
                id="handover-physical-count"
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={physicalCount}
                onChange={(event) => setPhysicalCount(event.target.value)}
                disabled={isSubmitting}
                placeholder="0.00"
                className="h-12 w-full rounded-xl border border-[#DCD4CA] bg-white pl-8 pr-3 text-lg font-bold tabular-nums text-[#1E1916] outline-none transition focus:border-[#1B4D3E] focus:ring-2 focus:ring-[#1B4D3E]/10 disabled:bg-[#F7F5F2]"
              />
            </div>
          </div>

          {/* Live Variance Display */}
          {hasCount && (
            <div
              className={`rounded-xl border p-3 text-xs flex justify-between items-center ${
                variance === 0
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : variance > 0
                    ? "border-blue-200 bg-blue-50 text-blue-900"
                    : "border-amber-200 bg-amber-50 text-amber-900"
              }`}
            >
              <span className="font-medium">
                {variance === 0
                  ? "Count matches expected (Balanced)"
                  : variance > 0
                    ? "Overage (+)"
                    : "Shortage (-)"}
              </span>
              <span className="font-bold tabular-nums text-sm">
                {variance > 0 ? `+${formatPeso(variance)}` : formatPeso(variance)}
              </span>
            </div>
          )}

          {/* Next CSR Selector */}
          <div>
            <label
              htmlFor="handover-next-csr"
              className="mb-1.5 block text-xs font-semibold text-[#493F37]"
            >
              Next CSR / Custodian <span className="text-rose-500">*</span>
            </label>

            {candidates.status === "loading" ? (
              <p className="text-xs text-[#6B5D52]">Checking current shift and attendance…</p>
            ) : candidates.status === "error" ? (
              <p role="alert" className="text-xs text-rose-800">
                {candidates.message}
              </p>
            ) : eligibleStaff.length === 0 ? (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 p-2.5 rounded-lg">
                No eligible incoming cashier is currently clocked in for an active shift at this
                branch.
              </p>
            ) : (
              <select
                id="handover-next-csr"
                value={selectedStaffId}
                onChange={(event) => setNextStaffId(event.target.value)}
                disabled={isSubmitting}
                className="h-11 w-full rounded-xl border border-[#DCD4CA] bg-white px-3 text-sm text-[#1E1916] outline-none transition focus:border-[#1B4D3E] focus:ring-2 focus:ring-[#1B4D3E]/10 disabled:bg-[#F7F5F2]"
              >
                <option value="">Select a clocked-in custodian</option>
                {eligibleStaff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              disabled={isSubmitting || candidates.status === "loading"}
              onClick={candidates.refresh}
              className="mt-2 text-xs underline"
            >
              Refresh eligibility
            </button>
          </div>

          {/* Optional Notes */}
          <div>
            <label
              htmlFor="handover-notes"
              className="mb-1.5 block text-xs font-semibold text-[#493F37]"
            >
              Handover note <span className="ml-1 font-normal text-[#9C8878]">optional</span>
            </label>

            <input
              id="handover-notes"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              disabled={isSubmitting}
              maxLength={250}
              placeholder="Example: Count verified together"
              className="h-11 w-full rounded-xl border border-[#DCD4CA] bg-white px-3 text-sm text-[#1E1916] outline-none transition focus:border-[#1B4D3E] focus:ring-2 focus:ring-[#1B4D3E]/10 disabled:bg-[#F7F5F2]"
            />
          </div>

          {error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs leading-5 text-rose-800">
              {error}
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-3 border-t border-[#EFEAE4] pt-4">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => onOpenChange(false)}
              className="rounded-lg border border-[#DED7CF] bg-white px-4 py-2.5 text-xs font-semibold text-[#493F37] transition hover:bg-[#F8F6F3] disabled:opacity-50"
            >
              Cancel
            </button>

            <button
              type="submit"
              disabled={!canSubmit}
              className="inline-flex min-w-[140px] items-center justify-center gap-2 rounded-lg bg-[#1F4E33] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[#163B26] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Confirming…
                </>
              ) : (
                "Confirm Handover"
              )}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
