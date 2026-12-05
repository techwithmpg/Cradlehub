import { staffNotificationWorkspace } from "@/lib/staff-pwa/notice-policy";
import { bookingBlocksAvailability } from "@/lib/bookings/hold-status";
import { getScheduleWindowAbsoluteRange } from "@/lib/schedule/schedule-coverage";
import {
  resolveScheduleForStaffDay,
  type ResolvedStaffSchedule,
} from "@/lib/schedule/resolve-staff-schedule";
import { timeToMinutes } from "@/lib/utils/time-format";
import type { NotificationWorkspace } from "@/lib/notifications/types";

export type ShiftRequestKind = "swap" | "coverage";

export type ShiftRequestInitiatorMode = "staff" | "crm_assisted";

export type ShiftRequestLifecycleStatus =
  | "awaiting_colleague"
  | "accepted"
  | "declined"
  | "cancelled"
  | "expired";

export type SummarizedShift = {
  isWorking: boolean;
  windowsCount: number;
  summary: string;
  startTime: string | null;
  endTime: string | null;
  shiftType: string | null;
  endsNextDay: boolean;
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

export type ShiftEligiblePeer = {
  id: string;
  full_name: string;
  nickname?: string | null;
  branch_id?: string | null;
  system_role: string;
  staff_type: string | null;
  is_active?: boolean;
  archived_at?: string | null;
  merged_into_staff_id?: string | null;
};

export type ActiveDateBookingRow = {
  id?: string;
  staff_id: string | null;
  booking_date: string;
  start_time: string | null;
  end_time: string | null;
  status?: string | null;
  hold_expires_at?: string | null;
};

export type ShiftCoordinationEligibility =
  | {
      eligible: true;
      reasonCode: null;
      message: null;
    }
  | {
      eligible: false;
      reasonCode:
        | "invalid_date"
        | "past_date"
        | "beyond_horizon"
        | "same_person"
        | "branch_mismatch"
        | "ineligible_peer"
        | "split_shift_unsupported"
        | "both_off"
        | "identical_shifts"
        | "coverage_requester_off"
        | "coverage_colleague_busy";
      message: string;
    };

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_GROUPED_SHIFT_REQUEST_DATES = 14;
export const MAX_SHIFT_REQUEST_HORIZON_DAYS = 60;

export function parseIsoDateParts(value: string): [number, number, number] | null {
  if (!ISO_DATE_RE.test(value)) return null;
  const parts = value.split("-").map(Number);
  if (parts.length !== 3) return null;
  return [parts[0]!, parts[1]!, parts[2]!];
}

export function isValidIsoCalendarDate(value: string): boolean {
  const parts = parseIsoDateParts(value);
  if (!parts) return false;
  const [y, m, d] = parts;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function addDaysIsoDate(ymd: string, days: number): string {
  const parts = parseIsoDateParts(ymd);
  if (!parts) return ymd;
  const [y, m, d] = parts;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function getManilaTodayYmd(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "Asia/Manila",
  }).format(now);
}

export function formatManilaDateLabel(ymd: string): string {
  if (!isValidIsoCalendarDate(ymd)) return ymd;
  return new Date(`${ymd}T12:00:00+08:00`).toLocaleDateString("en-PH", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "Asia/Manila",
  });
}

