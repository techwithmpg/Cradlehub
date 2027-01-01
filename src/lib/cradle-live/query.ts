import "server-only";
import { getFrontDeskContext } from "@/lib/queries/crm-context";
import {
  BRANCH_TIMEZONE,
  addDaysToYmd,
  getBranchBusinessDate,
  getBranchClockTime,
} from "@/lib/engine/slot-time";
import { branchDateTimeToIsoInTimezone } from "@/lib/attendance/shift-instance";
import { isTimingOnlyAttendanceException } from "@/lib/attendance/attendance-exception-actionability";
import { getCrmTodayOperationalData } from "@/lib/queries/crm-today-operational";
import { getCrmAvailabilitySnapshot } from "@/lib/queries/crm-availability";
import { getDailySchedule } from "@/lib/queries/schedule";
import { getDispatchData } from "@/lib/queries/dispatch-queries";
import { buildLiveMapDriversViewModel } from "@/lib/dispatch/crm-live-map-model";
import { getTodayQueuePosition } from "@/lib/assignments/recommendation-engine";
import { getCradleFlowBalance, getCradleFlowServiceRecipientName } from "@/lib/crm/cradle-flow";
import {
  getCradleFlowAttention,
  isHomeServiceVisit,
} from "@/components/features/crm/today/cradle-flow-display";
import { selectBranchRooms } from "@/lib/queries/branch-rooms";
import { createClient } from "@/lib/supabase/server";
import { withSharedReads } from "@/lib/supabase/shared-reads";
import type {
  LiveBoardData,
  LiveBooking,
  LiveStaff,
  LiveRoom,
  LiveEvent,
  LiveCashDrawer,
  LiveExpenses,
  LiveIssue,
} from "./types";
import {
  isActualTreatment,
  isWithinDatedWindows,
  resolveLiveStage,
  resolveRoomStatus,
  resolveTherapistStatus,
  resolveVerifiedPresence,
  type AttendanceEvidence,
} from "./status";
import { isTimeWithinScheduleWindows } from "@/lib/schedule/resolve-staff-schedule";
import {
  findUnscheduledProviderConflicts,
  selectScheduledProviders,
  summarizeScheduledRoster,
} from "./roster";
import {
  buildOperationsIssues,
  type OperationalStaffMember,
} from "@/lib/operations-center/issue-model";
import {
  buildAuthorizedShiftExtensionEvent,
  buildPastDayBookingsEvent,
  type OperationalEvent,
} from "@/lib/notifications/operational-event-contract";
import type { AttendanceException } from "@/lib/attendance/types";

type LiveAttendanceRow = AttendanceEvidence & {
  id: string;
  shift_date: string | null;
  attendance_business_date: string | null;
  scheduled_start_at: string | null;
  scheduled_end_at: string | null;
  provisional_auto_closed_at: string | null;
  clock_out_method: string | null;
};
type LiveCashSessionRow = {
  id: string;
  opened_at: string;
  current_custodian_id: string | null;
  opened_by: string;
  business_date?: string | null;
};
type LiveExpenseTransaction = {
  id: string;
  transaction_type: string;
  financial_account_movements: Array<{ amount: number | string }> | null;
};
type LiveIdentityRow = {
  id: string;
  full_name: string;
  nickname: string | null;
  phone: string | null;
  system_role: string;
  staff_type: string;
  tier: string | null;
  is_active: boolean;
  branch_id: string;
  auth_user_id: string | null;
  identity_verified_at: string | null;
  archived_at: string | null;
  merged_into_staff_id: string | null;
  created_at: string | null;
};

// Read-only composition of established, branch-authorized CRM sources.
// IMPORTANT: Do not duplicate mutations or use desktop-local state as authority.
export function getCradleLiveData(): Promise<LiveBoardData> {
  return withSharedReads(loadCradleLiveData);
}

