import "server-only";

import { canonicalizeSystemRole } from "@/constants/staff-roles";
import { BRANCH_TIMEZONE, getBranchBusinessDate, getBranchTime } from "@/lib/engine/slot-time";
import { readPastDayUnresolvedBookings } from "@/lib/notifications/pending-booking-queue";
import { createClient } from "@/lib/supabase/server";
import {
  dutyWindowAt,
  isFreshStationCheckin,
  type LiveHandoverOperatorInput,
} from "@/lib/queries/front-desk-duty-contract";
import { getResolvedStaffSchedulesForDate } from "@/lib/queries/resolved-staff-schedules";
import {
  createEmptyStationAssignment,
  evaluateFrontDeskReadiness,
  type ActiveBranchCashSession,
  type FrontDeskOperationalSummary,
  type FrontDeskReadinessEvaluation,
  type OperationalPriorityItem,
  type StationAssignmentState,
  type WorkstationRole,
} from "@/lib/queries/front-desk-readiness-contract";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

type RawStationRow = {
  id: string;
  branch_id: string;
  station_role: string;
  terminal_label: string | null;
  active_staff_id: string | null;
  active_staff_name: string | null;
  shift_label: string | null;
  business_date?: string | null;
  duty_session_key?: string | null;
  version?: number | null;
  previous_staff_id?: string | null;
  previous_staff_name?: string | null;
  cash_session_id?: string | null;
  opening_reconciled_at?: string | null;
  last_handover_at?: string | null;
  assigned_at?: string | null;
  updated_at?: string | null;
};

