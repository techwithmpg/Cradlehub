"use server";

import {
  applyVerifiedQuickAttendanceFix,
  type QuickAttendanceFixInput,
} from "@/lib/attendance/quick-fix-service";
import {
  attendanceFailureState,
  type AttendanceCommitState,
} from "@/lib/attendance/correction-outcome";

import { headers } from "next/headers";
import { invalidateCrmWorkspace } from "@/lib/cache/cache-tags";
import { scheduleBranchOptimizationReevaluation } from "@/lib/optimization/auto-reevaluate";
import {
  completeDueServiceSessionsNow,
  createDeviceActivationLink,
  deactivateQrPoint,
  ensureBranchAttendanceQrPoint,
  ensureRoomQrPoints,
  getAttendanceActionContext,
  getAttendanceHistoryData,
  getAttendanceSettingsReadOnly,
  getAttendanceWorkspaceData,
  resolveAttendanceException,
  reviewAttendanceException,
  revalidateAttendanceSurfaces,
  replaceBranchAttendanceQrPoint,
} from "@/lib/attendance/queries";
import {
  renameAttendanceDevice,
  revokeAttendanceDeviceWithReason,
  revokeDeviceRecoveryLink,
  type DeviceActionResult,
  type GenerateDeviceRecoveryInput,
} from "@/lib/attendance/device-recovery";
import { generateAttendanceDeviceRecoveryOperation } from "@/lib/attendance/device-recovery-operation";
import {
  applyAttendanceCorrection,
  updateAttendanceRules,
  type ApplyAttendanceCorrectionInput,
  type UpdateAttendanceRulesInput,
} from "@/lib/attendance/attendance-correction-service";
import { buildScanUrl, renderQrSvg } from "@/lib/attendance/qr-code";
import { getRequestOrigin } from "@/lib/http/request-origin";
import { formatStaffDateLabel, formatStaffTimeManila } from "@/lib/staff-pwa/notice-formatting";
import type {
  AttendanceQrPoint,
  AttendanceSettings,
  AttendanceTab,
  DeviceRevocationReason,
  RecoveryLinkResult,
} from "@/lib/attendance/types";
import {
  reviewStaffDeviceRegistrationRequest,
  type StaffDeviceRegistrationRejectionReason,
  type StaffDeviceRegistrationRequest,
} from "@/lib/attendance/device-registration";
import { createAdminClient } from "@/lib/supabase/admin";
import { createOrUpdateNotification } from "@/lib/notifications/workflow-notifications-store";
import { createOrUpdateWorkflowTask } from "@/lib/notifications/workflow-task-store";

export type AttendanceActionResult =
  | { ok: false; tab?: AttendanceTab; message: string; commitState?: AttendanceCommitState }
  | { ok: true; kind: "attendance_qr"; tab: "qr"; message: string; qrPoint: AttendanceQrPoint }
  | {
      ok: true;
      kind: "room_qrs";
      tab: "qr";
      message: string;
      createdCount: number;
      qrPoints: AttendanceQrPoint[];
    }
  | {
      ok: true;
      kind: "activation";
      tab: "devices";
      message: string;
      activationUrl: string;
      expiresAt: string;
    }
  | { ok: true; kind: "device_revoked"; tab: "devices"; message: string; deviceId: string }
  | {
      ok: true;
      kind: "exception_resolved";
      commitState?: AttendanceCommitState;
      tab: "exceptions";
      message: string;
      exceptionId: string;
    }
  | {
      ok: true;
      kind: "exception_reviewed";
      tab: "exceptions";
      message: string;
      exceptionId: string;
    }
  | {
      ok: true;
      kind: "issue_message" | "technical_escalation";
      tab: "exceptions";
      message: string;
      exceptionId: string;
    }
  | {
      ok: true;
      kind: "attendance_correction";
      tab: "exceptions";
      message: string;
      commitState?: AttendanceCommitState;
    }
  | {
      ok: true;
      kind: "attendance_rules";
      tab: "exceptions";
      message: string;
      settings: AttendanceSettings;
    }
  | {
      ok: true;
      kind: "sessions_completed";
      tab: "sessions";
      message: string;
      completedCount: number;
    }
  | { ok: true; kind: "qr_deactivated"; tab: "qr"; message: string; qrPointId: string };

type AttendanceContext = NonNullable<Awaited<ReturnType<typeof getAttendanceActionContext>>>;

export async function refreshAttendanceWorkspaceAction(
  branchId?: string | null
): Promise<
  | { ok: true; data: Awaited<ReturnType<typeof getAttendanceWorkspaceData>> }
  | { ok: false; error: string }
> {
  const ctx = await getAttendanceActionContext({ branchId });
  if (!ctx) return { ok: false, error: "Attendance access is no longer available." };

  try {
    return {
      ok: true,
      data: await getAttendanceWorkspaceData({
        branchId: ctx.branchId,
        branchName: ctx.branchName,
        origin: await getOrigin(),
        canSwitchBranch: ctx.canSwitchBranch,
      }),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Attendance data could not be refreshed.",
    };
  }
}

export async function refreshCrmAttendanceWorkspaceAction(): Promise<
  | { ok: true; data: Awaited<ReturnType<typeof getAttendanceWorkspaceData>> }
  | { ok: false; error: string }
