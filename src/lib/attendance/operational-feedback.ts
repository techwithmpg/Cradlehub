import { rootAttendanceOperationId } from "@/lib/attendance/recent-scan-grouping";
import { isStoredPublicScanResult } from "@/lib/attendance/recent-scan-event";
import {
  isCompleteAttendanceScanPayload,
  mapStoredAttendanceScan,
} from "@/lib/attendance/recent-scan-event";

export const ATTENDANCE_FEEDBACK_MAX_AGE_MS = 90_000;

export type AttendanceOperationalFeedback = {
  id: string;
  title: string;
  description: string;
  action: "clock_in" | "clock_out";
};

/**
 * Present only recently committed successful attendance events.
 *
 * A successful clock-in is proof of attendance, not unconditional
 * authorization to perform a booking.
 *
 * This function never changes attendance or booking state.
 */
export function getAttendanceOperationalFeedback(
  value: unknown,
  branchId: string,
  nowMs = Date.now()
): AttendanceOperationalFeedback | null {
  if (!branchId || !isCompleteAttendanceScanPayload(value)) {
    return null;
  }

  const result = value.operation_result;

  if (
    value.branch_id !== branchId ||
    !value.staff_id ||
    value.is_test !== false ||
    result.isTest === true ||
    result.ok !== true ||
    result.outcome !== "success" ||
    value.outcome !== "success"
  ) {
    return null;
  }

  const attendance = result.attendance;

  if (
    !attendance ||
    (attendance.action !== "clock_in" && attendance.action !== "clock_out") ||
    typeof attendance.staffName !== "string" ||
    !attendance.staffName.trim() ||
    typeof attendance.occurredAt !== "string"
  ) {
    return null;
  }

  const occurredAt = Date.parse(attendance.occurredAt);
  if (typeof value.operation_result_recorded_at !== "string") {
    return null;
  }

  const recordedAt = Date.parse(value.operation_result_recorded_at);

  if (
    !Number.isFinite(occurredAt) ||
    !Number.isFinite(recordedAt) ||
    nowMs - occurredAt > ATTENDANCE_FEEDBACK_MAX_AGE_MS ||
    nowMs - recordedAt > ATTENDANCE_FEEDBACK_MAX_AGE_MS ||
    occurredAt > nowMs + 5000 ||
    recordedAt > nowMs + 5000
  ) {
    return null;
  }

  const scan = mapStoredAttendanceScan(value, {
    branchId,
    timezone: "Asia/Manila",
  });

  if (!scan) return null;

  const name = attendance.staffName.trim();

  const branch = typeof attendance.branchName === "string" ? attendance.branchName.trim() : "";

  const clockIn = attendance.action === "clock_in";

  const lateMinutes =
    clockIn &&
    typeof attendance.lateMinutes === "number" &&
    Number.isInteger(attendance.lateMinutes) &&
    attendance.lateMinutes > 0
      ? attendance.lateMinutes
      : 0;

  const operationKey = scan.rootOperationId ?? scan.operationId ?? scan.eventId;

  return {
    id: ["attendance-feedback", branchId, operationKey, attendance.action].join(":"),
    title: lateMinutes > 0
      ? `${name} clocked in ${lateMinutes} minutes late`
      : name + (clockIn ? " has clocked in" : " has clocked out"),
    description: [
      branch,
      lateMinutes >= 40
        ? "Extremely late. Attendance recorded."
        : lateMinutes > 0
          ? "Late arrival. Attendance recorded."
          : clockIn
            ? "Attendance recorded. Check live availability for assignments."
            : "Attendance recorded. Staff availability is being refreshed.",
    ]
      .filter(Boolean)
      .join(" · "),
    action: attendance.action,
  };
}

export type AttendanceFailureFeedback = {
  id: string;
  title: string;
  description: string;
  severity: "warning" | "error";
};

