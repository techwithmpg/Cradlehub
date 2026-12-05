"use server";

import { canonicalizeSystemRole } from "@/constants/staff";
import { canManageBookings } from "@/lib/auth/crm-permissions";
import { getFrontDeskContext } from "@/lib/queries/crm-context";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  cancelShiftRequestAsCrm,
  createSingleShiftCoordinationRequest,
  loadCrmShiftCoordinationSnapshot,
  type CrmShiftCoordinationColleague,
  type CrmShiftCoordinationItem,
  type CrmShiftCoordinationSnapshot,
} from "@/lib/schedule/shift-coordination-service";
import type { ShiftRequestKind } from "@/lib/schedule/shift-coordination";

export type {
  CrmShiftCoordinationColleague,
  CrmShiftCoordinationItem,
  CrmShiftCoordinationSnapshot,
};

type CrmActionResult<T> = { success: true; data: T } | { success: false; error: string };

async function getCrmActor() {
  const ctx = await getFrontDeskContext();
  const role = canonicalizeSystemRole(ctx.role);
  if (!ctx.branchId || !canManageBookings(role)) return null;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const admin = createAdminClient();
  const { data: staff } = await admin
    .from("staff")
    .select("id, full_name, nickname")
    .eq("auth_user_id", user.id)
    .eq("is_active", true)
    .is("archived_at", null)
    .is("merged_into_staff_id", null)
    .maybeSingle();

  return {
    branchId: ctx.branchId,
    role,
    staffId: staff?.id ?? null,
    actorName: String(staff?.nickname || staff?.full_name || "Front Desk CRM"),
  };
}

export async function loadCrmShiftCoordinationAction(): Promise<
  CrmActionResult<CrmShiftCoordinationSnapshot>
> {
  const actor = await getCrmActor();
  if (!actor) return { success: false, error: "Unauthorized." };

  try {
    const data = await loadCrmShiftCoordinationSnapshot(actor.branchId);
    return { success: true, data };
  } catch {
    return { success: false, error: "Could not load shift swap and coverage requests." };
  }
}

export async function initiateCrmAssistedShiftRequestAction(input: {
  requesterStaffId: string;
  colleagueStaffId: string;
  targetDate: string;
  requestKind: ShiftRequestKind;
  note?: string;
}): Promise<CrmActionResult<{ requestId: string; message: string }>> {
  const actor = await getCrmActor();
  if (!actor) return { success: false, error: "Unauthorized." };

  const res = await createSingleShiftCoordinationRequest({
    branchId: actor.branchId,
    requesterStaffId: input.requesterStaffId,
    colleagueStaffId: input.colleagueStaffId,
    targetDate: input.targetDate,
    requestKind: input.requestKind,
    note: input.note ?? null,
    initiatorMode: "crm_assisted",
    actorStaffId: actor.staffId,
    crmCoordinatorName: actor.actorName,
  });

  if (!res.ok || !res.requestId) {
    return { success: false, error: res.message };
  }
  return { success: true, data: { requestId: res.requestId, message: res.message } };
}

export async function cancelCrmShiftRequestAction(input: {
  notificationId: string;
  reason?: string;
}): Promise<CrmActionResult<{ message: string }>> {
  const actor = await getCrmActor();
  if (!actor) return { success: false, error: "Unauthorized." };

  const res = await cancelShiftRequestAsCrm({
    branchId: actor.branchId,
    actorStaffId: actor.staffId,
    actorName: actor.actorName,
    notificationId: input.notificationId,
    reason: input.reason,
  });

  if (!res.ok) {
    return { success: false, error: res.message };
  }
  return { success: true, data: { message: res.message } };
}