> {
  const ctx = await getAttendanceActionContext({});
  if (!ctx) return { ok: false, error: "Attendance access is no longer available." };
  try {
    return {
      ok: true,
      data: await getAttendanceWorkspaceData({
        branchId: ctx.branchId,
        branchName: ctx.branchName,
        origin: await getOrigin(),
        canSwitchBranch: false,
        historyDays: 0,
        openExceptionsOnly: true,
      }),
    };
  } catch (error) {
    return { ok: false, error: safeError(error, "Attendance could not be refreshed.") };
  }
}

export async function loadAttendanceHistoryAction(input: {
  fromDate: string;
  toDate: string;
}): Promise<
  | { ok: true; data: Awaited<ReturnType<typeof getAttendanceHistoryData>> }
  | { ok: false; error: string }
> {
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!datePattern.test(input.fromDate) || !datePattern.test(input.toDate)) {
    return { ok: false, error: "Choose a valid date range." };
  }
  const from = new Date(`${input.fromDate}T00:00:00Z`);
  const to = new Date(`${input.toDate}T00:00:00Z`);
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000);
  if (days < 0 || days > 366) return { ok: false, error: "Choose a range of up to one year." };
  const ctx = await getAttendanceActionContext({});
  if (!ctx) return { ok: false, error: "Attendance access is no longer available." };
  try {
    return { ok: true, data: await getAttendanceHistoryData({ branchId: ctx.branchId, ...input }) };
  } catch (error) {
    return { ok: false, error: safeError(error, "Attendance history could not be loaded.") };
  }
}

async function getContextOrResult(
  tab?: AttendanceTab,
  branchId?: string | null
): Promise<{ ctx: AttendanceContext } | { result: AttendanceActionResult }> {
  const ctx = await getAttendanceActionContext({ branchId });
  if (!ctx) {
    return {
      result: {
        ok: false,
        tab,
        message: "Please sign in again before changing Attendance settings.",
      },
    };
  }
  return { ctx };
}

async function getDeviceContext(
  branchId?: string | null
): Promise<DeviceActionResult<AttendanceContext>> {
  const ctx = await getAttendanceActionContext({ branchId });
  if (!ctx) {
    return {
      success: false,
      error: "Please sign in again before changing Attendance devices.",
      code: "unauthorized",
    };
  }
  return { success: true, data: ctx };
}

async function getOrigin(): Promise<string | null> {
  const headerStore = await headers();
  return getRequestOrigin(headerStore);
}

async function hydrateQrPoint(
  point: AttendanceQrPoint,
  origin: string | null
): Promise<AttendanceQrPoint> {
  const scanUrl = buildScanUrl(point.public_code, origin);
  return {
    ...point,
    scan_url: scanUrl,
    svg: await renderQrSvg(scanUrl),
  };
}

function safeError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  if (error.message.includes("duplicate key")) return "A QR already exists for this point.";
  if (error.message.includes("PostgrestError")) return fallback;
  if (error.message.includes("NEXT_")) return fallback;
  return error.message || fallback;
}

export async function ensureAttendanceQrAction(): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("qr");
  if ("result" in context) return context.result;

  try {
    const origin = await getOrigin();
    const point = await ensureBranchAttendanceQrPoint(context.ctx);
    revalidateAttendanceSurfaces();
    return {
      ok: true,
      kind: "attendance_qr",
      tab: "qr",
      message: "Attendance QR is ready.",
      qrPoint: await hydrateQrPoint(point, origin),
    };
  } catch (error) {
    return { ok: false, tab: "qr", message: safeError(error, "Could not generate the QR code.") };
  }
}

export async function ensureRoomQrPointsAction(): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("qr");
  if ("result" in context) return context.result;

  try {
    const origin = await getOrigin();
    const result = await ensureRoomQrPoints(context.ctx);
    revalidateAttendanceSurfaces();
    return {
      ok: true,
      kind: "room_qrs",
      tab: "qr",
      message:
        result.createdCount === 0
          ? "All room QR points are ready."
          : `${result.createdCount} room QR point(s) created.`,
      createdCount: result.createdCount,
      qrPoints: await Promise.all(result.qrPoints.map((point) => hydrateQrPoint(point, origin))),
    };
  } catch (error) {
    return {
      ok: false,
      tab: "qr",
      message: safeError(error, "Could not generate missing QR codes."),
    };
  }
}

export async function replaceAttendanceQrAction(
  qrPointId: string
): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("qr");
  if ("result" in context) return context.result;
  if (!qrPointId) return { ok: false, tab: "qr", message: "QR code ID is missing." };
  try {
    const point = await replaceBranchAttendanceQrPoint({ ctx: context.ctx, qrPointId });
    revalidateAttendanceSurfaces();
    return {
      ok: true,
      kind: "attendance_qr",
      tab: "qr",
      message: "Official Attendance QR replaced.",
      qrPoint: await hydrateQrPoint(point, await getOrigin()),
    };
  } catch (error) {
    return { ok: false, tab: "qr", message: safeError(error, "Could not replace the QR code.") };
  }
}

export async function createDeviceActivationTokenAction(
  formData: FormData
): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("devices");
  if ("result" in context) return context.result;

  const staffId = String(formData.get("staffId") ?? "");
  if (!staffId) {
    return { ok: false, tab: "devices", message: "Choose a staff member." };
  }

  try {
    const activation = await createDeviceActivationLink({
      ctx: context.ctx,
      staffId,
      origin: await getOrigin(),
    });
    revalidateAttendanceSurfaces();
    return {
      ok: true,
      kind: "activation",
      tab: "devices",
      message: "Activation link created.",
      activationUrl: activation.activationUrl,
      expiresAt: activation.expiresAt,
    };
  } catch (error) {
    return {
      ok: false,
      tab: "devices",
      message: safeError(error, "Could not activate the phone."),
    };
  }
}

