import { NextRequest, NextResponse } from "next/server";
import { canonicalizeSystemRole } from "@/constants/staff";
import { getCrmApiContext } from "@/lib/api/get-api-context";
import { BRANCH_TIMEZONE, getBranchBusinessDate, getBranchTime } from "@/lib/engine/slot-time";
import { createNotificationOnce } from "@/lib/notifications/create";
import {
  evaluateLiveHandoverSignal,
  buildDailyDutyEvidence,
  type DailyDutyOperatorEvidence,
  isFreshStationCheckin,
  type LiveHandoverSignal,
} from "@/lib/queries/front-desk-duty-contract";
import { getFrontDeskReadiness } from "@/lib/queries/front-desk-readiness";
import type {
  FrontDeskReadinessEvaluation,
  WorkstationRole,
} from "@/lib/queries/front-desk-readiness-contract";
import { getResolvedStaffSchedulesForDate } from "@/lib/queries/resolved-staff-schedules";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export type LiveStationDutySignalsResponse = {
  ok: true;
  branchId: string;
  businessDate: string;
  activeCashSession: {
    id: string;
    custodianId: string | null;
    custodianName: string | null;
  } | null;
  historicalOpenSessionsCount: number;
  signal: LiveHandoverSignal;

  // Additive read-only contract for the next FD-2 pass.
  dailyDutyEvidence?: DailyDutyOperatorEvidence[];

  // Server-authoritative Front Desk readiness and workstation ownership snapshot.
  readiness?: FrontDeskReadinessEvaluation;
};

function previousCalendarDate(ymd: string): string {
  const ms = Date.parse(`${ymd}T00:00:00Z`);
  return Number.isFinite(ms) ? new Date(ms - 86_400_000).toISOString().slice(0, 10) : ymd;
}