export function normalizeTimeHhMm(time: string | null | undefined): string | null {
  if (!time) return null;
  const match = /^(\d{1,2}):(\d{2})/.exec(time.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function formatTime12h(time: string | null | undefined): string {
  const norm = normalizeTimeHhMm(time);
  if (!norm) return "";
  const [hStr = "0", mStr = "00"] = norm.split(":");
  const h = Number(hStr);
  const suffix = h >= 12 ? "PM" : "AM";
  const hr12 = h > 12 ? h - 12 : h === 0 ? 12 : h;
  return `${hr12}:${mStr} ${suffix}`;
}

export function resolveEndsNextDay(
  startTime: string | null | undefined,
  endTime: string | null | undefined,
  explicitEndsNextDay?: boolean | null
): boolean {
  if (typeof explicitEndsNextDay === "boolean") return explicitEndsNextDay;
  const startMin = timeToMinutes(startTime ?? "");
  const endMin = timeToMinutes(endTime ?? "");
  if (startMin === null || endMin === null) return false;
  return endMin <= startMin;
}

export function summarizeResolvedSchedule(
  resolved: ResolvedStaffSchedule | ReturnType<typeof resolveScheduleForStaffDay>
): SummarizedShift {
  if (!resolved.isWorking || resolved.isDayOff || resolved.windows.length === 0) {
    return {
      isWorking: false,
      windowsCount: 0,
      summary: "Day Off",
      startTime: null,
      endTime: null,
      shiftType: null,
      endsNextDay: false,
    };
  }
  const first = resolved.windows[0]!;
  const last = resolved.windows[resolved.windows.length - 1]!;
  const startTime = normalizeTimeHhMm(first.startTime);
  const endTime = normalizeTimeHhMm(last.endTime);
  const endsNextDay = resolveEndsNextDay(startTime, endTime, last.endsNextDay);
  const splitLabel =
    resolved.windows.length > 1
      ? resolved.windows
          .map((w) => `${formatTime12h(w.startTime)}–${formatTime12h(w.endTime)}`)
          .join(" & ")
      : `${formatTime12h(startTime)} – ${formatTime12h(endTime)}${endsNextDay ? " (+1d)" : ""}`;

  return {
    isWorking: true,
    windowsCount: resolved.windows.length,
    summary: splitLabel,
    startTime,
    endTime,
    shiftType: first.shiftType ?? "single",
    endsNextDay,
  };
}

export function areShiftsEquivalent(
  a: Pick<SummarizedShift, "isWorking" | "windowsCount" | "startTime" | "endTime" | "endsNextDay">,
  b: Pick<SummarizedShift, "isWorking" | "windowsCount" | "startTime" | "endTime" | "endsNextDay">
): boolean {
  if (!a.isWorking && !b.isWorking) return true;
  if (a.isWorking !== b.isWorking) return false;
  if (a.windowsCount > 1 || b.windowsCount > 1) return false;
  const startA = normalizeTimeHhMm(a.startTime);
  const endA = normalizeTimeHhMm(a.endTime);
  const startB = normalizeTimeHhMm(b.startTime);
  const endB = normalizeTimeHhMm(b.endTime);
  if (!startA || !endA || !startB || !endB) return false;
  return (
    startA === startB &&
    endA === endB &&
    resolveEndsNextDay(startA, endA, a.endsNextDay) === resolveEndsNextDay(startB, endB, b.endsNextDay)
  );
}

const NON_PEER_MANAGERIAL_ROLES = new Set([
  "owner",
  "super_admin",
  "manager",
  "assistant_manager",
  "store_manager",
]);

export function checkPeerRoleEligibility(
  actor: Pick<ShiftEligiblePeer, "id" | "system_role" | "staff_type" | "is_active" | "archived_at" | "merged_into_staff_id">,
  peer: Pick<ShiftEligiblePeer, "id" | "system_role" | "staff_type" | "is_active" | "archived_at" | "merged_into_staff_id">
): boolean {
  if (peer.id === actor.id) return false;
  if (actor.is_active === false || actor.archived_at || actor.merged_into_staff_id) return false;
  if (peer.is_active === false || peer.archived_at || peer.merged_into_staff_id) return false;
  const actorRole = (actor.system_role || "").trim().toLowerCase();
  const peerRole = (peer.system_role || "").trim().toLowerCase();
  if (NON_PEER_MANAGERIAL_ROLES.has(actorRole) || NON_PEER_MANAGERIAL_ROLES.has(peerRole)) {
    return false;
  }
  if (actor.staff_type && peer.staff_type) {
    return actor.staff_type.toLowerCase() === peer.staff_type.toLowerCase();
  }
  return peerRole === actorRole;
}

export function evaluateShiftCoordinationPair(params: {
  requestKind: ShiftRequestKind;
  targetDate: string;
  todayYmd: string;
  requester: ShiftEligiblePeer;
  colleague: ShiftEligiblePeer;
  requesterShift: SummarizedShift;
  colleagueShift: SummarizedShift;
  requesterLabel?: string;
  colleagueLabel?: string;
}): ShiftCoordinationEligibility {
  const { requestKind, targetDate, todayYmd, requester, colleague, requesterShift, colleagueShift } = params;
  const requesterName = params.requesterLabel ?? (requester.nickname || requester.full_name || "Requester");
  const colleagueName = params.colleagueLabel ?? (colleague.nickname || colleague.full_name || "Colleague");

  if (!isValidIsoCalendarDate(targetDate)) {
    return {
      eligible: false,
      reasonCode: "invalid_date",
      message: "Invalid calendar date.",
    };
  }
  if (targetDate < todayYmd) {
    return {
      eligible: false,
      reasonCode: "past_date",
      message: "Cannot request shifts for past dates.",
    };
  }
  const maxHorizonYmd = addDaysIsoDate(todayYmd, MAX_SHIFT_REQUEST_HORIZON_DAYS);
  if (targetDate > maxHorizonYmd) {
    return {
      eligible: false,
      reasonCode: "beyond_horizon",
      message: `Shift requests can only be scheduled up to ${MAX_SHIFT_REQUEST_HORIZON_DAYS} days ahead.`,
    };
  }
  if (requester.id === colleague.id) {
    return {
      eligible: false,
      reasonCode: "same_person",
      message: "Choose a different colleague for this request.",
    };
  }
  if (requester.branch_id && colleague.branch_id && requester.branch_id !== colleague.branch_id) {
    return {
      eligible: false,
      reasonCode: "branch_mismatch",
      message: "Both colleagues must belong to the same branch.",
    };
  }
  if (!checkPeerRoleEligibility(requester, colleague)) {
    return {
      eligible: false,
      reasonCode: "ineligible_peer",
      message: `${colleagueName} is not in an eligible peer role for this request.`,
    };
  }
  if (requesterShift.windowsCount > 1 || colleagueShift.windowsCount > 1) {
    return {
      eligible: false,
      reasonCode: "split_shift_unsupported",
      message: "Split shifts with multiple shift windows on this date require CRM Schedule coordination.",
    };
  }

  if (requestKind === "coverage") {
    if (!requesterShift.isWorking) {
      return {
        eligible: false,
        reasonCode: "coverage_requester_off",
        message: `${requesterName} does not have a scheduled working shift to cover on ${formatManilaDateLabel(targetDate)}.`,
      };
    }
    if (colleagueShift.isWorking) {
      return {
        eligible: false,
        reasonCode: "coverage_colleague_busy",
        message: `${colleagueName} already works (${colleagueShift.summary}) on ${formatManilaDateLabel(targetDate)}. Use Shift Swap to exchange shifts, or pick an off-duty colleague for Coverage.`,
      };
    }
    return { eligible: true, reasonCode: null, message: null };
  }

  // Shift Swap semantics
  if (!requesterShift.isWorking && !colleagueShift.isWorking) {
    return {
      eligible: false,
      reasonCode: "both_off",
      message: "Both staff members are off on this date. At least one person must have a scheduled shift.",
    };
  }

  if (requesterShift.isWorking && colleagueShift.isWorking && areShiftsEquivalent(requesterShift, colleagueShift)) {
    return {
      eligible: false,
      reasonCode: "identical_shifts",
      message: `Both shifts have identical hours (${requesterShift.summary}). Pick a colleague on a different shift or an off day.`,
    };
  }

  return { eligible: true, reasonCode: null, message: null };
}

export function validateBookingsForResultingShift(params: {
  staffId: string;
  staffName: string;
  bookings: readonly ActiveDateBookingRow[];
  resultingShift: Pick<SummarizedShift, "isWorking" | "startTime" | "endTime" | "endsNextDay">;
  dateLabel: string;
}): { ok: true } | { ok: false; message: string } {
  const activeBookings = params.bookings.filter(
    (b) => b.staff_id === params.staffId && bookingBlocksAvailability(b)
  );
  if (activeBookings.length === 0) {
    return { ok: true };
  }

  if (!params.resultingShift.isWorking) {
    const first = activeBookings[0]!;
    const timeLabel = first.start_time ? ` starting ${formatTime12h(first.start_time)}` : "";
    return {
      ok: false,
      message: `${params.staffName} already has ${activeBookings.length} active booking${activeBookings.length > 1 ? "s" : ""} on ${params.dateLabel}${timeLabel}. Reassign bookings in CRM before applying this schedule change.`,
    };
  }

  const startTime = normalizeTimeHhMm(params.resultingShift.startTime);
  const endTime = normalizeTimeHhMm(params.resultingShift.endTime);
  if (!startTime || !endTime) {
    return {
      ok: false,
      message: `Updated shift window for ${params.staffName} is incomplete.`,
    };
  }

  const shiftRange = getScheduleWindowAbsoluteRange({
    startTime,
    endTime,
    endsNextDay: params.resultingShift.endsNextDay,
  });
  if (!shiftRange) {
    return {
      ok: false,
      message: `Updated shift window for ${params.staffName} is invalid.`,
    };
  }

  for (const booking of activeBookings) {
    const bStart = normalizeTimeHhMm(booking.start_time);
    const bEnd = normalizeTimeHhMm(booking.end_time);
    if (!bStart || !bEnd) {
      return {
        ok: false,
        message: `${params.staffName} has an active booking with unverified hours on ${params.dateLabel}. Coordinate with CRM first.`,
      };
    }
    const bookingRange = getScheduleWindowAbsoluteRange({
      startTime: bStart,
      endTime: bEnd,
    });
    if (!bookingRange) {
      return {
        ok: false,
        message: `${params.staffName} has an active booking on ${params.dateLabel} that cannot be verified against the new shift.`,
      };
    }

    const fitsPrimary =
      bookingRange.start >= shiftRange.start && bookingRange.end <= shiftRange.end;
    const fitsAfterMidnight =
      bookingRange.start + 24 * 60 >= shiftRange.start &&
      bookingRange.end + 24 * 60 <= shiftRange.end;

    if (!fitsPrimary && !fitsAfterMidnight) {
      return {
        ok: false,
        message: `${params.staffName} has an active booking (${formatTime12h(bStart)} – ${formatTime12h(bEnd)}) outside the replacement shift on ${params.dateLabel}.`,
      };
    }
  }

  return { ok: true };
}

export type ScheduleOverrideUpsertPayload = {
  staff_id: string;
  override_date: string;
  is_day_off: boolean;
  start_time: string | null;
  end_time: string | null;
  shift_type: string | null;
  ends_next_day: boolean;
  reason: string;
  created_by: string;
};

function toWorkingOverrideRow(params: {
  staffId: string;
  targetDate: string;
  shift: Pick<SummarizedShift, "startTime" | "endTime" | "shiftType" | "endsNextDay">;
  reason: string;
  createdBy: string;
}): ScheduleOverrideUpsertPayload {
  const start = normalizeTimeHhMm(params.shift.startTime);
  const end = normalizeTimeHhMm(params.shift.endTime);
  if (!start || !end || start === end) {
    throw new Error("Invalid shift hours for schedule override.");
  }
  const endsNextDay = resolveEndsNextDay(start, end, params.shift.endsNextDay);
  return {
    staff_id: params.staffId,
    override_date: params.targetDate,
    is_day_off: false,
    start_time: start,
    end_time: end,
    shift_type: params.shift.shiftType ?? "single",
    ends_next_day: endsNextDay,
    reason: params.reason,
    created_by: params.createdBy,
  };
}

export function buildOverrideUpsertRowsForAcceptedRequest(params: {
  requestKind: ShiftRequestKind;
  targetDate: string;
  acceptedByStaffId: string;
  requesterStaffId: string;
  requesterName: string;
  requesterShift: SummarizedShift;
  colleagueStaffId: string;
  colleagueName: string;
  colleagueShift: SummarizedShift;
}): ScheduleOverrideUpsertPayload[] {
  const {
    requestKind,
    targetDate,
    acceptedByStaffId,
    requesterStaffId,
    requesterName,
    requesterShift,
    colleagueStaffId,
    colleagueName,
    colleagueShift,
  } = params;

  if (requestKind === "coverage") {
    // Explicit one-way coverage: requester takes Day Off; colleague covers requester's shift.
    return [
      {
        staff_id: requesterStaffId,
        override_date: targetDate,
        is_day_off: true,
        start_time: null,
        end_time: null,
        shift_type: null,
        ends_next_day: false,
        reason: `Temporary Coverage: Covered by ${colleagueName}`,
        created_by: acceptedByStaffId,
      },
      toWorkingOverrideRow({
        staffId: colleagueStaffId,
        targetDate,
        shift: requesterShift,
        reason: `Temporary Coverage: Covering for ${requesterName} (${requesterShift.summary})`,
        createdBy: acceptedByStaffId,
      }),
    ];
  }

  // Shift Swap: reciprocal exchange between both parties.
  const requesterRow: ScheduleOverrideUpsertPayload = colleagueShift.isWorking
    ? toWorkingOverrideRow({
        staffId: requesterStaffId,
        targetDate,
        shift: colleagueShift,
        reason: `Temporary Shift Swap with ${colleagueName} (${colleagueShift.summary})`,
        createdBy: acceptedByStaffId,
      })
    : {
        staff_id: requesterStaffId,
        override_date: targetDate,
        is_day_off: true,
        start_time: null,
        end_time: null,
        shift_type: null,
        ends_next_day: false,
        reason: `Temporary Shift Swap: Covered by ${colleagueName}`,
        created_by: acceptedByStaffId,
      };

  const colleagueRow: ScheduleOverrideUpsertPayload = requesterShift.isWorking
    ? toWorkingOverrideRow({
        staffId: colleagueStaffId,
        targetDate,
        shift: requesterShift,
        reason: `Temporary Shift Swap: Covering for ${requesterName} (${requesterShift.summary})`,
        createdBy: acceptedByStaffId,
      })
    : {
        staff_id: colleagueStaffId,
        override_date: targetDate,
        is_day_off: true,
        start_time: null,
        end_time: null,
        shift_type: null,
        ends_next_day: false,
        reason: `Temporary Shift Swap with ${requesterName} (Day Off)`,
        created_by: acceptedByStaffId,
      };

  return [requesterRow, colleagueRow];
}

export function resolveNotificationWorkspaceAndHref(
  recipient: { system_role: string; staff_type?: string | null },
  targetDate: string
): { targetWorkspace: NotificationWorkspace; actionHref: string } {
  const workspace = staffNotificationWorkspace(recipient);
  if (workspace === "driver") {
    return { targetWorkspace: "driver", actionHref: "/driver" };
  }
  if (workspace === "utility") {
    return { targetWorkspace: "utility", actionHref: "/utility" };
  }
  if (workspace === "crm") {
    return { targetWorkspace: "crm", actionHref: "/crm/schedule?tab=assistance" };
  }
  return {
    targetWorkspace: "staff",
    actionHref: `/staff-portal/schedule?weekStart=${targetDate}`,
  };
}

export function extractRequestKindFromMetaOrNote(
  meta: Record<string, unknown>,
  note?: string | null
): ShiftRequestKind {
  if (meta.requestKind === "coverage" || meta.coordinationKind === "coverage") {
    return "coverage";
  }
  if (meta.requestKind === "swap" || meta.coordinationKind === "swap") {
    return "swap";
  }
  if (typeof note === "string" && note.trim().toLowerCase().startsWith("[coverage")) {
    return "coverage";
  }
  return "swap";
}

export function stripLegacyRequestKindPrefix(note: string | null | undefined): string | null {
  if (!note) return null;
  const cleaned = note.replace(/^\[(Coverage request|Shift swap)\]\s*/i, "").trim();
  return cleaned || null;
}

export function deriveShiftRequestLifecycleStatus(params: {
  type: string;
  status: string;
  metadata?: Record<string, unknown>;
  targetDate?: string | null;
  todayYmd: string;
}): ShiftRequestLifecycleStatus {
  const outcome = typeof params.metadata?.outcome === "string" ? params.metadata.outcome : null;
  if (params.type === "shift_swap_accepted" || outcome === "accepted") return "accepted";
  if (params.type === "shift_swap_declined" || outcome === "declined") return "declined";
  if (outcome === "cancelled" || outcome === "superseded") return "cancelled";
  if (outcome === "expired") return "expired";
  if (params.status === "unread" || params.status === "read") {
    if (params.targetDate && params.targetDate < params.todayYmd) {
      return "expired";
    }
    return "awaiting_colleague";
  }
  return "cancelled";
}