const ATTENDANCE_FAILURE_REASONS: Readonly<Record<string, string>> = {
  wrong_branch: "The staff member or device is not authorized for this branch.",
  unknown_device: "The device is not recognized. Check attendance registration.",
  revoked_device: "The device registration has been revoked.",
  device_revoked: "The device registration has been revoked.",
  device_blocked: "This device is blocked from attendance.",
  device_limit_reached: "The permitted number of registered devices has been reached.",
  device_registration_failed: "Device registration could not be completed.",
  account_not_eligible: "This account is not eligible for attendance.",
  staff_inactive: "The staff profile is inactive.",
  device_staff_mismatch: "The device is registered to a different staff member.",
  account_device_mismatch: "The signed-in account does not match the registered device.",
  outside_schedule_window: "The attempt is outside the permitted attendance schedule window.",
  early_departure_reason_required: "An approved early departure reason is required.",
  active_assignment: "An active assignment prevents clock-out.",
  open_cash_session: "An open cash session prevents clock-out.",
  conflicting_open_checkin: "A conflicting attendance session requires review.",
  stale_open_checkin: "A previous attendance session requires reconciliation.",
  conflicting_provisional_clock_outs: "Conflicting provisional clock-out records require review.",
  assistance_home_clock_out_required:
    "The existing home-branch attendance session must be addressed first.",
  sign_in_required: "Staff must sign in before continuing.",
  attendance_scanning_disabled: "Attendance scanning is currently disabled.",
  attendance_qr_required: "A valid attendance QR code is required.",
  invalid_qr: "The scanned QR code is invalid.",
  scan_request_mismatch: "The attendance request does not match the original operation.",
  db_error:
    "The system could not confirm the attendance result. Review the attendance record before retrying.",
};

const ATTENDANCE_FAILURE_ACTIONS: Readonly<Record<string, string>> = {
  wrong_branch:
    "Verify the staff member's assigned branch and registered device. If working at another branch, confirm the authorized assistance arrangement before retrying.",

  unknown_device:
    "Confirm the staff member's identity and review their registered attendance devices. Complete authorized registration if required.",

  revoked_device:
    "Ask an authorized administrator to investigate why this device registration was revoked before allowing another attempt.",

  device_revoked:
    "Ask an authorized administrator to review the revoked device registration. Do not bypass the restriction.",

  device_blocked:
    "Review the device restriction with management. Resolve the restriction through the authorized device management process.",

  device_limit_reached:
    "Review the staff member's existing registered devices. Ask an authorized administrator to resolve obsolete registrations before registering another device.",

  device_registration_failed:
    "Review the device registration status and staff account. Confirm whether registration succeeded before attempting it again.",

  account_not_eligible:
    "Verify the signed-in account, staff profile, assigned role and attendance eligibility with management.",

  staff_inactive:
    "Ask management to verify the staff profile's employment and activation status. Do not reactivate the profile without authorization.",

  device_staff_mismatch:
    "Confirm the staff member is using their own registered device and correct account. Review device ownership if the mismatch persists.",

  account_device_mismatch:
    "Ask the staff member to verify their signed-in account. Compare it with the authorized device registration before retrying.",

  outside_schedule_window:
    "Open the staff schedule and compare the assigned shift with the attendance policy and attempted time. Request an authorized schedule correction if necessary.",

  early_departure_reason_required:
    "Obtain the required early departure reason and follow the existing approval process before retrying clock-out.",

  active_assignment:
    "Review the staff member's active bookings and service assignments. Complete or resolve the outstanding assignment through the proper workflow before retrying clock-out.",

  open_cash_session:
    "Review the staff member's open cash session. Complete the required cash reconciliation and close the session before retrying clock-out.",

  conflicting_open_checkin:
    "Open the staff attendance records and identify the conflicting open session. Request authorized reconciliation before attempting another clock-in.",

  stale_open_checkin:
    "Review the previous attendance session and check for a missed clock-out. Resolve the existing attendance exception before retrying.",

  conflicting_provisional_clock_outs:
    "Compare the provisional clock-out records with the authoritative attendance session. Request authorized reconciliation to resolve the conflict.",

  assistance_home_clock_out_required:
    "Review the staff member's existing home-branch attendance session and approved assistance arrangement. Resolve the outstanding session according to the attendance policy.",

  sign_in_required:
    "Ask the staff member to sign in using their authorized staff account and confirm the correct identity before retrying.",

  attendance_scanning_disabled:
    "Ask management to verify the attendance scanning configuration. Do not use an unauthorized alternative clock-in method.",

  attendance_qr_required:
    "Ask the staff member to scan the authorized attendance QR code for the correct branch.",

  invalid_qr:
    "Verify that the QR code is valid for attendance at this branch. Ask the staff member to scan the correct code.",

  scan_request_mismatch:
    "Review the existing attendance operation and its recorded result before initiating another scan.",

  db_error:
    "Check the authoritative attendance record before retrying. If the outcome remains unknown, escalate the operation reference to technical support.",
};