async function loadCradleLiveData(): Promise<LiveBoardData> {
  const { branchId, branchName } = await getFrontDeskContext();
  const date = getBranchBusinessDate();
  const previousDate = addDaysToYmd(date, -1);
  const dayStart = branchDateTimeToIsoInTimezone({
    date,
    time: "00:00:00",
    timezone: BRANCH_TIMEZONE,
  });
  const dayEnd = branchDateTimeToIsoInTimezone({
    date: addDaysToYmd(date, 1),
    time: "00:00:00",
    timezone: BRANCH_TIMEZONE,
  });
  const refreshedAt = new Date().toISOString();
  const now = new Date(refreshedAt);
  const nowTime = `${date}T${getBranchClockTime(now, BRANCH_TIMEZONE)}`;
  const errors: string[] = [];
  const [
    opsResult,
    staffResult,
    previousScheduleResult,
    tripResult,
    attendanceResult,
    exceptionResult,
    identityResult,
    cashResult,
    expenseResult,
    optimizerResult,
  ] = await Promise.allSettled([
    getCrmTodayOperationalData({ branchId, date, includeOpenTreatments: true }),
    getCrmAvailabilitySnapshot({ branchId, date }),
    getDailySchedule({ branchId, date: previousDate, shiftsOnly: true }),
    getDispatchData({ branchId, date, scope: "active_map", throwOnError: true }),
    (async () => {
      const db = await createClient();
      const result = await db
        .from("staff_shift_checkins")
        .select(
          "id,staff_id,status,checked_in_at,checked_out_at,shift_date,attendance_business_date,scheduled_start_at,scheduled_end_at,provisional_auto_closed_at,clock_out_method",
          { count: "exact" }
        )
        .eq("branch_id", branchId)
        .eq("is_test", false)
        .or(
          `attendance_business_date.eq.${date},shift_date.eq.${date},attendance_business_date.eq.${previousDate},shift_date.eq.${previousDate}`
        );
      if (result.error || result.count == null || result.count !== result.data?.length)
        throw new Error("Attendance evidence incomplete");
      return (result.data ?? []) as LiveAttendanceRow[];
    })(),
    (async () => {
      const db = await createClient();
      const result = await db
        .from("attendance_exceptions")
        .select(
          "id,branch_id,staff_id,checkin_id,scan_event_id,exception_type,severity,status,message,metadata,detected_at,resolved_at,safe_error_code,category,resolution_owner,resolution_status,resolution_action,recommended_action,occurrence_count,first_detected_at,last_detected_at,latest_scan_event_id,dedupe_key,priority,staff_response_required,technical_context",
          { count: "exact" }
        )
        .eq("branch_id", branchId)
        .eq("status", "open")
        .eq("is_test", false);
      if (result.error || result.count == null || result.count !== result.data?.length)
        throw new Error("Attendance exceptions incomplete");
      return ((result.data ?? []) as unknown as AttendanceException[]).map((row) => ({
        ...row,
        metadata:
          row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
            ? row.metadata
            : {},
      }));
    })(),
    (async () => {
      const db = await createClient();
      const result = await db
        .from("staff")
        .select(
          "id,full_name,nickname,phone,system_role,staff_type,tier,is_active,branch_id,auth_user_id,identity_verified_at,archived_at,merged_into_staff_id,created_at",
          { count: "exact" }
        )
        .eq("branch_id", branchId);
      if (result.error || result.count == null || result.count !== result.data?.length)
        throw new Error("Staff identity feed incomplete");
      return ((result.data ?? []) as LiveIdentityRow[]).map((row) => ({
        id: row.id,
        full_name: row.full_name,
        nickname: row.nickname,
        phone: row.phone,
        system_role: row.system_role,
        staff_type: row.staff_type,
        tier: row.tier,
        is_active: row.is_active,
        branch_id: row.branch_id,
        hasLoginAccount: Boolean(row.auth_user_id),
        isIdentityVerified: Boolean(row.identity_verified_at),
        identity_verified_at: row.identity_verified_at,
        archived_at: row.archived_at,
        merged_into_staff_id: row.merged_into_staff_id,
        created_at: row.created_at,
      })) satisfies OperationalStaffMember[];
    })(),
    (async () => {
      const db = await createClient();
      const cashDb = db as unknown as {
        from: (table: string) => {
          select: (columns: string) => {
            eq: (
              column: string,
              value: unknown
            ) => {
              eq: (
                column: string,
                value: unknown
              ) => PromiseLike<{ data: LiveCashSessionRow[] | null; error: unknown }>;
            };
          };
        };
      };
      const result = await cashDb
        .from("cash_sessions")
        .select("id,opened_at,current_custodian_id,opened_by,business_date")
        .eq("branch_id", branchId)
        .eq("status", "open");
      if (result.error) throw result.error;
      return result.data ?? [];
    })(),
    (async () => {
      const db = await createClient();
      const result = await db
        .from("financial_transactions")
        .select("id,transaction_type,financial_account_movements(amount)", { count: "exact" })
        .eq("branch_id", branchId)
        .eq("business_date", date)
        .eq("status", "posted")
        .in("transaction_type", ["operational_expense", "customer_payment", "customer_deposit"]);
      if (result.error || result.count == null || result.count !== result.data?.length)
        throw new Error("Expense feed incomplete");
      const rows = (result.data ?? []) as LiveExpenseTransaction[];
      if (
        rows.some(
          (tx) =>
            !tx.financial_account_movements?.length ||
            tx.financial_account_movements.some(
              (movement) => !Number.isFinite(Number(movement.amount))
            )
        )
      ) {
        throw new Error("Expense amount unavailable");
      }
      return rows;
    })(),
    (async () => {
      const db = await createClient();
      const result = await db
        .from("workflow_tasks")
        .select("id,title,priority,action_href,created_at", { count: "exact" })
        .eq("branch_id", branchId)
        .eq("workspace_scope", "crm")
        .eq("task_type", "optimization_conflict")
        .in("status", ["open", "in_progress"]);
      if (result.error || result.count !== result.data?.length)
        throw new Error("Scheduling alerts unavailable");
      return result.data ?? [];
    })(),
  ]);

  const ops = opsResult.status === "fulfilled" ? opsResult.value : null;
  const availability = staffResult.status === "fulfilled" ? staffResult.value : null;
  const previousSchedule =
    previousScheduleResult.status === "fulfilled" ? previousScheduleResult.value : null;
  const tripsRaw = tripResult.status === "fulfilled" ? tripResult.value : null;
  const attendance = attendanceResult.status === "fulfilled" ? attendanceResult.value : null;
  const exceptions = exceptionResult.status === "fulfilled" ? exceptionResult.value : null;
  const identityStaff = identityResult.status === "fulfilled" ? identityResult.value : null;
  const cashSessions = cashResult.status === "fulfilled" ? cashResult.value : null;
  const movements = expenseResult.status === "fulfilled" ? expenseResult.value : null;
  const expenseTransactions =
    movements?.filter((tx) => tx.transaction_type === "operational_expense") ?? null;
  if (optimizerResult.status === "rejected") errors.push("Scheduling alerts unavailable");
  if (tripsRaw?.transportError) errors.push("Transport journey status unavailable");
  if (!ops?.snapshot.payment) errors.push("Outstanding balance unavailable");
  if (!movements) errors.push("Posted collections unavailable");
  if (!ops) errors.push("Booking and collection data unavailable");
  if (!availability) errors.push("Staff presence data unavailable");
  if (!previousSchedule) errors.push("Overnight schedule data unavailable");
  if (!tripsRaw) errors.push("Home Service trip data unavailable");
  if (!attendance) errors.push("Attendance evidence unavailable");
  if (!exceptions) errors.push("Attendance review status unavailable");
  if (!identityStaff) errors.push("Identity issue summary unavailable");
  if (!cashSessions) errors.push("Cash drawer status unavailable");
  if (!expenseTransactions) errors.push("Expense summary unavailable");
  if (ops && !ops.readinessAvailable) errors.push("Operational issue feed unavailable");

  const guests = new Map<string, Set<string>>();
  for (const line of ops?.queueData ?? []) {
    if (!line.order_id || !line.attendee_id) continue;
    const attendees = guests.get(line.order_id) ?? new Set<string>();
    attendees.add(line.attendee_id);
    guests.set(line.order_id, attendees);
  }
  const isCurrentOperationalBooking = (b: NonNullable<typeof ops>["queueData"][number]) => {
    if (b.booking_date === date) return true;
    if (b.session_completed_at && getBranchBusinessDate(new Date(b.session_completed_at)) === date)
      return true;
    // Allow genuine overnight sessions from yesterday only; exclude stale historical rows (> 1 day old)
    if (b.booking_date === previousDate && isActualTreatment(b)) return true;
    return false;
  };
  const staleUnclosedCount = ops
    ? ops.queueData.filter((b) => b.booking_date < previousDate && isActualTreatment(b)).length
    : 0;

  const bookings: LiveBooking[] | null = ops
    ? ops.queueData
        .filter((b) => isCurrentOperationalBooking(b) && resolveLiveStage(b) !== null)
        .map((b) => {
          const stage = resolveLiveStage(b)!;
          const isToday = b.booking_date === date;
          return {
            id: b.id,
            date: b.booking_date,
            time: b.start_time,
            name: getCradleFlowServiceRecipientName(b),
            group: (guests.get(b.order_id ?? "")?.size ?? 0) > 1,
            service: b.service_name ?? "Service",
            therapist: b.staff_name,
            room: b.resource_name,
            stage,
            arrivalAt: b.checked_in_at ?? null,
            dueAt: b.session_due_at ?? null,
            startedAt: b.session_started_at ?? null,
            durationMinutes: b.service_duration ?? null,
            source: b.therapist_selection_source ?? null,
            attention: isToday ? getCradleFlowAttention(b).slice(0, 3) : [],
            amountDue: stage === "ready_to_pay" ? getCradleFlowBalance(b) : null,
            paymentRef: b.order_id ?? b.id,
            homeService: isHomeServiceVisit(b),
          };
        })
    : null;

  const attendanceByStaff = new Map<string, LiveAttendanceRow[]>();
  for (const row of attendance ?? []) {
    const rows = attendanceByStaff.get(row.staff_id) ?? [];
    rows.push(row);
    attendanceByStaff.set(row.staff_id, rows);
  }
  const attendanceForDate = (staffId: string, scheduleDate: string) =>
    (attendanceByStaff.get(staffId) ?? []).filter(
      (row) => (row.shift_date ?? row.attendance_business_date) === scheduleDate
    );
  const hasAttendanceReview = (staffId: string, scheduleDate: string) => {
    const checkinIds = new Set(attendanceForDate(staffId, scheduleDate).map((row) => row.id));
    const start =
      scheduleDate === date
        ? dayStart
        : branchDateTimeToIsoInTimezone({
            date: scheduleDate,
            time: "00:00:00",
            timezone: BRANCH_TIMEZONE,
          });
    const end = scheduleDate === date ? dayEnd : dayStart;
    return (exceptions ?? []).some(
      (row) =>
        row.staff_id === staffId &&
        !isTimingOnlyAttendanceException(row) &&
        (row.checkin_id
          ? checkinIds.has(row.checkin_id)
          : row.detected_at >= start && row.detected_at < end)
    );
  };
  const todayAttendanceByStaff = new Map(
    (availability?.staff ?? []).map(
      (person) => [person.staff_id, attendanceForDate(person.staff_id, date)] as const
    )
  );
  const scheduledEntries =
    availability && previousSchedule
      ? selectScheduledProviders({
          availability,
          branchId,
          nowTime,
          previousDate,
          previousSchedule,
        })
      : null;
  const unscheduledConflicts =
    availability && attendance
      ? findUnscheduledProviderConflicts({
          availability,
          attendanceByStaff: todayAttendanceByStaff,
          bookings: ops?.queueData ?? [],
          nowTime,
          now,
          ...(scheduledEntries
            ? { scheduledIds: new Set(scheduledEntries.map((entry) => entry.person.staff_id)) }
            : {}),
        })
      : [];
  const unscheduledBookingIds = new Set(
    unscheduledConflicts.flatMap((conflict) => conflict.bookingIds)
  );
  const liveBookings =
    bookings?.map((booking) =>
      unscheduledBookingIds.has(booking.id)
        ? {
            ...booking,
            attention: ["Therapist schedule needs review", ...booking.attention].slice(0, 3),
          }
        : booking
    ) ?? null;
  const dispatch =
    tripsRaw &&
    buildLiveMapDriversViewModel({
      items: tripsRaw.items.filter(
        (b) =>
          b.bookingDate === date ||
          (b.bookingDate === previousDate && Boolean(b.travelStartedAt || b.sessionStartedAt))
      ),
      transportJourneys: tripsRaw.transportJourneys,
      nowMs: now.getTime(),
    });
  const activeTransportStages = new Set([
    "pickup_enroute",
    "delivery_enroute",
    "collection_enroute",
    "return_enroute",
  ]);

  const journeysByBooking = new Map(
    (tripsRaw?.transportJourneys ?? []).map(({ journey }) => [
      journey.bookingId,
      journey,
    ])
  );

  const needsDriverGps = (
    driver: NonNullable<typeof dispatch>["drivers"][number]
  ) =>
    driver.stops.some((stop) => {
      const journey = journeysByBooking.get(stop.bookingId);

      if (journey) {
        const owner =
          journey.activeDriverId ??
          (journey.leg === "collection" || journey.leg === "return"
            ? journey.collectionDriverId
            : journey.deliveryDriverId);

        return (
          activeTransportStages.has(journey.stage) &&
          owner === driver.driverId
        );
      }

      return (
        stop.statusLabel === "En route" ||
        stop.statusLabel === "Collection en route"
      );
    });

  const committed = new Set(
    (tripsRaw?.transportJourneys ?? [])
      .filter(({ journey }) => journey.stage !== "complete" && journey.stage !== "pickup_pending")
      .map(({ journey }) => journey.therapistId)
  );
  for (const driver of dispatch?.drivers ?? []) {
    for (const stop of driver.stops) {
      if (!["Awaiting Travel", "Completed"].includes(stop.statusLabel))
        committed.add(stop.therapistId);
    }
  }
  const checkins = (attendance ?? []).map((row) => ({
    ...row,
    shift_date: row.shift_date ?? row.attendance_business_date ?? "",
    branch_id: branchId,
    attendance_status: null,
    shift_type: null,
  }));
  const staff =
    scheduledEntries && attendance && exceptions
      ? scheduledEntries
          .map<LiveStaff>(({ person, scheduleDate }) => {
            const verified = resolveVerifiedPresence(
              attendanceForDate(person.staff_id, scheduleDate)
            );
            const needsReview = hasAttendanceReview(person.staff_id, scheduleDate);
            const presence = needsReview ? ("needs_review" as const) : verified.state;
            const resolved = resolveTherapistStatus({
              person,
              presence,
              bookings: ops?.queueData ?? [],
              nowTime,
              scheduleDate,
              now,
            });
            const workUnknown = !ops || !tripsRaw || Boolean(tripsRaw.transportError);
            const state =
              resolved.state !== "free_now"
                ? resolved.state
                : workUnknown
                  ? "status_unavailable"
                  : committed.has(person.staff_id)
                    ? "on_home_service"
                    : "free_now";
            return {
              id: person.staff_id,
              name: person.staff_name,
              type: person.staff_type,
              status: state,
              state,
              detail:
                state === "status_unavailable" && workUnknown
                  ? "Work feed unavailable"
                  : state === "on_home_service"
                    ? "Home-service commitment"
                    : resolved.detail,
              presence,
              onDuty:
                presence === "present" &&
                isWithinDatedWindows({
                  nowTime,
                  scheduleDate,
                  windows: person.shifts.map((shift) => ({
                    startTime: shift.start_time,
                    endTime: shift.end_time,
                  })),
                }),
              queuePosition:
                state === "free_now"
                  ? getTodayQueuePosition(person.staff_id, scheduleDate, checkins)
                  : null,
              schedule: `${person.work_start ?? "?"}–${person.work_end ?? "?"}${scheduleDate !== date ? " · overnight" : ""}`,
              checkedInAt: verified.checkedInAt,
              checkedOutAt: verified.checkedOutAt,
              attention: needsReview ? "Attendance needs review" : resolved.attention,
            };
          })
          .sort((a, b) => {
            const rank = (state: string) =>
              state.startsWith("in_service")
                ? 0
                : state === "on_home_service"
                  ? 1
                  : state === "status_unavailable" || state === "schedule_review"
                    ? 2
                    : state === "free_now"
                      ? 3
                      : state === "busy"
                        ? 4
                        : state === "starts_later"
                          ? 5
                          : state === "not_checked_in"
                            ? 6
                            : 7;
            return rank(a.state) - rank(b.state) || a.name.localeCompare(b.name);
          })
      : null;
  const attendanceRows =
    availability && attendance && exceptions
      ? availability.staff
          .map((person) => {
            const verified = resolveVerifiedPresence(attendanceForDate(person.staff_id, date));
            const block = person.blocks.find((item) =>
              isTimeWithinScheduleWindows(nowTime.slice(11), [
                { shiftType: "single", startTime: item.start_time, endTime: item.end_time },
              ])
            );
            return {
              id: person.staff_id,
              name: person.staff_name,
              state: hasAttendanceReview(person.staff_id, date)
                ? ("needs_review" as const)
                : verified.state,
              at: verified.checkedOutAt ?? verified.checkedInAt,
              schedule:
                person.scheduleStatus === "scheduled"
                  ? `${person.work_start ?? "?"}–${person.work_end ?? "?"}`
                  : person.scheduleStatus === "no_schedule"
                    ? "Unscheduled"
                    : person.scheduleStatus.replaceAll("_", " "),
              block: block?.reason ?? null,
            };
          })
          .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))
      : null;

  const onlyOpenSession = cashSessions?.length === 1 ? cashSessions[0] : null;
  const cashDrawer: LiveCashDrawer | null = cashSessions
    ? {
        openCount: cashSessions.length,
        openedAt: onlyOpenSession?.opened_at ?? null,
        custodian: onlyOpenSession
          ? (availability?.staff.find(
              (person) =>
                person.staff_id ===
                (onlyOpenSession.current_custodian_id ?? onlyOpenSession.opened_by)
            )?.staff_name ?? null)
          : null,
      }
    : null;
  const expenses: LiveExpenses | null = expenseTransactions
    ? {
        count: expenseTransactions.length,
        amount: expenseTransactions.reduce(
          (total, tx) =>
            total +
            (tx.financial_account_movements ?? []).reduce(
              (movementTotal: number, movement: { amount: number | string }) =>
                movementTotal + Math.max(0, -Number(movement.amount)),
              0
            ),
          0
        ),
      }
    : null;

  const trips =
    dispatch?.drivers.map((driver) => {
      const stop = driver.nextStop;
      return {
        id: driver.driverKey,
        bookingId: stop?.bookingId,
        routeKey: driver.routeKey,
        driver: driver.driverName,
        status: driver.currentStatusLabel,
        therapist: [...new Set(driver.therapists.map((t) => t.name))].join(", "),
        destination:
          stop?.stopKind === "return"
            ? branchName
            : stop?.stopKind === "pickup"
              ? "Pickup point"
              : "Service destination",
        destinationPoint:
          stop?.hasAuthorizedDestination && stop.lat != null && stop.lng != null
            ? { lat: stop.lat, lng: stop.lng }
            : null,
        lastLocationAt: driver.location?.recordedAt ?? null,
        accuracyMeters: driver.location?.accuracyMeters ?? null,
        lat: driver.location?.lat ?? null,
        lng: driver.location?.lng ?? null,
      };
    }) ?? null;

  // Only read configured rooms and their active utility turnover tasks; no write,
  // status repair, room-ready mutation, or fabrication of 'ready' without authority.
  let rooms: LiveRoom[] | null = null;
  let delayedTurnoverCount = 0;
  try {
    const db = await createClient();
    const [resourceResult, turnoverResult, bookingResult] = await Promise.all([
      selectBranchRooms(db, branchId),
      db
        .from("workflow_tasks")
        .select("entity_id,status,created_at", { count: "exact" })
        .eq("branch_id", branchId)
        .eq("workspace_scope", "utility")
        .eq("task_type", "room_turnover")
        .in("status", ["open", "in_progress"])
        .order("created_at", { ascending: false }),
      db
        .from("bookings")
        .select(
          "id,resource_id,booking_date,start_time,end_time,status,hold_expires_at,session_started_at,session_completed_at,type,delivery_type",
          { count: "exact" }
        )
        .eq("branch_id", branchId)
        .gte("booking_date", previousDate)
        .lte("booking_date", date)
        .not("resource_id", "is", null),
    ]);
    if (
      [resourceResult, turnoverResult, bookingResult].some(
        (result) => result.error || result.count == null || result.count !== result.data?.length
      )
    ) {
      throw new Error("Room reads denied/incomplete");
    }
    const taskByRoom = new Map<string, string>();
    for (const task of turnoverResult.data ?? []) {
      if (task.entity_id && !taskByRoom.has(task.entity_id))
        taskByRoom.set(task.entity_id, task.status);
      if (task.created_at && now.getTime() - Date.parse(task.created_at) >= 15 * 60_000) {
        delayedTurnoverCount += 1;
      }
    }
    rooms = (resourceResult.data ?? []).map(
      (r: { id: string; name: string; capacity: number | null; is_active: boolean }) => {
        const status = resolveRoomStatus({
          id: r.id,
          capacity: r.capacity,
          isActive: r.is_active,
          bookings: bookingResult.data ?? [],
          turnover: (taskByRoom.get(r.id) as "open" | "in_progress" | undefined) ?? null,
          date,
          time: getBranchClockTime(now, BRANCH_TIMEZONE),
          now,
        });
        return { id: r.id, name: r.name, capacity: r.capacity, ...status, booking: null };
      }
    );
  } catch {
    errors.push("Room and cleaning status unavailable");
  }

  const nameByStaff = new Map(
    (availability?.staff ?? []).map((person) => [person.staff_id, person.staff_name])
  );
  const operationalIssues = buildOperationsIssues(
    exceptions
      ? {
          exceptions: exceptions.map((exception) => ({
            ...exception,
            staff_name: exception.staff_id ? (nameByStaff.get(exception.staff_id) ?? null) : null,
          })),
        }
      : null,
    null,
    identityStaff
  );
  const missingEffectiveSchedules =
    availability?.staff.filter(
      (person) =>
        person.is_service_provider && !person.is_driver && person.scheduleStatus === "no_schedule"
    ).length ?? null;
  const conflictingSchedules =
    availability?.staff.filter(
      (person) =>
        person.is_service_provider && !person.is_driver && person.scheduleStatus === "conflict"
    ).length ?? null;
  const issueRows: LiveIssue[] = [
    ...(optimizerResult.status === "fulfilled"
      ? optimizerResult.value
          .filter((task) => getBranchBusinessDate(new Date(task.created_at)) >= previousDate)
          .map((task) => ({
            id: `optimizer:${task.id}`,
            title: task.title,
            severity: task.priority === "critical" ? ("critical" as const) : ("warning" as const),
            at: task.created_at,
            category: "schedule",
            href: task.action_href?.startsWith("/crm/") ? task.action_href : "/crm/today",
          }))
      : []),
    ...(dispatch?.unassignedBookings ?? []).map((trip) => ({
      id: `dispatch:${trip.id}`,
      title: "Home service needs a driver",
      severity: "warning" as const,
      category: "dispatch",
      href: `/crm/dispatch?view=map&bookingId=${encodeURIComponent(trip.id)}`,
    })),
    ...(dispatch?.drivers ?? [])
      .filter((driver) => needsDriverGps(driver) && driver.reliability.isStale)
      .map((driver) => ({
        id: `gps:${driver.driverKey}`,
        title: `${driver.driverName} · ${driver.reliability.label}`,
        severity: "warning" as const,
        category: "dispatch",
        href: "/crm/dispatch?view=map",
      })),
    ...(liveBookings ?? [])
      .filter((b) => b.stage === "in_service" && b.dueAt && Date.parse(b.dueAt) < now.getTime())
      .map((b) => ({
        id: `overrun:${b.id}`,
        title: `${b.service} · treatment overdue`,
        at: b.dueAt!,
        severity: "critical" as const,
        category: "service",
        href: `/crm/bookings?bookingId=${encodeURIComponent(b.id)}`,
      })),
    ...(ops?.readinessAvailable
      ? ops.readinessIssues
          .filter(
            (x) => x.severity !== "success" && (availability == null || x.scope !== "schedule")
          )
          .map((x) => ({
            id: `readiness:${x.id}`,
            title: x.title,
            severity: x.severity as LiveIssue["severity"],
            category: x.scope,
            href:
              typeof x.actionHref === "string" && x.actionHref.startsWith("/crm/")
                ? x.actionHref
                : "/crm/operations-center",
          }))
      : []),
    ...(missingEffectiveSchedules
      ? [
          {
            id: "schedule:missing-effective",
            title: `${missingEffectiveSchedules} therapists have no effective schedule today`,
            severity: "warning" as const,
            category: "schedule",
            href: "/crm/schedule?tab=setup",
          },
        ]
      : []),
    ...(conflictingSchedules
      ? [
          {
            id: "schedule:conflict",
            title: `${conflictingSchedules} therapist schedules need conflict review`,
            severity: "warning" as const,
            category: "schedule",
            href: "/crm/schedule?tab=setup",
          },
        ]
      : []),
    ...operationalIssues.map((issue) => ({
      id: issue.id,
      title: issue.title,
      severity: issue.severity,
      category: /DEVICE|PHONE|BROWSER/i.test(issue.code ?? "") ? "device" : issue.area,
      href: issue.actionHref.startsWith("/crm/") ? issue.actionHref : "/crm/operations-center",
    })),
    ...unscheduledConflicts.map((conflict) => ({
      id: `schedule:active:${conflict.staffId}`,
      title: `${conflict.name}: active with ${conflict.reason}`,
      severity: "warning" as const,
      category: "schedule",
      href: "/crm/operations-center",
    })),
    ...(rooms ?? [])
      .filter(
        (room) =>
          room.state === "status_unavailable" ||
          (room.occupied != null &&
            room.occupied > 0 &&
            ["cleaning", "needs_cleaning"].includes(room.state))
      )
      .map((room) => ({
        id: `room:${room.id}`,
        title: `${room.name}: capacity or turnover needs review`,
        severity: "warning" as const,
        category: "resource",
        href: "/crm/spaces-rules",
      })),
    ...(staleUnclosedCount > 0
      ? [
          {
            id: "hygiene:stale-open",
            title: `${staleUnclosedCount} historical test session${staleUnclosedCount === 1 ? "" : "s"} left open from earlier dates`,
            severity: "info" as const,
            category: "hygiene",
            href: "/crm/bookings?tab=needs-action",
          },
        ]
      : []),
    ...(liveBookings ?? [])
      .filter((booking) => booking.date === date && booking.attention.length > 0)
      .map((booking) => ({
        id: `booking:${booking.id}`,
        title: `${booking.service}: ${booking.attention[0]}`,
        severity: "warning" as const,
        category: "booking",
        href: `/crm/bookings?bookingId=${encodeURIComponent(booking.id)}`,
      })),
  ];
  const severityRank = { critical: 0, warning: 1, info: 2 };
  const issues =
    issueRows.length ||
    ops?.readinessAvailable ||
    availability ||
    exceptions ||
    identityStaff ||
    rooms ||
    unscheduledConflicts.length
      ? [...new Map(issueRows.map((issue) => [issue.id, issue])).values()].sort(
          (a, b) =>
            severityRank[a.severity] - severityRank[b.severity] || a.title.localeCompare(b.title)
        )
      : null;

  const isTodayIso = (iso: string | null | undefined) =>
    Boolean(iso && getBranchBusinessDate(new Date(iso)) === date);
  const events: LiveEvent[] | null = ops
    ? ops.queueData
        .flatMap((b) => {
          const e: LiveEvent[] = [];
          const who = getCradleFlowServiceRecipientName(b);
          const svc = b.service_name ?? "Service";
          const label = who && who !== "Guest" ? `${who} · ${svc}` : svc;
          if (b.created_at && (b.booking_date === date || isTodayIso(b.created_at))) {
            e.push({
              id: b.id + ":created",
              at: b.created_at,
              title: "New booking",
              detail: label,
            });
          }
          if (b.checked_in_at && isTodayIso(b.checked_in_at)) {
            e.push({
              id: b.id + ":arrived",
              at: b.checked_in_at,
              title: "Guest arrived",
              detail: label,
            });
          }
          if (b.session_started_at && isTodayIso(b.session_started_at)) {
            e.push({
              id: b.id + ":started",
              at: b.session_started_at,
              title: "Service started",
              detail: label,
            });
          }
          if (b.session_completed_at && isTodayIso(b.session_completed_at)) {
            e.push({
              id: b.id + ":ended",
              at: b.session_completed_at,
              title: "Service completed",
              detail: label,
            });
          }
          return e;
        })
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, 12)
    : null;

  const operationalEvents: OperationalEvent[] = [];
  const timeFormatter = new Intl.DateTimeFormat("en-PH", {
    timeZone: BRANCH_TIMEZONE,
    hour: "numeric",
    minute: "2-digit",
  });

  // 1. Attendance operational events (early arrivals, authorized extensions, provisional recoveries)
  for (const row of attendance ?? []) {
    const staffName = nameByStaff.get(row.staff_id) ?? "Staff member";
    if (
      !row.checked_out_at &&
      row.scheduled_start_at &&
      Date.parse(row.scheduled_start_at) > now.getTime()
    ) {
      operationalEvents.push({
        id: `early:${row.id}`,
        category: "attendance",
        sourceModule: "attendance",
        branchId,
        occurredAt: row.checked_in_at ?? refreshedAt,
        severity: "info",
        title: "Early Arrival Recorded",
        explanation: `${staffName} scanned early; scheduled shift begins at ${timeFormatter.format(new Date(row.scheduled_start_at))}.`,
        systemResponse: "Working time will begin automatically at shift start.",
        interventionRequired: false,
        resolutionOwner: "automatic",
        audience: ["staff", "crm", "cradle_live"],
        entityType: "checkin",
        entityId: row.id,
        actionHref: `/crm/attendance`,
        status: "active",
        dedupeKey: `early-arrival:${row.id}`,
        resolutionCondition: "Scheduled duty starts.",
      });
    }

    if (
      !row.checked_out_at &&
      row.scheduled_end_at &&
      Date.parse(row.scheduled_end_at) < now.getTime()
    ) {
      const activeBooking = (ops?.queueData ?? []).find(
        (b) =>
          b.staff_id === row.staff_id &&
          isActualTreatment(b) &&
          b.session_started_at &&
          !b.session_completed_at
      );
      if (activeBooking) {
        const extensionMinutes = Math.max(
          1,
          Math.round((now.getTime() - Date.parse(row.scheduled_end_at)) / 60_000)
        );
        operationalEvents.push(
          buildAuthorizedShiftExtensionEvent({
            branchId,
            checkinId: row.id,
            staffId: row.staff_id,
            staffName,
            bookingId: activeBooking.id,
            serviceName: activeBooking.service_name ?? "Active treatment",
            scheduledEndLabel: timeFormatter.format(new Date(row.scheduled_end_at)),
            extensionMinutes,
            occurredAt: refreshedAt,
          })
        );
      }
    }

    if (
      row.provisional_auto_closed_at &&
      getBranchBusinessDate(new Date(row.provisional_auto_closed_at)) >= previousDate
    ) {
      operationalEvents.push({
        id: `provisional:${row.id}`,
        category: "attendance",
        sourceModule: "attendance",
        branchId,
        occurredAt: row.provisional_auto_closed_at,
        severity: "warning",
        title: "Previous Shift Provisionally Recovered",
        explanation: `${staffName}'s prior open shift was bounded and provisionally closed for finishing-time confirmation.`,
        systemResponse: "Retaining missed clock-out audit trail without inventing overnight hours.",
        interventionRequired: true,
        resolutionOwner: "staff",
        audience: ["staff", "crm", "cradle_live"],
        entityType: "checkin",
        entityId: row.id,
        actionHref: `/crm/attendance`,
        status: "active",
        dedupeKey: `provisional-recovery:${row.id}`,
        resolutionCondition: "Staff or CRM confirms finishing time.",
      });
    }
  }

  // 2. Overdue treatments & delayed room turnovers
  for (const b of liveBookings ?? []) {
    if (b.stage === "in_service" && b.dueAt && Date.parse(b.dueAt) < now.getTime()) {
      operationalEvents.push({
        id: `service-overdue:${b.id}`,
        category: "treatments",
        sourceModule: "treatments",
        branchId,
        occurredAt: b.dueAt,
        severity: "critical",
        title: "Service Overdue",
        explanation: `${b.service}${b.therapist ? ` (${b.therapist})` : ""} exceeded its scheduled treatment end time.`,
        systemResponse: "Tracking active treatment overrun before closing attendance.",
        interventionRequired: true,
        resolutionOwner: "crm",
        audience: ["crm", "cradle_live"],
        entityType: "booking",
        entityId: b.id,
        actionHref: `/crm/bookings?bookingId=${encodeURIComponent(b.id)}`,
        status: "active",
        dedupeKey: `treatment-overdue:${b.id}`,
        resolutionCondition: "Service marked completed in CRM.",
      });
    }
  }

  if (delayedTurnoverCount > 0) {
    operationalEvents.push({
      id: `rooms-turnover-delayed:${branchId}`,
      category: "rooms",
      sourceModule: "rooms",
      branchId,
      occurredAt: refreshedAt,
      severity: "warning",
      title: "Room Turnover Delayed",
      explanation: `${delayedTurnoverCount} room turnover task${delayedTurnoverCount === 1 ? " remains" : "s remain"} open past 15 minutes.`,
      systemResponse: "Room remains unavailable until utility turnover completes.",
      interventionRequired: false,
      resolutionOwner: "crm",
      audience: ["crm", "cradle_live"],
      entityType: "branch",
      entityId: branchId,
      actionHref: "/crm/spaces-rules",
      status: "active",
      dedupeKey: `room-turnover-delayed:${branchId}`,
      resolutionCondition: "Utility completes room turnover.",
    });
  }

  // 3. Stale driver GPS distinguished cleanly from traffic delay
  for (const driver of dispatch?.drivers ?? []) {
    if (needsDriverGps(driver) && driver.reliability.isStale) {
      operationalEvents.push({
        id: `gps-stale:${driver.driverKey}`,
        category: "dispatch",
        sourceModule: "dispatch",
        branchId,
        occurredAt: driver.location?.recordedAt ?? refreshedAt,
        severity: "warning",
        title: "Driver GPS Stale",
        explanation: `${driver.driverName}: ${driver.reliability.label}. Route congestion is not assumed from stale coordinates.`,
        systemResponse: "Pausing automated route ETA delay classification until fresh GPS arrives.",
        interventionRequired: false,
        resolutionOwner: "crm",
        audience: ["crm", "cradle_live"],
        entityType: "driver",
        entityId: driver.driverKey,
        actionHref: "/crm/dispatch?view=map",
        status: "active",
        dedupeKey: `driver-gps-stale:${driver.driverKey}`,
        resolutionCondition: "Fresh driver location ping received.",
      });
    }
  }

  // 4. December-onward past-day unresolved bookings (privacy-safe aggregate on Cradle Live)
  const decPastDayBookings = (ops?.queueData ?? []).filter(
    (b) =>
      b.booking_date >= "2026-12-01" &&
      b.booking_date < date &&
      [
        "pending",
        "pending_payment",
        "pending_crm_confirmation",
        "confirmed",
        "in_progress",
        "awaiting_payment",
      ].includes(b.status ?? "")
  );
  if (decPastDayBookings.length > 0) {
    const sortedDates = decPastDayBookings.map((b) => b.booking_date).sort();
    operationalEvents.push(
      buildPastDayBookingsEvent({
        branchId,
        count: decPastDayBookings.length,
        oldestDate: sortedDates[0]!,
        newestDate: sortedDates[sortedDates.length - 1]!,
        occurredAt: refreshedAt,
        firstBookingId: decPastDayBookings[0]?.id ?? null,
      })
    );
  }

  // 5. Critical unresolved attendance / schedule exceptions (strictly privacy-filtered)
  const blockingExceptions = (exceptions ?? []).filter(
    (ex) => !isTimingOnlyAttendanceException(ex) && ex.severity === "critical"
  );
  if (blockingExceptions.length > 0) {
    const firstEx = blockingExceptions[0]!;
    operationalEvents.push({
      id: `att-critical:${branchId}`,
      category: "attendance",
      sourceModule: "attendance",
      branchId,
      occurredAt: firstEx.last_detected_at ?? firstEx.detected_at ?? refreshedAt,
      severity: "critical",
      title: "Attendance Review Required",
      explanation: `${blockingExceptions.length} critical attendance incident${blockingExceptions.length === 1 ? " requires" : "s require"} supervisor review in CRM.`,
      systemResponse: "Preventing invalid clock-out or working-hour overwrite.",
      interventionRequired: true,
      resolutionOwner: "crm",
      audience: ["crm", "manager", "cradle_live"],
      entityType: "attendance_exception",
      entityId: firstEx.id,
      actionHref: "/crm/attendance",
      status: "active",
      dedupeKey: `attendance-critical:${branchId}`,
      resolutionCondition: "Open critical attendance exceptions resolved.",
    });
  }

  return {
    branch: branchName,
    branchId,
    businessDate: date,
    refreshedAt,
    bookings: liveBookings,
    summaryTotal: ops?.snapshot.bookingSummary.total ?? null,
    outstanding: ops?.snapshot.payment?.total_unpaid ?? null,
    collectionToday:
      movements
        ?.filter((tx) => tx.transaction_type !== "operational_expense")
        .reduce(
          (sum, tx) =>
            sum +
            (tx.financial_account_movements ?? []).reduce(
              (total, m) => total + Math.max(0, Number(m.amount)),
              0
            ),
          0
        ) ?? null,
    cashDrawer,
    expenses,
    staff,
    attendanceRows,
    rosterSummary: staff && ops ? summarizeScheduledRoster(staff) : null,
    availableCount:
      staff && ops ? staff.filter((person) => person.state === "free_now").length : null,
    rooms,
    roomsWithSpace:
      rooms && rooms.some((room) => room.state !== "status_unavailable")
        ? rooms.filter((room) => room.available != null && room.available > 0).length
        : null,
    availableSpaces:
      rooms && rooms.some((room) => room.state !== "status_unavailable")
        ? rooms.reduce((total, room) => total + (room.available ?? 0), 0)
        : null,
    trips,
    issues,
    events,
    operationalEvents,
    errors,
  };
}