export async function revokeAttendanceDeviceAction(
  formData: FormData
): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("devices", String(formData.get("branchId") ?? ""));
  if ("result" in context) return context.result;

  const deviceId = String(formData.get("deviceId") ?? "");
  const reason = String(formData.get("reason") ?? "other") as DeviceRevocationReason;
  if (!deviceId) {
    return { ok: false, tab: "devices", message: "Device ID is missing." };
  }

  try {
    await revokeAttendanceDeviceWithReason({ ctx: context.ctx, deviceId, reason });
    revalidateAttendanceSurfaces();
    return {
      ok: true,
      kind: "device_revoked",
      tab: "devices",
      message: "Phone disconnected.",
      deviceId,
    };
  } catch (error) {
    return {
      ok: false,
      tab: "devices",
      message: safeError(error, "The selected device is no longer active."),
    };
  }
}

export async function generateDeviceRecoveryLinkAction(
  input: GenerateDeviceRecoveryInput
): Promise<DeviceActionResult<RecoveryLinkResult>> {
  const context = await getDeviceContext(input.branchId);
  if (!context.success) return context;

  try {
    const recovery = await generateAttendanceDeviceRecoveryOperation({
      ctx: context.data,
      input,
      origin: await getOrigin(),
    });
    revalidateAttendanceSurfaces();
    return { success: true, data: recovery };
  } catch (error) {
    return {
      success: false,
      error: safeError(error, "Could not generate the recovery link."),
    };
  }
}

export async function renameAttendanceDeviceAction(input: {
  branchId: string;
  deviceId: string;
  label: string;
}): Promise<DeviceActionResult<{ deviceId: string; label: string }>> {
  const context = await getDeviceContext(input.branchId);
  if (!context.success) return context;

  try {
    const result = await renameAttendanceDevice({
      ctx: context.data,
      deviceId: input.deviceId,
      label: input.label,
    });
    revalidateAttendanceSurfaces();
    return { success: true, data: result };
  } catch (error) {
    return {
      success: false,
      error: safeError(error, "Could not rename the device."),
    };
  }
}

export async function revokeDeviceRecoveryLinkAction(input: {
  branchId: string;
  tokenId: string;
}): Promise<DeviceActionResult<{ tokenId: string }>> {
  const context = await getDeviceContext(input.branchId);
  if (!context.success) return context;

  try {
    const result = await revokeDeviceRecoveryLink({
      ctx: context.data,
      tokenId: input.tokenId,
    });
    revalidateAttendanceSurfaces();
    return { success: true, data: result };
  } catch (error) {
    return {
      success: false,
      error: safeError(error, "Could not revoke the recovery link."),
    };
  }
}

export async function reviewStaffDeviceRegistrationRequestAction(input: {
  branchId: string;
  requestId: string;
  decision: "approved" | "rejected";
  reviewerNote?: string | null;
  rejectionReason?: StaffDeviceRegistrationRejectionReason | null;
  replacementDeviceId?: string | null;
}): Promise<DeviceActionResult<StaffDeviceRegistrationRequest>> {
  const context = await getDeviceContext(input.branchId);
  if (!context.success) return context;
  try {
    const request = await reviewStaffDeviceRegistrationRequest({
      ctx: context.data,
      requestId: input.requestId,
      decision: input.decision,
      reviewerNote: input.reviewerNote,
      rejectionReason: input.rejectionReason,
      replacementDeviceId: input.replacementDeviceId,
    });
    revalidateAttendanceSurfaces();
    return { success: true, data: request };
  } catch (error) {
    return { success: false, error: safeError(error, "The phone request could not be reviewed.") };
  }
}

export async function resolveAttendanceExceptionAction(
  formData: FormData
): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("exceptions");
  if ("result" in context) return context.result;

  const exceptionId = String(formData.get("exceptionId") ?? "");
  const resolutionNote = String(formData.get("resolutionNote") ?? "");
  if (!exceptionId) {
    return { ok: false, tab: "exceptions", message: "Exception ID is missing." };
  }

  try {
    const result = await resolveAttendanceException({
      ctx: context.ctx,
      exceptionId,
      resolutionNote,
    });
    try {
      revalidateAttendanceSurfaces({ includeOperationalReadiness: true });
      invalidateCrmWorkspace(context.ctx.branchId);
    } catch {
      return {
        ok: true,
        kind: "attendance_correction",
        tab: "exceptions",
        commitState: "committed",
        message: result.message + " Refresh failed after commit. Reload before retrying.",
      };
    }
    if (!result.resolved)
      return {
        ok: true,
        kind: "attendance_correction",
        tab: "exceptions",
        commitState: "committed",
        message: result.message,
      };
    return {
      ok: true,
      kind: "exception_resolved",
      tab: "exceptions",
      message: result.message,
      commitState: "committed",
      exceptionId,
    };
  } catch (error) {
    return {
      ok: false,
      tab: "exceptions",
      message: safeError(error, "Could not resolve the exception."),
      commitState: attendanceFailureState(error),
    };
  }
}

