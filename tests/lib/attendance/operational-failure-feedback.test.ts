import { describe, expect, it } from "vitest";

import {
  getAttendanceFailureFeedback,
  getAttendanceOperationalFeedback,
} from "@/lib/attendance/operational-feedback";

const now = Date.parse("2026-12-11T02:00:00.000Z");
const occurredAt = new Date(now - 1000).toISOString();

const scan = {
  id: "scan-failure-1",
  branch_id: "branch-a",
  staff_id: "staff-a",
  scan_type: "attendance",
  is_test: false,
  action: "clock_out",
  outcome: "blocked",
  reason_code: "active_assignment",
  created_at: occurredAt,
  operation_result_recorded_at: occurredAt,
  operation_id: "operation-failure-1",
  request_id: "request-failure-1",
  operation_result: {
    ok: false,
    outcome: "blocked",
    reasonCode: "active_assignment",
    title: "Attendance blocked",
    message: "Original public result",
    attendance: {
      action: "clock_out",
      staffName: "Maria",
    },
  },
};

function feedback(value: unknown = scan, branch = "branch-a") {
  return getAttendanceFailureFeedback(value, branch, now);
}

describe("CRM attendance failure feedback", () => {
  it("explains an active assignment clock-out block", () => {
    expect(feedback()?.title).toContain("Maria");
    expect(feedback()?.title).toContain("Clock-out blocked");
    expect(feedback()?.description).toContain("active assignment");
  });

  it("explains an open cash session block", () => {
    expect(
      feedback({
        ...scan,
        reason_code: "open_cash_session",
        operation_result: {
          ...scan.operation_result,
          reasonCode: "open_cash_session",
        },
      })?.description
    ).toContain("open cash session");
  });

  it("explains wrong branch rejection", () => {
    expect(
      feedback({
        ...scan,
        action: "clock_in",
        reason_code: "wrong_branch",
        operation_result: {
          ...scan.operation_result,
          reasonCode: "wrong_branch",
          attendance: undefined,
        },
      })?.description
    ).toContain("not authorized for this branch");
  });

  it("handles staff-less unknown-device rejection", () => {
    expect(
      feedback({
        ...scan,
        staff_id: null,
        reason_code: "unknown_device",
        operation_result: {
          ...scan.operation_result,
          reasonCode: "unknown_device",
          attendance: undefined,
        },
      })?.description
    ).toContain("device is not recognized");
  });

  it("does not require an attendance success identity for a failure", () => {
    expect(
      feedback({
        ...scan,
        operation_result: {
          ...scan.operation_result,
          attendance: undefined,
        },
      })?.title
    ).toContain("Staff member");
  });

  it("does not expose raw error messages", () => {
    const result = feedback({
      ...scan,
      outcome: "error",
      reason_code: "db_error",
      operation_result: {
        ...scan.operation_result,
        outcome: "error",
        reasonCode: "db_error",
        message: "RAW DATABASE CONNECTION ERROR",
      },
    });

    expect(result?.severity).toBe("error");
    expect(result?.description).not.toContain("RAW DATABASE");
    expect(result?.title).toContain("not confirmed");
  });

  it("uses safe fallback for unknown reasons", () => {
    expect(
      feedback({
        ...scan,
        reason_code: "unknown_internal_code",
        operation_result: {
          ...scan.operation_result,
          reasonCode: "unknown_internal_code",
          message: "private internal error",
        },
      })?.description
    ).not.toContain("private internal error");
  });

  it("rejects cross-branch results", () => {
    expect(feedback(scan, "branch-b")).toBeNull();
  });

  it("rejects test mode", () => {
    expect(feedback({ ...scan, is_test: true })).toBeNull();

    expect(
      feedback({
        ...scan,
        operation_result: {
          ...scan.operation_result,
          isTest: true,
        },
      })
    ).toBeNull();
  });

  it("rejects activation and room scans", () => {
    expect(
      feedback({
        ...scan,
        scan_type: "activation",
      })
    ).toBeNull();

    expect(
      feedback({
        ...scan,
        scan_type: "room",
      })
    ).toBeNull();
  });

  it("does not replay historical failures", () => {
    expect(getAttendanceFailureFeedback(scan, "branch-a", now + 120000)).toBeNull();
  });

  it("rejects incomplete operation results", () => {
    expect(
      feedback({
        ...scan,
        operation_result_recorded_at: null,
      })
    ).toBeNull();
  });

  it("rejects invalid and future timestamps", () => {
    for (const date of ["invalid", new Date(now + 60000).toISOString()]) {
      expect(
        feedback({
          ...scan,
          operation_result_recorded_at: date,
        })
      ).toBeNull();
    }
  });

  it("suppresses duplicate no-op operations", () => {
    expect(
      feedback({
        ...scan,
        outcome: "noop",
        reason_code: "duplicate_scan",
        operation_result: {
          ...scan.operation_result,
          outcome: "noop",
          reasonCode: "duplicate_scan",
        },
      })
    ).toBeNull();
  });

  it("suppresses already checked-in and checked-out feedback", () => {
    for (const code of ["already_checked_in", "already_checked_out"]) {
      expect(
        feedback({
          ...scan,
          operation_result: {
            ...scan.operation_result,
            reasonCode: code,
          },
        })
      ).toBeNull();
    }
  });

  it("does not classify committed success as failure", () => {
    expect(
      feedback({
        ...scan,
        outcome: "success",
        operation_result: {
          ...scan.operation_result,
          outcome: "success",
          ok: true,
        },
      })
    ).toBeNull();
  });

  it("does not classify successful exceptional operations as failure", () => {
    expect(
      feedback({
        ...scan,
        outcome: "exception",
        operation_result: {
          ...scan.operation_result,
          outcome: "exception",
          ok: true,
        },
      })
    ).toBeNull();
  });

  it("does not classify a rejected operation as success", () => {
    expect(getAttendanceOperationalFeedback(scan, "branch-a", now)).toBeNull();
  });

  it("rejects inconsistent stored outcomes", () => {
    expect(
      feedback({
        ...scan,
        outcome: "success",
      })
    ).toBeNull();
  });

  it("uses stable feedback identity", () => {
    expect(feedback()?.id).toBe(feedback({ ...scan })?.id);
  });
});