export async function GET(request: NextRequest) {
  try {
    const auth = await getCrmApiContext();
    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
    }
    const { context } = auth;
    const requestedBranchId = request.nextUrl.searchParams.get("branchId") ?? "";
    const supabase = await createClient();

    const branchId = requestedBranchId || context.branchId;
    if (!branchId || (context.role !== "owner" && context.branchId !== branchId)) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized branch context." },
        { status: 403 }
      );
    }

    const requestedPreferred = request.nextUrl.searchParams.get("preferredStation");
    const preferredStationRole: WorkstationRole =
      requestedPreferred === "cashier" ? "cashier" : "intake";
    const businessDate = getBranchBusinessDate();
    const minOpenShiftDate = previousCalendarDate(businessDate);
    const now = new Date();
    const nowMinute = getBranchTime(now, BRANCH_TIMEZONE).minutesIntoDay;

    type CashSessionRow = {
      id: string;
      branch_id: string;
      business_date: string | null;
      opened_by: string | null;
      current_custodian_id: string | null;
      opened_at: string | null;
    };
    const cashSessionTable = (
      supabase as unknown as {
        from: (table: string) => {
          select: (cols: string) => {
            eq: (
              col: string,
              val: string
            ) => {
              eq: (
                col: string,
                val: string
              ) => {
                order: (
                  col: string,
                  opts: { ascending: boolean }
                ) => {
                  limit: (n: number) => Promise<{ data: CashSessionRow[] | null; error: unknown }>;
                };
              };
            };
          };
        };
      }
    ).from("cash_sessions");

    const [staffRes, sessionsRes, checkinsRes, overridesRes, stationsRes] = await Promise.all([
      supabase
        .from("staff")
        .select("id, full_name, nickname, system_role, staff_type, is_active")
        .eq("branch_id", branchId)
        .eq("is_active", true),
      cashSessionTable
        .select("id, branch_id, business_date, opened_by, current_custodian_id, opened_at")
        .eq("branch_id", branchId)
        .eq("status", "open")
        .order("opened_at", { ascending: false })
        .limit(10),
      supabase
        .from("staff_shift_checkins")
        .select("staff_id, checked_in_at, status, checked_out_at, is_test")
        .eq("branch_id", branchId)
        .gte("shift_date", minOpenShiftDate)
        .eq("status", "checked_in")
        .is("checked_out_at", null)
        .eq("is_test", false),
      supabase
        .from("schedule_overrides")
        .select("staff_id, override_date")
        .in("override_date", [minOpenShiftDate, businessDate]),
      (
        supabase as unknown as {
          from: (t: string) => {
            select: (c: string) => {
              eq: (
                c: string,
                v: string
              ) => Promise<{
                data: Array<{
                  station_role?: string;
                  active_staff_id?: string | null;
                  business_date?: string | null;
                }> | null;
                error: unknown;
              }>;
            };
          };
        }
      )
        .from("crm_station_assignments")
        .select("station_role, active_staff_id, business_date")
        .eq("branch_id", branchId),
    ]);

    if (
      staffRes.error ||
      sessionsRes.error ||
      checkinsRes.error ||
      overridesRes.error ||
      !Array.isArray(staffRes.data) ||
      !Array.isArray(sessionsRes.data) ||
      !Array.isArray(checkinsRes.data) ||
      !Array.isArray(overridesRes.data)
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Station duty information is temporarily unavailable. Refresh before confirming operational responsibilities.",
        },
        {
          status: 503,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    const crmStaff = staffRes.data.filter((s) =>
      ["crm", "manager", "store_manager", "assistant_manager"].includes(
        canonicalizeSystemRole(String(s.system_role ?? ""))
      )
    );

    const scheduleStaff = crmStaff.map((s) => ({
      id: s.id,
      staff_type: s.staff_type,
      system_role: s.system_role,
    }));
    const [schedules, previousDaySchedules] = await Promise.all([
      getResolvedStaffSchedulesForDate({
        supabase,
        branchId,
        date: businessDate,
        staff: scheduleStaff,
      }),
      getResolvedStaffSchedulesForDate({
        supabase,
        branchId,
        date: minOpenShiftDate,
        staff: scheduleStaff,
      }),
    ]);

    const checkinByStaff = new Map<string, string | null>();
    for (const row of checkinsRes.data ?? []) {
      if (isFreshStationCheckin(row.checked_in_at, now.getTime())) {
        checkinByStaff.set(row.staff_id, row.checked_in_at);
      }
    }

    const overrideStaffIds = new Set(
      (overridesRes.data ?? [])
        .filter((r) => r.override_date === businessDate)
        .map((r) => r.staff_id)
    );
    const previousOverrideStaffIds = new Set(
      (overridesRes.data ?? [])
        .filter((r) => r.override_date === minOpenShiftDate)
        .map((r) => r.staff_id)
    );
    const nameByStaffId = new Map(
      (staffRes.data ?? []).map((s) => [s.id, s.nickname || s.full_name])
    );

    const allOpenSessions = sessionsRes.data ?? [];
    const currentDaySessions = allOpenSessions.filter(
      (s) => !s.business_date || s.business_date >= businessDate
    );
    const historicalOpenSessions = allOpenSessions.filter((s) =>
      Boolean(s.business_date && s.business_date < businessDate)
    );
    const openSession = currentDaySessions[0] ?? null;
    const custodianId = openSession
      ? (openSession.current_custodian_id ?? openSession.opened_by ?? null)
      : null;

    const crmOperators = crmStaff.map((s) => ({
      staffId: s.id,
      fullName: s.nickname || s.full_name,
      systemRole: canonicalizeSystemRole(String(s.system_role ?? "")),
      schedule: schedules.get(s.id),
      previousDaySchedule: previousDaySchedules.get(s.id),
      isCheckedIn: checkinByStaff.has(s.id),
      checkedInAt: checkinByStaff.get(s.id) ?? null,
      hasOverride: overrideStaffIds.has(s.id),
      hasPreviousDayOverride: previousOverrideStaffIds.has(s.id),
    }));

    const dailyDutyEvidence = buildDailyDutyEvidence(crmOperators, nowMinute);

    const rawStations = (stationsRes.data ?? []) as Array<{
      station_role?: string;
      active_staff_id?: string | null;
      business_date?: string | null;
    }>;
    const intakeRow = rawStations.find((r) => r.station_role === "intake");
    const cashierRow = rawStations.find((r) => r.station_role === "cashier");

    const signal = evaluateLiveHandoverSignal({
      nowMinute,
      currentStaffId: context.staffId ?? null,
      viewedBranchId: branchId,
      currentBusinessDate: businessDate,
      historicalOpenSessionsCount: historicalOpenSessions.length,
      stations: {
        intake: intakeRow
          ? {
              activeStaffId: intakeRow.active_staff_id ?? null,
              businessDate: intakeRow.business_date ?? null,
            }
          : null,
        cashier: cashierRow
          ? {
              activeStaffId: cashierRow.active_staff_id ?? null,
              businessDate: cashierRow.business_date ?? null,
            }
          : null,
      },
      activeCashSession: openSession
        ? {
            id: openSession.id,
            branchId: openSession.branch_id,
            businessDate: openSession.business_date,
            custodianId,
            custodianName: custodianId ? (nameByStaffId.get(custodianId) ?? null) : null,
          }
        : null,
      crmOperators,
    });

    const currentStaffName = context.staffId ? (nameByStaffId.get(context.staffId) ?? null) : null;
    const readiness = await getFrontDeskReadiness({
      supabase,
      branchId,
      currentStaffId: context.staffId ?? null,
      currentStaffName,
      currentRole: context.role,
      preferredStationRole,
      businessDate,
    }).catch(() => undefined);

    const body: LiveStationDutySignalsResponse = {
      ok: true,
      branchId,
      businessDate,
      activeCashSession: openSession
        ? {
            id: openSession.id,
            custodianId,
            custodianName: custodianId ? (nameByStaffId.get(custodianId) ?? null) : null,
          }
        : null,
      historicalOpenSessionsCount: historicalOpenSessions.length,
      signal,
      dailyDutyEvidence,
      readiness,
    };

    if (openSession && signal.recommendedAlert) {
      const alert = signal.recommendedAlert;
      const roleByStaffId = new Map(
        crmStaff.map((s) => [s.id, canonicalizeSystemRole(String(s.system_role ?? ""))])
      );
      const workspaceFor = (staffId: string) =>
        ["manager", "store_manager", "assistant_manager"].includes(roleByStaffId.get(staffId) ?? "")
          ? ("manager" as const)
          : ("crm" as const);
      const hrefFor = (ws: "crm" | "manager") => (ws === "manager" ? "/manager" : "/crm/cash-flow");

      if (custodianId) {
        const ws = workspaceFor(custodianId);
        void createNotificationOnce({
          branchId,
          targetWorkspace: ws,
          recipientStaffId: custodianId,
          type: "reconciliation_submitted",
          title:
            alert.kind === "incoming_clocked_in"
              ? "Handover Due — Incoming CRM Ready"
              : alert.kind === "incoming_late"
                ? "Handover Attention — Incoming CRM Delayed"
                : "Handover Due — Shift Ended",
          body: alert.message,
          entityType: "cash_session",
          entityId: openSession.id,
          actionHref: hrefFor(ws),
          priority: "high",
          requiresAction: true,
          dedupeKey: `station_handover_due:${openSession.id}:${businessDate}:${alert.kind}:out:${custodianId}:${alert.staffId ?? "none"}`,
          metadata: {
            cash_session_id: openSession.id,
            handover_alert_kind: alert.kind,
            role: "outgoing",
            incoming_staff_id: alert.staffId ?? null,
          },
        }).catch(() => undefined);
      }

      if (alert.staffId && alert.staffId !== custodianId && alert.kind !== "incoming_late") {
        const ws = workspaceFor(alert.staffId);
        const custodianLabel = custodianId
          ? (nameByStaffId.get(custodianId) ?? "current custodian")
          : "current custodian";
        void createNotificationOnce({
          branchId,
          targetWorkspace: ws,
          recipientStaffId: alert.staffId,
          type: "reconciliation_submitted",
          title: "Station Handover Verification Needed",
          body: `Open cash drawer custody (${custodianLabel}) is ready for joint handover review.`,
          entityType: "cash_session",
          entityId: openSession.id,
          actionHref: hrefFor(ws),
          priority: "high",
          requiresAction: true,
          dedupeKey: `station_handover_due:${openSession.id}:${businessDate}:${alert.kind}:in:${alert.staffId}:${custodianId ?? "none"}`,
          metadata: {
            cash_session_id: openSession.id,
            handover_alert_kind: alert.kind,
            role: "incoming",
            outgoing_staff_id: custodianId,
          },
        }).catch(() => undefined);
      }
    }

    return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json(
      { ok: false, error: "Failed to evaluate station duty state." },
      { status: 500 }
    );
  }
}