export async function reviewAttendanceExceptionAction(
  formData: FormData
): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("exceptions");
  if ("result" in context) return context.result;
  const exceptionId = String(formData.get("exceptionId") ?? "");
  if (!exceptionId) return { ok: false, tab: "exceptions", message: "Exception ID is missing." };
  try {
    await reviewAttendanceException({ ctx: context.ctx, exceptionId });
    try {
      revalidateAttendanceSurfaces();
    } catch {
      return {
        ok: true,
        kind: "exception_reviewed",
        tab: "exceptions",
        exceptionId,
        message:
          "Acknowledgement committed; the issue stays open. Refresh failed; reload before retrying.",
      };
    }
    return {
      ok: true,
      kind: "exception_reviewed",
      tab: "exceptions",
      message: "Issue reviewed and kept open.",
      exceptionId,
    };
  } catch (error) {
    return {
      ok: false,
      tab: "exceptions",
      message: safeError(error, "Could not mark the issue reviewed."),
    };
  }
}

export async function askStaffAboutAttendanceIssueAction(input: {
  exceptionId: string;
  message: string;
  responseChoices?: string[];
}): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("exceptions");
  if ("result" in context) return context.result;
  const message = input.message.trim();
  if (!message || message.length > 1000)
    return { ok: false, tab: "exceptions", message: "Enter a question up to 1,000 characters." };
  const admin = createAdminClient();
  const issue = await admin
    .from("attendance_exceptions")
    .select("id, branch_id, staff_id, exception_type")
    .eq("id", input.exceptionId)
    .eq("branch_id", context.ctx.branchId)
    .eq("status", "open")
    .maybeSingle();
  if (issue.error || !issue.data?.staff_id)
    return {
      ok: false,
      tab: "exceptions",
      message: "This open issue is not linked to a staff member.",
    };
  const now = new Date().toISOString();
  const messages = admin.from("attendance_issue_messages" as never) as unknown as {
    insert: (value: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
  };
  const inserted = await messages.insert({
    exception_id: issue.data.id,
    branch_id: issue.data.branch_id,
    staff_id: issue.data.staff_id,
    sender_staff_id: context.ctx.actorStaffId,
    sender_workspace: "crm",
    message,
    response_choices: input.responseChoices ?? [],
    created_at: now,
  });
  if (inserted.error)
    return { ok: false, tab: "exceptions", message: "Could not save the staff question." };
  await admin
    .from("attendance_exceptions")
    .update({ resolution_status: "waiting_for_staff", staff_response_required: true })
    .eq("id", issue.data.id);
  await createOrUpdateNotification({
    branchId: issue.data.branch_id,
    targetWorkspace: "staff",
    recipientStaffId: issue.data.staff_id,
    actorStaffId: context.ctx.actorStaffId,
    type: "attendance_issue_question",
    title: "Attendance question from CRM",
    body: message,
    entityType: "attendance_exception",
    entityId: issue.data.id,
    actionHref: "/staff-portal/notifications",
    priority: "high",
    requiresAction: true,
    dedupeKey: `attendance-question:${issue.data.id}`,
    metadata: {
      exceptionId: issue.data.id,
      responseChoices: input.responseChoices ?? [],
      scanIssueType: issue.data.exception_type,
    },
  });
  await createOrUpdateWorkflowTask({
    branchId: issue.data.branch_id,
    workspaceScope: "crm",
    taskType: "attendance_issue_follow_up",
    title: "Waiting for staff Attendance response",
    body: message,
    entityType: "attendance_exception",
    entityId: issue.data.id,
    actionHref: "/crm/attendance?tab=exceptions",
    priority: "high",
    dedupeKey: `attendance-follow-up:${issue.data.id}`,
  });
  revalidateAttendanceSurfaces();
  return {
    ok: true,
    kind: "issue_message",
    tab: "exceptions",
    message: "Question sent to the Staff Portal inbox.",
    exceptionId: issue.data.id,
  };
}

export async function escalateAttendanceIssueAction(
  exceptionId: string
): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("exceptions");
  if ("result" in context) return context.result;
  const admin = createAdminClient();
  const issue = await admin
    .from("attendance_exceptions")
    .select("id, branch_id, safe_error_code, exception_type")
    .eq("id", exceptionId)
    .eq("branch_id", context.ctx.branchId)
    .eq("status", "open")
    .maybeSingle();
  if (issue.error || !issue.data)
    return { ok: false, tab: "exceptions", message: "Open Attendance issue not found." };
  await admin
    .from("attendance_exceptions")
    .update({
      resolution_status: "waiting_for_technical_support",
      resolution_owner: "technical_support",
    })
    .eq("id", exceptionId);
  await createOrUpdateWorkflowTask({
    branchId: issue.data.branch_id,
    workspaceScope: "owner",
    assignedToRole: "owner",
    taskType: "attendance_technical_escalation",
    title: "Attendance technical escalation",
    body: `Safe code: ${issue.data.safe_error_code ?? issue.data.exception_type}`,
    entityType: "attendance_exception",
    entityId: issue.data.id,
    actionHref: "/owner/attendance?tab=exceptions",
    priority: "critical",
    dedupeKey: `attendance-technical:${issue.data.id}`,
  });
  revalidateAttendanceSurfaces();
  return {
    ok: true,
    kind: "technical_escalation",
    tab: "exceptions",
    message: "Escalated to technical support without exposing raw details to staff.",
    exceptionId,
  };
}

