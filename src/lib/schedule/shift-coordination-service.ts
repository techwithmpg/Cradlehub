import "server-only";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  createOrUpdateNotification,
  dispatchPushForNotificationIds,
} from "@/lib/notifications/workflow-notifications-store";
import {
  dayOfWeekFromDateString,
  resolveScheduleForStaffDay,
} from "@/lib/schedule/resolve-staff-schedule";
import { scheduleBranchOptimizationReevaluation } from "@/lib/optimization/auto-reevaluate";
import { logError } from "@/lib/logger";
import {
  addDaysIsoDate,
  buildOverrideUpsertRowsForAcceptedRequest,
  checkPeerRoleEligibility,
  deriveShiftRequestLifecycleStatus,
  evaluateShiftCoordinationPair,
  extractRequestKindFromMetaOrNote,
  formatManilaDateLabel,
  getManilaTodayYmd,
  isValidIsoCalendarDate,
  MAX_GROUPED_SHIFT_REQUEST_DATES,
  MAX_SHIFT_REQUEST_HORIZON_DAYS,
  resolveNotificationWorkspaceAndHref,
  stripLegacyRequestKindPrefix,
  summarizeResolvedSchedule,
  validateBookingsForResultingShift,
  type ActiveDateBookingRow,
  type ShiftRequestInitiatorMode,
  type ShiftRequestKind,
  type ShiftRequestLifecycleStatus,
  type SummarizedShift,
} from "./shift-coordination";

export type StaffMemberRow = {
  id: string;
  full_name: string;
  nickname: string | null;
  branch_id: string | null;
  system_role: string;
  staff_type: string | null;
  is_active: boolean;
  archived_at?: string | null;
  merged_into_staff_id?: string | null;
};

export type ShiftSwapColleagueOption = {
  id: string;
  fullName: string;
  staffType: string | null;
  systemRole: string;
  isWorkingThatDay: boolean;
  windowsCount: number;
  shiftSummary: string;
  startTime: string | null;
  endTime: string | null;
  shiftType: string | null;
  endsNextDay: boolean;
  hasActiveBooking: boolean;
};

export type PendingShiftSwapItem = {
  notificationId: string;
  requestId: string;
  direction: "incoming" | "outgoing";
  requestKind: ShiftRequestKind;
  lifecycleStatus: ShiftRequestLifecycleStatus;
  initiatorMode: ShiftRequestInitiatorMode;
  crmCoordinatorName: string | null;
  targetDate: string;
  requesterStaffId: string;
  requesterName: string;
  colleagueStaffId: string;
  colleagueName: string;
  requesterShiftSummary: string;
  colleagueShiftSummary: string;
  note: string | null;
  createdAt: string;
};

export type ShiftRequestHistoryItem = {
  notificationId: string;
  requestId: string;
  type: "shift_swap_request" | "shift_swap_accepted" | "shift_swap_declined";
  requestKind: ShiftRequestKind;
  lifecycleStatus: ShiftRequestLifecycleStatus;
  initiatorMode: ShiftRequestInitiatorMode;
  crmCoordinatorName: string | null;
  requesterStaffId: string;
  requesterName: string;
  colleagueStaffId: string;
  colleagueName: string;
  requesterShiftSummary: string;
  colleagueShiftSummary: string;
  note: string | null;
  title: string;
  body: string | null;
  status: string;
  targetDate: string | null;
  createdAt: string;
  resolvedAt: string | null;
};

export type ShiftRequestsPortalDay = {
  date: string;
  isWorking: boolean;
  isDayOff: boolean;
  windowsCount: number;
  summary: string;
  startTime: string | null;
  endTime: string | null;
  endsNextDay: boolean;
  hasOverride: boolean;
  hasPendingOutgoing: boolean;
  hasActiveBooking: boolean;
};

export type ShiftRequestsPortalColleague = {
  id: string;
  fullName: string;
  staffType: string | null;
  systemRole: string;
  scheduleByDate: Record<
    string,
    {
      isWorking: boolean;
      windowsCount: number;
      summary: string;
      startTime: string | null;
      endTime: string | null;
      endsNextDay: boolean;
      hasActiveBooking: boolean;
    }
  >;
};

export type ShiftRequestsPortalData =
  | {
      ok: true;
      myStaffId: string;
      myName: string;
      branchId: string;
      todayYmd: string;
      days: ShiftRequestsPortalDay[];
      colleagues: ShiftRequestsPortalColleague[];
      incomingSwaps: PendingShiftSwapItem[];
      outgoingSwaps: PendingShiftSwapItem[];
      history: ShiftRequestHistoryItem[];
    }
  | { ok: false; error: string };

export type ShiftSwapContextResult =
  | {
      ok: true;
      myStaffId: string;
      myName: string;
      branchId: string;
      targetDate: string;
      myShift: SummarizedShift;
      colleagues: ShiftSwapColleagueOption[];
      pendingSwaps: PendingShiftSwapItem[];
    }
  | { ok: false; error: string };

export type CrmShiftCoordinationItem = {
  notificationId: string;
  requestId: string;
  requestKind: ShiftRequestKind;
  lifecycleStatus: ShiftRequestLifecycleStatus;
  initiatorMode: ShiftRequestInitiatorMode;
  crmCoordinatorName: string | null;
  targetDate: string;
  requesterStaffId: string;
  requesterName: string;
  requesterRoleLabel: string;
  colleagueStaffId: string;
  colleagueName: string;
  colleagueRoleLabel: string;
  requesterShiftSummary: string;
  colleagueShiftSummary: string;
  note: string | null;
  createdAt: string;
  resolvedAt: string | null;
};

export type CrmShiftCoordinationColleague = {
  id: string;
  fullName: string;
  staffType: string | null;
  systemRole: string;
  roleLabel: string;
};

