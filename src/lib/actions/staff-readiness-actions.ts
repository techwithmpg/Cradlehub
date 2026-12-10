"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canonicalizeSystemRole, isSensitiveSystemRole } from "@/constants/staff";
import { invalidateCrmWorkspace, invalidateManagerWorkspace } from "@/lib/cache/cache-tags";
import { getDevBypassLayoutStaff, isDevAuthBypassEnabled } from "@/lib/dev-bypass";
import { createStaffNotification } from "@/lib/notifications/create";
import { getStaffAdminName } from "@/lib/staff/display-name";
import type { ProfileChecklistItemId } from "@/lib/staff/profile-completeness";
import {
  buildStaffSetupReminderDedupeKey,
  syncStaffReadinessNotificationsForStaff,
} from "@/lib/staff/profile-readiness-notifications";
import { loadStaffReadinessMapForAuthorizedScope } from "@/lib/staff/staff-readiness-server";
import type { StaffReadinessTargetInput } from "@/lib/staff/staff-readiness-summary";
import { createClient } from "@/lib/supabase/server";

const REMINDABLE_REQUIREMENTS = [
  "full_name",
  "avatar_url",
  "attendance_phone",
  "notification_permission",
  "push_subscription",
] as const;

const sendTargetedReminderSchema = z.object({
  staffId: z.guid("Invalid staff ID"),
  requirementId: z.enum(REMINDABLE_REQUIREMENTS),
});

const AUTHORIZED_ROLES = new Set(["owner", "manager", "assistant_manager", "store_manager", "crm"]);

function buildReminderContent(params: {
  staffName: string;
  requirementId: (typeof REMINDABLE_REQUIREMENTS)[number];
  actionHref: string;
}): { title: string; body: string; actionHref: string } {
  switch (params.requirementId) {
    case "avatar_url":
      return {
        title: "Setup Reminder: Upload Your Profile Photo",
        body: `Hi ${params.staffName}, please upload a clear profile photo in your Staff Profile so CRM and guests can recognize you.`,
        actionHref: params.actionHref,
      };
    case "full_name":
      return {
        title: "Setup Reminder: Confirm Your Full Name",
        body: `Hi ${params.staffName}, please verify your full name in your Staff Profile settings.`,
        actionHref: params.actionHref,
      };
    case "attendance_phone":
      return {
        title: "Setup Reminder: Register Your Attendance Phone",
        body: `Hi ${params.staffName}, please register your attendance phone before your next QR clock-in or home-service shift.`,
        actionHref: params.actionHref,
      };
    case "notification_permission":
    case "push_subscription":
      return {
        title: "Setup Reminder: Enable & Verify Push Alerts",
        body: `Hi ${params.staffName}, please open Notification Settings on your phone to enable and test push alerts.`,
        actionHref: params.actionHref,
      };
  }
}

