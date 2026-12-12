"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Check, CircleCheckBig, Clock3, Copy, Loader2, MapPin } from "lucide-react";
import { toast } from "sonner";
import { BrandLogo } from "@/components/shared/brand-logo";
import { cn } from "@/lib/utils";
import type { PublicScanResult } from "@/lib/attendance/types";
import type { BranchCorrectionScanDetails } from "@/lib/staff/branch-correction-types";
import {
  formatAttendanceDate,
  formatAttendanceTime,
  formatShiftLabel,
  formatWorkedMinutes,
} from "./public-scan-format";
import styles from "./public-scan-processor.module.css";

function formatRemaining(ms: number): string {
  if (ms <= 0) return "00:00";
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function Countdown({ dueAt }: { dueAt: string }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const dueMs = new Date(dueAt).getTime();
  const remaining = Number.isFinite(dueMs) ? dueMs - now : 0;

  return <strong className={styles.countdown}>{formatRemaining(remaining)}</strong>;
}

type PublicScanResultViewProps = {
  result: PublicScanResult;
  branchCorrectionState?: {
    status: "idle" | "pending" | "success" | "error";
    message: string | null;
  };
  earlyDeparturePending?: boolean;
  onIntentionalEarlyDeparture?: (
    reason: string,
    emergencyDeparture: boolean,
    expectedCheckinId: string
  ) => void;
  onRequestBranchCorrection?: (details: BranchCorrectionScanDetails) => void;
  onSwitchAccount?: () => void;
  onDisconnectPhone?: () => void;
  onRetryLocation?: () => void;
};

function supportReceipt(result: PublicScanResult): string {
  return (result.scanEventId ?? result.operationId ?? "attendance")
    .replaceAll("-", "")
    .slice(-8)
    .toUpperCase();
}

function attendanceChanged(result: PublicScanResult): boolean {
  return Boolean(result.attendance);
}

async function copySupportDetails(result: PublicScanResult): Promise<void> {
  const text = [
    "Attendance scan",
    `Problem: ${result.title}`,
    `Code: ${result.reasonCode?.toUpperCase() ?? "ATTENDANCE_REVIEW"}`,
    `Receipt: ${supportReceipt(result)}`,
    `Attendance changed: ${attendanceChanged(result) ? "Yes" : "No"}`,
  ].join("\n");
  await navigator.clipboard.writeText(text);
  toast.success("Attendance support details copied.");
}

function BranchCorrectionCard({
  details,
  state,
  onRequest,
}: {
  details: BranchCorrectionScanDetails;
  state: NonNullable<PublicScanResultViewProps["branchCorrectionState"]>;
  onRequest?: (details: BranchCorrectionScanDetails) => void;
}) {
  const pendingRequest = details.existingPendingRequest;
  const disabled =
    state.status === "pending" ||
    state.status === "success" ||
    details.canRequestBranchCorrection === false ||
    Boolean(pendingRequest);

  return (
    <div className={styles.branchCorrectionCard}>
      <div className={styles.branchCorrectionRows}>
        <div>
          <span>Your profile</span>
          <strong>{details.currentBranchName}</strong>
        </div>
        <div>
          <span>This QR</span>
          <strong>{details.requestedBranchName}</strong>
        </div>
      </div>

      {pendingRequest ? (
        <div className={styles.branchCorrectionPending}>
          <strong>Branch correction is already pending.</strong>
          <span>Wait for the front desk. Do not scan again.</span>
        </div>
      ) : null}

      {state.message ? (
        <p
          className={cn(
            styles.branchCorrectionMessage,
            state.status === "success" && styles.branchCorrectionMessageSuccess,
            state.status === "error" && styles.branchCorrectionMessageError
          )}
          role="status"
        >
          {state.message}
        </p>
      ) : null}

      <div className={styles.branchCorrectionActions}>
        <button
          type="button"
          className={styles.branchCorrectionButton}
          disabled={disabled}
          onClick={() => onRequest?.(details)}
        >
          {state.status === "pending" ? (
            <>
              <Loader2 size={16} className={styles.loginSpinner} aria-hidden="true" />
              Sending…
            </>
          ) : (
            "Request branch correction"
          )}
        </button>
      </div>
    </div>
  );
}

function SupportDetails({ result }: { result: PublicScanResult }) {
  return (
    <details className="w-full rounded-xl border border-stone-200 bg-white p-3 text-left text-sm text-stone-700">
      <summary className="cursor-pointer font-semibold text-stone-900">Help details</summary>
      <div className="mt-3 grid gap-2">
        <span>Problem code: {result.reasonCode?.toUpperCase() ?? "ATTENDANCE_REVIEW"}</span>
        <span>Scan receipt: {supportReceipt(result)}</span>
        {result.securityNote &&
        result.securityNote.trim().toLowerCase() !==
          `attendance changed: ${attendanceChanged(result) ? "yes" : "no"}` ? (
          <span>{result.securityNote}</span>
        ) : null}
        <button
          type="button"
          onClick={() => void copySupportDetails(result)}
          className="mt-1 inline-flex w-fit items-center gap-2 rounded-lg border border-stone-300 bg-white px-3 py-2 font-semibold text-stone-900"
        >
          <Copy size={15} aria-hidden="true" /> Copy support details
        </button>
      </div>
    </details>
  );
}

function isReviewResult(result: PublicScanResult): boolean {
  return !result.attendance && result.ok && result.outcome === "exception";
}

export function PublicScanResultView({
  result,
  branchCorrectionState = { status: "idle", message: null },
  earlyDeparturePending = false,
  onIntentionalEarlyDeparture,
  onRequestBranchCorrection,
  onSwitchAccount,
  onDisconnectPhone,
  onRetryLocation,
}: PublicScanResultViewProps) {
  const [earlyDepartureOpen, setEarlyDepartureOpen] = useState(false);
  const [earlyDepartureReason, setEarlyDepartureReason] = useState("");
  const departureCheck = result.midShiftCheck;
  const emergencyRequired =
    departureCheck?.earlyDepartureAllowed === false &&
    departureCheck?.emergencyDepartureAllowed === true;
  const attendance = result.attendance;
  const isClockIn = attendance?.action === "clock_in";
  const isEarlyArrival = Boolean(
    attendance?.earlyArrival || (isClockIn && result.reasonCode === "early_clock_in")
  );
  const isStaleRecovered = Boolean(
    attendance?.staleRecovered ||
    (isClockIn && result.reasonCode === "stale_checkin_recovered_and_clocked_in")
  );
  const isWrongBranch = result.reasonCode === "wrong_branch" && result.branchCorrection;
  const isReview = isReviewResult(result) && !isWrongBranch;
  const isMidShiftNoop =
    result.outcome === "noop" &&
    result.reasonCode === "already_checked_in" &&
    Boolean(result.midShiftCheck);

  if (result.ok && attendance && !isMidShiftNoop) {
    const startTarget = attendance.creditedStartAt ?? attendance.scheduledStartAt ?? null;
    const formattedStartTarget = startTarget
      ? formatAttendanceTime(startTarget, attendance.branchTimezone)
      : null;
    return (
      <section className={cn(styles.resultPanel, styles.attendanceSuccess)} aria-live="polite">
        <BrandLogo mode="mark" size="sm" className={styles.brandMark} />
        <div className={styles.successIcon} aria-hidden="true">
          <Check size={38} strokeWidth={2.4} />
        </div>
        <div className={styles.resultHeading}>
          <p className={styles.successEyebrow}>
            {formatAttendanceDate(attendance.occurredAt, attendance.branchTimezone)}
          </p>
          <h1>
            {!isClockIn
              ? "Clocked out"
              : isEarlyArrival
                ? "Early arrival recorded"
                : isStaleRecovered
                  ? "Today’s clock-in recorded"
                  : "Clocked in"}
          </h1>
          <div className={styles.attendanceTime}>
            {formatAttendanceTime(attendance.occurredAt, attendance.branchTimezone)}
          </div>
          <p className={styles.successMessage}>
            {isEarlyArrival && formattedStartTarget
              ? `Your scheduled shift starts at ${formattedStartTarget}. Working time will begin automatically. No additional scan is required.`
              : isStaleRecovered
                ? "Yesterday’s open attendance was provisionally closed for confirmation. Today’s clock-in was successful."
                : "You may close this page."}
          </p>
        </div>

        {isEarlyArrival && startTarget ? (
          <div className={styles.summaryCard}>
            <Clock3 size={20} aria-hidden="true" />
            <div>
              <span>Shift starts in</span>
              <Countdown dueAt={startTarget} />
            </div>
          </div>
        ) : null}

        {result.reviewLabel ? (
          <div className={styles.reviewBadge} role="status" aria-label={result.reviewLabel}>
            {result.reviewLabel}
          </div>
        ) : null}

        {result.isTest ? (
          <div className={styles.trainingBadge} role="status" aria-label="Training Mode">
            Training Mode · Not live Attendance
          </div>
        ) : null}

        <div className={styles.identitySummary}>
          <strong>{attendance.staffName}</strong>
          <span>
            <MapPin size={14} aria-hidden="true" />
            {attendance.branchName}
          </span>
          <em>{formatShiftLabel(attendance.shiftLabel)}</em>
        </div>

        {!isClockIn ? (
          <div className={styles.summaryCard}>
            <Clock3 size={20} aria-hidden="true" />
            <div>
              <span>Credited working time</span>
              <strong>{formatWorkedMinutes(attendance.workedMinutes)}</strong>
            </div>
          </div>
        ) : null}
      </section>
    );
  }

  if (result.reasonCode === "account_device_mismatch" && result.accountDeviceMismatch) {
    return (
      <section className={cn(styles.resultPanel, styles.resultBlocked)} aria-live="polite">
        <BrandLogo mode="mark" size="sm" className={styles.brandMark} />
        <div className={styles.genericResultIcon} aria-hidden="true">
          <AlertTriangle size={42} strokeWidth={1.8} />
        </div>
        <div className={styles.genericResultCopy}>
          <p className={styles.eyebrow}>Account check needed</p>
          <h1>This phone is connected to someone else</h1>
          <p>
            Nothing was changed. Choose which identity this phone should use before scanning again.
          </p>
        </div>
        <div className={styles.branchCorrectionCard}>
          <div className={styles.branchCorrectionRows}>
            <div>
              <span>Connected phone</span>
              <strong>{result.accountDeviceMismatch.deviceStaffName}</strong>
            </div>
            <div>
              <span>Signed-in account</span>
              <strong>{result.accountDeviceMismatch.sessionStaffName}</strong>
            </div>
          </div>
          <div className={styles.branchCorrectionActions}>
            <button
              type="button"
              className={styles.branchCorrectionButton}
              onClick={() => onSwitchAccount?.()}
            >
              Switch signed-in account
            </button>
            <button
              type="button"
              className={styles.branchCorrectionSecondaryButton}
              onClick={() => onDisconnectPhone?.()}
            >
              Disconnect this phone
            </button>
          </div>
        </div>
        <SupportDetails result={result} />
      </section>
    );
  }

  if (isWrongBranch && result.branchCorrection) {
    return (
      <section className={cn(styles.resultPanel, styles.resultBlocked)} aria-live="polite">
        <BrandLogo mode="mark" size="sm" className={styles.brandMark} />
        <div className={styles.genericResultIcon} aria-hidden="true">
          <AlertTriangle size={42} strokeWidth={1.8} />
        </div>
        <div className={styles.genericResultCopy}>
          <p className={styles.eyebrow}>Wrong branch</p>
          <h1>This QR belongs to {result.branchCorrection.requestedBranchName}</h1>
          <p>
            Your profile is assigned to {result.branchCorrection.currentBranchName}. No Attendance
            change was made.
          </p>
        </div>
        <BranchCorrectionCard
          details={{
            ...result.branchCorrection,
            scanEventId: result.branchCorrection.scanEventId ?? result.scanEventId,
          }}
          state={branchCorrectionState}
          onRequest={onRequestBranchCorrection}
        />
        <SupportDetails result={result} />
      </section>
    );
  }

  if (isReview) {
    const isMissingSchedule = result.reasonCode === "missing_schedule";
    const isOffDay = result.reasonCode === "off_day_exception";
    return (
      <section className={cn(styles.resultPanel, styles.resultInfo)} aria-live="polite">
        <BrandLogo mode="mark" size="sm" className={styles.brandMark} />
        <div className={styles.genericResultIcon} aria-hidden="true">
          <CircleCheckBig size={42} strokeWidth={1.8} />
        </div>
        <div className={styles.genericResultCopy}>
          <p className={styles.eyebrow}>Scan received</p>
          <h1>
            {isMissingSchedule
              ? "Schedule review needed"
              : isOffDay
                ? "Off-day scan captured"
                : "Scan saved"}
          </h1>
          <p>
            {isMissingSchedule
              ? "Your scan was captured, but no valid schedule could be confirmed. Please follow schedule review instructions."
              : isOffDay
                ? "Your scan was captured on a scheduled off day. The front desk will review it before changing attendance."
                : "The front desk will review your Attendance. Do not scan again."}
          </p>
          <strong className="mt-3 block text-sm">Attendance changed: No</strong>
        </div>
        <SupportDetails result={result} />
      </section>
    );
  }

  return (
    <section
      className={cn(
        styles.resultPanel,
        isMidShiftNoop ? styles.resultInfo : result.ok ? styles.resultSuccess : styles.resultBlocked
      )}
      aria-live="polite"
    >
      <BrandLogo mode="mark" size="sm" className={styles.brandMark} />
      <div className={styles.genericResultIcon} aria-hidden="true">
        {result.ok ? (
          <CircleCheckBig size={42} strokeWidth={1.8} />
        ) : (
          <AlertTriangle size={42} strokeWidth={1.8} />
        )}
      </div>
      <div className={styles.genericResultCopy}>
        <p className={styles.eyebrow}>
          {isMidShiftNoop ? "Attendance status" : result.ok ? "Scan complete" : "Action needed"}
        </p>
        <h1>{result.title}</h1>
        <p>{result.message}</p>
        {isMidShiftNoop ? (
          <strong className="mt-3 block text-sm">Attendance changed: No</strong>
        ) : null}
        {!result.ok && result.reasonCode === "location_outside" ? (
          <p>
            If you are already at your assigned branch, enable Precise Location, keep Wi-Fi on, and
            move to an area with better reception before trying again. Ask CRM for Attendance
            Recovery if you are still rejected.
          </p>
        ) : null}
        {!result.ok ? <strong className="mt-3 block text-sm">Attendance changed: No</strong> : null}
      </div>

      {departureCheck &&
      (departureCheck.earlyDepartureAllowed ||
        departureCheck.emergencyDepartureAllowed) &&
      onIntentionalEarlyDeparture ? (
        <div className="w-full rounded-xl border border-stone-200 bg-white p-3 text-left text-sm">
          {!earlyDepartureOpen ? (
            <button
              type="button"
              onClick={() => setEarlyDepartureOpen(true)}
              className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 font-semibold text-stone-800 hover:bg-stone-50"
            >
              {emergencyRequired
                ? "Emergency departure"
                : "Need to leave early?"}
            </button>
          ) : (
            <div className="grid gap-2">
              <label
                className="text-xs font-semibold text-stone-700"
                htmlFor="early-departure-reason"
              >
                {emergencyRequired
                  ? "Reason for emergency departure"
                  : "Reason for early departure"}
              </label>
              <input
                id="early-departure-reason"
                type="text"
                value={earlyDepartureReason}
                maxLength={300}
                onChange={(e) => setEarlyDepartureReason(e.target.value)}
                placeholder="e.g., Personal emergency, unwell, manager-authorized departure"
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm text-stone-900"
              />
              {emergencyRequired ? (
                <div
                  role="alert"
                  className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950"
                >
                  Contact CRM immediately. Ensure that customers,
                  equipment, cash and active assignments are safely
                  handed over. This records your departure; it does
                  not mark unfinished services as completed.
                </div>
              ) : null}
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={earlyDeparturePending || !earlyDepartureReason.trim()}
                  onClick={() =>
                    onIntentionalEarlyDeparture(
                      earlyDepartureReason.trim(),
                      emergencyRequired,
                      departureCheck.checkinId
                    )
                  }
                  className="flex-1 rounded-lg bg-[#8c5a18] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                >
                  {earlyDeparturePending
                    ? "Submitting..."
                    : emergencyRequired
                      ? "Confirm emergency departure"
                      : "Confirm early clock-out"}
                </button>
                <button
                  type="button"
                  onClick={() => setEarlyDepartureOpen(false)}
                  className="rounded-lg border border-stone-300 px-3 py-2 text-xs font-semibold text-stone-700"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {onRetryLocation && !result.ok ? (
        <button
          type="button"
          onClick={onRetryLocation}
          className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[#115D47] px-4 py-2 text-sm font-bold text-white"
        >
          Try location again
        </button>
      ) : null}

      {result.nextHref ? (
        <a
          href={result.nextHref}
          className="inline-flex min-h-10 items-center justify-center rounded-lg bg-[#115D47] px-4 py-2 text-sm font-bold text-white"
        >
          Continue
        </a>
      ) : null}

      {result.countdown ? (
        <div className={styles.serviceCard}>
          <div>
            <span>Active service</span>
            <strong>{result.countdown.serviceName}</strong>
            <small>{result.countdown.customerName}</small>
          </div>
          <div className={styles.countdownWrap}>
            <span>Remaining</span>
            <Countdown dueAt={result.countdown.dueAt} />
          </div>
        </div>
      ) : null}

      <SupportDetails result={result} />
    </section>
  );
}
