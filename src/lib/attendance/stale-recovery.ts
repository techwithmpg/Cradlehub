export type StaleAttendanceRecoveryInput = {
  checkedInAt: string;
  provisionalAutoClosedAt?: string | null;
  attendanceExpectedEndAt?: string | null;
  latestNormalClockOutAt?: string | null;
  scheduledEndAt?: string | null;
  verifiedCompletionAt?: string | null;
  nowIso: string;
};

function validInstant(value: string | null | undefined): number | null {
  if (!value) return null;
  const instant = new Date(value).getTime();
  return Number.isFinite(instant) ? instant : null;
}

/**
 * Selects a bounded, policy-derived closing instant for a stale open record.
 * Never stretches the old shift to the current scan and never fabricates
 * arbitrary fallback working hours when no bounded schedule, policy, or
 * verified operational completion evidence exists.
 */
export function resolveStaleAttendanceRecoveryClockOutAt(
  input: StaleAttendanceRecoveryInput
): string | null {
  const checkedInAt = validInstant(input.checkedInAt);
  const now = validInstant(input.nowIso);
  if (checkedInAt === null || now === null || checkedInAt >= now) return null;

  const policyCandidates = [
    input.provisionalAutoClosedAt,
    input.attendanceExpectedEndAt,
    input.latestNormalClockOutAt,
    input.scheduledEndAt,
    input.verifiedCompletionAt,
  ];
  for (const candidate of policyCandidates) {
    const instant = validInstant(candidate);
    if (instant !== null && instant > checkedInAt && instant <= now) {
      return new Date(instant).toISOString();
    }
  }

  return null;
}