function mapStationRow(
  branchId: string,
  role: WorkstationRole,
  row: RawStationRow | undefined
): StationAssignmentState {
  if (!row) return createEmptyStationAssignment(branchId, role);
  const activeId = row.active_staff_id ?? null;
  return {
    id: row.id,
    branchId: row.branch_id,
    stationRole: role,
    terminalLabel:
      row.terminal_label ?? (role === "intake" ? "PC-1 (Cradle Intake)" : "PC-2 (Cashier POS)"),
    activeStaffId: activeId,
    activeStaffName: activeId ? (row.active_staff_name ?? "Operator") : null,
    shiftLabel: activeId ? (row.shift_label ?? null) : null,
    businessDate: activeId ? (row.business_date ?? null) : null,
    dutySessionKey: activeId ? (row.duty_session_key ?? null) : null,
    version: typeof row.version === "number" && row.version > 0 ? row.version : 1,
    previousStaffId: row.previous_staff_id ?? null,
    previousStaffName: row.previous_staff_name ?? null,
    cashSessionId: row.cash_session_id ?? null,
    openingReconciledAt: row.opening_reconciled_at ?? null,
    lastHandoverAt: row.last_handover_at ?? null,
    assignedAt: row.assigned_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

function previousDateOf(businessDate: string): string {
  return new Date(Date.parse(`${businessDate}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);
}

type CashSessionOpenRow = {
  id: string;
  branch_id: string;
  cash_drawer_account_id: string;
  business_date: string | null;
  opening_float: number | string;
  opened_by: string;
  current_custodian_id: string | null;
  opened_at: string;
};

type CashSessionClosedRow = {
  expected_cash_at_close: number | string | null;
  counted_cash: number | string | null;
  variance: number | string | null;
};

function untypedFrom(supabase: SupabaseServerClient, table: string) {
  return (supabase as unknown as { from: (name: string) => unknown }).from(table);
}

export async function getFrontDeskReadiness(input: {
  supabase?: SupabaseServerClient;
  branchId: string;
  currentStaffId: string | null;
  currentStaffName: string | null;
  currentRole: string;
  preferredStationRole?: WorkstationRole;
  businessDate?: string;
}): Promise<FrontDeskReadinessEvaluation> {
  const supabase = input.supabase ?? (await createClient());
  const now = new Date();
  const businessDate = input.businessDate ?? getBranchBusinessDate(now);
  const previousBusinessDate = previousDateOf(businessDate);
  const nowMinute = getBranchTime(now, BRANCH_TIMEZONE).minutesIntoDay;
  const preferredStationRole: WorkstationRole =
    input.preferredStationRole === "cashier" ? "cashier" : "intake";
  const minWindowIso = new Date(now.getTime() - 24 * 60 * 60_000).toISOString();

  const stationQuery = (
    untypedFrom(supabase, "crm_station_assignments") as {
      select: (c: string) => {
        eq: (c: string, v: string) => Promise<{ data: RawStationRow[] | null; error: unknown }>;
      };
    }
  )
    .select("*")
    .eq("branch_id", input.branchId);

  const openCashQuery = (
    untypedFrom(supabase, "cash_sessions") as {
      select: (c: string) => {
        eq: (c: string, v: string) => {
          eq: (c: string, v: string) => {
            order: (
              c: string,
              o: { ascending: boolean }
            ) => Promise<{ data: CashSessionOpenRow[] | null; error: unknown }>;
          };
        };
      };
    }
  )
    .select(
      "id, branch_id, cash_drawer_account_id, business_date, status, opening_float, opened_by, current_custodian_id, opened_at"
    )
    .eq("branch_id", input.branchId)
    .eq("status", "open")
    .order("opened_at", { ascending: false });

  const prevClosedCashQuery = (
    untypedFrom(supabase, "cash_sessions") as {
      select: (c: string) => {
        eq: (c: string, v: string) => {
          eq: (c: string, v: string) => {
            eq: (c: string, v: string) => {
              order: (c: string, o: { ascending: boolean }) => {
                limit: (n: number) => {
                  maybeSingle: () => Promise<{ data: CashSessionClosedRow | null; error: unknown }>;
                };
              };
            };
          };
        };
      };
    }
  )
    .select("id, business_date, expected_cash_at_close, counted_cash, variance, closed_at")
    .eq("branch_id", input.branchId)
    .eq("business_date", previousBusinessDate)
    .eq("status", "closed")
    .order("closed_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const [
    staffRes,
    checkinsRes,
    overridesRes,
    stationsRes,
    cashSessionsRes,
    prevReconciliationRes,
    prevClosedSessionRes,
    todayBookingsRes,
    unpaidTodayRes,
    workflowTasksRes,
    pastBookingsSummary,
  ] = await Promise.all([
    supabase
      .from("staff")
      .select("id, full_name, nickname, system_role, staff_type, branch_id")
      .eq("branch_id", input.branchId)
      .eq("is_active", true)
      .is("archived_at", null)
      .is("merged_into_staff_id", null)
      .in("system_role", ["crm", "manager", "assistant_manager", "store_manager"]),
    supabase
      .from("staff_shift_checkins")
      .select("id, staff_id, shift_date, checked_in_at")
      .eq("branch_id", input.branchId)
      .eq("status", "checked_in")
      .is("checked_out_at", null)
      .eq("is_test", false)
      .gte("checked_in_at", minWindowIso)
      .order("checked_in_at", { ascending: false }),
    supabase
      .from("schedule_overrides")
      .select("staff_id, override_date")
      .in("override_date", [previousBusinessDate, businessDate]),
    stationQuery,
    openCashQuery,
    supabase
      .from("daily_cash_reconciliations")
      .select("id, status, expected_cash, actual_cash, updated_at")
      .eq("branch_id", input.branchId)
      .eq("reconciliation_date", previousBusinessDate)
      .maybeSingle(),
    prevClosedCashQuery,
    supabase
      .from("bookings")
      .select(
        "id, status, payment_status, booking_progress_status, type, delivery_type, driver_id, session_started_at, session_completed_at"
      )
      .eq("branch_id", input.branchId)
      .eq("booking_date", businessDate)
      .in("status", [
        "pending",
        "pending_payment",
        "pending_crm_confirmation",
        "confirmed",
        "in_progress",
        "awaiting_payment",
      ])
      .limit(200),
    supabase
      .from("bookings")
      .select("id", { count: "exact", head: true })
      .eq("branch_id", input.branchId)
      .eq("booking_date", businessDate)
      .in("payment_status", ["unpaid", "partial", "pending"])
      .neq("status", "cancelled"),
    supabase
      .from("workflow_tasks")
      .select("id", { count: "exact", head: true })
      .eq("branch_id", input.branchId)
      .neq("status", "completed"),
    readPastDayUnresolvedBookings({
      branchId: input.branchId,
      currentBusinessDate: businessDate,
    }).catch(() => ({
      count: 0,
      orderCount: 0,
      oldestDate: null,
      newestDate: null,
      firstBookingId: null,
      items: [],
    })),
  ]);

  const branchStaff = staffRes.data ?? [];
  const crmOnlyStaff = branchStaff.filter(
    (s) => canonicalizeSystemRole(String(s.system_role ?? "")) === "crm"
  );
  const scheduleStaff = crmOnlyStaff.map((s) => ({
    id: s.id,
    staff_type: s.staff_type,
    system_role: s.system_role,
  }));

  const [todaySchedules, prevSchedules] = await Promise.all([
    scheduleStaff.length > 0
      ? getResolvedStaffSchedulesForDate({
          supabase,
          branchId: input.branchId,
          date: businessDate,
          staff: scheduleStaff,
        })
      : Promise.resolve(new Map()),
    scheduleStaff.length > 0
      ? getResolvedStaffSchedulesForDate({
          supabase,
          branchId: input.branchId,
          date: previousBusinessDate,
          staff: scheduleStaff,
        })
      : Promise.resolve(new Map()),
  ]);

  const checkinByStaff = new Map<
    string,
    { id: string; shiftDate: string | null; checkedInAt: string }
  >();
  for (const row of checkinsRes.data ?? []) {
    if (!checkinByStaff.has(row.staff_id) && isFreshStationCheckin(row.checked_in_at, now.getTime())) {
      checkinByStaff.set(row.staff_id, {
        id: row.id,
        shiftDate: row.shift_date ?? null,
        checkedInAt: row.checked_in_at,
      });
    }
  }

  const todayOverrideStaff = new Set(
    (overridesRes.data ?? [])
      .filter((r) => r.override_date === businessDate)
      .map((r) => r.staff_id)
  );
  const prevOverrideStaff = new Set(
    (overridesRes.data ?? [])
      .filter((r) => r.override_date === previousBusinessDate)
      .map((r) => r.staff_id)
  );

  const crmOperators: LiveHandoverOperatorInput[] = crmOnlyStaff.map((s) => ({
    staffId: s.id,
    fullName: s.nickname || s.full_name,
    systemRole: "crm",
    schedule: todaySchedules.get(s.id),
    previousDaySchedule: prevSchedules.get(s.id),
    isCheckedIn: checkinByStaff.has(s.id),
    checkedInAt: checkinByStaff.get(s.id)?.checkedInAt ?? null,
    hasOverride: todayOverrideStaff.has(s.id),
    hasPreviousDayOverride: prevOverrideStaff.has(s.id),
  }));

  const stationRows = (stationsRes.data ?? []) as RawStationRow[];
  const intakeRow = stationRows.find((r) => r.station_role === "intake");
  const cashierRow = stationRows.find((r) => r.station_role === "cashier");
  const stations = {
    intake: mapStationRow(input.branchId, "intake", intakeRow),
    cashier: mapStationRow(input.branchId, "cashier", cashierRow),
  };

  // Resolve current open cash session & authoritative expected cash
  const allOpenSessions = (cashSessionsRes.data ?? []) as Array<{
    id: string;
    branch_id: string;
    cash_drawer_account_id: string;
    business_date: string | null;
    opening_float: number | string;
    opened_by: string;
    current_custodian_id: string | null;
    opened_at: string;
  }>;
  const historicalOpenCashSessions = allOpenSessions.filter((s) =>
    Boolean(s.business_date && s.business_date < businessDate)
  );
  const currentCashSessionRow = allOpenSessions[0] ?? null;

  let activeCashSession: ActiveBranchCashSession | null = null;
  if (currentCashSessionRow) {
    const custodianId =
      currentCashSessionRow.current_custodian_id ?? currentCashSessionRow.opened_by ?? null;
    const staffNameMap = new Map(
      branchStaff.map((s) => [s.id, s.nickname || s.full_name])
    );
    let custodianName = custodianId ? (staffNameMap.get(custodianId) ?? null) : null;
    if (custodianId && !custodianName) {
      const { data: cust } = await supabase
        .from("staff")
        .select("full_name, nickname")
        .eq("id", custodianId)
        .maybeSingle();
      custodianName = cust ? cust.nickname || cust.full_name : null;
    }

    const [{ data: movements }, { data: drawerAccount }] = await Promise.all([
      supabase
        .from("financial_account_movements")
        .select("amount, financial_transactions!inner(status)")
        .eq("financial_account_id", currentCashSessionRow.cash_drawer_account_id)
        .eq("financial_transactions.status", "posted")
        .gte("created_at", currentCashSessionRow.opened_at),
      supabase
        .from("financial_accounts")
        .select("name")
        .eq("id", currentCashSessionRow.cash_drawer_account_id)
        .maybeSingle(),
    ]);

    const movementsTotal = (movements ?? []).reduce(
      (sum, row) => sum + (Number((row as { amount?: number | string }).amount) || 0),
      0
    );
    const openingFloat = Number(currentCashSessionRow.opening_float) || 0;

    activeCashSession = {
      id: currentCashSessionRow.id,
      branchId: currentCashSessionRow.branch_id,
      businessDate: currentCashSessionRow.business_date,
      custodianId,
      custodianName,
      openingFloat,
      expectedCash: Number((openingFloat + movementsTotal).toFixed(2)),
      cashDrawerName: drawerAccount?.name ?? "Front Desk Cash Drawer",
    };
  }

  // Evaluate previous business day reconciliation & unresolved operational queues
  const prevRec = prevReconciliationRes.data as {
    status?: string | null;
    expected_cash?: number | string | null;
    actual_cash?: number | string | null;
  } | null;
  const prevClosedCash = prevClosedSessionRes.data as {
    expected_cash_at_close?: number | string | null;
    counted_cash?: number | string | null;
    variance?: number | string | null;
  } | null;

  const previousDayReconciliationStatus: FrontDeskOperationalSummary["previousDayReconciliationStatus"] =
    prevRec?.status === "approved" || prevRec?.status === "submitted" || prevRec?.status === "draft"
      ? prevRec.status
      : "not_started";
  const previousExpectedCash = Number(
    prevRec?.expected_cash ?? prevClosedCash?.expected_cash_at_close ?? 0
  );
  const previousActualCash = Number(
    prevRec?.actual_cash ?? prevClosedCash?.counted_cash ?? 0
  );
  const previousCashVariance = prevClosedCash?.variance != null
    ? Number(prevClosedCash.variance) || 0
    : prevRec
      ? Number((previousActualCash - previousExpectedCash).toFixed(2))
      : 0;

  const todayRows = (todayBookingsRes.data ?? []) as Array<{
    id: string;
    status: string | null;
    payment_status: string | null;
    booking_progress_status: string | null;
    type: string | null;
    delivery_type: string | null;
    driver_id: string | null;
    session_started_at: string | null;
    session_completed_at: string | null;
  }>;

  const pendingCustomerRequestsCount = todayRows.filter(
    (b) => b.status === "pending" || b.status === "pending_crm_confirmation" || b.status === "pending_payment"
  ).length;
  const activeServicesCount = todayRows.filter(
    (b) =>
      b.status === "in_progress" ||
      (Boolean(b.session_started_at) && !b.session_completed_at && b.status !== "cancelled")
  ).length;
  const pendingHomeServiceDispatchesCount = todayRows.filter(
    (b) =>
      (b.delivery_type === "home_service" || b.type === "home_service") &&
      b.status === "confirmed" &&
      b.booking_progress_status !== "completed"
  ).length;
  const todaysAppointmentsCount = todayRows.length;
  const outstandingPaymentsCount = unpaidTodayRes.count ?? 0;
  const unresolvedTasksCount = workflowTasksRes.count ?? 0;
  const carriedForwardBookingsCount = pastBookingsSummary.count ?? 0;

  let previousDayClosingStatus: FrontDeskOperationalSummary["previousDayClosingStatus"] =
    "no_prior_activity";
  if (historicalOpenCashSessions.length > 0 || previousDayReconciliationStatus === "draft") {
    previousDayClosingStatus = "unclosed";
  } else if (Math.abs(previousCashVariance) >= 0.01) {
    previousDayClosingStatus = "discrepancy";
  } else if (
    previousDayReconciliationStatus === "approved" ||
    previousDayReconciliationStatus === "submitted"
  ) {
    previousDayClosingStatus = "closed_clean";
  } else if (carriedForwardBookingsCount > 0) {
    previousDayClosingStatus = "unclosed";
  }

  const priorityItems: OperationalPriorityItem[] = [];
  if (Math.abs(previousCashVariance) >= 0.01) {
    priorityItems.push({
      id: "prev-cash-discrepancy",
      priority: "critical",
      category: "cash_discrepancy",
      title: `Prior-day cash variance of ₱${Math.abs(previousCashVariance).toFixed(2)}`,
      detail: `Reconciliation for ${previousBusinessDate} recorded expected ₱${previousExpectedCash.toFixed(2)} vs counted ₱${previousActualCash.toFixed(2)}.`,
      href: "/crm/reconciliation",
    });
  }
  if (historicalOpenCashSessions.length > 0) {
    priorityItems.push({
      id: "historical-open-drawer",
      priority: "critical",
      category: "unclosed_drawer",
      title: `${historicalOpenCashSessions.length} unclosed cash drawer session(s)`,
      detail: "A cash drawer from a previous business day is still open and needs custody verification or Day Close.",
      count: historicalOpenCashSessions.length,
      href: "/crm/cash-flow",
    });
  }
  if (carriedForwardBookingsCount > 0) {
    priorityItems.push({
      id: "past-bookings-carryover",
      priority: "critical",
      category: "past_bookings",
      title: `${carriedForwardBookingsCount} carried-forward unresolved booking(s)`,
      detail: `Unfinished or unpaid records between ${pastBookingsSummary.oldestDate ?? previousBusinessDate} and ${pastBookingsSummary.newestDate ?? previousBusinessDate}.`,
      count: carriedForwardBookingsCount,
      href: pastBookingsSummary.firstBookingId
        ? `/crm/bookings?bookingId=${encodeURIComponent(pastBookingsSummary.firstBookingId)}`
        : "/crm/bookings",
    });
  }
  if (activeServicesCount > 0) {
    priorityItems.push({
      id: "active-services",
      priority: "high",
      category: "in_service",
      title: `${activeServicesCount} active service session(s)`,
      detail: "Therapists currently in treatment; monitor completion and billing readiness.",
      count: activeServicesCount,
      href: "/crm/today",
    });
  }
  if (pendingHomeServiceDispatchesCount > 0) {
    priorityItems.push({
      id: "home-service-dispatches",
      priority: "high",
      category: "home_service",
      title: `${pendingHomeServiceDispatchesCount} Home Service dispatch(es)`,
      detail: "Confirm driver assignment, collection requirements, and departure readiness.",
      count: pendingHomeServiceDispatchesCount,
      href: "/crm/dispatch",
    });
  }
  if (pendingCustomerRequestsCount > 0) {
    priorityItems.push({
      id: "pending-requests",
      priority: "high",
      category: "pending_requests",
      title: `${pendingCustomerRequestsCount} pending booking request(s)`,
      detail: "Incoming customer bookings awaiting CRM confirmation or settlement.",
      count: pendingCustomerRequestsCount,
      href: "/crm/bookings",
    });
  }
  if (outstandingPaymentsCount > 0) {
    priorityItems.push({
      id: "outstanding-payments",
      priority: "high",
      category: "unpaid",
      title: `${outstandingPaymentsCount} unpaid / partially settled booking(s)`,
      detail: "Ensure payment collection or balance follow-up before checkout.",
      count: outstandingPaymentsCount,
      href: "/crm/cash-flow",
    });
  }
  if (unresolvedTasksCount > 0) {
    priorityItems.push({
      id: "unresolved-tasks",
      priority: "normal",
      category: "tasks",
      title: `${unresolvedTasksCount} unresolved operational task(s)`,
      detail: "Follow up open branch tasks in queue.",
      count: unresolvedTasksCount,
      href: "/crm/today",
    });
  }
  if (todaysAppointmentsCount > 0) {
    priorityItems.push({
      id: "todays-appointments",
      priority: "normal",
      category: "appointments",
      title: `${todaysAppointmentsCount} scheduled booking(s) for today`,
      detail: "Review today's appointment timeline and room/therapist readiness.",
      count: todaysAppointmentsCount,
      href: "/crm/schedule",
    });
  }

  const isConciseOpeningEligible =
    (previousDayClosingStatus === "closed_clean" ||
      previousDayClosingStatus === "no_prior_activity") &&
    historicalOpenCashSessions.length === 0 &&
    carriedForwardBookingsCount === 0 &&
    Math.abs(previousCashVariance) < 0.01;

  const operationalSummary: FrontDeskOperationalSummary = {
    businessDate,
    previousBusinessDate,
    previousDayClosingStatus,
    previousDayReconciliationStatus,
    previousCashVariance,
    previousExpectedCash,
    previousActualCash,
    historicalOpenCashSessionsCount: historicalOpenCashSessions.length,
    carriedForwardBookingsCount,
    todaysAppointmentsCount,
    pendingCustomerRequestsCount,
    activeServicesCount,
    pendingHomeServiceDispatchesCount,
    outstandingPaymentsCount,
    unresolvedTasksCount,
    isConciseOpeningEligible,
    priorityItems,
  };

  const myCheckin = input.currentStaffId ? checkinByStaff.get(input.currentStaffId) ?? null : null;
  const myOp = input.currentStaffId
    ? crmOperators.find((op) => op.staffId === input.currentStaffId)
    : undefined;
  const myWindow =
    dutyWindowAt(myOp?.schedule, nowMinute, 20) ??
    dutyWindowAt(myOp?.previousDaySchedule, nowMinute, 0, true);
  const shiftLabel = myWindow
    ? myWindow.shiftType === "single"
      ? "Front Desk duty"
      : `${myWindow.shiftType === "opening" ? "Opening" : "Closing"} CSR duty`
    : null;

  return evaluateFrontDeskReadiness({
    branchId: input.branchId,
    businessDate,
    nowMinute,
    currentStaffId: input.currentStaffId,
    currentStaffName: input.currentStaffName,
    currentRole: canonicalizeSystemRole(input.currentRole),
    isCheckedIn: Boolean(myCheckin),
    checkinId: myCheckin?.id ?? null,
    checkinShiftDate: myCheckin?.shiftDate ?? null,
    shiftLabel,
    preferredStationRole,
    stations,
    activeCashSession,
    operationalSummary,
    crmOperators,
  });
}
