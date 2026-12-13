import { NextRequest, NextResponse } from "next/server";
import { isTimingOnlyAttendanceException } from "@/lib/attendance/attendance-exception-actionability";
import { getCrmApiContext } from "@/lib/api/get-api-context";
import { BRANCH_TIMEZONE, getBranchBusinessDate } from "@/lib/engine/slot-time";
import {
  buildAuthorizedShiftExtensionEvent,
  buildPastDayBookingsEvent,
  deduplicateAndPrioritizeEvents,
  type OperationalEvent,
  type OperationalEventSeverity,
} from "@/lib/notifications/operational-event-contract";
import { readPastDayUnresolvedBookings } from "@/lib/notifications/pending-booking-queue";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

function safeCrmHref(raw: string | null | undefined, fallback: string): string {
  if (!raw || typeof raw !== "string") return fallback;
  return raw.startsWith("/crm/") || raw.startsWith("/manager/") ? raw : fallback;
}

function mapExceptionSeverity(raw: string | null | undefined): OperationalEventSeverity {
  if (raw === "critical" || raw === "high") return "critical";
  if (raw === "info" || raw === "low") return "info";
  return "warning";
}

export async function GET(request: NextRequest) {
  try {
    const auth = await getCrmApiContext();
    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
    }
    const { context } = auth;
    const requestedBranchId = request.nextUrl.searchParams.get("branchId") ?? "";
    const branchId = requestedBranchId || context.branchId;
    if (!branchId || (context.role !== "owner" && context.branchId !== branchId)) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized branch context." },
        { status: 403 }
      );
    }

    const supabase = await createClient();
    const businessDate = getBranchBusinessDate();
    const now = new Date();
    const nowIso = now.toISOString();
    const timeFormatter = new Intl.DateTimeFormat("en-PH", {
      timeZone: BRANCH_TIMEZONE,
      hour: "numeric",
      minute: "2-digit",
    });

    const [
      checkinsResult,
      activeBookingsResult,
      exceptionsResult,
      notificationsResult,
      pastBookingsSummary,
      cashSessionsResult,
    ] = await Promise.all([
      supabase
        .from("staff_shift_checkins")
        .select(
          "id, staff_id, shift_date, checked_in_at, checked_out_at, scheduled_end_at, provisional_auto_closed_at, clock_out_confirmation_required, staff:staff_id(full_name, nickname)"
        )
        .eq("branch_id", branchId)
        .eq("is_test", false)
        .gte("shift_date", "2026-12-01")
        .or("checked_out_at.is.null,clock_out_confirmation_required.eq.true")
        .order("shift_date", { ascending: false })
        .limit(40),
      supabase
        .from("bookings")
        .select("id, staff_id, session_started_at, session_completed_at, services(name)")
        .eq("branch_id", branchId)
        .not("session_started_at", "is", null)
        .is("session_completed_at", null)
        .limit(40),
      supabase
        .from("attendance_exceptions")
        .select(
          "id, staff_id, checkin_id, exception_type, severity, message, detected_at, last_detected_at, safe_error_code, dedupe_key, recommended_action, metadata"
        )
        .eq("branch_id", branchId)
        .eq("status", "open")
        .eq("is_test", false)
        .gte("detected_at", "2026-12-01T00:00:00Z")
        .order("last_detected_at", { ascending: false, nullsFirst: false })
        .limit(20),
      supabase
        .from("workspace_notifications")
        .select(
          "id, type, title, body, entity_type, entity_id, action_href, priority, requires_action, dedupe_key, created_at"
        )
        .eq("branch_id", branchId)
        .in("target_workspace", ["crm", "manager"])
        .in("status", ["unread", "read"])
        .eq("requires_action", true)
        .gte("created_at", "2026-12-01T00:00:00Z")
        .order("created_at", { ascending: false })
        .limit(15),
      readPastDayUnresolvedBookings({
        branchId,
        currentBusinessDate: businessDate,
      }).catch(() => ({
        count: 0,
        orderCount: 0,
        oldestDate: null,
        newestDate: null,
        firstBookingId: null,
        items: [],
      })),
      (
        supabase as unknown as {
          from: (table: string) => {
            select: (cols: string) => {
              eq: (
                c: string,
                v: unknown
              ) => {
                eq: (
                  c: string,
                  v: unknown
                ) => {
                  lt: (
                    c: string,
                    v: unknown
                  ) => PromiseLike<{
                    data: Array<{
                      id: string;
                      business_date: string | null;
                      opened_at: string | null;
                    }> | null;
                  }>;
                };
              };
            };
          };
        }
      )
        .from("cash_sessions")
        .select("id, business_date, opened_at")
        .eq("branch_id", branchId)
        .eq("status", "open")
        .lt("business_date", "2026-12-01"),
    ]);

    // An incomplete source query must not be presented
    // as proof that an operational problem was resolved.
    if (
      checkinsResult.error ||
      activeBookingsResult.error ||
      exceptionsResult.error ||
      notificationsResult.error
    ) {
      return NextResponse.json(
        {
          ok: false,
          error: "Could not refresh operational alerts. Please retry.",
        },
        { status: 503 }
      );
    }

    const events: OperationalEvent[] = [];

    const activeBookingByStaff = new Map<string, { id: string; serviceName: string }>();
    for (const row of (activeBookingsResult.data ?? []) as Array<{
      id: string;
      staff_id: string | null;
      services: { name: string | null } | Array<{ name: string | null }> | null;
    }>) {
      if (row.staff_id && !activeBookingByStaff.has(row.staff_id)) {
        const svc = Array.isArray(row.services) ? row.services[0]?.name : row.services?.name;
        activeBookingByStaff.set(row.staff_id, {
          id: row.id,
          serviceName: svc ?? "Active treatment",
        });
      }
    }

    type CheckinRow = {
      id: string;
      staff_id: string;
      shift_date: string;
      checked_in_at: string | null;
      checked_out_at: string | null;
      scheduled_end_at: string | null;
      provisional_auto_closed_at: string | null;
      clock_out_confirmation_required: boolean | null;
      staff:
        | { full_name: string | null; nickname: string | null }
        | Array<{ full_name: string | null; nickname: string | null }>
        | null;
    };

    for (const row of (checkinsResult.data ?? []) as unknown as CheckinRow[]) {
      const rel = Array.isArray(row.staff) ? row.staff[0] : row.staff;
      const staffName = rel?.nickname || rel?.full_name || "Staff member";

      if (row.provisional_auto_closed_at && row.clock_out_confirmation_required) {
        events.push({
          id: `checkin-confirm:${row.id}`,
          category: "attendance",
          sourceModule: "attendance",
          branchId,
          occurredAt: row.provisional_auto_closed_at,
          severity: "warning",
          title: "Provisionally Closed Attendance Needs Confirmation",
          explanation: `${staffName} (${row.shift_date}) has a provisionally bounded closure awaiting finishing-time confirmation.`,
          systemResponse: "Bounded working hours; waiting for staff or CRM confirmation.",
          interventionRequired: true,
          resolutionOwner: "crm",
          audience: ["crm", "manager"],
          entityType: "checkin",
          entityId: row.id,
          actionHref: `/crm/attendance?checkinId=${encodeURIComponent(row.id)}`,
          status: "active",
          dedupeKey: `provisional-confirm:${row.id}`,
          resolutionCondition: "Attendance finishing time confirmed.",
        });
      }

      if (!row.checked_out_at && row.shift_date < businessDate) {
        events.push({
          id: `overdue-shift:${row.id}`,
          category: "attendance",
          sourceModule: "attendance",
          branchId,
          occurredAt: row.checked_in_at ?? nowIso,
          severity: "critical",
          title: "Overdue Open Shift Detected",
          explanation: `${staffName} still has an unclosed shift from ${row.shift_date}.`,
          systemResponse: "Isolated from new-day clock-ins until bounded recovery completes.",
          interventionRequired: true,
          resolutionOwner: "crm",
          audience: ["crm", "manager"],
          entityType: "checkin",
          entityId: row.id,
          actionHref: `/crm/attendance?checkinId=${encodeURIComponent(row.id)}`,
          status: "active",
          dedupeKey: `overdue-open-shift:${row.id}`,
          resolutionCondition: "Shift provisionally closed or resolved.",
        });
      }

      if (
        !row.checked_out_at &&
        row.scheduled_end_at &&
        Date.parse(row.scheduled_end_at) < now.getTime()
      ) {
        const activeBooking = activeBookingByStaff.get(row.staff_id);
        if (activeBooking) {
          const mins = Math.max(
            1,
            Math.round((now.getTime() - Date.parse(row.scheduled_end_at)) / 60_000)
          );
          events.push(
            buildAuthorizedShiftExtensionEvent({
              branchId,
              checkinId: row.id,
              staffId: row.staff_id,
              staffName,
              bookingId: activeBooking.id,
              serviceName: activeBooking.serviceName,
              scheduledEndLabel: timeFormatter.format(new Date(row.scheduled_end_at)),
              extensionMinutes: mins,
              occurredAt: nowIso,
            })
          );
        }
      }
    }

    type ExceptionRow = {
      id: string;
      staff_id: string | null;
      checkin_id: string | null;
      exception_type: string;
      metadata: unknown;
      severity: string;
      message: string | null;
      detected_at: string;
      last_detected_at: string | null;
      safe_error_code: string | null;
      dedupe_key: string | null;
      recommended_action: string | null;
    };

    for (const ex of (exceptionsResult.data ?? []) as ExceptionRow[]) {
      // Timing-only records remain in attendance history.
      // They do not constitute unresolved operational work.
      if (isTimingOnlyAttendanceException(ex)) continue;

      const type = ex.exception_type;
      const isScheduleIssue = type === "unscheduled";
      const isDeviceIssue = /DEVICE|PHONE|BROWSER/i.test(ex.safe_error_code ?? "");
      const href = isScheduleIssue
        ? `/crm/schedule?tab=setup${ex.staff_id ? `&staffId=${encodeURIComponent(ex.staff_id)}` : ""}`
        : isDeviceIssue && ex.staff_id
          ? `/crm/staff/${encodeURIComponent(ex.staff_id)}`
          : `/crm/attendance${ex.checkin_id ? `?checkinId=${encodeURIComponent(ex.checkin_id)}` : ""}`;

      events.push({
        id: `att-ex:${ex.id}`,
        category: isScheduleIssue ? "scheduling" : "attendance",
        sourceModule: "attendance",
        branchId,
        occurredAt: ex.last_detected_at ?? ex.detected_at ?? nowIso,
        severity: mapExceptionSeverity(ex.severity),
        title:
          type === "missed_checkout"
            ? "Missed Clock-Out Detected"
            : type === "unscheduled"
              ? "Missing or Unscheduled Scan"
              : type === "overtime"
                ? "Overtime Review Required"
                : "Attendance Exception Open",
        explanation: ex.message?.trim() || "An attendance event requires CRM verification.",
        systemResponse: ex.recommended_action?.trim() || "Review record in CRM.",
        interventionRequired: true,
        resolutionOwner: "crm",
        audience: ["crm", "manager"],
        entityType: "attendance_exception",
        entityId: ex.id,
        actionHref: href,
        status: "active",
        dedupeKey: ex.dedupe_key || `attendance-exception:${ex.id}`,
        resolutionCondition: "Exception resolved in CRM Attendance.",
      });
    }

    if (
      pastBookingsSummary.count > 0 &&
      pastBookingsSummary.oldestDate &&
      pastBookingsSummary.newestDate
    ) {
      events.push(
        buildPastDayBookingsEvent({
          branchId,
          count: pastBookingsSummary.count,
          oldestDate: pastBookingsSummary.oldestDate,
          newestDate: pastBookingsSummary.newestDate,
          occurredAt: nowIso,
          firstBookingId: pastBookingsSummary.firstBookingId,
        })
      );
    }

    type NotificationRow = {
      id: string;
      type: string;
      title: string;
      body: string | null;
      entity_type: string | null;
      entity_id: string | null;
      action_href: string | null;
      priority: string;
      dedupe_key: string | null;
      created_at: string;
    };

    for (const notif of (notificationsResult.data ?? []) as NotificationRow[]) {
      events.push({
        id: `notif:${notif.id}`,
        category: notif.type.includes("schedule")
          ? "scheduling"
          : notif.type.includes("device") ||
              notif.type.includes("branch") ||
              notif.type.includes("attendance")
            ? "attendance"
            : "crm",
        sourceModule: "notifications",
        branchId,
        occurredAt: notif.created_at,
        severity: notif.priority === "critical" ? "critical" : "warning",
        title: notif.title,
        explanation: notif.body?.trim() || notif.title,
        systemResponse: "Action required in CRM.",
        interventionRequired: true,
        resolutionOwner: "crm",
        audience: ["crm", "manager"],
        entityType: notif.entity_type ?? "notification",
        entityId: notif.entity_id ?? notif.id,
        actionHref: safeCrmHref(notif.action_href, "/crm/operations-center"),
        status: "active",
        dedupeKey: notif.dedupe_key || `notif:${notif.id}`,
        resolutionCondition: "Underlying workflow record resolved.",
      });
    }

    const legacyCash = cashSessionsResult.data ?? [];
    if (legacyCash.length > 0) {
      const oldest = legacyCash[0]!;
      events.push({
        id: `legacy-cash:${branchId}`,
        category: "finance",
        sourceModule: "cash_sessions",
        branchId,
        occurredAt: oldest.opened_at ?? "2026-11-24T00:00:00Z",
        severity: "info",
        title: "Historical Open Cash Session Separated",
        explanation: `${legacyCash.length} historical Sep/Nov cash session remains open for owner audit and does not trigger daily morning handover.`,
        systemResponse: "Excluded from current-day opening handover alerts.",
        interventionRequired: false,
        resolutionOwner: "owner",
        audience: ["crm", "manager", "owner"],
        entityType: "cash_session",
        entityId: oldest.id,
        actionHref: `/crm/cash-flow?handover=${encodeURIComponent(oldest.id)}`,
        status: "active",
        dedupeKey: `historical-open-cash:${branchId}`,
        resolutionCondition: "Owner reconciliation outside WEB-ATT-02.",
      });
    }

    const prioritized = deduplicateAndPrioritizeEvents(events, 20).allDeduplicated;
    return NextResponse.json({
      ok: true,
      branchId,
      businessDate,
      events: prioritized,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to load operational alerts.",
      },
      { status: 500 }
    );
  }
}
