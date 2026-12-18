import "server-only";
import { createClient } from "@/lib/supabase/server";
import { getLayoutStaffContext } from "@/lib/queries/staff-context";
import { getResolvedStaffSchedulesForDate } from "@/lib/queries/resolved-staff-schedules";
import { BRANCH_TIMEZONE, getBranchTime } from "@/lib/engine/slot-time";
import type { FrontDeskContext } from "@/lib/queries/crm-context";
import { dutyWindowAt, shouldRemindHandover } from "@/lib/queries/front-desk-duty-contract";

export type FrontDeskDutyContext = {
  name: string;
  shiftLabel: string | null;
  activeOperator: boolean;
  confirmedHandover: boolean;
  handover: { sessionId: string; outgoingName: string; shiftLabel: string } | null;
};

export async function getFrontDeskDutyContext(
  context: FrontDeskContext,
  businessDate: string,
  handoverId?: string
): Promise<FrontDeskDutyContext | null> {
  if (context.role !== "crm") return null;

  const [supabase, layoutCtx] = await Promise.all([
    createClient(),
    getLayoutStaffContext().catch(() => null),
  ]);

  let staff =
    layoutCtx?.me && layoutCtx.user.id === context.userId
      ? {
          id: layoutCtx.me.id,
          branch_id: layoutCtx.me.branch_id,
          full_name: layoutCtx.me.full_name,
          nickname: layoutCtx.me.nickname,
          staff_type: layoutCtx.me.staff_type,
          system_role: layoutCtx.me.system_role,
        }
      : null;

  if (!staff) {
    const { data: queriedStaff, error: staffError } = await supabase
      .from("staff")
      .select("id, branch_id, full_name, nickname, staff_type, system_role")
      .eq("auth_user_id", context.userId)
      .eq("is_active", true)
      .maybeSingle();
    if (staffError || !queriedStaff) return null;
    staff = queriedStaff;
  }

  if (staff.branch_id !== context.branchId) return null;

  const result: FrontDeskDutyContext = {
    name: staff.nickname || staff.full_name,
    shiftLabel: null,
    activeOperator: false,
    confirmedHandover: false,
    handover: null,
  };

  try {
    type Session = {
      id: string;
      branch_id: string;
      business_date?: string | null;
      opened_by: string;
      current_custodian_id: string | null;
    };
    const sessionClient = supabase as unknown as {
      from: (table: string) => {
        select: (columns: string) => {
          eq: (
            column: string,
            value: string
          ) => {
            eq: (
              column: string,
              value: string
            ) => {
              order: (
                column: string,
                options: { ascending: boolean }
              ) => Promise<{
                data: Session[] | null;
                error: unknown;
              }>;
            };
          };
        };
      };
    };

    // Run schedule resolution and open cash session lookup concurrently in a single wave!
    const previousDate = new Date(Date.parse(`${businessDate}T00:00:00Z`) - 86_400_000)
      .toISOString()
      .slice(0, 10);
    const scheduleStaff = [
      { id: staff.id, staff_type: staff.staff_type, system_role: staff.system_role },
    ];
    const [schedules, previousDaySchedules, sessionsRes, stationsRes] = await Promise.all([
      getResolvedStaffSchedulesForDate({
        supabase,
        branchId: context.branchId,
        date: businessDate,
        staff: scheduleStaff,
      }),
      getResolvedStaffSchedulesForDate({
        supabase,
        branchId: context.branchId,
        date: previousDate,
        staff: scheduleStaff,
      }),
      sessionClient
        .from("cash_sessions")
        .select("id, branch_id, business_date, opened_by, current_custodian_id")
        .eq("branch_id", context.branchId)
        .eq("status", "open")
        .order("opened_at", { ascending: false }),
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
        .eq("branch_id", context.branchId),
    ]);

    const nowMinute = getBranchTime(new Date(), BRANCH_TIMEZONE).minutesIntoDay;
    const window =
      dutyWindowAt(schedules.get(staff.id), nowMinute) ??
      dutyWindowAt(previousDaySchedules.get(staff.id), nowMinute, 0, true);
    if (window) {
      result.shiftLabel =
        window.shiftType === "single"
          ? "Front Desk duty"
          : `${window.shiftType === "opening" ? "Opening" : "Closing"} CSR duty`;
    }

    const stationRows = (stationsRes.data ?? []) as Array<{
      station_role?: string;
      active_staff_id?: string | null;
      business_date?: string | null;
    }>;
    const ownsAssignedStationToday = stationRows.some(
      (row) =>
        row.active_staff_id === staff.id &&
        (!row.business_date || row.business_date === businessDate || row.business_date === previousDate)
    );
    if (ownsAssignedStationToday) {
      result.activeOperator = true;
    }

    const allSessions = sessionsRes.data ?? [];
    if (sessionsRes.error || !allSessions.length) return result;
    // Separate historical unresolved cash sessions (e.g. Sep/Nov) from current-day opening duty.
    const currentSessions = allSessions.filter(
      (session) => !session.business_date || session.business_date >= businessDate
    );
    if (!currentSessions.length) return result;
    const ownSession = currentSessions.find(
      (session) => (session.current_custodian_id || session.opened_by) === staff.id
    );
    result.activeOperator = Boolean(ownSession) || ownsAssignedStationToday;

    if (ownSession && handoverId && /^[0-9a-f-]{36}$/i.test(handoverId)) {
      type Handover = {
        id: string;
        cash_session_id: string;
        branch_id: string;
        incoming_custodian_id: string;
      };
      const handoverClient = supabase as unknown as {
        from: (table: string) => {
          select: (columns: string) => {
            eq: (
              column: string,
              value: string
            ) => {
              order: (
                column: string,
                options: { ascending: boolean }
              ) => {
                limit: (count: number) => Promise<{ data: Handover[] | null; error: unknown }>;
              };
            };
          };
        };
      };
      const { data: handovers, error: handoverError } = await handoverClient
        .from("cash_session_handovers")
        .select("id, cash_session_id, branch_id, incoming_custodian_id")
        .eq("cash_session_id", ownSession.id)
        .order("created_at", { ascending: false })
        .limit(1);
      const latest = handovers?.[0];
      result.confirmedHandover =
        !handoverError &&
        Boolean(
          latest &&
          latest.id === handoverId &&
          latest.branch_id === context.branchId &&
          latest.incoming_custodian_id === staff.id
        );
    }

    if (!window || ownSession) return result;
    const session = currentSessions[0];
    if (!session) return result;
    const custodianId = session.current_custodian_id || session.opened_by;
    if (
      !shouldRemindHandover({
        role: context.role,
        staffId: staff.id,
        staffBranchId: staff.branch_id,
        viewedBranchId: context.branchId,
        scheduledNow: true,
        sessionBranchId: session.branch_id,
        custodianId,
      })
    )
      return result;
    const { data: outgoing, error: outgoingError } = await supabase
      .from("staff")
      .select("full_name, nickname")
      .eq("id", custodianId)
      .eq("branch_id", context.branchId)
      .maybeSingle();
    if (outgoingError || !outgoing) return result;
    result.handover = {
      sessionId: session.id,
      outgoingName: outgoing.nickname || outgoing.full_name,
      shiftLabel: result.shiftLabel || "Front Desk duty",
    };
  } catch {
    // Missing or inaccessible evidence must not become a guessed duty or reminder.
  }
  return result;
}
