import {
  recurrenceLevel,
  resolveAttendanceDiagnostic,
  type AttendanceDiagnostic,
} from "@/lib/attendance/diagnostic-catalog";
import type {
  AttendanceException,
  AttendanceRecord,
  AttendanceScanEvent,
  AttendanceExceptionScheduleEvidence,
} from "@/lib/attendance/types";
import { readAttendanceCredit } from "@/lib/attendance/v2-policy";
import {
  attendanceExceptionBusinessDate,
  findExceptionRecord,
} from "@/lib/attendance/crm-attendance-presenter";
import type {
  AttendanceStaffDiagnostic,
  AttendanceStaffStatus,
} from "@/lib/attendance/staff-diagnostics";
import {
  effectiveAttendanceExceptionType,
  isActionableAttendanceException,
} from "@/lib/attendance/attendance-exception-actionability";

export type AttendanceReviewCategory = "clock" | "schedule" | "branch" | "phone" | "technical";

export type AttendanceReviewItem = {
  id: string;
  exception: AttendanceException;
  relatedExceptionIds: string[];
  category: AttendanceReviewCategory;
  priority: "critical" | "high" | "normal";
  title: string;
  recommendedAction: string;
  diagnostic: AttendanceDiagnostic;
  recurrenceCount: number;
  recurrenceLabel: string;
  evidence?: {
    businessDate: string | null;
    detectedAt: string;
    originalScanAt: string | null;
    recordId: string | null;
    shift: string | null;
    expected: string;
    actual: string;
    missing: string[];
  };
};

export function attendanceReviewCategory(typeValue: string): AttendanceReviewCategory {
  const type = typeValue.toLowerCase();
  if (type.includes("device") || type.includes("phone") || type.includes("registration")) {
    return "phone";
  }
  if (type.includes("branch") || type.includes("location")) return "branch";
  if (type.includes("schedule") || type.includes("shift") || type.includes("off_day")) {
    return "schedule";
  }
  if (type.includes("clock") || type.includes("scan") || type.includes("attendance")) {
    return "clock";
  }
  return "technical";
}

function reviewCategoryFromDiagnostic(
  diagnostic: AttendanceDiagnostic,
  exception: AttendanceException
): AttendanceReviewCategory {
  if (diagnostic.category === "phone") return "phone";
  if (diagnostic.category === "branch") return "branch";
  if (diagnostic.category === "schedule") return "schedule";
  if (diagnostic.category === "clock" || diagnostic.category === "service") return "clock";
  return attendanceReviewCategory(effectiveAttendanceExceptionType(exception));
}

function dedupeKey(exception: AttendanceException, diagnostic: AttendanceDiagnostic): string {
  const scope = `${exception.branch_id}:${exception.staff_id ?? "unknown"}`;
  if (exception.checkin_id) return `${scope}:checkin:${exception.checkin_id}:${diagnostic.code}`;
  if (exception.scan_event_id) return `${scope}:scan:${exception.scan_event_id}:${diagnostic.code}`;
  const date = attendanceExceptionBusinessDate(exception);
  if (exception.dedupe_key && date) return `${scope}:${date}:${exception.dedupe_key}`;
  return `${scope}:unlinked:${exception.id}`;
}

function reviewPriority(exception: AttendanceException, diagnostic: AttendanceDiagnostic) {
  if (exception.severity === "critical" || diagnostic.severity === "critical") return "critical";
  if (exception.severity === "high") return "high";
  return "normal";
}