export async function saveAttendancePreventionPlanAction(input: {
  exceptionId: string;
  rootCause: string;
  preventionAction: string;
  preventionOwner: "staff" | "crm" | "manager" | "system" | "technical_support";
  followUp: string;
  verification: string;
}): Promise<{ success: boolean; message: string }> {
  const context = await getContextOrResult("exceptions");
  if ("result" in context) return { success: false, message: context.result.message };
  const rootCause = input.rootCause.trim();
  const preventionAction = input.preventionAction.trim();
  const verification = input.verification.trim();
  if (!rootCause || !preventionAction || preventionAction.length > 1000) {
    return { success: false, message: "Enter a valid root cause and prevention action." };
  }

  const admin = createAdminClient();
  const issue = await admin
    .from("attendance_exceptions")
    .select("id, branch_id, staff_id, metadata, occurrence_count, exception_type")
    .eq("id", input.exceptionId)
    .eq("branch_id", context.ctx.branchId)
    .maybeSingle();
  if (issue.error || !issue.data) {
    return { success: false, message: "This Attendance incident is no longer available." };
  }

  const now = new Date().toISOString();
  const metadata =
    issue.data.metadata &&
    typeof issue.data.metadata === "object" &&
    !Array.isArray(issue.data.metadata)
      ? (issue.data.metadata as Record<string, unknown>)
      : {};
  const preventionPlan = {
    rootCause,
    action: preventionAction,
    owner: input.preventionOwner,
    followUp: input.followUp,
    verification,
    recurrenceCount: Math.max(1, issue.data.occurrence_count ?? 1),
    recordedAt: now,
    recordedBy: context.ctx.actorStaffId,
    status: input.followUp === "none" ? "completed" : "pending_verification",
  };

  const updated = await admin
    .from("attendance_exceptions")
    .update({
      metadata: { ...metadata, preventionPlan },
      recommended_action: preventionAction,
      reviewed_by: context.ctx.actorStaffId,
      reviewed_at: now,
      resolution_status: input.followUp === "none" ? "reviewed" : "waiting_for_crm",
    })
    .eq("id", issue.data.id);
  if (updated.error) {
    return { success: false, message: "The prevention plan could not be saved." };
  }

  if (input.followUp !== "none") {
    const dueAt = new Date(
      Date.now() + (input.followUp === "tomorrow" ? 24 : 12) * 60 * 60 * 1000
    ).toISOString();
    await createOrUpdateWorkflowTask({
      branchId: issue.data.branch_id,
      workspaceScope: input.preventionOwner === "manager" ? "manager" : "crm",
      assignedToStaffId: input.preventionOwner === "staff" ? issue.data.staff_id : undefined,
      taskType: "attendance_prevention_follow_up",
      title: "Verify Attendance prevention action",
      body: `${preventionAction} Verification: ${verification}`,
      entityType: "attendance_exception",
      entityId: issue.data.id,
      actionHref: "/crm/attendance?tab=exceptions",
      priority: issue.data.occurrence_count && issue.data.occurrence_count >= 3 ? "high" : "normal",
      dueAt,
      dedupeKey: `attendance-prevention:${issue.data.id}`,
      metadata: preventionPlan,
    });
  }

  if (input.preventionOwner === "staff" && issue.data.staff_id) {
    await createOrUpdateNotification({
      branchId: issue.data.branch_id,
      targetWorkspace: "staff",
      recipientStaffId: issue.data.staff_id,
      actorStaffId: context.ctx.actorStaffId,
      type: "attendance_prevention_guidance",
      title: "How to prevent this Attendance issue",
      body: preventionAction,
      entityType: "attendance_exception",
      entityId: issue.data.id,
      actionHref: "/staff-portal/attendance",
      priority: "normal",
      requiresAction: input.followUp !== "none",
      dedupeKey: `attendance-prevention-guidance:${issue.data.id}`,
      metadata: preventionPlan,
    });
  }

  revalidateAttendanceSurfaces();
  return {
    success: true,
    message:
      input.followUp === "none"
        ? "Prevention plan recorded."
        : "Prevention plan recorded and follow-up created.",
  };
}

export async function applyAttendanceCorrectionAction(
  input: ApplyAttendanceCorrectionInput
): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("exceptions", input.branchId);
  if ("result" in context) return context.result;

  try {
    const result = await applyAttendanceCorrection({
      ctx: context.ctx,
      input,
    });
    try {
      revalidateAttendanceSurfaces({ includeOperationalReadiness: true });
      invalidateCrmWorkspace(context.ctx.branchId);
      scheduleBranchOptimizationReevaluation({
        branchId: context.ctx.branchId,
        actorStaffId: context.ctx.actorStaffId,
        reason: "attendance_correction_committed",
      });
    } catch {
      return {
        ok: true,
        kind: "attendance_correction",
        tab: "exceptions",
        message:
          result.message + " Correction committed, but refresh failed. Reload before retrying.",
      };
    }
    return {
      ok: true,
      kind: "attendance_correction",
      tab: "exceptions",
      message: ["allow_branch_today", "change_permanent_branch"].includes(input.actionType)
        ? "Branch corrected. Ask the staff member to scan again."
        : result.message,
    };
  } catch (error) {
    return {
      ok: false,
      tab: "exceptions",
      message: safeError(error, "Could not apply the attendance correction."),
      commitState: attendanceFailureState(error),
    };
  }
}

export async function updateAttendanceRulesAction(
  input: UpdateAttendanceRulesInput
): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("exceptions", input.branchId);
  if ("result" in context) return context.result;

  try {
    const result = await updateAttendanceRules({
      ctx: context.ctx,
      input,
    });
    revalidateAttendanceSurfaces();
    return {
      ok: true,
      kind: "attendance_rules",
      tab: "exceptions",
      message: "Attendance rules saved.",
      settings: result.settings,
    };
  } catch (error) {
    return {
      ok: false,
      tab: "exceptions",
      message: safeError(error, "Could not save attendance rules."),
    };
  }
}