export type CrmShiftCoordinationSnapshot = {
  branchId: string;
  todayYmd: string;
  staff: CrmShiftCoordinationColleague[];
  items: CrmShiftCoordinationItem[];
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function staffLabel(staff: Pick<StaffMemberRow, "full_name" | "nickname"> | null | undefined, fallback = "Colleague"): string {
  if (!staff) return fallback;
  return String(staff.nickname || staff.full_name || fallback);
}

function asMeta(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function extractRequestUuid(row: { id: string; entity_id?: string | null }, meta: Record<string, unknown>): string {
  if (typeof meta.requestId === "string" && UUID_RE.test(meta.requestId)) {
    return meta.requestId;
  }
  if (typeof row.entity_id === "string" && UUID_RE.test(row.entity_id)) {
    return row.entity_id;
  }
  return row.id;
}

function revalidateShiftCoordinationPaths() {
  revalidatePath("/staff");
  revalidatePath("/staff/schedule");
  revalidatePath("/staff/shift-requests");
  revalidatePath("/staff/notices");
  revalidatePath("/staff-portal/schedule");
  revalidatePath("/crm/schedule");
  revalidatePath("/crm/attendance");
  revalidatePath("/crm/bookings");
}

type ShiftCoordinationRpcFn = (
  fn: string,
  params: Record<string, unknown>
) => Promise<{ data: unknown; error: { message?: string; code?: string } | null }>;

function getShiftCoordinationRpc(admin: ReturnType<typeof createAdminClient>): ShiftCoordinationRpcFn | null {
  const candidate = (admin as unknown as { rpc?: unknown }).rpc;
  return typeof candidate === "function" ? (candidate as ShiftCoordinationRpcFn).bind(admin) : null;
}

export async function getPortalDataForStaff(me: StaffMemberRow): Promise<ShiftRequestsPortalData> {
  if (!me.branch_id) {
    return { ok: false, error: "Staff branch assignment is missing." };
  }

  const todayYmd = getManilaTodayYmd();
  const horizonDates: string[] = [];
  for (let offset = 0; offset < 35; offset += 1) {
    horizonDates.push(addDaysIsoDate(todayYmd, offset));
  }
  const endDate = horizonDates[horizonDates.length - 1] ?? todayYmd;

  const admin = createAdminClient();
  const [peersResult, schedulesResult, overridesResult, bookingsResult, notificationsResult] =
    await Promise.all([
      admin
        .from("staff")
        .select("id, full_name, nickname, branch_id, staff_type, system_role, is_active")
        .eq("branch_id", me.branch_id)
        .eq("is_active", true)
        .order("full_name", { ascending: true }),
      admin
        .from("staff_schedules")
        .select("id, staff_id, day_of_week, start_time, end_time, shift_type, is_active, window_order, ends_next_day")
        .eq("is_active", true),
      admin
        .from("schedule_overrides")
        .select("id, staff_id, override_date, is_day_off, start_time, end_time, shift_type, ends_next_day, reason")
        .gte("override_date", todayYmd)
        .lte("override_date", endDate),
      admin
        .from("bookings")
        .select("id, staff_id, booking_date, start_time, end_time, status, hold_expires_at")
        .eq("branch_id", me.branch_id)
        .gte("booking_date", todayYmd)
        .lte("booking_date", endDate),
      admin
        .from("workspace_notifications")
        .select("id, type, title, body, entity_id, recipient_staff_id, actor_staff_id, created_at, resolved_at, metadata, status")
        .eq("branch_id", me.branch_id)
        .in("type", ["shift_swap_request", "shift_swap_accepted", "shift_swap_declined"])
        .order("created_at", { ascending: false })
        .limit(100),
    ]);

  const allStaff = (peersResult.data ?? []) as StaffMemberRow[];
  const peerById = new Map(allStaff.map((s) => [s.id, s]));

  const schedulesByStaffAndDow = new Map<string, Map<number, typeof schedulesResult.data>>();
  for (const row of schedulesResult.data ?? []) {
    let byDow = schedulesByStaffAndDow.get(row.staff_id);
    if (!byDow) {
      byDow = new Map();
      schedulesByStaffAndDow.set(row.staff_id, byDow);
    }
    const existing = byDow.get(row.day_of_week) ?? [];
    existing.push(row);
    byDow.set(row.day_of_week, existing);
  }

  const overridesByStaffAndDate = new Map<string, NonNullable<typeof overridesResult.data>[number]>();
  for (const row of overridesResult.data ?? []) {
    overridesByStaffAndDate.set(`${row.staff_id}:${row.override_date}`, row);
  }

  const bookingsByStaffAndDate = new Map<string, ActiveDateBookingRow[]>();
  for (const b of (bookingsResult.data ?? []) as ActiveDateBookingRow[]) {
    if (!b.staff_id) continue;
    const key = `${b.staff_id}:${b.booking_date}`;
    const list = bookingsByStaffAndDate.get(key) ?? [];
    list.push(b);
    bookingsByStaffAndDate.set(key, list);
  }

  const incomingSwaps: PendingShiftSwapItem[] = [];
  const outgoingSwaps: PendingShiftSwapItem[] = [];
  const pendingOutgoingDates = new Set<string>();
  const requestHistoryByReqId = new Map<string, ShiftRequestHistoryItem>();
  const fallbackHistory: ShiftRequestHistoryItem[] = [];

  for (const row of notificationsResult.data ?? []) {
    const meta = asMeta(row.metadata);
    const requesterStaffId = String(meta.requesterStaffId ?? row.actor_staff_id ?? "");
    const colleagueStaffId = String(meta.colleagueStaffId ?? row.recipient_staff_id ?? "");
    const isMine = requesterStaffId === me.id || colleagueStaffId === me.id;
    if (!isMine) continue;

    const targetDate = typeof meta.targetDate === "string" ? meta.targetDate : "";
    const note = stripLegacyRequestKindPrefix(typeof meta.note === "string" ? meta.note : null);
    const requestKind = extractRequestKindFromMetaOrNote(meta, typeof meta.note === "string" ? meta.note : null);
    const initiatorMode: ShiftRequestInitiatorMode =
      meta.initiatorMode === "crm_assisted" ? "crm_assisted" : "staff";
    const crmCoordinatorName =
      typeof meta.crmCoordinatorName === "string" ? meta.crmCoordinatorName : null;
    const requesterName = String(
      meta.requesterName ?? staffLabel(peerById.get(requesterStaffId), "Colleague")
    );
    const colleagueName = String(
      meta.colleagueName ?? staffLabel(peerById.get(colleagueStaffId), "Colleague")
    );
    const requesterShiftSummary = String(meta.requesterShiftSummary ?? "Shift");
    const colleagueShiftSummary = String(meta.colleagueShiftSummary ?? "Day Off");
    const requestId = extractRequestUuid(row, meta);
    const lifecycleStatus = deriveShiftRequestLifecycleStatus({
      type: row.type,
      status: row.status,
      metadata: meta,
      targetDate: targetDate || null,
      todayYmd,
    });

    if (row.type === "shift_swap_request") {
      if (lifecycleStatus === "awaiting_colleague") {
        const direction: "incoming" | "outgoing" =
          colleagueStaffId === me.id ? "incoming" : "outgoing";
        const pendingItem: PendingShiftSwapItem = {
          notificationId: row.id,
          requestId,
          direction,
          requestKind,
          lifecycleStatus,
          initiatorMode,
          crmCoordinatorName,
          targetDate,
          requesterStaffId,
          requesterName,
          colleagueStaffId,
          colleagueName,
          requesterShiftSummary,
          colleagueShiftSummary,
          note,
          createdAt: row.created_at,
        };
        if (direction === "incoming") {
          incomingSwaps.push(pendingItem);
        } else {
          outgoingSwaps.push(pendingItem);
          if (targetDate) pendingOutgoingDates.add(targetDate);
        }
      } else if (!requestHistoryByReqId.has(requestId)) {
        requestHistoryByReqId.set(requestId, {
          notificationId: row.id,
          requestId,
          type: "shift_swap_request",
          requestKind,
          lifecycleStatus,
          initiatorMode,
          crmCoordinatorName,
          requesterStaffId,
          requesterName,
          colleagueStaffId,
          colleagueName,
          requesterShiftSummary,
          colleagueShiftSummary,
          note,
          title: row.title,
          body: row.body,
          status: row.status,
          targetDate: targetDate || null,
          createdAt: row.created_at,
          resolvedAt: row.resolved_at,
        });
      }
    } else {
      fallbackHistory.push({
        notificationId: row.id,
        requestId,
        type: row.type as ShiftRequestHistoryItem["type"],
        requestKind,
        lifecycleStatus,
        initiatorMode,
        crmCoordinatorName,
        requesterStaffId,
        requesterName,
        colleagueStaffId,
        colleagueName,
        requesterShiftSummary,
        colleagueShiftSummary,
        note,
        title: row.title,
        body: row.body,
        status: row.status,
        targetDate: targetDate || null,
        createdAt: row.created_at,
        resolvedAt: row.resolved_at,
      });
    }
  }

  // Merge history cleanly: prefer canonical shift_swap_request rows, supplement with unlinked legacy outcomes
  const mergedHistoryMap = new Map(requestHistoryByReqId);
  for (const item of fallbackHistory) {
    if (!mergedHistoryMap.has(item.requestId)) {
      mergedHistoryMap.set(item.requestId, item);
    }
  }
  const history = [...mergedHistoryMap.values()]
    .sort((a, b) => Date.parse(b.resolvedAt ?? b.createdAt) - Date.parse(a.resolvedAt ?? a.createdAt))
    .slice(0, 30);

  const days: ShiftRequestsPortalDay[] = horizonDates.map((date) => {
    const dow = dayOfWeekFromDateString(date);
    const override = overridesByStaffAndDate.get(`${me.id}:${date}`) ?? null;
    const rows = schedulesByStaffAndDow.get(me.id)?.get(dow) ?? [];
    const resolved = resolveScheduleForStaffDay({
      override,
      individualRows: rows,
      staff: { system_role: me.system_role, staff_type: me.staff_type },
    });
    const summary = summarizeResolvedSchedule(resolved);
    const dayBookings = bookingsByStaffAndDate.get(`${me.id}:${date}`) ?? [];
    const activeBookingCheck = validateBookingsForResultingShift({
      staffId: me.id,
      staffName: staffLabel(me),
      bookings: dayBookings,
      resultingShift: { isWorking: false, startTime: null, endTime: null, endsNextDay: false },
      dateLabel: date,
    });
    return {
      date,
      isWorking: summary.isWorking,
      isDayOff: !summary.isWorking,
      windowsCount: summary.windowsCount,
      summary: summary.summary,
      startTime: summary.startTime,
      endTime: summary.endTime,
      endsNextDay: summary.endsNextDay,
      hasOverride: Boolean(override),
      hasPendingOutgoing: pendingOutgoingDates.has(date),
      hasActiveBooking: !activeBookingCheck.ok,
    };
  });

  const colleagues: ShiftRequestsPortalColleague[] = allStaff
    .filter((peer) => checkPeerRoleEligibility(me, peer))
    .map((peer) => {
      const scheduleByDate: ShiftRequestsPortalColleague["scheduleByDate"] = {};
      for (const date of horizonDates) {
        const dow = dayOfWeekFromDateString(date);
        const override = overridesByStaffAndDate.get(`${peer.id}:${date}`) ?? null;
        const rows = schedulesByStaffAndDow.get(peer.id)?.get(dow) ?? [];
        const resolved = resolveScheduleForStaffDay({
          override,
          individualRows: rows,
          staff: { system_role: peer.system_role, staff_type: peer.staff_type },
        });
        const summary = summarizeResolvedSchedule(resolved);
        const dayBookings = bookingsByStaffAndDate.get(`${peer.id}:${date}`) ?? [];
        const activeBookingCheck = validateBookingsForResultingShift({
          staffId: peer.id,
          staffName: staffLabel(peer),
          bookings: dayBookings,
          resultingShift: { isWorking: false, startTime: null, endTime: null, endsNextDay: false },
          dateLabel: date,
        });
        scheduleByDate[date] = {
          isWorking: summary.isWorking,
          windowsCount: summary.windowsCount,
          summary: summary.summary,
          startTime: summary.startTime,
          endTime: summary.endTime,
          endsNextDay: summary.endsNextDay,
          hasActiveBooking: !activeBookingCheck.ok,
        };
      }
      return {
        id: peer.id,
        fullName: staffLabel(peer),
        staffType: peer.staff_type,
        systemRole: peer.system_role,
        scheduleByDate,
      };
    });

  return {
    ok: true,
    myStaffId: me.id,
    myName: staffLabel(me),
    branchId: me.branch_id,
    todayYmd,
    days,
    colleagues,
    incomingSwaps,
    outgoingSwaps,
    history,
  };
}

export async function getShiftSwapContextForStaff(
  me: StaffMemberRow,
  targetDate: string
): Promise<ShiftSwapContextResult> {
  if (!isValidIsoCalendarDate(targetDate)) {
    return { ok: false, error: "Invalid date format. Expected YYYY-MM-DD." };
  }
  if (!me.branch_id) {
    return { ok: false, error: "Staff branch assignment is missing." };
  }

  const todayYmd = getManilaTodayYmd();
  const admin = createAdminClient();
  const dayOfWeek = dayOfWeekFromDateString(targetDate);

  const [peersResult, schedulesResult, overridesResult, bookingsResult, pendingNotificationsResult] =
    await Promise.all([
      admin
        .from("staff")
        .select("id, full_name, nickname, branch_id, staff_type, system_role, is_active")
        .eq("branch_id", me.branch_id)
        .eq("is_active", true)
        .order("full_name", { ascending: true }),
      admin
        .from("staff_schedules")
        .select("id, staff_id, day_of_week, start_time, end_time, shift_type, is_active, window_order, ends_next_day")
        .eq("day_of_week", dayOfWeek)
        .eq("is_active", true),
      admin
        .from("schedule_overrides")
        .select("id, staff_id, override_date, is_day_off, start_time, end_time, shift_type, ends_next_day, reason")
        .eq("override_date", targetDate),
      admin
        .from("bookings")
        .select("id, staff_id, booking_date, start_time, end_time, status, hold_expires_at")
        .eq("branch_id", me.branch_id)
        .eq("booking_date", targetDate),
      admin
        .from("workspace_notifications")
        .select("id, entity_id, recipient_staff_id, actor_staff_id, created_at, metadata, status")
        .eq("branch_id", me.branch_id)
        .eq("type", "shift_swap_request")
        .in("status", ["unread", "read"])
        .is("resolved_at", null)
        .or(`actor_staff_id.eq.${me.id},recipient_staff_id.eq.${me.id}`)
        .order("created_at", { ascending: false })
        .limit(100),
    ]);

  const allStaff = (peersResult.data ?? []) as StaffMemberRow[];
  const schedulesByStaff = new Map<string, typeof schedulesResult.data>();
  for (const row of schedulesResult.data ?? []) {
    const list = schedulesByStaff.get(row.staff_id) ?? [];
    list.push(row);
    schedulesByStaff.set(row.staff_id, list);
  }

  const overrideByStaff = new Map<string, NonNullable<typeof overridesResult.data>[number]>();
  for (const row of overridesResult.data ?? []) {
    overrideByStaff.set(row.staff_id, row);
  }

  const bookingsByStaff = new Map<string, ActiveDateBookingRow[]>();
  for (const b of (bookingsResult.data ?? []) as ActiveDateBookingRow[]) {
    if (!b.staff_id) continue;
    const list = bookingsByStaff.get(b.staff_id) ?? [];
    list.push(b);
    bookingsByStaff.set(b.staff_id, list);
  }

  const myResolved = resolveScheduleForStaffDay({
    override: overrideByStaff.get(me.id) ?? null,
    individualRows: schedulesByStaff.get(me.id) ?? [],
    staff: { system_role: me.system_role, staff_type: me.staff_type },
  });
  const myShift = summarizeResolvedSchedule(myResolved);

  const colleagues: ShiftSwapColleagueOption[] = allStaff
    .filter((peer) => checkPeerRoleEligibility(me, peer))
    .map((peer) => {
      const resolved = resolveScheduleForStaffDay({
        override: overrideByStaff.get(peer.id) ?? null,
        individualRows: schedulesByStaff.get(peer.id) ?? [],
        staff: { system_role: peer.system_role, staff_type: peer.staff_type },
      });
      const summary = summarizeResolvedSchedule(resolved);
      const bookingCheck = validateBookingsForResultingShift({
        staffId: peer.id,
        staffName: staffLabel(peer),
        bookings: bookingsByStaff.get(peer.id) ?? [],
        resultingShift: { isWorking: false, startTime: null, endTime: null, endsNextDay: false },
        dateLabel: targetDate,
      });
      return {
        id: peer.id,
        fullName: staffLabel(peer),
        staffType: peer.staff_type,
        systemRole: peer.system_role,
        isWorkingThatDay: summary.isWorking,
        windowsCount: summary.windowsCount,
        shiftSummary: summary.summary,
        startTime: summary.startTime,
        endTime: summary.endTime,
        shiftType: summary.shiftType,
        endsNextDay: summary.endsNextDay,
        hasActiveBooking: !bookingCheck.ok,
      };
    });

  const pendingSwaps: PendingShiftSwapItem[] = [];
  for (const row of pendingNotificationsResult.data ?? []) {
    const meta = asMeta(row.metadata);
    const requesterStaffId = String(meta.requesterStaffId ?? row.actor_staff_id ?? "");
    const colleagueStaffId = String(meta.colleagueStaffId ?? row.recipient_staff_id ?? "");
    if (requesterStaffId !== me.id && colleagueStaffId !== me.id) continue;
    const rowDate = String(meta.targetDate ?? targetDate);
    if (rowDate < todayYmd) continue;

    pendingSwaps.push({
      notificationId: row.id,
      requestId: extractRequestUuid(row, meta),
      direction: colleagueStaffId === me.id ? "incoming" : "outgoing",
      requestKind: extractRequestKindFromMetaOrNote(
        meta,
        typeof meta.note === "string" ? meta.note : null
      ),
      lifecycleStatus: "awaiting_colleague",
      initiatorMode: meta.initiatorMode === "crm_assisted" ? "crm_assisted" : "staff",
      crmCoordinatorName:
        typeof meta.crmCoordinatorName === "string" ? meta.crmCoordinatorName : null,
      targetDate: rowDate,
      requesterStaffId,
      requesterName: String(meta.requesterName ?? "Colleague"),
      colleagueStaffId,
      colleagueName: String(meta.colleagueName ?? "Colleague"),
      requesterShiftSummary: String(meta.requesterShiftSummary ?? "Shift"),
      colleagueShiftSummary: String(meta.colleagueShiftSummary ?? "Day Off"),
      note: stripLegacyRequestKindPrefix(typeof meta.note === "string" ? meta.note : null),
      createdAt: row.created_at,
    });
  }

  return {
    ok: true,
    myStaffId: me.id,
    myName: staffLabel(me),
    branchId: me.branch_id,
    targetDate,
    myShift,
    colleagues,
    pendingSwaps,
  };
}

async function resolvePairContextForDate(params: {
  branchId: string;
  targetDate: string;
  requesterId: string;
  colleagueId: string;
}) {
  const admin = createAdminClient();
  const dayOfWeek = dayOfWeekFromDateString(params.targetDate);
  const staffIds = [params.requesterId, params.colleagueId];

  const [staffRes, schedRes, overRes, bookingsRes, pendingRes] = await Promise.all([
    admin
      .from("staff")
      .select("id, full_name, nickname, branch_id, system_role, staff_type, is_active, archived_at, merged_into_staff_id")
      .in("id", staffIds),
    admin
      .from("staff_schedules")
      .select("id, staff_id, day_of_week, start_time, end_time, shift_type, is_active, window_order, ends_next_day")
      .in("staff_id", staffIds)
      .eq("day_of_week", dayOfWeek)
      .eq("is_active", true),
    admin
      .from("schedule_overrides")
      .select("id, staff_id, override_date, is_day_off, start_time, end_time, shift_type, ends_next_day, reason")
      .in("staff_id", staffIds)
      .eq("override_date", params.targetDate),
    admin
      .from("bookings")
      .select("id, staff_id, booking_date, start_time, end_time, status, hold_expires_at")
      .in("staff_id", staffIds)
      .eq("booking_date", params.targetDate),
    admin
      .from("workspace_notifications")
      .select("id, actor_staff_id, recipient_staff_id, metadata")
      .eq("branch_id", params.branchId)
      .eq("type", "shift_swap_request")
      .in("status", ["unread", "read"])
      .is("resolved_at", null)
      .limit(100),
  ]);

  const rows = (staffRes.data ?? []) as StaffMemberRow[];
  const requester = rows.find((s) => s.id === params.requesterId) ?? null;
  const colleague = rows.find((s) => s.id === params.colleagueId) ?? null;

  const schedMap = new Map<string, typeof schedRes.data>();
  for (const row of schedRes.data ?? []) {
    const list = schedMap.get(row.staff_id) ?? [];
    list.push(row);
    schedMap.set(row.staff_id, list);
  }
  const overMap = new Map<string, NonNullable<typeof overRes.data>[number]>();
  for (const row of overRes.data ?? []) {
    overMap.set(row.staff_id, row);
  }

  const requesterShift = requester
    ? summarizeResolvedSchedule(
        resolveScheduleForStaffDay({
          override: overMap.get(requester.id) ?? null,
          individualRows: schedMap.get(requester.id) ?? [],
          staff: { system_role: requester.system_role, staff_type: requester.staff_type },
        })
      )
    : null;
  const colleagueShift = colleague
    ? summarizeResolvedSchedule(
        resolveScheduleForStaffDay({
          override: overMap.get(colleague.id) ?? null,
          individualRows: schedMap.get(colleague.id) ?? [],
          staff: { system_role: colleague.system_role, staff_type: colleague.staff_type },
        })
      )
    : null;

  const hasDuplicatePending = (pendingRes.data ?? []).some((n) => {
    const meta = asMeta(n.metadata);
    const metaDate = String(meta.targetDate ?? "");
    const metaReq = String(meta.requesterStaffId ?? n.actor_staff_id ?? "");
    return metaDate === params.targetDate && metaReq === params.requesterId;
  });

  return {
    requester,
    colleague,
    requesterShift,
    colleagueShift,
    bookings: (bookingsRes.data ?? []) as ActiveDateBookingRow[],
    hasDuplicatePending,
  };
}

export async function createSingleShiftCoordinationRequest(params: {
  branchId: string;
  requesterStaffId: string;
  colleagueStaffId: string;
  targetDate: string;
  requestKind: ShiftRequestKind;
  note?: string | null;
  initiatorMode: ShiftRequestInitiatorMode;
  actorStaffId?: string | null;
  crmCoordinatorName?: string | null;
}): Promise<{ ok: boolean; requestId?: string; message: string }> {
  if (!isValidIsoCalendarDate(params.targetDate)) {
    return { ok: false, message: "Invalid calendar date." };
  }
  const todayYmd = getManilaTodayYmd();

  const resolved = await resolvePairContextForDate({
    branchId: params.branchId,
    targetDate: params.targetDate,
    requesterId: params.requesterStaffId,
    colleagueId: params.colleagueStaffId,
  });

  if (!resolved.requester || !resolved.colleague || !resolved.requesterShift || !resolved.colleagueShift) {
    return {
      ok: false,
      message: "Selected colleague or staff profile is no longer active.",
    };
  }

  if (
    resolved.requester.branch_id !== params.branchId ||
    resolved.colleague.branch_id !== params.branchId
  ) {
    return { ok: false, message: "Both colleagues must belong to the active branch." };
  }

  if (resolved.hasDuplicatePending) {
    return {
      ok: false,
      message: `${staffLabel(resolved.requester)} already has a pending shift request for ${formatManilaDateLabel(params.targetDate)}.`,
    };
  }

  const eligibility = evaluateShiftCoordinationPair({
    requestKind: params.requestKind,
    targetDate: params.targetDate,
    todayYmd,
    requester: resolved.requester,
    colleague: resolved.colleague,
    requesterShift: resolved.requesterShift,
    colleagueShift: resolved.colleagueShift,
  });

  if (!eligibility.eligible) {
    return { ok: false, message: eligibility.message };
  }

  const dateLabel = formatManilaDateLabel(params.targetDate);
  const requesterName = staffLabel(resolved.requester);
  const colleagueName = staffLabel(resolved.colleague);
  const cleanedNote = stripLegacyRequestKindPrefix(params.note);

  // Check active bookings upfront so staff aren't surprised after acceptance
  const requesterTargetShift =
    params.requestKind === "coverage"
      ? { isWorking: false, startTime: null, endTime: null, endsNextDay: false }
      : resolved.colleagueShift;
  const requesterBookingCheck = validateBookingsForResultingShift({
    staffId: resolved.requester.id,
    staffName: requesterName,
    bookings: resolved.bookings,
    resultingShift: requesterTargetShift,
    dateLabel,
  });
  if (!requesterBookingCheck.ok) {
    return { ok: false, message: requesterBookingCheck.message };
  }

  if (params.requestKind === "swap") {
    const colleagueBookingCheck = validateBookingsForResultingShift({
      staffId: resolved.colleague.id,
      staffName: colleagueName,
      bookings: resolved.bookings,
      resultingShift: resolved.requesterShift,
      dateLabel,
    });
    if (!colleagueBookingCheck.ok) {
      return { ok: false, message: colleagueBookingCheck.message };
    }
  }

  const requestId = randomUUID();
  const target = resolveNotificationWorkspaceAndHref(resolved.colleague, params.targetDate);
  const crmPrefix =
    params.initiatorMode === "crm_assisted"
      ? `${params.crmCoordinatorName ?? "CRM"} coordinated a `
      : "";
  const title =
    params.requestKind === "coverage"
      ? `Coverage Request from ${requesterName}`
      : `Shift Swap Request from ${requesterName}`;
  const body =
    params.requestKind === "coverage"
      ? `${crmPrefix}${requesterName} (${resolved.requesterShift.summary}) needs coverage on ${dateLabel}. Tap to accept or decline.`
      : `${crmPrefix}${requesterName} (${resolved.requesterShift.summary}) wants to swap with you (${resolved.colleagueShift.summary}) on ${dateLabel}. Tap to accept or decline.`;

  const metadata: Record<string, unknown> = {
    swapRequest: true,
    requestId,
    requestKind: params.requestKind,
    coordinationKind: params.requestKind,
    initiatorMode: params.initiatorMode,
    crmCoordinatorName: params.crmCoordinatorName ?? null,
    outcome: "awaiting_colleague",
    targetDate: params.targetDate,
    dateLabel,
    requesterStaffId: resolved.requester.id,
    requesterName,
    requesterShift: resolved.requesterShift,
    requesterShiftSummary: resolved.requesterShift.summary,
    colleagueStaffId: resolved.colleague.id,
    colleagueName,
    colleagueShift: resolved.colleagueShift,
    colleagueShiftSummary: resolved.colleagueShift.summary,
    note: cleanedNote,
  };

  const admin = createAdminClient();
  const dedupeKey = `shift-swap-req:${params.targetDate}:${resolved.requester.id}:${resolved.colleague.id}`;
  const shiftRpc = getShiftCoordinationRpc(admin);

  if (shiftRpc) {
    const { data: rpcData, error: rpcError } = await shiftRpc(
      "create_shift_coordination_request_atomic",
      {
        p_branch_id: params.branchId,
        p_target_date: params.targetDate,
        p_request_kind: params.requestKind,
        p_initiator_mode: params.initiatorMode,
        p_requester_staff_id: resolved.requester.id,
        p_colleague_staff_id: resolved.colleague.id,
        p_actor_staff_id: params.actorStaffId ?? resolved.requester.id,
        p_crm_coordinator_name: params.crmCoordinatorName ?? null,
        p_requester_shift_snapshot: resolved.requesterShift,
        p_colleague_shift_snapshot: resolved.colleagueShift,
        p_note: cleanedNote,
        p_metadata: metadata,
        p_notification: {
          targetWorkspace: target.targetWorkspace,
          title,
          body,
          actionHref: target.actionHref,
          priority: "high",
          dedupeKey,
          metadata,
        },
        p_request_id: requestId,
      }
    );

    const errCode = (rpcError as { code?: string } | null)?.code;
    const isMissingFn =
      errCode === "PGRST202" ||
      errCode === "42883" ||
      Boolean(rpcError?.message?.includes("create_shift_coordination_request_atomic"));

    if (!isMissingFn) {
      if (rpcError) {
        logError("shift_coordination.create_rpc_failed", {
          branchId: params.branchId,
          targetDate: params.targetDate,
          error: rpcError,
        });
        return {
          ok: false,
          message:
            params.requestKind === "coverage"
              ? "Could not send coverage request. Please try again."
              : "Could not send shift swap request. Please try again.",
        };
      }

      const payload = (rpcData ?? {}) as {
        ok?: boolean;
        code?: string;
        message?: string;
        request_id?: string;
        notification_id?: string | null;
      };
      if (!payload.ok) {
        return {
          ok: false,
          message:
            payload.code === "DUPLICATE_PENDING"
              ? `${staffLabel(resolved.requester)} already has a pending shift request for ${formatManilaDateLabel(params.targetDate)}.`
              : payload.message || "Could not create shift request.",
        };
      }

      if (payload.notification_id && typeof dispatchPushForNotificationIds === "function") {
        void dispatchPushForNotificationIds([payload.notification_id]).catch(() => undefined);
      }

      revalidateShiftCoordinationPaths();
      return {
        ok: true,
        requestId: payload.request_id ?? requestId,
        message:
          params.requestKind === "coverage"
            ? `Coverage request sent to ${colleagueName}. They will receive an instant notification to accept or decline.`
            : `Shift swap request sent to ${colleagueName}. They will receive an instant notification to accept or decline.`,
      };
    }
  }

  const sent = await createOrUpdateNotification({
    branchId: params.branchId,
    targetWorkspace: target.targetWorkspace,
    recipientStaffId: resolved.colleague.id,
    actorStaffId: params.actorStaffId ?? resolved.requester.id,
    type: "shift_swap_request",
    title,
    body,
    entityType: "schedule",
    entityId: requestId,
    actionHref: target.actionHref,
    priority: "high",
    requiresAction: true,
    dedupeKey,
    metadata,
  });

  if (!sent) {
    return {
      ok: false,
      message:
        params.requestKind === "coverage"
          ? "Could not send coverage request. Please try again."
          : "Could not send shift swap request. Please try again.",
    };
  }

  revalidateShiftCoordinationPaths();
  return {
    ok: true,
    requestId,
    message:
      params.requestKind === "coverage"
        ? `Coverage request sent to ${colleagueName}. They will receive an instant notification to accept or decline.`
        : `Shift swap request sent to ${colleagueName}. They will receive an instant notification to accept or decline.`,
  };
}

export async function submitGroupedShiftRequestsForStaff(
  me: StaffMemberRow,
  input: {
    dates: string[];
    colleagueStaffId: string;
    requestKind: ShiftRequestKind;
    reason?: string;
  }
): Promise<{
  ok: boolean;
  submittedCount: number;
  failedCount: number;
  results: Array<{ date: string; ok: boolean; message: string; requestId?: string }>;
}> {
  if (!me.branch_id) {
    return { ok: false, submittedCount: 0, failedCount: input.dates.length, results: [] };
  }

  const uniqueDates = [...new Set(input.dates.map((d) => d.trim()).filter(Boolean))].sort();
  if (uniqueDates.length === 0) {
    return { ok: false, submittedCount: 0, failedCount: 0, results: [] };
  }
  if (uniqueDates.length > MAX_GROUPED_SHIFT_REQUEST_DATES) {
    return {
      ok: false,
      submittedCount: 0,
      failedCount: uniqueDates.length,
      results: uniqueDates.map((date) => ({
        date,
        ok: false,
        message: `Select at most ${MAX_GROUPED_SHIFT_REQUEST_DATES} dates per submission.`,
      })),
    };
  }

  const todayYmd = getManilaTodayYmd();
  const maxHorizonYmd = addDaysIsoDate(todayYmd, MAX_SHIFT_REQUEST_HORIZON_DAYS);

  const results: Array<{ date: string; ok: boolean; message: string; requestId?: string }> = [];
  for (const date of uniqueDates) {
    if (!isValidIsoCalendarDate(date)) {
      results.push({ date, ok: false, message: "Invalid calendar date." });
      continue;
    }
    if (date < todayYmd) {
      results.push({ date, ok: false, message: "Cannot request shifts for past dates." });
      continue;
    }
    if (date > maxHorizonYmd) {
      results.push({
        date,
        ok: false,
        message: `Shift requests can only be submitted within ${MAX_SHIFT_REQUEST_HORIZON_DAYS} days.`,
      });
      continue;
    }

    const res = await createSingleShiftCoordinationRequest({
      branchId: me.branch_id,
      requesterStaffId: me.id,
      colleagueStaffId: input.colleagueStaffId,
      targetDate: date,
      requestKind: input.requestKind,
      note: input.reason ?? null,
      initiatorMode: "staff",
      actorStaffId: me.id,
    });
    results.push({
      date,
      ok: res.ok,
      message: res.message,
      requestId: res.requestId,
    });
  }

  const submittedCount = results.filter((r) => r.ok).length;
  const failedCount = results.length - submittedCount;
  revalidateShiftCoordinationPaths();

  return {
    ok: submittedCount > 0 && failedCount === 0,
    submittedCount,
    failedCount,
    results,
  };
}

export async function respondToShiftCoordinationRequest(params: {
  actor: StaffMemberRow;
  notificationId: string;
  decision: "accept" | "decline";
}): Promise<{ ok: boolean; message: string }> {
  const { actor, notificationId, decision } = params;
  if (!actor.branch_id) {
    return { ok: false, message: "Staff branch assignment is missing." };
  }

  const admin = createAdminClient();
  const { data: notification, error: loadError } = await admin
    .from("workspace_notifications")
    .select("*")
    .eq("id", notificationId)
    .eq("type", "shift_swap_request")
    .in("status", ["unread", "read"])
    .maybeSingle();

  if (loadError || !notification) {
    return { ok: false, message: "This shift request has already been handled or expired." };
  }

  const meta = asMeta(notification.metadata);
  const targetDate = String(meta.targetDate ?? "");
  const dateLabel = String(meta.dateLabel ?? formatManilaDateLabel(targetDate));
  const requesterStaffId = String(meta.requesterStaffId ?? notification.actor_staff_id ?? "");
  const requesterNameSnapshot = String(meta.requesterName ?? "Staff member");
  const colleagueStaffId = String(meta.colleagueStaffId ?? notification.recipient_staff_id ?? "");
  const colleagueNameSnapshot = String(meta.colleagueName ?? staffLabel(actor));
  const requestKind = extractRequestKindFromMetaOrNote(
    meta,
    typeof meta.note === "string" ? meta.note : null
  );
  const requestId = extractRequestUuid(notification, meta);

  if (colleagueStaffId !== actor.id && requesterStaffId !== actor.id) {
    return { ok: false, message: "You are not part of this shift request." };
  }

  const todayYmd = getManilaTodayYmd();
  if (!targetDate || targetDate < todayYmd) {
    await admin
      .from("workspace_notifications")
      .update({
        status: "resolved",
        resolved_at: new Date().toISOString(),
        requires_action: false,
        metadata: { ...meta, outcome: "expired" },
      })
      .eq("id", notification.id)
      .in("status", ["unread", "read"]);
    revalidateShiftCoordinationPaths();
    return { ok: false, message: "This shift request has expired because the shift date has passed." };
  }

  if (decision === "decline") {
    const isCancel = requesterStaffId === actor.id;
    const outcome = isCancel ? "cancelled" : "declined";
    const nowIso = new Date().toISOString();
    const shiftRpc = getShiftCoordinationRpc(admin);
    let resolvedViaRpc = false;

    if (shiftRpc) {
      const { data: rpcData, error: rpcError } = await shiftRpc(
        "resolve_shift_coordination_request_atomic",
        {
          p_actor_staff_id: actor.id,
          p_resolution: outcome,
          p_request_id: requestId,
          p_notification_id: notification.id,
          p_branch_id: actor.branch_id,
          p_metadata_patch: {
            respondedByStaffId: actor.id,
            respondedAt: nowIso,
          },
        }
      );

      const errCode = (rpcError as { code?: string } | null)?.code;
      const isMissingFn =
        errCode === "PGRST202" ||
        errCode === "42883" ||
        Boolean(rpcError?.message?.includes("resolve_shift_coordination_request_atomic"));
      const payload = (rpcData ?? {}) as { ok?: boolean; code?: string; message?: string };

      if (!isMissingFn && !rpcError) {
        if (payload.ok) {
          resolvedViaRpc = true;
        } else if (payload.code !== "NOT_FOUND") {
          return { ok: false, message: payload.message || "This shift request was already updated." };
        }
      }
    }

    if (!resolvedViaRpc) {
      const { data: resolvedRow } = await admin
        .from("workspace_notifications")
        .update({
          status: "resolved",
          resolved_at: nowIso,
          requires_action: false,
          metadata: {
            ...meta,
            outcome,
            respondedByStaffId: actor.id,
            respondedAt: nowIso,
          },
        })
        .eq("id", notification.id)
        .in("status", ["unread", "read"])
        .select("id")
        .maybeSingle();

      if (!resolvedRow) {
        return { ok: false, message: "This shift request was already updated." };
      }
    }

    const peerIds = [requesterStaffId, colleagueStaffId].filter(Boolean);
    const { data: peerRows } = await admin
      .from("staff")
      .select("id, full_name, nickname, branch_id, system_role, staff_type, is_active")
      .in("id", peerIds);
    const peerList = (peerRows ?? []) as StaffMemberRow[];
    const requesterRow = peerList.find((s) => s.id === requesterStaffId);
    const colleagueRow = peerList.find((s) => s.id === colleagueStaffId);

    if (isCancel && colleagueRow) {
      const target = resolveNotificationWorkspaceAndHref(colleagueRow, targetDate);
      await createOrUpdateNotification({
        branchId: actor.branch_id,
        targetWorkspace: target.targetWorkspace,
        recipientStaffId: colleagueStaffId,
        actorStaffId: actor.id,
        type: "shift_swap_declined",
        title: `${requestKind === "coverage" ? "Coverage" : "Shift Swap"} Cancelled — ${dateLabel}`,
        body: `${staffLabel(requesterRow, requesterNameSnapshot)} cancelled the ${requestKind === "coverage" ? "coverage" : "shift swap"} request for ${dateLabel}.`,
        entityType: "schedule",
        entityId: requestId,
        actionHref: target.actionHref,
        priority: "normal",
        requiresAction: false,
        dedupeKey: `shift-swap-cancelled:${requestId}:${colleagueStaffId}`,
        metadata: { ...meta, requestId, requestKind, outcome: "cancelled" },
      });
    } else if (!isCancel && requesterRow) {
      const target = resolveNotificationWorkspaceAndHref(requesterRow, targetDate);
      await createOrUpdateNotification({
        branchId: actor.branch_id,
        targetWorkspace: target.targetWorkspace,
        recipientStaffId: requesterStaffId,
        actorStaffId: actor.id,
        type: "shift_swap_declined",
        title: `${requestKind === "coverage" ? "Coverage" : "Shift Swap"} Declined — ${dateLabel}`,
        body: `${staffLabel(colleagueRow, colleagueNameSnapshot)} is unable to take the ${requestKind === "coverage" ? "coverage" : "shift swap"} on ${dateLabel}. Your schedule remains unchanged.`,
        entityType: "schedule",
        entityId: requestId,
        actionHref: target.actionHref,
        priority: "normal",
        requiresAction: false,
        dedupeKey: `shift-swap-declined:${requestId}:${requesterStaffId}`,
        metadata: { ...meta, requestId, requestKind, outcome: "declined" },
      });
    }

    revalidateShiftCoordinationPaths();
    return {
      ok: true,
      message: isCancel
        ? `${requestKind === "coverage" ? "Coverage" : "Shift swap"} request cancelled.`
        : `${requestKind === "coverage" ? "Coverage" : "Shift swap"} request declined.`,
    };
  }

  // ACCEPT FLOW: Colleague only, re-validate live schedules/eligibility/bookings at acceptance time
  if (colleagueStaffId !== actor.id) {
    return { ok: false, message: "Only the requested colleague can accept this shift request." };
  }

  const live = await resolvePairContextForDate({
    branchId: actor.branch_id,
    targetDate,
    requesterId: requesterStaffId,
    colleagueId: colleagueStaffId,
  });

  if (!live.requester || !live.colleague || !live.requesterShift || !live.colleagueShift) {
    return { ok: false, message: "One of the staff profiles is no longer active." };
  }

  if (
    live.requester.branch_id !== actor.branch_id ||
    live.colleague.branch_id !== actor.branch_id
  ) {
    return { ok: false, message: "Both colleagues must belong to the same branch." };
  }

  const liveEligibility = evaluateShiftCoordinationPair({
    requestKind,
    targetDate,
    todayYmd,
    requester: live.requester,
    colleague: live.colleague,
    requesterShift: live.requesterShift,
    colleagueShift: live.colleagueShift,
  });

  if (!liveEligibility.eligible) {
    return { ok: false, message: liveEligibility.message };
  }

  // Ensure live shifts have not drifted materially from the request snapshot
  const snapshotRequesterSummary = String(meta.requesterShiftSummary ?? "");
  const snapshotColleagueSummary = String(meta.colleagueShiftSummary ?? "");
  if (
    (snapshotRequesterSummary && live.requesterShift.summary !== snapshotRequesterSummary) ||
    (snapshotColleagueSummary && live.colleagueShift.summary !== snapshotColleagueSummary)
  ) {
    return {
      ok: false,
      message: `Schedules on ${dateLabel} changed after this request was sent. Please submit a new request for the updated hours.`,
    };
  }

  const requesterName = staffLabel(live.requester, requesterNameSnapshot);
  const colleagueName = staffLabel(live.colleague, colleagueNameSnapshot);

  // Verify active bookings still fit inside resulting shifts
  const requesterTargetShift =
    requestKind === "coverage"
      ? { isWorking: false, startTime: null, endTime: null, endsNextDay: false }
      : live.colleagueShift;
  const requesterBookingCheck = validateBookingsForResultingShift({
    staffId: live.requester.id,
    staffName: requesterName,
    bookings: live.bookings,
    resultingShift: requesterTargetShift,
    dateLabel,
  });
  if (!requesterBookingCheck.ok) {
    return { ok: false, message: requesterBookingCheck.message };
  }

  if (requestKind === "swap") {
    const colleagueBookingCheck = validateBookingsForResultingShift({
      staffId: live.colleague.id,
      staffName: colleagueName,
      bookings: live.bookings,
      resultingShift: live.requesterShift,
      dateLabel,
    });
    if (!colleagueBookingCheck.ok) {
      return { ok: false, message: colleagueBookingCheck.message };
    }
  }

  let overrideUpserts;
  try {
    overrideUpserts = buildOverrideUpsertRowsForAcceptedRequest({
      requestKind,
      targetDate,
      acceptedByStaffId: actor.id,
      requesterStaffId,
      requesterName,
      requesterShift: live.requesterShift,
      colleagueStaffId,
      colleagueName,
      colleagueShift: live.colleagueShift,
    });
  } catch (err) {
    logError("shift_coordination.override_build_failed", { notificationId, targetDate, err });
    return {
      ok: false,
      message: "Shift hours could not be validated for override creation.",
    };
  }

  const requesterTarget = resolveNotificationWorkspaceAndHref(live.requester, targetDate);
  const newRequesterScheduleText =
    requestKind === "coverage"
      ? `Day Off (Covered by ${colleagueName})`
      : live.colleagueShift.summary;
  const requesterNotifTitle = `${requestKind === "coverage" ? "Coverage" : "Shift Swap"} Confirmed for ${dateLabel}!`;
  const requesterNotifBody = `${colleagueName} accepted your ${requestKind === "coverage" ? "coverage" : "shift swap"} request for ${dateLabel}. Your schedule is now: ${newRequesterScheduleText}.`;
  const requesterNotifDedupeKey = `shift-swap-accepted:${requestId}:${requesterStaffId}`;
  const crmNotifTitle = `Temporary ${requestKind === "coverage" ? "Coverage" : "Shift Swap"} — ${dateLabel}`;
  const crmNotifBody =
    requestKind === "coverage"
      ? `${colleagueName} is covering ${requesterName}'s ${live.requesterShift.summary} shift on ${dateLabel}.`
      : `${colleagueName} (${live.requesterShift.summary}) and ${requesterName} (${live.colleagueShift.summary}) swapped shifts for ${dateLabel}.`;
  const crmNotifDedupeKey = `crm-shift-swap-log:${requestId}`;
  const crmNotifMeta = {
    notificationKind: "crm_shift_audit",
    requestId,
    requestKind,
    coordinationKind: requestKind,
    targetDate,
    requesterStaffId,
    requesterName,
    colleagueStaffId,
    colleagueName,
    outcome: "accepted",
  };

  // Prefer single-transaction DB RPC (`accept_shift_coordination_request`) when deployed
  const requesterOverrideRow = overrideUpserts.find((r) => r.staff_id === requesterStaffId) ?? overrideUpserts[0]!;
  const colleagueOverrideRow = overrideUpserts.find((r) => r.staff_id === colleagueStaffId) ?? overrideUpserts[1]!;
  const shiftRpc = getShiftCoordinationRpc(admin);
  let completedAtomicallyViaRpc = false;

  if (shiftRpc) {
    const { data: rpcData, error: rpcError } = await shiftRpc(
      "accept_shift_coordination_request",
      {
        p_actor_staff_id: actor.id,
        p_requester_override: requesterOverrideRow,
        p_colleague_override: colleagueOverrideRow,
        p_request_id: requestId,
        p_notification_id: notification.id,
        p_requester_notification: {
          targetWorkspace: requesterTarget.targetWorkspace,
          title: requesterNotifTitle,
          body: requesterNotifBody,
          actionHref: requesterTarget.actionHref,
          dedupeKey: requesterNotifDedupeKey,
          metadata: { ...meta, requestId, requestKind, outcome: "accepted" },
        },
        p_crm_notification: {
          title: crmNotifTitle,
          body: crmNotifBody,
          actionHref: "/crm/schedule?tab=assistance",
          dedupeKey: crmNotifDedupeKey,
          metadata: crmNotifMeta,
        },
      }
    );

    const errCode = (rpcError as { code?: string } | null)?.code;
    const isMissingFn =
      errCode === "PGRST202" ||
      errCode === "42883" ||
      Boolean(rpcError?.message?.includes("accept_shift_coordination_request"));

    if (!isMissingFn) {
      if (rpcError) {
        logError("shift_coordination.accept_rpc_failed", {
          notificationId: notification.id,
          requestId,
          targetDate,
          error: rpcError,
        });
        return {
          ok: false,
          message: "Could not update schedule overrides cleanly. No shifts were changed. Please try again.",
        };
      }

      const payload = (rpcData ?? {}) as {
        ok?: boolean;
        code?: string;
        message?: string;
        requester_notification_id?: string | null;
        crm_notification_id?: string | null;
      };
      if (payload.ok) {
        completedAtomicallyViaRpc = true;
        if (typeof dispatchPushForNotificationIds === "function") {
          void dispatchPushForNotificationIds([
            payload.requester_notification_id,
            payload.crm_notification_id,
          ]).catch(() => undefined);
        }
      } else if (payload.code !== "NOT_FOUND") {
        // Authoritative conflict / expired / race rejection — never fall back to legacy path
        return {
          ok: false,
          message: payload.message || "This shift request was already handled by another action.",
        };
      }
    }
  }

  if (!completedAtomicallyViaRpc) {
    // Fallback compatibility path (un-migrated DB / unit-test mocks without `.rpc`)
    const nowIso = new Date().toISOString();
    const previousStatus = notification.status as "unread" | "read";
    const { data: claimed, error: claimError } = await admin
      .from("workspace_notifications")
      .update({
        status: "resolved",
        resolved_at: nowIso,
        requires_action: false,
        metadata: {
          ...meta,
          requestId,
          requestKind,
          outcome: "accepted",
          acceptedByStaffId: actor.id,
          acceptedAt: nowIso,
        },
      })
      .eq("id", notification.id)
      .in("status", ["unread", "read"])
      .select("id")
      .maybeSingle();

    if (claimError || !claimed) {
      return {
        ok: false,
        message: "This shift request was already handled by another action.",
      };
    }

    // Single-statement atomic batch upsert on UNIQUE(staff_id, override_date) — NO delete-before-insert!
    const { error: upsertError } = await admin
      .from("schedule_overrides")
      .upsert(overrideUpserts, { onConflict: "staff_id,override_date" });

    if (upsertError) {
      await admin
        .from("workspace_notifications")
        .update({
          status: previousStatus,
          resolved_at: null,
          requires_action: true,
          metadata: notification.metadata,
        })
        .eq("id", notification.id);

      logError("shift_coordination.override_upsert_failed", {
        notificationId: notification.id,
        targetDate,
        error: upsertError,
      });
      return {
        ok: false,
        message: "Could not update schedule overrides cleanly. No shifts were changed. Please try again.",
      };
    }

    try {
      const { data: otherOpen } = await admin
        .from("workspace_notifications")
        .select("id, metadata, actor_staff_id, recipient_staff_id")
        .eq("branch_id", actor.branch_id)
        .eq("type", "shift_swap_request")
        .in("status", ["unread", "read"])
        .neq("id", notification.id);

      const supersedeIds: string[] = [];
      for (const candidate of otherOpen ?? []) {
        const cm = asMeta(candidate.metadata);
        if (String(cm.targetDate ?? "") !== targetDate) continue;
        const cReq = String(cm.requesterStaffId ?? candidate.actor_staff_id ?? "");
        const cCol = String(cm.colleagueStaffId ?? candidate.recipient_staff_id ?? "");
        if (
          cReq === requesterStaffId ||
          cReq === colleagueStaffId ||
          cCol === requesterStaffId ||
          cCol === colleagueStaffId
        ) {
          supersedeIds.push(candidate.id);
        }
      }
      if (supersedeIds.length > 0) {
        await admin
          .from("workspace_notifications")
          .update({
            status: "resolved",
            resolved_at: nowIso,
            requires_action: false,
          })
          .in("id", supersedeIds);
      }
    } catch {
      // Non-fatal cleanup
    }

    await createOrUpdateNotification({
      branchId: actor.branch_id,
      targetWorkspace: requesterTarget.targetWorkspace,
      recipientStaffId: requesterStaffId,
      actorStaffId: actor.id,
      type: "shift_swap_accepted",
      title: requesterNotifTitle,
      body: requesterNotifBody,
      entityType: "schedule",
      entityId: requestId,
      actionHref: requesterTarget.actionHref,
      priority: "high",
      requiresAction: false,
      dedupeKey: requesterNotifDedupeKey,
      metadata: { ...meta, requestId, requestKind, outcome: "accepted" },
    });

    await createOrUpdateNotification({
      branchId: actor.branch_id,
      targetWorkspace: "crm",
      actorStaffId: actor.id,
      type: "schedule_suggestion_approved",
      title: crmNotifTitle,
      body: crmNotifBody,
      entityType: "schedule",
      entityId: requestId,
      actionHref: "/crm/schedule?tab=assistance",
      priority: "normal",
      requiresAction: false,
      dedupeKey: crmNotifDedupeKey,
      metadata: crmNotifMeta,
    });
  }

  scheduleBranchOptimizationReevaluation({
    branchId: actor.branch_id,
    date: targetDate,
    reason: requestKind === "coverage" ? "shift_coverage_accepted" : "shift_swap_accepted",
    actorStaffId: actor.id,
  });

  revalidateShiftCoordinationPaths();
  return {
    ok: true,
    message:
      requestKind === "coverage"
        ? `Coverage confirmed for ${dateLabel}! Attendance QR is updated for both of you.`
        : `Shift swap confirmed for ${dateLabel}! Attendance QR is updated for both of you.`,
  };
}

function formatRoleLabel(systemRole: string, staffType: string | null): string {
  const raw = (staffType || systemRole || "staff").toLowerCase();
  return raw
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export async function loadCrmShiftCoordinationSnapshot(
  branchId: string
): Promise<CrmShiftCoordinationSnapshot> {
  const admin = createAdminClient();
  const todayYmd = getManilaTodayYmd();

  const [staffRes, notificationsRes] = await Promise.all([
    admin
      .from("staff")
      .select("id, full_name, nickname, branch_id, staff_type, system_role, is_active, archived_at, merged_into_staff_id")
      .eq("branch_id", branchId)
      .eq("is_active", true)
      .order("full_name", { ascending: true }),
    admin
      .from("workspace_notifications")
      .select("id, type, title, body, entity_id, recipient_staff_id, actor_staff_id, created_at, resolved_at, metadata, status")
      .eq("branch_id", branchId)
      .eq("type", "shift_swap_request")
      .order("created_at", { ascending: false })
      .limit(120),
  ]);

  const activeStaff = ((staffRes.data ?? []) as StaffMemberRow[]).filter((s) => {
    if (s.archived_at || s.merged_into_staff_id) return false;
    const r = (s.system_role || "").toLowerCase();
    return (
      r !== "owner" &&
      r !== "super_admin" &&
      r !== "manager" &&
      r !== "assistant_manager" &&
      r !== "store_manager"
    );
  });
  const staffMap = new Map(activeStaff.map((s) => [s.id, s]));

  const items: CrmShiftCoordinationItem[] = (notificationsRes.data ?? []).map((row) => {
    const meta = asMeta(row.metadata);
    const targetDate = String(meta.targetDate ?? "");
    const requesterStaffId = String(meta.requesterStaffId ?? row.actor_staff_id ?? "");
    const colleagueStaffId = String(meta.colleagueStaffId ?? row.recipient_staff_id ?? "");
    const requester = staffMap.get(requesterStaffId);
    const colleague = staffMap.get(colleagueStaffId);
    const requestKind = extractRequestKindFromMetaOrNote(
      meta,
      typeof meta.note === "string" ? meta.note : null
    );
    const lifecycleStatus = deriveShiftRequestLifecycleStatus({
      type: row.type,
      status: row.status,
      metadata: meta,
      targetDate: targetDate || null,
      todayYmd,
    });

    return {
      notificationId: row.id,
      requestId: extractRequestUuid(row, meta),
      requestKind,
      lifecycleStatus,
      initiatorMode: meta.initiatorMode === "crm_assisted" ? "crm_assisted" : "staff",
      crmCoordinatorName:
        typeof meta.crmCoordinatorName === "string" ? meta.crmCoordinatorName : null,
      targetDate,
      requesterStaffId,
      requesterName: String(meta.requesterName ?? staffLabel(requester, "Staff member")),
      requesterRoleLabel: requester ? formatRoleLabel(requester.system_role, requester.staff_type) : "Staff",
      colleagueStaffId,
      colleagueName: String(meta.colleagueName ?? staffLabel(colleague, "Colleague")),
      colleagueRoleLabel: colleague ? formatRoleLabel(colleague.system_role, colleague.staff_type) : "Staff",
      requesterShiftSummary: String(meta.requesterShiftSummary ?? "Shift"),
      colleagueShiftSummary: String(meta.colleagueShiftSummary ?? "Day Off"),
      note: stripLegacyRequestKindPrefix(typeof meta.note === "string" ? meta.note : null),
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
    };
  });

  return {
    branchId,
    todayYmd,
    staff: activeStaff.map((s) => ({
      id: s.id,
      fullName: staffLabel(s),
      staffType: s.staff_type,
      systemRole: s.system_role,
      roleLabel: formatRoleLabel(s.system_role, s.staff_type),
    })),
    items,
  };
}

export async function cancelShiftRequestAsCrm(params: {
  branchId: string;
  actorStaffId: string | null;
  actorName: string;
  notificationId: string;
  reason?: string;
}): Promise<{ ok: boolean; message: string }> {
  const admin = createAdminClient();
  const { data: notification } = await admin
    .from("workspace_notifications")
    .select("*")
    .eq("id", params.notificationId)
    .eq("branch_id", params.branchId)
    .eq("type", "shift_swap_request")
    .in("status", ["unread", "read"])
    .maybeSingle();

  if (!notification) {
    return { ok: false, message: "This shift request is already resolved or does not belong to your branch." };
  }

  const meta = asMeta(notification.metadata);
  const targetDate = String(meta.targetDate ?? "");
  const dateLabel = String(meta.dateLabel ?? formatManilaDateLabel(targetDate));
  const requesterStaffId = String(meta.requesterStaffId ?? notification.actor_staff_id ?? "");
  const colleagueStaffId = String(meta.colleagueStaffId ?? notification.recipient_staff_id ?? "");
  const requestKind = extractRequestKindFromMetaOrNote(
    meta,
    typeof meta.note === "string" ? meta.note : null
  );
  const requestId = extractRequestUuid(notification, meta);
  const nowIso = new Date().toISOString();
  const shiftRpc = getShiftCoordinationRpc(admin);
  let resolvedViaRpc = false;

  if (shiftRpc) {
    const { data: rpcData, error: rpcError } = await shiftRpc(
      "resolve_shift_coordination_request_atomic",
      {
        p_actor_staff_id: params.actorStaffId,
        p_resolution: "cancelled",
        p_request_id: requestId,
        p_notification_id: notification.id,
        p_branch_id: params.branchId,
        p_cancel_reason: params.reason?.trim() || null,
        p_metadata_patch: {
          cancelledByCrm: true,
          cancelledByName: params.actorName,
          cancelReason: params.reason?.trim() || null,
          resolvedAt: nowIso,
        },
      }
    );

    const errCode = (rpcError as { code?: string } | null)?.code;
    const isMissingFn =
      errCode === "PGRST202" ||
      errCode === "42883" ||
      Boolean(rpcError?.message?.includes("resolve_shift_coordination_request_atomic"));
    const payload = (rpcData ?? {}) as { ok?: boolean; code?: string; message?: string };

    if (!isMissingFn && !rpcError) {
      if (payload.ok) {
        resolvedViaRpc = true;
      } else if (payload.code !== "NOT_FOUND") {
        return { ok: false, message: payload.message || "This shift request was already updated." };
      }
    }
  }

  if (!resolvedViaRpc) {
    const { data: updated } = await admin
      .from("workspace_notifications")
      .update({
        status: "resolved",
        resolved_at: nowIso,
        requires_action: false,
        metadata: {
          ...meta,
          outcome: "cancelled",
          cancelledByCrm: true,
          cancelledByName: params.actorName,
          cancelReason: params.reason?.trim() || null,
          resolvedAt: nowIso,
        },
      })
      .eq("id", notification.id)
      .in("status", ["unread", "read"])
      .select("id")
      .maybeSingle();

    if (!updated) {
      return { ok: false, message: "This shift request was already updated." };
    }
  }

  const peerIds = [requesterStaffId, colleagueStaffId].filter(Boolean);
  const { data: peerRows } = await admin
    .from("staff")
    .select("id, full_name, nickname, branch_id, system_role, staff_type, is_active")
    .in("id", peerIds);
  const peerList = (peerRows ?? []) as StaffMemberRow[];
  const requesterRow = peerList.find((s) => s.id === requesterStaffId);
  const colleagueRow = peerList.find((s) => s.id === colleagueStaffId);
  const kindWord = requestKind === "coverage" ? "Coverage" : "Shift Swap";
  const reasonSuffix = params.reason?.trim() ? ` Reason: ${params.reason.trim()}` : "";

  for (const recipient of [requesterRow, colleagueRow]) {
    if (!recipient) continue;
    const target = resolveNotificationWorkspaceAndHref(recipient, targetDate);
    await createOrUpdateNotification({
      branchId: params.branchId,
      targetWorkspace: target.targetWorkspace,
      recipientStaffId: recipient.id,
      actorStaffId: params.actorStaffId,
      type: "shift_swap_declined",
      title: `${kindWord} Cancelled by CRM — ${dateLabel}`,
      body: `${params.actorName} cancelled the pending ${kindWord.toLowerCase()} request for ${dateLabel}.${reasonSuffix}`,
      entityType: "schedule",
      entityId: requestId,
      actionHref: target.actionHref,
      priority: "normal",
      requiresAction: false,
      dedupeKey: `shift-swap-crm-cancelled:${requestId}:${recipient.id}`,
      metadata: { ...meta, requestId, requestKind, outcome: "cancelled" },
    });
  }

  revalidateShiftCoordinationPaths();
  return { ok: true, message: `${kindWord} request cancelled.` };
}
