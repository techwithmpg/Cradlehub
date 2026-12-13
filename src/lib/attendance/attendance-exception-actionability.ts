import type { AttendanceException, AttendanceRecord } from "@/lib/attendance/types";

const TIMING_ONLY_EXCEPTION_TYPES = new Set([
  "late",
  "late_clock_in",
  "early_leave",
  "early_clock_in",
  "early_clock_out",
  "overtime",
  "overtime_clock_out",
]);

type ExceptionClassificationInput = {
  exception_type: string;
  metadata: unknown;
};

function metadataString(metadata: unknown, key: string): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function effectiveAttendanceExceptionType(exception: ExceptionClassificationInput): string {
  return (
    metadataString(exception.metadata, "internalExceptionType") ??
    metadataString(exception.metadata, "internal_exception_type") ??
    exception.exception_type
  );
}

export function isTimingOnlyAttendanceException(
  exception: ExceptionClassificationInput
): boolean {
  const type = effectiveAttendanceExceptionType(exception).toLowerCase();
  const dbType = exception.exception_type.toLowerCase();

  if (!TIMING_ONLY_EXCEPTION_TYPES.has(type)) return false;

  // Do not suppress device, security or integrity exceptions
  // merely because metadata also mentions attendance timing.
  if (
    dbType !== "manual" &&
    !TIMING_ONLY_EXCEPTION_TYPES.has(dbType)
  ) return false;

  const metadata =
    exception.metadata &&
    typeof exception.metadata === "object" &&
    !Array.isArray(exception.metadata)
      ? exception.metadata as Record<string, unknown>
      : {};

  // A timing deviation may coexist with a real problem.
  // Preserve intervention whenever additional evidence requires it.
  if (Array.isArray(metadata.anomalyCodes)) {
    if (metadata.anomalyCodes.some((code) =>
      typeof code !== "string" ||
      !TIMING_ONLY_EXCEPTION_TYPES.has(code.toLowerCase())
    )) return false;
  }

  return true;
}

export function isActionableAttendanceException(exception: AttendanceException): boolean {
  return exception.status === "open" && !isTimingOnlyAttendanceException(exception);
}

export function staleOpenCheckinTargetId(
  exception: Pick<AttendanceException, "exception_type" | "checkin_id" | "metadata">
): string | null {
  const internal = effectiveAttendanceExceptionType(exception).toLowerCase();
  if (internal !== "stale_open_checkin" && exception.exception_type !== "missed_checkout") {
    return null;
  }
  return metadataString(exception.metadata ?? {}, "staleCheckinId") ?? exception.checkin_id ?? null;
}

export function staleOpenCheckinBusinessDate(
  exception: Pick<AttendanceException, "exception_type" | "metadata">
): string | null {
  const internal = effectiveAttendanceExceptionType(exception).toLowerCase();
  if (internal !== "stale_open_checkin" && exception.exception_type !== "missed_checkout") {
    return null;
  }
  const meta = exception.metadata ?? {};
  return metadataString(meta, "staleBusinessDate") ?? metadataString(meta, "staleShiftDate");
}

export function filterAttendanceExceptionsForBusinessDay(params: {
  exceptions: AttendanceException[];
  records: AttendanceRecord[];
  scanEventIds: Iterable<string>;
  branchId: string;
  businessDate: string;
  businessDayStart: string;
  businessDayEnd: string;
}): AttendanceException[] {
  const recordIds = new Set(
    params.records
      .filter(
        (record) =>
          record.branch_id === params.branchId && record.shift_date === params.businessDate
      )
      .map((record) => record.id)
  );
  const scanEventIds = new Set(params.scanEventIds);
  const startMs = new Date(params.businessDayStart).getTime();
  const endMs = new Date(params.businessDayEnd).getTime();

  return params.exceptions.filter((exception) => {
    if (exception.branch_id !== params.branchId) return false;
    const staleDate = staleOpenCheckinBusinessDate(exception);
    if (staleDate && staleDate !== params.businessDate) return false;
    const staleCheckinId = staleOpenCheckinTargetId(exception);
    if (staleCheckinId && !recordIds.has(staleCheckinId)) return false;
    if (exception.checkin_id) return recordIds.has(exception.checkin_id);
    if (exception.scan_event_id) return scanEventIds.has(exception.scan_event_id);
    const detectedAtMs = new Date(exception.detected_at).getTime();
    return detectedAtMs >= startMs && detectedAtMs < endMs;
  });
}