function feedbackText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function getAttendanceFailureFeedback(
  value: unknown,
  branchId: string,
  nowMs = Date.now()
): AttendanceFailureFeedback | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const row = value as Record<string, unknown>;

  if (
    !branchId ||
    row.branch_id !== branchId ||
    row.scan_type !== "attendance" ||
    row.is_test !== false ||
    !isStoredPublicScanResult(row.operation_result)
  ) {
    return null;
  }

  const result = row.operation_result;

  if (
    result.isTest === true ||
    result.ok !== false ||
    !["blocked", "exception", "error"].includes(result.outcome) ||
    row.outcome !== result.outcome
  ) {
    return null;
  }

  const eventId = feedbackText(row.id);
  const createdAt = feedbackText(row.created_at);
  const recordedAt = feedbackText(row.operation_result_recorded_at);

  if (!eventId || !createdAt || !recordedAt) return null;

  const timestamps = [Date.parse(createdAt), Date.parse(recordedAt)];

  if (
    timestamps.some(
      (time) =>
        !Number.isFinite(time) ||
        nowMs - time > ATTENDANCE_FEEDBACK_MAX_AGE_MS ||
        time > nowMs + 5000
    )
  ) {
    return null;
  }

  const reasonCode = feedbackText(result.reasonCode) ?? feedbackText(row.reason_code);

  if (
    reasonCode === "duplicate_scan" ||
    reasonCode === "already_checked_in" ||
    reasonCode === "already_checked_out"
  ) {
    return null;
  }

  const reason =
    reasonCode && Object.prototype.hasOwnProperty.call(ATTENDANCE_FAILURE_REASONS, reasonCode)
      ? ATTENDANCE_FAILURE_REASONS[reasonCode]
      : "The system did not provide a recognized attendance failure reason. The exact cause requires review.";

  const staffName = row.staff_id
    ? (feedbackText(result.attendance?.staffName) ??
      feedbackText(result.branchCorrection?.staffName) ??
      "Staff member")
    : null;

  const action = result.attendance?.action ?? row.action;

  const actionLabel =
    action === "clock_in" ? "Clock-in" : action === "clock_out" ? "Clock-out" : "Attendance";

  const status =
    result.outcome === "error"
      ? "not confirmed"
      : result.outcome === "exception"
        ? "requires review"
        : "blocked";

  const operationId = feedbackText(result.operationId) ?? feedbackText(row.operation_id);

  const operationKey = rootAttendanceOperationId(
    operationId,
    feedbackText(row.request_id),
    eventId
  );

  return {
    id: ["attendance-failure", branchId, operationKey].join(":"),
    title: [staffName, actionLabel + " " + status].filter(Boolean).join(" — "),
    description: [
      "Reason: " + reason,
      "Attempt: " +
        new Intl.DateTimeFormat("en-PH", {
          timeZone: "Asia/Manila",
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit",
          hour12: true,
        }).format(new Date(createdAt)) +
        " PHT.",
      result.outcome === "error"
        ? "Status: The final attendance outcome could not be confirmed."
        : result.outcome === "exception"
          ? "Status: Attendance requires review. Do not assume the operation was completed or rejected."
          : "Status: This attempt was blocked and did not confirm a new attendance record.",
      "Next action: " +
        (reasonCode && Object.prototype.hasOwnProperty.call(ATTENDANCE_FAILURE_ACTIONS, reasonCode)
          ? ATTENDANCE_FAILURE_ACTIONS[reasonCode]
          : "Review the recorded attendance operation. If the reason is unclear, escalate to management or technical support before retrying."),
    ].join(" "),
    severity: result.outcome === "error" || result.severity === "critical" ? "error" : "warning",
  };
}