export async function completeDueServiceSessionsAction(): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("sessions");
  if ("result" in context) return context.result;

  try {
    const count = await completeDueServiceSessionsNow();
    revalidateAttendanceSurfaces();
    return {
      ok: true,
      kind: "sessions_completed",
      tab: "sessions",
      message: count === 0 ? "No due sessions found." : `${count} due session(s) completed.`,
      completedCount: count,
    };
  } catch (error) {
    return {
      ok: false,
      tab: "sessions",
      message: safeError(error, "Due sessions could not be completed."),
    };
  }
}

export async function deactivateQrPointAction(formData: FormData): Promise<AttendanceActionResult> {
  const context = await getContextOrResult("qr");
  if ("result" in context) return context.result;

  const qrPointId = String(formData.get("qrPointId") ?? "");
  if (!qrPointId) {
    return { ok: false, tab: "qr", message: "QR code ID is missing." };
  }

  try {
    await deactivateQrPoint({ ctx: context.ctx, qrPointId });
    revalidateAttendanceSurfaces();
    return {
      ok: true,
      kind: "qr_deactivated",
      tab: "qr",
      message: "QR code deactivated.",
      qrPointId,
    };
  } catch (error) {
    return { ok: false, tab: "qr", message: safeError(error, "Could not deactivate the QR code.") };
  }
}

/**
 * 1-Click Front Desk Self-Service: Bulk-clears stale or already-handled attendance exceptions
 * so CRM is not drowned in hundreds of legacy `ATTENDANCE_STATE_MISMATCH` rows.
 */

export async function bulkResolveAttendanceExceptionsAction(input?: {
  onlyMismatches?: boolean;
}): Promise<{ ok: boolean; clearedCount: number; message: string }> {
  const context = await getContextOrResult("exceptions");
  if ("result" in context) {
    return { ok: false, clearedCount: 0, message: context.result.message };
  }
  const admin = createAdminClient();
  const now = new Date().toISOString();

  let query = admin
    .from("attendance_exceptions")
    .update({
      status: "resolved",
      resolution_status: "resolved",
      resolved_at: now,
      resolved_by: context.ctx.actorStaffId,
      resolution_note: "Cleared via Front Desk bulk cleanup",
    })
    .eq("branch_id", context.ctx.branchId)
    .in("status", ["open", "in_review", "pending_action"]);

  if (input?.onlyMismatches) {
    query = query.or("exception_type.ilike.%mismatch%,safe_error_code.ilike.%MISMATCH%");
  }

  const { data, error } = await query.select("id");
  if (error) {
    return { ok: false, clearedCount: 0, message: "Could not clear attendance exceptions." };
  }
  const count = data?.length ?? 0;
  revalidateAttendanceSurfaces();
  return {
    ok: true,
    clearedCount: count,
    message:
      count > 0 ? `Cleared ${count} attendance review item(s).` : "All items are already clear.",
  };
}

export async function quickFixAttendanceExceptionAction(
  input: QuickAttendanceFixInput
): Promise<{ ok: boolean; message: string; commitState?: AttendanceCommitState }> {
  const context = await getContextOrResult("exceptions");
  if ("result" in context) return { ok: false, message: context.result.message };
  try {
    const result = await applyVerifiedQuickAttendanceFix(context.ctx, input);
    try {
      revalidateAttendanceSurfaces({ includeOperationalReadiness: true });
      invalidateCrmWorkspace(context.ctx.branchId);
      scheduleBranchOptimizationReevaluation({
        branchId: context.ctx.branchId,
        actorStaffId: context.ctx.actorStaffId,
        reason: "attendance_evidence_correction_committed",
      });
    } catch {
      return {
        ok: true,
        commitState: "committed",
        message:
          result.message +
          " Correction saved, but refresh failed. Reload Attendance before retrying.",
      };
    }
    return { ok: true, commitState: "committed", message: result.message };
  } catch (error) {
    return {
      ok: false,
      message: safeError(error, "Could not complete quick fix."),
      commitState: attendanceFailureState(error),
    };
  }
}

