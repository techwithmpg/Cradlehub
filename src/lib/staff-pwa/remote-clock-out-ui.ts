export type RemoteClockOutAvailabilityView = {
  enabled: boolean;
  code: string;
  label: string;
  message: string;
  expectedClockOutAt: string | null;
  nextAssignmentAt: string | null;
};

const QUALIFYING_CODES = new Set<string>([
  "final_home_service_complete",
  "final_trip_complete",
  "eligible_closing_shift",
  "active_assignment",
  "upcoming_assignment",
  "closing_duties_remain",
  "open_cash_session",
  "unregistered_device",
  "stale_attendance_recovery_required",
]);

export function shouldExposeRemoteClockOut(input: {
  clockState?: "clocked_in" | "clocked_out" | "not_clocked_in" | null;
  portalClockOut?: RemoteClockOutAvailabilityView | null;
}): boolean {
  if (input.clockState !== "clocked_in" || !input.portalClockOut) return false;
  if (input.portalClockOut.enabled) return true;
  return QUALIFYING_CODES.has(input.portalClockOut.code);
}