export async function sendTargetedStaffReadinessReminderAction(rawInput: unknown): Promise<{
  ok: boolean;
  message: string;
}> {
  const parsed = sendTargetedReminderSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues[0]?.message ?? "Invalid reminder request.",
    };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user && !isDevAuthBypassEnabled()) {
    return { ok: false, message: "Unauthorized." };
  }

  let actor: { id: string | null; system_role: string; branch_id: string | null } | null = null;
  if (user) {
    const { data: me } = await supabase
      .from("staff")
      .select("id, system_role, branch_id")
      .eq("auth_user_id", user.id)
      .eq("is_active", true)
      .maybeSingle();
    if (me) {
      actor = {
        id: me.id,
        system_role: canonicalizeSystemRole(me.system_role),
        branch_id: me.branch_id,
      };
    }
  }

  if (!actor && isDevAuthBypassEnabled()) {
    const mock = getDevBypassLayoutStaff();
    actor = {
      id: null,
      system_role: canonicalizeSystemRole(mock.system_role),
      branch_id: mock.branch_id,
    };
  }

  if (!actor || !AUTHORIZED_ROLES.has(actor.system_role)) {
    return { ok: false, message: "You do not have permission to send setup reminders." };
  }

  const { staffId, requirementId } = parsed.data;

  const { data: targetStaff, error: targetError } = await supabase
    .from("staff")
    .select(
      "id, full_name, nickname, avatar_url, phone, system_role, staff_type, branch_id, is_active, archived_at, merged_into_staff_id, tier, metadata"
    )
    .eq("id", staffId)
    .maybeSingle();

  if (targetError || !targetStaff) {
    return { ok: false, message: "Staff profile not found." };
  }

  const isOwner = actor.system_role === "owner";
  if (!isOwner) {
    if (!actor.branch_id || targetStaff.branch_id !== actor.branch_id) {
      return {
        ok: false,
        message: "You can only send reminders to staff in your assigned branch.",
      };
    }
    if (isSensitiveSystemRole(targetStaff.system_role)) {
      return { ok: false, message: "Privileged profiles require owner review." };
    }
  }

  if (
    !targetStaff.is_active ||
    targetStaff.archived_at ||
    targetStaff.merged_into_staff_id ||
    !targetStaff.branch_id
  ) {
    return {
      ok: false,
      message: "Targeted reminders can only be sent to active, branch-assigned staff accounts.",
    };
  }

  const readinessMap = await loadStaffReadinessMapForAuthorizedScope({
    staffMembers: [targetStaff as StaffReadinessTargetInput],
    actorRole: actor.system_role,
    actorBranchId: actor.branch_id,
    surface: "staff_pwa",
  });

  const overview = readinessMap[staffId];
  const reqItem = overview?.evaluation.items.find(
    (entry) => entry.id === (requirementId as ProfileChecklistItemId)
  );

  if (!reqItem || reqItem.status === "complete" || reqItem.status === "not_applicable") {
    await syncStaffReadinessNotificationsForStaff(staffId);
    return {
      ok: false,
      message: "This setup requirement is already complete or not applicable for this role.",
    };
  }

  const staffName = getStaffAdminName({
    full_name: targetStaff.full_name,
    nickname: targetStaff.nickname,
  });
  const defaultHref =
    requirementId === "notification_permission" || requirementId === "push_subscription"
      ? "/staff/enable-notifications"
      : requirementId === "attendance_phone"
        ? overview?.evaluation.roleGroup === "driver"
          ? "/staff/driver/profile#attendance-phone"
          : "/staff/profile#attendance-phone"
        : overview?.evaluation.roleGroup === "driver"
          ? "/staff/driver/profile"
          : "/staff/profile";
  const content = buildReminderContent({
    staffName,
    requirementId,
    actionHref: reqItem.actionHref ?? defaultHref,
  });

  await createStaffNotification({
    branchId: targetStaff.branch_id,
    recipientStaffId: targetStaff.id,
    actorStaffId: actor.id,
    type: "staff_profile_incomplete",
    title: content.title,
    body: content.body,
    entityType: "staff",
    entityId: targetStaff.id,
    actionHref: content.actionHref,
    priority: "high",
    requiresAction: true,
    dedupeKey: buildStaffSetupReminderDedupeKey(targetStaff.id, requirementId),
    metadata: {
      requirementId,
      scope: "targeted_reminder",
      triggeredByStaffId: actor.id,
      staffName,
    },
  });

  revalidatePath("/staff/notices");
  revalidatePath("/staff/more");
  revalidatePath("/staff/driver/more");
  revalidatePath("/staff/utility/more");
  revalidatePath("/manager/staff");
  revalidatePath("/owner/staff");
  invalidateCrmWorkspace(targetStaff.branch_id);
  invalidateManagerWorkspace(targetStaff.branch_id);

  return {
    ok: true,
    message: `Sent setup reminder (${reqItem.label}) to ${staffName}.`,
  };
}