export async function resetStaffPhoneAndNotifyAction(input: {
  staffId: string;
  exceptionId?: string | null;
}): Promise<{ ok: boolean; activationUrl?: string; message: string }> {
  const context = await getContextOrResult("devices");
  if ("result" in context) return { ok: false, message: context.result.message };
  let recoveryPrepared = false;
  let preparedActivationUrl: string | undefined;
  try {
    const settings = await getAttendanceSettingsReadOnly(context.ctx.branchId);
    if (input.exceptionId) {
      const issue = await createAdminClient()
        .from("attendance_exceptions")
        .select("id")
        .eq("id", input.exceptionId)
        .eq("branch_id", context.ctx.branchId)
        .eq("staff_id", input.staffId)
        .eq("is_test", settings.test_mode_enabled)
        .eq("status", "open")
        .maybeSingle();
      if (issue.error || !issue.data)
        return {
          ok: false,
          message: "The phone issue does not match this staff member and branch.",
        };
    }
    const origin = await getOrigin();
    const recovery = await generateAttendanceDeviceRecoveryOperation({
      ctx: context.ctx,
      origin,
      input: {
        branchId: context.ctx.branchId,
        staffId: input.staffId,
        reason: "replacement_phone",
        expiresInMinutes: 60,
        deliveryMethod: "staff_profile",
      },
    });

    const activationUrl = recovery.recoveryUrl ?? undefined;
    recoveryPrepared = true;
    preparedActivationUrl = activationUrl;
    const actionHref =
      activationUrl && activationUrl.startsWith("http")
        ? new URL(activationUrl).pathname + new URL(activationUrl).search
        : (activationUrl ?? "/staff-portal/attendance");

    await createOrUpdateNotification({
      branchId: context.ctx.branchId,
      targetWorkspace: "staff",
      recipientStaffId: input.staffId,
      actorStaffId: context.ctx.actorStaffId,
      type: "attendance_device_recovery_ready",
      title: "Connect Your Phone for Attendance",
      body: "Front Desk reset your attendance phone connection. Tap here to connect your current phone in one tap.",
      entityType: "attendance_exception",
      entityId: input.exceptionId ?? input.staffId,
      actionHref,
      priority: "high",
      requiresAction: true,
      dedupeKey: `device-reconnect:${input.staffId}:${Date.now()}`,
    });

    if (input.exceptionId) {
      const admin = createAdminClient();
      const followup = await admin
        .from("attendance_exceptions")
        .update({
          resolution_status: "waiting_for_staff",
          staff_response_required: true,
          resolution_note:
            "Reconnect request prepared; issue remains open until the registered phone is verified.",
        })
        .eq("id", input.exceptionId)
        .eq("branch_id", context.ctx.branchId)
        .eq("staff_id", input.staffId)
        .eq("is_test", settings.test_mode_enabled)
        .eq("status", "open");
      if (followup.error)
        return {
          ok: true,
          activationUrl,
          message:
            "Phone recovery was prepared, but follow-up state could not be saved. Reload before retrying.",
        };
    }

    revalidateAttendanceSurfaces();
    return {
      ok: true,
      activationUrl,
      message:
        "Reconnect request prepared. The Attendance issue stays open until the registered phone is verified.",
    };
  } catch (error) {
    if (recoveryPrepared)
      return {
        ok: true,
        activationUrl: preparedActivationUrl,
        message:
          "Phone recovery was prepared, but notification or follow-up refresh failed. Reload before retrying. The issue remains open until the phone is verified.",
      };
    return {
      ok: false,
      message: safeError(error, "Could not reset phone connection."),
    };
  }
}

export async function sendScheduledClockInRemindersAction(input?: {
  staffIds?: string[];
}): Promise<{ ok: boolean; sentCount: number; message: string }> {
  const context = await getContextOrResult("overview");
  if ("result" in context) {
    return { ok: false, sentCount: 0, message: context.result.message };
  }

  try {
    const workspace = await getAttendanceWorkspaceData({
      branchId: context.ctx.branchId,
      branchName: context.ctx.branchName,
      origin: await getOrigin(),
      canSwitchBranch: false,
      historyDays: 0,
      openExceptionsOnly: true,
    });

    const targetIdSet = input?.staffIds?.length ? new Set(input.staffIds) : null;

    const unScannedScheduledStaff = workspace.dailyStaffStates.filter((row) => {
      if (targetIdSet && !targetIdSet.has(row.staffId)) return false;
      if (row.clockInAt || row.clockOutAt) return false;
      return Boolean(row.scheduledStart);
    });

    if (unScannedScheduledStaff.length === 0) {
      return {
        ok: true,
        sentCount: 0,
        message: "All scheduled staff for today have already scanned in or been notified.",
      };
    }

    let sentCount = 0;
    const dateLabel = formatStaffDateLabel(workspace.businessDate) ?? workspace.businessDate;
    for (const staffRow of unScannedScheduledStaff) {
      const startText = staffRow.scheduledStart
        ? formatStaffTimeManila(staffRow.scheduledStart)
        : null;
      const endText = staffRow.scheduledEnd ? formatStaffTimeManila(staffRow.scheduledEnd) : null;
      const scheduleLabel = startText && endText ? ` (${startText} – ${endText})` : "";
      const ok = await createOrUpdateNotification({
        branchId: context.ctx.branchId,
        targetWorkspace: "staff",
        recipientStaffId: staffRow.staffId,
        actorStaffId: context.ctx.actorStaffId,
        type: "attendance_clock_in_reminder",
        title: "Reminder: Scan QR to Clock In",
        body: `You are scheduled at ${context.ctx.branchName} on ${dateLabel}${scheduleLabel}, and we haven't received your attendance scan yet. Tap here to open the QR scanner.`,
        entityType: "attendance_checkin",
        entityId: staffRow.staffId,
        actionHref: "/staff/scan",
        priority: "high",
        requiresAction: true,
        dedupeKey: `clock-in-reminder:${workspace.businessDate}:${staffRow.staffId}:${Math.floor(Date.now() / (15 * 60_000))}`,
        metadata: {
          businessDate: workspace.businessDate,
          scheduledWindow: scheduleLabel || null,
          scanActionHref: "/staff/scan",
        },
      });
      if (ok) sentCount += 1;
    }

    return {
      ok: true,
      sentCount,
      message: `Sent QR clock-in push reminder to ${sentCount} scheduled staff member(s).`,
    };
  } catch (error) {
    return {
      ok: false,
      sentCount: 0,
      message: safeError(error, "Could not send clock-in reminders."),
    };
  }
}

