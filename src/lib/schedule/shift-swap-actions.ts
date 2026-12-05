"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  createSingleShiftCoordinationRequest,
  getPortalDataForStaff,
  getShiftSwapContextForStaff,
  respondToShiftCoordinationRequest,
  submitGroupedShiftRequestsForStaff,
  type PendingShiftSwapItem,
  type ShiftRequestHistoryItem,
  type ShiftRequestsPortalColleague,
  type ShiftRequestsPortalData,
  type ShiftRequestsPortalDay,
  type ShiftSwapColleagueOption,
  type ShiftSwapContextResult,
  type StaffMemberRow,
} from "./shift-coordination-service";
import { isValidIsoCalendarDate, type ShiftRequestKind } from "./shift-coordination";

export type {
  PendingShiftSwapItem,
  ShiftRequestHistoryItem,
  ShiftRequestsPortalColleague,
  ShiftRequestsPortalData,
  ShiftRequestsPortalDay,
  ShiftSwapColleagueOption,
  ShiftSwapContextResult,
};

async function getAuthenticatedStaff(): Promise<StaffMemberRow | null> {
  const supabase = await createClient();
  const authResult = await supabase.auth.getUser();
  const auth = authResult?.data;
  if (!auth?.user) return null;

  const admin = createAdminClient();
  const { data: staff } = await admin
    .from("staff")
    .select(
      "id, full_name, nickname, branch_id, system_role, staff_type, is_active, archived_at, merged_into_staff_id"
    )
    .eq("auth_user_id", auth.user.id)
    .eq("is_active", true)
    .maybeSingle();

  if (!staff || staff.archived_at || staff.merged_into_staff_id) return null;
  return staff as StaffMemberRow;
}

export async function getStaffShiftRequestsPortalAction(): Promise<ShiftRequestsPortalData> {
  const me = await getAuthenticatedStaff();
  if (!me || !me.branch_id) {
    return { ok: false, error: "Please sign in to your staff account." };
  }
  return getPortalDataForStaff(me);
}

export async function getShiftSwapContextAction(
  targetDate: string
): Promise<ShiftSwapContextResult> {
  if (!isValidIsoCalendarDate(targetDate)) {
    return { ok: false, error: "Invalid date format. Expected YYYY-MM-DD." };
  }
  const me = await getAuthenticatedStaff();
  if (!me || !me.branch_id) {
    return { ok: false, error: "Please sign in to your staff account." };
  }
  return getShiftSwapContextForStaff(me, targetDate);
}

export async function requestPeerShiftSwapAction(input: {
  targetDate: string;
  colleagueStaffId: string;
  requestKind?: ShiftRequestKind;
  note?: string;
}): Promise<{ ok: boolean; requestId?: string; message: string }> {
  const me = await getAuthenticatedStaff();
  if (!me || !me.branch_id) {
    return { ok: false, message: "Please sign in to your staff account." };
  }
  const requestKind: ShiftRequestKind = input.requestKind ?? "swap";
  return createSingleShiftCoordinationRequest({
    branchId: me.branch_id,
    requesterStaffId: me.id,
    colleagueStaffId: input.colleagueStaffId,
    targetDate: input.targetDate,
    requestKind,
    note: input.note ?? null,
    initiatorMode: "staff",
    actorStaffId: me.id,
  });
}

export async function submitGroupedShiftRequestsAction(input: {
  dates: string[];
  colleagueStaffId: string;
  requestKind: ShiftRequestKind;
  reason?: string;
}): Promise<{
  ok: boolean;
  submittedCount: number;
  failedCount: number;
  results: Array<{ date: string; ok: boolean; message: string; requestId?: string }>;
}> {
  const me = await getAuthenticatedStaff();
  if (!me || !me.branch_id) {
    return {
      ok: false,
      submittedCount: 0,
      failedCount: input.dates.length,
      results: input.dates.map((date) => ({
        date,
        ok: false,
        message: "Please sign in to your staff account.",
      })),
    };
  }
  return submitGroupedShiftRequestsForStaff(me, input);
}

export async function respondToPeerShiftSwapAction(input: {
  notificationId: string;
  decision: "accept" | "decline";
}): Promise<{ ok: boolean; message: string }> {
  const me = await getAuthenticatedStaff();
  if (!me || !me.branch_id) {
    return { ok: false, message: "Please sign in to respond to this shift request." };
  }
  return respondToShiftCoordinationRequest({
    actor: me,
    notificationId: input.notificationId,
    decision: input.decision,
  });
}
