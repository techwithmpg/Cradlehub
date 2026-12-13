import { describe, expect, it } from "vitest";
import { getAttendanceOperationalFeedback } from "@/lib/attendance/operational-feedback";

const now = Date.parse("2026-12-11T02:00:00.000Z");
const occurredAt = new Date(now - 1000).toISOString();

const scan = {
  id: "scan-1",
  branch_id: "branch-a",
  staff_id: "staff-a",
  action: "clock_in",
  outcome: "success",
  scan_type: "attendance",
  is_test: false,
  created_at: occurredAt,
  operation_result_recorded_at: occurredAt,
  operation_id: "operation-1",
  request_id: "request-1",
  reason_code: null,
  message: "Attendance recorded",
  operation_result: {
    ok: true,
    outcome: "success",
    title: "Clocked in",
    message: "Attendance recorded",
    operationId: "operation-1",
    attendance: {
      attendanceId: "attendance-1",
      action: "clock_in",
      staffName: "Maria",
      branchName: "Main Spa",
      branchTimezone: "Asia/Manila",
      shiftLabel: "Opening",
      occurredAt,
      sessionStartedAt: occurredAt,
    },
  },
};

describe("CRM committed attendance feedback", () => {
  it.each([40, 50, 105])(
    "presents exact lateness of %i minutes without demanding review",
    (minutes) => {
      const feedback = getAttendanceOperationalFeedback({
        ...scan,
        operation_result: {
          ...scan.operation_result,
          attendance: {
            ...scan.operation_result.attendance,
            lateMinutes: minutes,
          },
        },
      }, "branch-a", now);

      expect(feedback?.title).toBe(
        `Maria clocked in ${minutes} minutes late`
      );

      expect(feedback?.description).toContain(
        "Extremely late. Attendance recorded."
      );

      expect(feedback?.description).not.toContain("review");
    }
  );

  it("presents a successful current-branch clock-in", () => {
    const feedback = getAttendanceOperationalFeedback(scan, "branch-a", now);

    expect(feedback?.title).toBe("Maria has clocked in");
    expect(feedback?.action).toBe("clock_in");
    expect(feedback?.description).toContain("Main Spa");
    expect(feedback?.description).toContain("Check live availability");
  });

  it("does not claim unconditional assignment availability", () => {
    const feedback = getAttendanceOperationalFeedback(scan, "branch-a", now);

    expect(feedback?.description).not.toContain("Available for all assignments");
  });

  it("presents committed clock-out separately", () => {
    const result = getAttendanceOperationalFeedback(
      {
        ...scan,
        action: "clock_out",
        operation_result: {
          ...scan.operation_result,
          attendance: {
            ...scan.operation_result.attendance,
            action: "clock_out",
          },
        },
      },
      "branch-a",
      now
    );

    expect(result?.title).toBe("Maria has clocked out");
    expect(result?.action).toBe("clock_out");
  });

  it("uses a stable identity for duplicate event delivery", () => {
    const first = getAttendanceOperationalFeedback(scan, "branch-a", now);

    const repeated = getAttendanceOperationalFeedback({ ...scan }, "branch-a", now);

    expect(first?.id).toBe(repeated?.id);
  });

  it("rejects cross-branch events", () => {
    expect(getAttendanceOperationalFeedback(scan, "branch-b", now)).toBeNull();
  });

  it("rejects test-mode events", () => {
    expect(
      getAttendanceOperationalFeedback({ ...scan, is_test: true }, "branch-a", now)
    ).toBeNull();

    expect(
      getAttendanceOperationalFeedback(
        {
          ...scan,
          operation_result: {
            ...scan.operation_result,
            isTest: true,
          },
        },
        "branch-a",
        now
      )
    ).toBeNull();
  });

  it("rejects blocked and unsuccessful attendance operations", () => {
    expect(
      getAttendanceOperationalFeedback(
        {
          ...scan,
          outcome: "blocked",
          operation_result: {
            ...scan.operation_result,
            ok: false,
            outcome: "blocked",
          },
        },
        "branch-a",
        now
      )
    ).toBeNull();
  });

  it("rejects duplicate no-op scans", () => {
    expect(
      getAttendanceOperationalFeedback(
        {
          ...scan,
          outcome: "noop",
          operation_result: {
            ...scan.operation_result,
            outcome: "noop",
          },
        },
        "branch-a",
        now
      )
    ).toBeNull();
  });

  it("rejects incomplete operation results", () => {
    expect(
      getAttendanceOperationalFeedback(
        {
          ...scan,
          operation_result: null,
        },
        "branch-a",
        now
      )
    ).toBeNull();
  });

  it("rejects events without a staff identity", () => {
    expect(
      getAttendanceOperationalFeedback({ ...scan, staff_id: null }, "branch-a", now)
    ).toBeNull();
  });

  it("rejects missing recorded operation timestamps", () => {
    expect(
      getAttendanceOperationalFeedback(
        { ...scan, operation_result_recorded_at: null },
        "branch-a",
        now
      )
    ).toBeNull();
  });

  it("rejects invalid recorded operation timestamps", () => {
    expect(
      getAttendanceOperationalFeedback(
        { ...scan, operation_result_recorded_at: "invalid" },
        "branch-a",
        now
      )
    ).toBeNull();
  });

  it("rejects historical events rather than replaying old toasts", () => {
    expect(getAttendanceOperationalFeedback(scan, "branch-a", now + 120000)).toBeNull();
  });

  it("rejects invalid or future occurrence times", () => {
    for (const timestamp of ["invalid", new Date(now + 60000).toISOString()]) {
      expect(
        getAttendanceOperationalFeedback(
          {
            ...scan,
            operation_result: {
              ...scan.operation_result,
              attendance: {
                ...scan.operation_result.attendance,
                occurredAt: timestamp,
              },
            },
          },
          "branch-a",
          now
        )
      ).toBeNull();
    }
  });

  it("does not present activation scans as attendance", () => {
    expect(
      getAttendanceOperationalFeedback({ ...scan, scan_type: "activation" }, "branch-a", now)
    ).toBeNull();
  });
});