export async function sendStaffConfigurationPromptAction(input: {
  staffId: string;
  staffName: string;
  issueKind: "missing_phone_device" | "incomplete_profile" | "missing_schedule" | "general_setup";
}): Promise<{ ok: boolean; activationUrl?: string; message: string }> {
  const context = await getContextOrResult("devices");
  if ("result" in context) return { ok: false, message: context.result.message };

  try {
    let actionHref = "/staff-portal/profile";
    let activationUrl: string | undefined;
    let title = "Action Required: Complete Your Staff Setup";
    let body =
      "Front Desk requested a quick update to your staff profile so your shifts and bookings run smoothly. Tap to open.";

    if (input.issueKind === "missing_phone_device") {
      const origin = await getOrigin();
      const recovery = await generateAttendanceDeviceRecoveryOperation({
        ctx: context.ctx,
        origin,
        input: {
          branchId: context.ctx.branchId,
          staffId: input.staffId,
          reason: "support_recovery",
          expiresInMinutes: 60,
          deliveryMethod: "staff_profile",
        },
      });
      activationUrl = recovery.recoveryUrl ?? undefined;
      actionHref =
        activationUrl && activationUrl.startsWith("http")
          ? new URL(activationUrl).pathname + new URL(activationUrl).search
          : (activationUrl ?? "/staff-portal/attendance");
      title = "Connect Your Phone for QR Attendance";
      body = `Hi ${input.staffName}, tap this alert to link your phone for instant QR attendance scanning at ${context.ctx.branchName}.`;
    } else if (input.issueKind === "incomplete_profile") {
      actionHref = "/staff-portal/profile";
      title = "Complete Your Staff Profile & Contact Info";
      body = `Hi ${input.staffName}, please verify your contact number and profile details in your Staff Portal.`;
    }

    await createOrUpdateNotification({
      branchId: context.ctx.branchId,
      targetWorkspace: "staff",
      recipientStaffId: input.staffId,
      actorStaffId: context.ctx.actorStaffId,
      type: "staff_profile_incomplete",
      title,
      body,
      entityType: "staff",
      entityId: input.staffId,
      actionHref,
      priority: "high",
      requiresAction: true,
      dedupeKey: `staff-config-prompt:${input.staffId}:${input.issueKind}:${Math.floor(Date.now() / (10 * 60_000))}`,
      metadata: {
        issueKind: input.issueKind,
        activationUrl: activationUrl ?? null,
      },
    });

    return {
      ok: true,
      activationUrl,
      message: activationUrl
        ? `Sent 1-tap phone setup push to ${input.staffName}'s portal (and generated QR/link)!`
        : `Sent profile completion push notification straight to ${input.staffName}'s portal!`,
    };
  } catch (error) {
    return {
      ok: false,
      message: safeError(error, "Could not send setup prompt to staff member."),
    };
  }
}

/**
 * Safely marks selected open review items as reviewed/acknowledged without clearing
 * or closing unresolved attendance records that still require an explicit fix.
 */
export async function bulkAcknowledgeAttendanceExceptionsAction(input: {
  exceptionIds: string[];
}): Promise<{ ok: boolean; reviewedCount: number; message: string }> {
  const context = await getContextOrResult("exceptions");
  if ("result" in context) {
    return { ok: false, reviewedCount: 0, message: context.result.message };
  }
  const uniqueIds = Array.from(new Set(input.exceptionIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { ok: false, reviewedCount: 0, message: "Select at least one issue to acknowledge." };
  }
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("attendance_exceptions")
    .update({
      reviewed_at: now,
      reviewed_by: context.ctx.actorStaffId,
      resolution_status: "reviewed",
    })
    .eq("branch_id", context.ctx.branchId)
    .eq("status", "open")
    .in("id", uniqueIds)
    .select("id");

  if (error) {
    return { ok: false, reviewedCount: 0, message: "Could not mark selected issues as reviewed." };
  }
  const reviewedCount = data?.length ?? 0;
  revalidateAttendanceSurfaces();
  return {
    ok: true,
    reviewedCount,
    message:
      reviewedCount > 0
        ? `Acknowledged ${reviewedCount} item${reviewedCount === 1 ? "" : "s"} as reviewed (kept open until resolved).`
        : "Selected items have already been resolved.",
  };
}

/**
 * Loads the target attendance check-in context (including prior-day open shifts when
 * the initial CRM workspace payload is scoped to today) for the Correct Attendance modal.
 */
export async function loadOpenCheckinContextAction(input: {
  staffId: string;
  checkinId?: string | null;
}): Promise<{
  ok: boolean;
  checkin?: {
    id: string;
    shift_date: string;
    shift_type: string;
    checked_in_at: string;
    checked_out_at: string | null;
    scheduled_start_at: string | null;
    scheduled_end_at: string | null;
    status: string;
    attendance_status: string;
  } | null;
}> {
  const context = await getContextOrResult("exceptions");
  if ("result" in context) return { ok: false, checkin: null };
  if (!input.checkinId || !input.staffId) return { ok: false, checkin: null };
  const settings = await getAttendanceSettingsReadOnly(context.ctx.branchId);
  const admin = createAdminClient();
  const query = admin
    .from("staff_shift_checkins")
    .select(
      "id, shift_date, shift_type, checked_in_at, checked_out_at, scheduled_start_at, scheduled_end_at, status, attendance_status"
    )
    .eq("branch_id", context.ctx.branchId)
    .eq("is_test", settings.test_mode_enabled)
    .eq("staff_id", input.staffId)
    .eq("id", input.checkinId);

  const { data, error } = await query.maybeSingle();
  if (error || !data) return { ok: false, checkin: null };
  return { ok: true, checkin: data };
}