describe("Detailed CRM attendance wording", () => {
  it("includes the reason, attempt time, status and next action", () => {
    const result = feedback();

    expect(result?.description).toContain("Reason:");
    expect(result?.description).toContain("Attempt:");
    expect(result?.description).toContain("PHT");
    expect(result?.description).toContain("Status:");
    expect(result?.description).toContain("Next action:");
    expect(result?.description).toContain("active bookings");
  });

  it("provides cash reconciliation instructions", () => {
    const result = feedback({
      ...scan,
      reason_code: "open_cash_session",
      operation_result: {
        ...scan.operation_result,
        reasonCode: "open_cash_session",
      },
    });

    expect(result?.description).toContain("cash reconciliation");
    expect(result?.description).toContain("close the session");
  });

  it("preserves unknown operation outcomes", () => {
    const result = feedback({
      ...scan,
      outcome: "error",
      reason_code: "db_error",
      operation_result: {
        ...scan.operation_result,
        outcome: "error",
        reasonCode: "db_error",
      },
    });

    expect(result?.description).toContain("final attendance outcome could not be confirmed");

    expect(result?.description).toContain("authoritative attendance record before retrying");
  });

  it("provides a safe action for unrecognized failure codes", () => {
    const result = feedback({
      ...scan,
      reason_code: "unknown_internal_code",
      operation_result: {
        ...scan.operation_result,
        reasonCode: "unknown_internal_code",
        message: "PRIVATE DATABASE ERROR",
      },
    });

    expect(result?.description).toContain("exact cause requires review");

    expect(result?.description).toContain("Next action:");

    expect(result?.description).not.toContain("PRIVATE DATABASE ERROR");
  });

  it.each([
    "wrong_branch",
    "unknown_device",
    "revoked_device",
    "device_revoked",
    "device_blocked",
    "device_limit_reached",
    "device_registration_failed",
    "account_not_eligible",
    "staff_inactive",
    "device_staff_mismatch",
    "account_device_mismatch",
    "outside_schedule_window",
    "early_departure_reason_required",
    "active_assignment",
    "open_cash_session",
    "conflicting_open_checkin",
    "stale_open_checkin",
    "conflicting_provisional_clock_outs",
    "assistance_home_clock_out_required",
    "sign_in_required",
    "attendance_scanning_disabled",
    "attendance_qr_required",
    "invalid_qr",
    "scan_request_mismatch",
    "db_error",
  ])("provides a specific next action for %s", (code) => {
    const result = feedback({
      ...scan,
      reason_code: code,
      operation_result: {
        ...scan.operation_result,
        reasonCode: code,
      },
    });

    expect(result).not.toBeNull();
    expect(result?.description).toContain("Next action:");
    expect(result?.description).not.toContain("If the reason is unclear");
  });
});
