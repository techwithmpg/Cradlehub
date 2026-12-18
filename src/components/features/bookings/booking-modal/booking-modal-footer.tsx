"use client";

import { AlertTriangle, Check, Loader2, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import type { BookingModalStateHandle } from "./use-booking-modal-state";

type BookingModalFooterProps = {
  state: BookingModalStateHandle;
};

/**
 * Pinned footer housing failure/retry diagnostics and primary submission actions.
 */
export function BookingModalFooter({ state }: BookingModalFooterProps) {
  const {
    isReschedule,
    isSaving,
    slotChecking,
    loadingCustomerIdentity,
    pendingDriverRetry,
    driverId,
    formDiagnostic,
    formError,
    unresolvedSubmission,
    isDraftModifiedSinceSubmission,
    restoreSubmittedDraft,
    clearUnresolvedSubmissionState,
    retryDriverAssignment,
    assignDriverLater,
    handleCancel,
    submit,
  } = state;

  const diagnosticTarget = formDiagnostic
    ? [
        typeof formDiagnostic.guestIndex === "number"
          ? `Guest ${formDiagnostic.guestIndex + 1}`
          : null,
        formDiagnostic.guestName ?? null,
        formDiagnostic.serviceName ?? null,
        formDiagnostic.target ?? null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  const submitLabel = isSaving
    ? "Saving…"
    : slotChecking
      ? "Checking…"
      : loadingCustomerIdentity
        ? "Verifying…"
        : unresolvedSubmission && isDraftModifiedSinceSubmission
          ? "Pending Submission Unresolved"
          : unresolvedSubmission
            ? isReschedule
              ? "Verify & Replay Changes"
              : "Verify & Replay Booking"
            : isReschedule
              ? "Save Changes"
              : state.groupBooking ? `Confirm ${state.confirmationGuests.length} guest(s)` : "Confirm booking";

  return (
    <footer className="shrink-0 space-y-2.5 border-t border-[var(--cs-border)] bg-[var(--cs-surface)] px-4 py-3 sm:px-5">
      {state.pendingSaveMessage ? (
        <p role="status" className="text-xs text-[var(--cs-text-muted)]">
          {state.pendingSaveMessage}
        </p>
      ) : null}
      {pendingDriverRetry ? (
        <div
          role="alert"
          data-testid="driver-assignment-attention-card"
          className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50/90 px-3 py-2 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0">
            <p className="font-semibold">Booking created. Driver assignment requires attention.</p>
            <p className="mt-0.5 text-[11px] leading-snug text-amber-900">
              {pendingDriverRetry.errorMessage}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={pendingDriverRetry.retrying || !driverId}
              onClick={() => void retryDriverAssignment()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#1F4E33] px-3 text-xs font-semibold text-white transition hover:bg-[#173c27] disabled:opacity-50"
            >
              {pendingDriverRetry.retrying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Retry Driver Assignment</span>
            </button>
            <button
              type="button"
              disabled={pendingDriverRetry.retrying}
              onClick={assignDriverLater}
              className="inline-flex h-8 items-center rounded-lg border border-amber-400 bg-white px-3 text-xs font-semibold text-amber-950 transition hover:bg-amber-100 disabled:opacity-50"
            >
              Assign Later &amp; Finish
            </button>
          </div>
        </div>
      ) : null}

      {formDiagnostic || formError ? (
        <div
          role="alert"
          data-testid="crm-booking-failure-card"
          className="rounded-lg border border-red-200 bg-red-50/90 px-3 py-2 text-xs text-red-950"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold text-red-900">
                    {formDiagnostic?.title ?? "Booking could not be saved"}
                  </p>
                  {diagnosticTarget ? (
                    <span className="rounded bg-white/90 px-1.5 py-0.5 text-[11px] font-medium text-red-900 ring-1 ring-red-200">
                      {diagnosticTarget}
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 text-[11px] leading-snug text-red-900">
                  {formDiagnostic?.message ?? formError}
                </p>
                {formDiagnostic?.correctiveAction ? (
                  <p className="mt-1 text-[11px] font-medium text-red-950">
                    Suggested action: {formDiagnostic.correctiveAction}
                  </p>
                ) : null}
              </div>
            </div>

            {unresolvedSubmission ? (
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {isDraftModifiedSinceSubmission ? (
                  <button
                    type="button"
                    onClick={restoreSubmittedDraft}
                    className="inline-flex h-7 items-center rounded-md border border-red-300 bg-white px-2.5 text-[11px] font-semibold text-red-900 hover:bg-red-100"
                  >
                    Restore Submitted Draft
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={clearUnresolvedSubmissionState}
                  className="inline-flex h-7 items-center rounded-md border border-red-300 bg-white px-2.5 text-[11px] font-semibold text-red-900 hover:bg-red-100"
                >
                  I Verified: Not Created (Start New Submission)
                </button>
              </div>
            ) : null}
          </div>

          {isDraftModifiedSinceSubmission && unresolvedSubmission ? (
            <p className="mt-1.5 text-[11px] font-medium text-red-900">
              Draft modified during unresolved submission — restore the submitted draft or confirm
              whether the original request completed before starting a new submission.
            </p>
          ) : formDiagnostic?.retrySafety === "verify_first" ? (
            <p className="mt-1.5 text-[11px] font-medium text-red-900">
              Do not resubmit blindly — check existing bookings before retrying. Replay uses the
              original submission key to prevent duplicates.
            </p>
          ) : null}
        </div>
      ) : null}

      {state.intakeFirst ? (
        <p className="text-xs text-[var(--cs-text-muted)]">
          Receive the client now, even if staff, rooms or drivers are unavailable.
          The request stays pending until arrangements are confirmed. No payment or reservation is recorded by intake.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-[var(--cs-text-muted)]">
          <span>
            {state.groupBooking
              ? `${state.confirmationGuests.length} selected guests · ₱${state.groupTotalPrice.toLocaleString("en-PH")}`
              : state.serviceSummaryLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isReschedule ? (
            <button
              type="button"
              disabled={
                isSaving ||
                slotChecking ||
                loadingCustomerIdentity ||
                state.paymentReceived ||
                Boolean(pendingDriverRetry) ||
                Boolean(unresolvedSubmission)
              }
              onClick={() => void state.savePendingRequest()}
              className={cn(
                "inline-flex h-9 items-center rounded-lg px-3 text-xs font-semibold disabled:opacity-55",
                state.intakeFirst && !state.paymentReceived
                  ? "bg-[#1F4E33] text-white shadow-xs hover:bg-[#173c27]"
                  : "border border-[var(--cs-border)]"
              )}
            >
              {state.intakeFirst ? "Receive client" : "Save request · arrange later"}
            </button>
          ) : null}
          <button
            type="button"
            disabled={isSaving}
            onClick={handleCancel}
            className="inline-flex h-9 items-center justify-center rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-4 text-xs font-semibold text-[var(--cs-text)] transition hover:bg-[var(--cs-surface-warm)] disabled:opacity-55"
          >
            Cancel
          </button>

          <button
            type="button"
            disabled={
              isSaving ||
              slotChecking ||
              loadingCustomerIdentity ||
              isDraftModifiedSinceSubmission ||
              (state.groupBooking && state.confirmationGuests.length===0) ||
              Boolean(pendingDriverRetry)
            }
            onClick={() => void submit()}
            className={cn(
              "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-4 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-55",
              state.intakeFirst && !state.paymentReceived
                ? "border border-[var(--cs-border)] bg-[var(--cs-surface)] text-[var(--cs-text)]"
                : "bg-[#1F4E33] text-white shadow-xs hover:bg-[#173c27]"
            )}
          >
            {isSaving || slotChecking || loadingCustomerIdentity ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{submitLabel}</span>
          </button>
        </div>
      </div>
    </footer>
  );
}
