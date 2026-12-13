import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { asAttendanceDb } from "@/lib/attendance/db";
import {
  getAttendanceSettingsReadOnly,
  type AttendanceActionContext,
} from "@/lib/attendance/queries";
import { resolveClosedAttendanceExceptionAlerts } from "@/lib/notifications/shared-resolution";
import { runAttendanceCorrectionRpc } from "@/lib/attendance/correction-outcome";

export type QuickAttendanceFixInput = {
  exceptionId: string;
  staffId?: string | null;
  checkinId?: string | null;
  scanTimeIso?: string | null;
  reason?: string;
  mode: "confirm_clock_in" | "confirm_clock_out" | "sync_and_close" | "dismiss_invalid";
};

/** Only persisted evidence is sent to the atomic, independently authorized database contract. */
export async function applyVerifiedQuickAttendanceFix(
  ctx: AttendanceActionContext,
  input: QuickAttendanceFixInput
) {
  if (!ctx.actorStaffId) throw new Error("A verified staff actor is required.");
  const db = asAttendanceDb(createAdminClient());
  const settings = await getAttendanceSettingsReadOnly(ctx.branchId);
  const issue = await db
    .from("attendance_exceptions")
    .select("id, staff_id, checkin_id, scan_event_id, latest_scan_event_id, metadata, status")
    .eq("id", input.exceptionId)
    .eq("branch_id", ctx.branchId)
    .eq("is_test", settings.test_mode_enabled)
    .maybeSingle();
  if (issue.error || !issue.data?.staff_id)
    throw new Error("The scoped Attendance issue could not be verified.");
  const staffId = issue.data.staff_id;
  const e = issue.data;
  const meta =
    e.metadata && typeof e.metadata === "object" && !Array.isArray(e.metadata) ? e.metadata : {};
  const target = typeof meta.staleCheckinId === "string" ? meta.staleCheckinId : e.checkin_id;
  if (
    (input.staffId && input.staffId !== staffId) ||
    (input.checkinId && input.checkinId !== target)
  ) {
    throw new Error("Staff or attendance identifiers do not match the saved issue.");
  }
  let scanAt: string | null = null;
  if (input.mode === "confirm_clock_in" || input.mode === "confirm_clock_out") {
    if (
      !e.scan_event_id ||
      (e.latest_scan_event_id && e.latest_scan_event_id !== e.scan_event_id)
    ) {
      throw new Error("The original scan is missing or ambiguous. Review the saved evidence.");
    }
    const scan = await db
      .from("qr_scan_events")
      .select("id, created_at, metadata, checkin_id, scan_type")
      .eq("id", e.scan_event_id)
      .eq("branch_id", ctx.branchId)
      .eq("staff_id", staffId)
      .eq("is_test", settings.test_mode_enabled)
      .maybeSingle();
    const m = scan.data?.metadata;
    const raw = m && typeof m === "object" && !Array.isArray(m) ? m.scannedAt : null;
    const delay =
      typeof raw === "string" ? Date.parse(scan.data!.created_at ?? "") - Date.parse(raw) : NaN;
    if (
      scan.error ||
      scan.data?.scan_type !== "attendance" ||
      !Number.isFinite(delay) ||
      delay < 0 ||
      delay > 60_000 ||
      (scan.data.checkin_id && scan.data.checkin_id !== target)
    ) {
      throw new Error("A validated original Attendance scan is required. No time was invented.");
    }
    scanAt = raw as string;
    if (input.scanTimeIso && Date.parse(input.scanTimeIso) !== Date.parse(scanAt)) {
      throw new Error("The submitted timestamp does not match the original scan.");
    }
  }
  const row = await runAttendanceCorrectionRpc<{
    success: boolean;
    message?: string;
    resolvedExceptionIds?: string[];
  }>(() =>
    db.rpc(
      "apply_attendance_evidence_correction" as never,
      {
        p_branch_id: ctx.branchId,
        p_actor_staff_id: ctx.actorStaffId,
        p_exception_id: e.id,
        p_staff_id: staffId,
        p_checkin_id: target,
        p_scan_at: scanAt,
        p_action: input.mode,
        p_is_test: settings.test_mode_enabled,
        p_reason:
          input.reason?.trim() || "Verified persisted Attendance evidence reviewed by Front Desk",
      } as never
    )
  );
  try {
    for (const exceptionId of row.resolvedExceptionIds ?? [])
      if (
        (
          await resolveClosedAttendanceExceptionAlerts({
            branchId: ctx.branchId,
            actorStaffId: ctx.actorStaffId,
            exceptionId,
            isTest: settings.test_mode_enabled,
          })
        )?.complete === false
      )
        throw new Error("Attendance follow-up incomplete");
  } catch {
    return {
      message:
        "Attendance correction committed. Follow-up alert refresh failed; reload before retrying.",
    };
  }
  return {
    message:
      row.message ??
      "Verified correction committed; remaining issues were reevaluated individually.",
  };
}
