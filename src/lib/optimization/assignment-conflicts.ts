import type { PredictiveConflictItem, UnifiedEvaluateRequest } from "./types";

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

const FINISHED = new Set(["completed", "cancelled", "no_show", "expired", "in_progress"]);

/**
 * CRM can save a booking for a therapist who is off shift, on leave or blocked.
 * The solver only compares bookings with each other, so those are found here.
 */
export function findOffShiftAssignments(req: UnifiedEvaluateRequest): PredictiveConflictItem[] {
  const therapists = new Map(req.therapists.map((therapist) => [therapist.staff_id, therapist]));
  const conflicts: PredictiveConflictItem[] = [];

  for (const booking of req.bookings) {
    if (!booking.therapist_id || FINISHED.has(booking.status)) continue;
    if (booking.end_minute <= req.now_minute) continue;
    const therapist = therapists.get(booking.therapist_id);
    if (!therapist) continue;

    const windows = [
      ...therapist.shift_windows,
      ...therapist.assistance_windows.filter((w) => w.requesting_branch_id === req.branch_id),
    ];
    const onShift = windows.some(
      (w) => booking.start_minute >= w.start_minute && booking.start_minute < w.end_minute
    );
    const blocked = therapist.blocked_windows.some(
      (w) => booking.start_minute < w.end_minute && booking.end_minute > w.start_minute
    );
    // Someone who has clocked in is present, whatever the schedule says.
    if (!blocked && (onShift || therapist.checked_in)) continue;

    const at = clock(booking.start_minute);
    const actBefore = Math.max(req.now_minute, booking.start_minute - 15);
    conflicts.push({
      issue_type: "therapist_unassigned_risk",
      branch_id: req.branch_id,
      affected_booking_ids: [booking.booking_id],
      affected_staff_ids: [therapist.staff_id],
      affected_resource_ids: [],
      severity: booking.start_minute - req.now_minute <= 45 ? "critical" : "high",
      confidence_or_data_quality: { status: "high", score: 0.95, notes: [] },
      predicted_impact: `${therapist.name} is booked for ${booking.customer_name} at ${at} but ${
        blocked ? "has that time blocked" : "is not scheduled then"
      }.`,
      latest_useful_action_time: clock(actBefore),
      latest_useful_action_minute: actBefore,
      recommended_actions: [],
      dedupe_key: `uoe:${req.branch_id}:off_shift:${booking.booking_id}:${therapist.staff_id}`,
      source_snapshot_version: req.source_snapshot_version,
      authorization_required: "crm_operator",
      expiration_or_resolution_condition:
        "Resolves once the booking moves, another therapist is assigned, or the shift is corrected.",
      assistant_tier: "persistent_action_required",
    });
  }
  return conflicts;
}