export function buildAttendanceReviewItems(
  exceptions: AttendanceException[],
  evidence: {
    records?: AttendanceRecord[];
    scanEvents?: AttendanceScanEvent[];
    schedules?: AttendanceExceptionScheduleEvidence[];
  } = {}
): AttendanceReviewItem[] {
  const items = new Map<string, AttendanceReviewItem>();

  for (const exception of exceptions.filter(isActionableAttendanceException)) {
    const record = findExceptionRecord(exception, evidence.records ?? []);
    const scan =
      (evidence.scanEvents ?? []).find(
        (row) =>
          row.id === exception.scan_event_id &&
          row.branch_id === exception.branch_id &&
          row.staff_id === exception.staff_id
      ) ?? null;
    let diagnostic = resolveAttendanceDiagnostic({ exception, record, scanEvent: scan });
    const businessDate = attendanceExceptionBusinessDate(exception) ?? record?.shift_date ?? null;
    const schedule = evidence.schedules?.find(
      (s) =>
        s.exceptionId === exception.id &&
        s.branchId === exception.branch_id &&
        s.staffId === exception.staff_id &&
        s.businessDate === businessDate
    );
    if (diagnostic.category === "schedule" && schedule) {
      const description =
        schedule.state === "CONFIGURED_DAY_OFF"
          ? "The effective schedule explicitly marks an approved day off."
          : schedule.state === "NO_SCHEDULE_CONFIGURED"
            ? !schedule.weeklyConfigured
              ? "No weekly schedule is configured."
              : !schedule.weeklyDateConfigured
                ? `Weekly shifts exist, but no shift is configured for ${businessDate}.`
                : `No eligible effective shift resolves for ${businessDate}.`
            : [
                  "OVERLAPPING_WINDOWS",
                  "CONTRADICTORY_DAY_STATE",
                  "INVALID_TIME_WINDOW",
                  "INELIGIBLE_SHIFT_TYPE",
                ].includes(schedule.state)
              ? `The effective schedule fails ${schedule.state} for ${businessDate}.`
              : "An effective schedule now exists; reconcile the preserved scan against it.";
      diagnostic = {
        ...diagnostic,
        rootCause: description,
        crmSummary: `${description} Current configuration for the affected date; the original scan remains preserved.`,
        crmPrimaryAction:
          !schedule.weeklyConfigured && schedule.source === "none"
            ? "Configure weekly schedule"
            : `Correct schedule for ${businessDate}`,
      };
    }
    const credit = record ? readAttendanceCredit(record.attendance_policy_snapshot) : null;
    const elapsed = record?.checked_out_at
      ? Math.max(
          0,
          Math.round(
            (Date.parse(record.checked_out_at) - Date.parse(record.checked_in_at)) / 60_000
          )
        )
      : null;
    const authorized = credit?.authorizedEndAt
      ? Math.max(
          0,
          Math.round(
            (Date.parse(credit.authorizedEndAt) - Date.parse(credit.creditedStartAt)) / 60_000
          )
        )
      : null;
    const category = reviewCategoryFromDiagnostic(diagnostic, exception);
    const key = dedupeKey(exception, diagnostic);
    const existing = items.get(key);
    const occurrenceCount = Math.max(1, exception.occurrence_count ?? 1);

    if (existing) {
      existing.relatedExceptionIds.push(exception.id);
      existing.recurrenceCount += occurrenceCount;
      existing.recurrenceLabel = recurrenceLevel(existing.recurrenceCount).label;
      if (reviewPriority(exception, diagnostic) === "critical") existing.priority = "critical";
      continue;
    }

    const name = exception.staff_name ?? "Staff member";
    const recurrence = recurrenceLevel(occurrenceCount);
    items.set(key, {
      id: key,
      exception,
      relatedExceptionIds: [exception.id],
      category,
      priority: reviewPriority(exception, diagnostic),
      title: `${name} ${diagnostic.crmTitle}`,
      recommendedAction: diagnostic.crmPrimaryAction,
      diagnostic,
      recurrenceCount: occurrenceCount,
      recurrenceLabel: recurrence.label,
      evidence: {
        businessDate,
        detectedAt: exception.detected_at,
        originalScanAt: scan?.scanned_at ?? null,
        recordId: record?.id ?? null,
        shift: record?.shift_type ?? null,
        expected: schedule
          ? `${businessDate}: ${schedule.source} / ${schedule.state}; ${schedule.windows.map((w) => `${w.shiftType} ${w.startTime}–${w.endTime}${w.endsNextDay ? " (+1 day)" : ""}`).join(", ") || "no eligible window"}`
          : record?.scheduled_start_at && record.scheduled_end_at
            ? `${record.scheduled_start_at} – ${record.scheduled_end_at}`
            : "Effective schedule evidence must be loaded for the affected date.",
        actual: record
          ? `${record.checked_in_at} – ${record.checked_out_at ?? "No verified clock-out"}; elapsed ${elapsed ?? "not final"} min; credited ${record.worked_minutes} min; authorized ${authorized ?? "not established"} min; credit rule ${credit?.reason ?? "historical policy evidence requires review"}`
          : "No attendance record is authoritatively linked to this issue.",
        missing: [
          !businessDate ? "Affected business date" : null,
          !scan?.scanned_at ? "Original scan timestamp" : null,
          !record && exception.checkin_id ? "Linked attendance record" : null,
        ].filter((v): v is string => Boolean(v)),
      },
    });
  }

  return Array.from(items.values()).sort((a, b) => {
    const rank = { critical: 0, high: 1, normal: 2 };
    return (
      rank[a.priority] - rank[b.priority] ||
      b.recurrenceCount - a.recurrenceCount ||
      b.exception.detected_at.localeCompare(a.exception.detected_at)
    );
  });
}

export function applyCanonicalReviewToStaff(
  rows: AttendanceStaffDiagnostic[],
  items: AttendanceReviewItem[]
): AttendanceStaffDiagnostic[] {
  return rows.map((row) => {
    const currentExceptionIds = new Set(row.staff.currentExceptionIds);
    const needsHelp = items.some(
      (item) =>
        item.exception.staff_id === row.staff.staffId &&
        item.relatedExceptionIds.some((id) => currentExceptionIds.has(id))
    );

    if (needsHelp) {
      return {
        ...row,
        needsHelp,
        working: false,
        notScannedIn: false,
      };
    }

    const operational = row.staff.operationalStatus;
    if (operational === "needs_review" || operational === "scan_captured") {
      return row;
    }

    const status: AttendanceStaffStatus =
      operational === "on_service"
        ? "in_service"
        : operational === "clocked_in"
          ? "working"
          : operational === "clocked_out"
            ? "checked_out"
            : operational === "missing"
              ? "late"
              : operational === "expected_later"
                ? "not_scanned_in"
                : "not_expected";

    const labels: Partial<Record<AttendanceStaffStatus, string>> = {
      in_service: "In service",
      working: "Working",
      checked_out: "Checked out",
      late: "Late",
      not_scanned_in: "Not scanned in",
      not_expected: "Not expected today",
    };

    return {
      ...row,
      status,
      statusLabel: row.creditStatusLabel ?? labels[status] ?? row.staff.displayLabel,
      needsHelp: false,
      issue: null,
      openException: null,
      working: operational === "clocked_in" || operational === "on_service",
      notScannedIn: operational === "missing" || operational === "expected_later",
      checkedOut: operational === "clocked_out",
    };
  });
}
