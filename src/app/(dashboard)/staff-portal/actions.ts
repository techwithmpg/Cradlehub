"use server";
import {
  serviceStartError,
  type ServiceStartFailureCode,
} from "@/lib/bookings/service-start-errors";

import { confirmDriverCollectionReady } from "@/lib/driver/collection-ready";
import { cache } from "react";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasActiveReceivingAssistanceAssignment } from "@/lib/staff/interbranch-assistance-eligibility";
import { getMyUpcomingBookings, getMyMonthlyStats } from "@/lib/queries/bookings";
import { attachBranchResources } from "@/lib/queries/booking-resources";
import { getStaffSchedule, getStaffOverrides, getBlockedTimes } from "@/lib/queries/staff";
import { isDevAuthBypassEnabled, getDevBypassStaffRecord } from "@/lib/dev-bypass";
import {
  canTransitionBookingProgress,
  getTimestampFieldForProgressStatus,
  type BookingProgressStatus,
} from "@/lib/bookings/progress";
import type {
  StaffPortalBooking,
  StaffPortalStaff,
} from "@/components/features/staff-portal/types";

import { revalidatePath } from "next/cache";
import { logError, logBusinessEvent } from "@/lib/logger";
import { revalidateOperationalBookingSurfaces } from "@/lib/bookings/revalidate-booking-surfaces";
import { canonicalizeSystemRole } from "@/constants/staff";
import { canManageBookings } from "@/lib/auth/crm-permissions";
import { syncStaffReadinessNotificationsForStaff } from "@/lib/staff/profile-readiness-notifications";
import type { Database } from "@/types/supabase";
import type { Json } from "@/types/supabase";
import { DEVICE_COOKIE_NAME, LEGACY_DEVICE_COOKIE_NAME, hashSecret } from "@/lib/attendance/tokens";
import { resolveClosingInterventionSignals } from "@/lib/attendance/scan-engine";
import { recalculateAttendanceClockOutPolicy } from "@/lib/attendance/dynamic-clock-out";
import {
  portalAvailabilityCopy,
  type StaffPortalClockOutAvailability,
} from "@/lib/staff-portal/attendance";
import {
  isResourceInActiveTurnover,
  triggerUtilityRoomTurnoverOnServiceCompletion,
} from "@/lib/staff-pwa/utility-turnover";
import { publishServiceTransition } from "@/lib/bookings/service-transition-notifications";
import { createNotificationOnce } from "@/lib/notifications/create";
import { getProviderBusinessDate } from "@/lib/staff-pwa/provider-date";
import { getActiveAssistanceAssignmentForStaffAtBranch } from "@/lib/staff/interbranch-assistance-eligibility";
import { addDaysToYmd } from "@/lib/engine/slot-time";

const STAFF_PORTAL_PATHS = [
  "/staff-portal",
  "/staff-portal/today",
  "/staff-portal/dispatch",
  "/staff-portal/map",
  "/staff-portal/jobs",
  "/staff-portal/jobs/active",
  "/staff-portal/schedule",
  "/staff-portal/week",
  "/staff-portal/stats",
  "/staff-portal/more",
  "/staff-portal/profile",
  "/staff-portal/attendance",
] as const;

const DRIVER_PORTAL_PATHS = ["/driver", "/driver/dispatch", "/driver/map", "/driver/jobs"] as const;

const staffSelfProfileSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, "Full name must be at least 2 characters.")
    .max(100, "Full name must be 100 characters or fewer."),
  nickname: z.preprocess((value) => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }, z.string().max(80, "Nickname must be 80 characters or fewer.").nullable()),
  phone: z.preprocess((value) => {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }, z.string().max(30, "Phone must be 30 characters or fewer.").nullable().optional()),
});

export type StaffProfileDetailsActionState = {
  success?: boolean;
  error?: string;
  fieldErrors?: {
    fullName?: string[];
    nickname?: string[];
    phone?: string[];
  };
};

function revalidateStaffAndOperationalSurfaces(branchId?: string | null): void {
  for (const path of STAFF_PORTAL_PATHS) {
    revalidatePath(path);
  }
  for (const path of DRIVER_PORTAL_PATHS) {
    revalidatePath(path);
  }
  revalidateOperationalBookingSurfaces(branchId);
  revalidatePath("/crm/dispatch");
  revalidatePath("/crm/live-operations");
  revalidatePath("/crm/live-map");
  revalidatePath("/staff/utility");
  revalidatePath("/staff/utility/work");
}

export type PortalClockOutActionResult = {
  ok: boolean;
  code: string;
  title: string;
  message: string;
  classification?: "early" | "normal" | "overtime";
  checkedOutAt?: string;
  clockOutMethod?: string;
};

function jsonRecord(value: Json | null): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Authoritative, explicit resolution of portal clock-out eligibility.
 * Unlike display reads, this intentionally recalculates policy via the
 * dynamic policy RPC when the staff member explicitly requests it.
 */
export async function resolvePortalClockOutEligibilityAction(): Promise<StaffPortalClockOutAvailability> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return portalAvailabilityCopy({
      code: "unauthorized",
      eligible: false,
      expectedClockOutAt: null,
      nextAssignmentAt: null,
    });
  }

  const staffResult = await supabase
    .from("staff")
    .select("id, branch_id")
    .eq("auth_user_id", user.id)
    .eq("is_active", true)
    .is("archived_at", null)
    .is("merged_into_staff_id", null)
    .maybeSingle();

  if (staffResult.error || !staffResult.data) {
    return portalAvailabilityCopy({
      code: "unauthorized",
      eligible: false,
      expectedClockOutAt: null,
      nextAssignmentAt: null,
    });
  }

  const staff = staffResult.data;
  const admin = createAdminClient();

  const openCheckinResult = await admin
    .from("staff_shift_checkins")
    .select(
      "id, branch_id, shift_date, attendance_business_date, attendance_expected_end_at, latest_normal_clock_out_at, hard_cutoff_at"
    )
    .eq("staff_id", staff.id)
    .eq("status", "checked_in")
    .is("checked_out_at", null)
    .order("checked_in_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (openCheckinResult.error || !openCheckinResult.data) {
    return portalAvailabilityCopy({
      code: "no_open_attendance",
      eligible: false,
      expectedClockOutAt: null,
      nextAssignmentAt: null,
    });
  }

  const cookieStore = await cookies();
  const rawCredential =
    cookieStore.get(DEVICE_COOKIE_NAME)?.value ??
    cookieStore.get(LEGACY_DEVICE_COOKIE_NAME)?.value ??
    null;

  let registeredDevice = false;
  if (rawCredential) {
    const credentialHash = hashSecret(rawCredential);
    const device = await admin
      .from("staff_devices")
      .select("id")
      .eq("staff_id", staff.id)
      .eq("branch_id", openCheckinResult.data.branch_id)
      .eq("device_fingerprint_hash", credentialHash)
      .eq("status", "active")
      .lte("trusted_after", new Date().toISOString())
      .is("revoked_at", null)
      .maybeSingle();
    registeredDevice = Boolean(device.data && !device.error);

    // Borrowed staff clocked in at a non-home branch may clock out using their registered
    // home-branch device when backed by an active Priority 1 attendance assignment or Stage C assistance.
    if (
      !registeredDevice &&
      staff.branch_id &&
      staff.branch_id !== openCheckinResult.data.branch_id
    ) {
      const [hasReceivingAssistance, branchAssignRes] = await Promise.all([
        hasActiveReceivingAssistanceAssignment({
          staffId: staff.id,
          receivingBranchId: openCheckinResult.data.branch_id,
          supabase: admin,
        }).catch(() => false),
        admin
          .from("staff_attendance_branch_assignments")
          .select("id")
          .eq("staff_id", staff.id)
          .eq("branch_id", openCheckinResult.data.branch_id)
          .eq("status", "active")
          .is("revoked_at", null)
          .limit(1)
          .maybeSingle(),
      ]);
      if (hasReceivingAssistance || Boolean(branchAssignRes.data && !branchAssignRes.error)) {
        const homeDevice = await admin
          .from("staff_devices")
          .select("id")
          .eq("staff_id", staff.id)
          .eq("branch_id", staff.branch_id)
          .eq("device_fingerprint_hash", credentialHash)
          .eq("status", "active")
          .lte("trusted_after", new Date().toISOString())
          .is("revoked_at", null)
          .maybeSingle();
        registeredDevice = Boolean(homeDevice.data && !homeDevice.error);
      }
    }
  }

  try {
    const policy = await recalculateAttendanceClockOutPolicy(admin, openCheckinResult.data.id);

    const openDate =
      openCheckinResult.data.attendance_business_date ?? openCheckinResult.data.shift_date;
    const currentBusinessDate = await getProviderBusinessDate();
    const cutoffIso =
      policy.hardCutoffAt ?? policy.latestNormalClockOutAt ?? policy.expectedClockOutAt;
    const cutoffMs = cutoffIso ? Date.parse(cutoffIso) : NaN;
    const isStalePriorDayShift =
      Boolean(openDate && openDate < currentBusinessDate) &&
      !policy.hasActiveAssignment &&
      Number.isFinite(cutoffMs) &&
      Date.now() > cutoffMs + 120 * 60_000;

    if (isStalePriorDayShift) {
      return portalAvailabilityCopy({
        code: "stale_attendance_recovery_required",
        eligible: false,
        expectedClockOutAt: policy.expectedClockOutAt,
        nextAssignmentAt: policy.nextAssignmentAt,
      });
    }

    const code = !registeredDevice ? "unregistered_device" : policy.portalEligibilityReason;

    return portalAvailabilityCopy({
      code,
      eligible: registeredDevice && policy.portalClockOutEligible,
      expectedClockOutAt: policy.expectedClockOutAt,
      nextAssignmentAt: policy.nextAssignmentAt,
    });
  } catch {
    return portalAvailabilityCopy({
      code: "use_branch_qr",
      eligible: false,
      expectedClockOutAt: openCheckinResult.data.attendance_expected_end_at,
      nextAssignmentAt: null,
    });
  }
}

/**
 * Controlled portal clock-out intent. The browser supplies no staff, branch,
 * booking, Attendance record, eligibility, or timestamp. All of those values
 * are resolved again by the restricted database transaction.
 */
export async function clockOutFromStaffPortalAction(): Promise<PortalClockOutActionResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return {
      ok: false,
      code: "unauthorized",
      title: "Sign in required",
      message: "Sign in again before clocking out.",
    };
  }

  const cookieStore = await cookies();
  const rawDeviceCredential =
    cookieStore.get(DEVICE_COOKIE_NAME)?.value ??
    cookieStore.get(LEGACY_DEVICE_COOKIE_NAME)?.value ??
    null;
  if (!rawDeviceCredential) {
    return {
      ok: false,
      code: "unregistered_device",
      title: "Registered device required",
      message: "Use your registered Attendance device or ask CRM for help.",
    };
  }

  const admin = createAdminClient();
  const requestId = `portal-clock-out:${randomUUID()}`;
  const { data, error } = await admin.rpc("commit_attendance_portal_clock_out", {
    p_auth_user_id: user.id,
    p_device_fingerprint_hash: hashSecret(rawDeviceCredential),
    p_request_id: requestId,
  });
  if (error) {
    logError("attendance.portal_clock_out_failed", {
      authUserId: user.id,
      operationId: requestId,
      error,
    });
    return {
      ok: false,
      code: "database_error",
      title: "Clock-out unavailable",
      message: "Attendance could not be updated. Retry once or ask CRM for help.",
    };
  }

  const result = jsonRecord(data);
  const ok = result.ok === true;
  const checkinId = typeof result.checkin_id === "string" ? result.checkin_id : null;
  if (ok && checkinId) {
    await resolveClosingInterventionSignals(admin, checkinId);
  }
  if (ok) {
    const staffBranchId = typeof result.branch_id === "string" ? result.branch_id : null;
    const staffId = typeof result.staff_id === "string" ? result.staff_id : null;
    if (staffBranchId && checkinId) {
      void createNotificationOnce({
        branchId: staffBranchId,
        targetWorkspace: "crm",
        actorStaffId: staffId,
        type: "booking_status_changed",
        title: "Staff clocked out via portal",
        body: typeof result.message === "string" ? result.message : "Shift clock-out recorded.",
        entityType: "attendance_record",
        entityId: checkinId,
        actionHref: "/crm/attendance",
        priority: "normal",
        requiresAction: false,
        dedupeKey: `crm-ops-feedback:attendance:${checkinId}:out`,
        metadata: { crm_operational_feedback: true, feedback_kind: "portal_clock_out" },
      }).catch(() => undefined);
    }
    revalidateStaffAndOperationalSurfaces(null);
    revalidatePath("/crm/attendance");
    revalidatePath("/owner/attendance");
  }

  const classification =
    result.classification === "early" ||
    result.classification === "normal" ||
    result.classification === "overtime"
      ? result.classification
      : undefined;
  return {
    ok,
    code: typeof result.code === "string" ? result.code : ok ? "clocked_out" : "blocked",
    title:
      typeof result.title === "string"
        ? result.title
        : ok
          ? "Clocked out"
          : "Clock-out unavailable",
    message: typeof result.message === "string" ? result.message : "Attendance was not changed.",
    classification,
    checkedOutAt: typeof result.checked_out_at === "string" ? result.checked_out_at : undefined,
    clockOutMethod:
      typeof result.clock_out_method === "string" ? result.clock_out_method : undefined,
  };
}

function isMissingStaffProfileColumnError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("staff.staff_type does not exist") ||
    m.includes('"staff_type" does not exist') ||
    m.includes("staff.avatar_url does not exist") ||
    m.includes('"avatar_url" does not exist') ||
    m.includes("staff.avatar_path does not exist") ||
    m.includes('"avatar_path" does not exist') ||
    m.includes("in the schema cache")
  );
}

function firstRelation<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function getStaffBranchName(staff: StaffPortalStaff): string | null {
  return firstRelation(staff.branches)?.name ?? null;
}

// ── Resolve authenticated staff record ────────────────────────────────────
export const getMyStaffRecord = cache(
  async (allowDevBypass = true): Promise<StaffPortalStaff | null> => {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;

    const primary = await supabase
      .from("staff")
      .select(
        "id, full_name, nickname, phone, tier, system_role, staff_type, branch_id, is_active, avatar_url, avatar_path, branches(name)"
      )
      .eq("auth_user_id", user.id)
      .eq("is_active", true)
      .maybeSingle();

    let me = primary.data as StaffPortalStaff | null;
    let meError = primary.error;

    if (primary.error && isMissingStaffProfileColumnError(primary.error.message)) {
      const fallback = await supabase
        .from("staff")
        .select(
          "id, full_name, nickname, phone, tier, system_role, branch_id, is_active, branches(name)"
        )
        .eq("auth_user_id", user.id)
        .eq("is_active", true)
        .maybeSingle();

      me = fallback.data
        ? ({
            ...fallback.data,
            staff_type: null,
            avatar_url: null,
            avatar_path: null,
          } as StaffPortalStaff)
        : null;
      meError = fallback.error;
    }

    if (meError) {
      logError("staff_portal.staff_lookup_failed", {
        userId: user.id,
        error: meError,
      });
    }

    // Dev bypass: return a mock staff record so the portal renders
    // with empty data instead of crashing with "Unauthorized".
    if (!me && allowDevBypass && isDevAuthBypassEnabled()) {
      return getDevBypassStaffRecord();
    }

    if (!me) return null;

    return me;
  }
);

// ── Update staff profile photo ──────────────────────────────────────────
export async function updateStaffProfilePhotoAction(formData: FormData) {
  const supabase = await createClient();
  const me = await getMyStaffRecord();
  if (!me) return { error: "Unauthorized" };

  const file = formData.get("file") as File;
  if (!file) return { error: "No file provided" };

  // Validate file type
  const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
  if (!allowedTypes.includes(file.type)) {
    return { error: "Invalid file type. Only JPG, PNG, and WebP are allowed." };
  }

  // Validate file size (2MB)
  if (file.size > 2 * 1024 * 1024) {
    return { error: "File too large. Maximum size is 2MB." };
  }

  const fileExt = file.name.split(".").pop();
  const filePath = `staff-avatars/${me.id}/profile.${fileExt}`;

  // Upload to Supabase Storage
  const { error: uploadError } = await supabase.storage
    .from("staff-pictures")
    .upload(filePath, file, {
      upsert: true,
      contentType: file.type,
    });

  if (uploadError) return { error: uploadError.message };

  // Get public URL
  const {
    data: { publicUrl },
  } = supabase.storage.from("staff-pictures").getPublicUrl(filePath);

  // Update staff record
  const { data: updatedRows, error: updateError } = await createAdminClient()
    .from("staff")
    .update({
      avatar_url: publicUrl,
      avatar_path: filePath,
    })
    .eq("id", me.id)
    .select("id");

  if (updateError) return { error: updateError.message };
  if (!updatedRows || updatedRows.length === 0) {
    return { error: "No staff profile was updated." };
  }

  revalidateStaffAndOperationalSurfaces(me.branch_id);
  revalidatePath("/owner/staff");
  revalidatePath("/manager/staff");
  revalidatePath("/crm/staff");
  revalidatePath("/staff/more");
  revalidatePath("/staff/driver/more");
  revalidatePath("/staff/utility/more");
  void syncStaffReadinessNotificationsForStaff(me.id);

  return { success: true, avatarUrl: publicUrl };
}

// ── Update own staff profile details ─────────────────────────────────────
export async function updateMyProfileDetailsAction(
  _previousState: StaffProfileDetailsActionState,
  formData: FormData
): Promise<StaffProfileDetailsActionState> {
  const parsed = staffSelfProfileSchema.safeParse({
    fullName: formData.get("fullName"),
    nickname: formData.get("nickname"),
    phone: formData.has("phone") ? formData.get("phone") : undefined,
  });

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    return {
      success: false,
      error: "Please check the highlighted fields.",
      fieldErrors: {
        fullName: fieldErrors.fullName,
        nickname: fieldErrors.nickname,
        phone: fieldErrors.phone,
      },
    };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Unauthorized" };

  const me = await getMyStaffRecord();
  if (!me) return { success: false, error: "Unauthorized" };

  const { fullName, nickname, phone } = parsed.data;
  const profileUpdate: Database["public"]["Tables"]["staff"]["Update"] = {
    full_name: fullName,
    nickname,
  };

  if (phone !== undefined) {
    profileUpdate.phone = phone;
  }

  const { data: updatedRows, error } = await createAdminClient()
    .from("staff")
    .update(profileUpdate)
    .eq("id", me.id)
    .eq("auth_user_id", user.id)
    .select("id");

  if (error) return { success: false, error: error.message };
  if (!updatedRows || updatedRows.length === 0) {
    return { success: false, error: "No staff profile was updated." };
  }

  logBusinessEvent("staff_profile.self_updated", {
    actorId: me.id,
    branchId: me.branch_id,
  });

  revalidateStaffAndOperationalSurfaces(me.branch_id);
  revalidatePath("/owner/staff");
  revalidatePath("/manager/staff");
  revalidatePath("/crm/staff");
  revalidatePath("/staff/more");
  revalidatePath("/staff/driver/more");
  revalidatePath("/staff/utility/more");
  void syncStaffReadinessNotificationsForStaff(me.id);

  return { success: true };
}

// ── Service Progress — all today's active + completed bookings ───────────
export type ServiceProgressResult =
  | { error: string }
  | {
      active: StaffPortalBooking[];
      completed: StaffPortalBooking[];
      staff: StaffPortalStaff;
    };

export async function getMyServiceProgressAction(date?: string): Promise<ServiceProgressResult> {
  const supabase = await createClient();
  const me = await getMyStaffRecord();
  if (!me) return { error: "Unauthorized" };

  let targetDate: string;
  try {
    targetDate = date ?? (await getProviderBusinessDate(me.branch_id));
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : "Failed to resolve operational business date",
    };
  }

  const selectWithResource = `
    id, booking_date, start_time, end_time, type, delivery_type, status,
    booking_progress_status, home_service_tracking_status,
    travel_buffer_mins, metadata,
    travel_started_at, arrived_at, session_started_at, session_due_at, session_duration_minutes_snapshot, completed_at,
    session_completed_at, checked_in_at, no_show_at,
    resource_id,
    services  ( id, name, duration_minutes ),
    customers ( id, full_name )
  `;
  const selectWithoutResource = `
    id, booking_date, start_time, end_time, type, delivery_type, status,
    booking_progress_status, home_service_tracking_status,
    travel_buffer_mins, metadata,
    travel_started_at, arrived_at, session_started_at, session_due_at, session_duration_minutes_snapshot, completed_at,
    session_completed_at, checked_in_at, no_show_at,
    services  ( id, name, duration_minutes ),
    customers ( id, full_name )
  `;

  const runQuery = async (select: string) =>
    supabase
      .from("bookings")
      .select(select)
      .eq("staff_id", me.id)
      .eq("booking_date", targetDate)
      .neq("status", "cancelled")
      .order("start_time");

  let { data, error } = await runQuery(selectWithResource);

  if (error && /column bookings\.resource_id does not exist/i.test(error.message)) {
    const fallback = await runQuery(selectWithoutResource);
    data = fallback.data;
    error = fallback.error;
  }

  if (error) return { error: error.message };

  try {
    const allBookings = await attachBranchResources(
      supabase,
      (data ?? []) as unknown as Array<StaffPortalBooking & { resource_id?: string | null }>
    );

    const bookings = allBookings as unknown as StaffPortalBooking[];
    const active = bookings.filter((b) => b.status !== "completed" && b.status !== "no_show");
    const completed = bookings.filter((b) => b.status === "completed" || b.status === "no_show");

    return { active, completed, staff: me };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : "Unable to load service progress",
    };
  }
}

// ── Today's schedule (shift) info ────────────────────────────────────────
export type TodayScheduleInfo = {
  day_of_week: number;
  start_time: string;
  end_time: string;
  shift_type: string;
};

export type TodayOverrideInfo = {
  override_date: string;
  is_day_off: boolean;
  start_time: string | null;
  end_time: string | null;
};

export type TodayScheduleResult =
  | { error: string }
  | { todaySchedule: TodayScheduleInfo | null; todayOverride: TodayOverrideInfo | null };

export async function getMyTodayScheduleAction(date?: string): Promise<TodayScheduleResult> {
  const me = await getMyStaffRecord();
  if (!me) return { error: "Unauthorized" };

  try {
    const targetDate = date ?? (await getProviderBusinessDate(me.branch_id));
    const parts = targetDate.split("-").map(Number);
    const y = parts[0] ?? 0;
    const m = (parts[1] ?? 1) - 1;
    const d = parts[2] ?? 1;
    const todayDow = new Date(y, m, d).getDay();

    const [scheduleRows, overrideRows] = await Promise.all([
      getStaffSchedule(me.id),
      getStaffOverrides(me.id, targetDate),
    ]);

    const todayScheduleRow = scheduleRows.find((r) => r.day_of_week === todayDow);
    const todayOverrideRow = overrideRows.find((o) => o.override_date === targetDate);

    return {
      todaySchedule: todayScheduleRow
        ? {
            day_of_week: todayScheduleRow.day_of_week,
            start_time: todayScheduleRow.start_time,
            end_time: todayScheduleRow.end_time,
            shift_type: todayScheduleRow.shift_type ?? "single",
          }
        : null,
      todayOverride: todayOverrideRow
        ? {
            override_date: todayOverrideRow.override_date,
            is_day_off: todayOverrideRow.is_day_off,
            start_time: todayOverrideRow.start_time ?? null,
            end_time: todayOverrideRow.end_time ?? null,
          }
        : null,
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Failed to load schedule",
    };
  }
}

// ── Monthly schedule stats for basic (non-therapist) staff ─────────────────
export type MonthlyScheduleStats = {
  workingDays: number;
  daysOff: number;
  noShiftDays: number;
  hoursScheduled: number;
  avgDailyHours: number;
  daysInMonth: number;
};

export type MonthlyScheduleStatsResult = { error: string } | MonthlyScheduleStats;

export async function getMyMonthlyScheduleStatsAction(
  year: number,
  month: number
): Promise<MonthlyScheduleStatsResult> {
  const me = await getMyStaffRecord();
  if (!me) return { error: "Unauthorized" };

  const daysInMonth = new Date(year, month, 0).getDate();
  const yStr = String(year);
  const mStr = String(month).padStart(2, "0");
  const monthStart = `${yStr}-${mStr}-01`;
  const monthEnd = `${yStr}-${mStr}-${String(daysInMonth).padStart(2, "0")}`;

  const [scheduleRows, allOverrides] = await Promise.all([
    getStaffSchedule(me.id).catch((): Awaited<ReturnType<typeof getStaffSchedule>> => []),
    getStaffOverrides(me.id, monthStart).catch(
      (): Awaited<ReturnType<typeof getStaffOverrides>> => []
    ),
  ]);

  const overrides = allOverrides.filter(
    (o) => o.override_date >= monthStart && o.override_date <= monthEnd
  );
  const overrideByDate: Record<string, (typeof overrides)[number]> = {};
  for (const o of overrides) overrideByDate[o.override_date] = o;

  const schedByDow: Partial<Record<number, (typeof scheduleRows)[number]>> = {};
  for (const row of scheduleRows) schedByDow[row.day_of_week] = row;

  let workingDays = 0;
  let daysOff = 0;
  let totalMinutes = 0;

  for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
    const dateStr = `${yStr}-${mStr}-${String(dayNum).padStart(2, "0")}`;
    const dow = new Date(year, month - 1, dayNum).getDay();
    const override = overrideByDate[dateStr];

    if (override) {
      if (override.is_day_off) {
        daysOff++;
      } else {
        workingDays++;
        const st = override.start_time;
        const et = override.end_time;
        if (st && et) {
          const [sh, sm] = st.split(":").map(Number);
          const [eh, em] = et.split(":").map(Number);
          totalMinutes += (eh ?? 0) * 60 + (em ?? 0) - ((sh ?? 0) * 60 + (sm ?? 0));
        }
      }
    } else {
      const schedRow = schedByDow[dow];
      if (schedRow) {
        workingDays++;
        const [sh, sm] = schedRow.start_time.split(":").map(Number);
        const [eh, em] = schedRow.end_time.split(":").map(Number);
        totalMinutes += (eh ?? 0) * 60 + (em ?? 0) - ((sh ?? 0) * 60 + (sm ?? 0));
      }
    }
  }

  const hoursScheduled = Math.round((totalMinutes / 60) * 10) / 10;
  const avgDailyHours = workingDays > 0 ? Math.round((hoursScheduled / workingDays) * 10) / 10 : 0;

  return {
    workingDays,
    daysOff,
    noShiftDays: daysInMonth - workingDays - daysOff,
    hoursScheduled,
    avgDailyHours,
    daysInMonth,
  };
}

// ── Today's bookings for the portal home ──────────────────────────────────
// IMPORTANT: customer select intentionally excludes phone and email (Rule 13).
// Staff should never see customer contact details through this portal.
export async function getMyTodayAction(date?: string) {
  const supabase = await createClient();
  const me = await getMyStaffRecord();
  if (!me) return { error: "Unauthorized" };

  let targetDate: string;
  try {
    targetDate = date ?? (await getProviderBusinessDate(me.branch_id));
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : "Failed to resolve operational business date",
    };
  }

  const selectWithResource = `
      id, booking_date, start_time, end_time, type, delivery_type, status,
      booking_progress_status, home_service_tracking_status,
      travel_buffer_mins, metadata,
      travel_started_at, arrived_at, session_started_at, session_due_at, session_duration_minutes_snapshot, completed_at,
      session_completed_at, checked_in_at, no_show_at,
      resource_id,
      services  ( id, name, duration_minutes ),
      customers ( id, full_name )
    `;
  const selectWithoutResource = `
      id, booking_date, start_time, end_time, type, delivery_type, status,
      booking_progress_status, home_service_tracking_status,
      travel_buffer_mins, metadata,
      travel_started_at, arrived_at, session_started_at, session_due_at, session_duration_minutes_snapshot, completed_at,
      session_completed_at, checked_in_at, no_show_at,
      services  ( id, name, duration_minutes ),
      customers ( id, full_name )
    `;
  const query = async (select: string) =>
    supabase
      .from("bookings")
      .select(select)
      .eq("staff_id", me.id)
      .eq("booking_date", targetDate)
      .not("status", "in", '("cancelled","no_show")')
      .order("start_time");

  let { data, error } = await query(selectWithResource);

  if (error && /column bookings\.resource_id does not exist/i.test(error.message)) {
    const fallback = await query(selectWithoutResource);
    data = fallback.data;
    error = fallback.error;
  }

  if (error) return { error: error.message };

  try {
    const bookings = await attachBranchResources(
      supabase,
      (data ?? []) as unknown as Array<StaffPortalBooking & { resource_id?: string | null }>
    );
    return { bookings: bookings as unknown as StaffPortalBooking[], staff: me };
  } catch (resourceError) {
    return {
      error:
        resourceError instanceof Error ? resourceError.message : "Unable to load booking resources",
    };
  }
}

// ── Unified Booking Progress Result Type ──────────────────────────────────
export type BookingProgressResult =
  | {
      ok: true;
      bookingId: string;
      status: BookingProgressStatus;
      timestamp: string;
      turnoverSyncStatus?: "synced" | "failed" | "skipped";
      turnoverWarning?: string;
      collectionWarning?: string;
    }
  | {
      ok: false;
      code:
        | ServiceStartFailureCode
        | "UNAUTHORIZED"
        | "NOT_FOUND"
        | "INVALID_TRANSITION"
        | "ALREADY_COMPLETED"
        | "PERMISSION_DENIED"
        | "ROOM_IN_TURNOVER"
        | "TURNOVER_CHECK_UNAVAILABLE"
        | "DATABASE_ERROR";
      message: string;
    };

// ── Update booking progress ───────────────────────────────────────────────
// Unified action for home_service, walkin, and online bookings.
// Role-aware: assigned staff can do therapist actions; CSR can check-in / no-show.
export async function updateBookingProgressAction({
  bookingId,
  nextStatus,
}: {
  bookingId: string;
  nextStatus: BookingProgressStatus;
}): Promise<BookingProgressResult> {
  const supabase = await createClient();
  const me = await getMyStaffRecord(false);
  if (!me) {
    return {
      ok: false,
      code: "UNAUTHORIZED",
      message: "You must be signed in to update progress.",
    };
  }

  // Fetch the booking — delivery_type drives transition validation (not type)
  const { data: booking, error: fetchError } = await supabase
    .from("bookings")
    .select(
      "id, staff_id, branch_id, resource_id, booking_date, type, delivery_type, status, booking_progress_status, driver_id"
    )
    .eq("id", bookingId)
    .single();

  if (fetchError || !booking) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: "Booking not found.",
    };
  }

  const isAssignedStaff = booking.staff_id === me.id;
  const isAssignedDriver = (booking as { driver_id?: string | null }).driver_id === me.id;
  const role = canonicalizeSystemRole(me.system_role);
  const isManager = ["owner", "manager", "assistant_manager", "store_manager"].includes(role);
  const canManageOperationalProgress = canManageBookings(role);
  const operationalGroup = resolveStaffPwaOperationalGroup(me.system_role, me.staff_type);
  const isDriver = operationalGroup === "driver";
  const isAssignedProvider = operationalGroup === "provider" && isAssignedStaff;

  // Categorize the requested action
  const therapistActions: BookingProgressStatus[] = ["session_started", "completed"];
  // Drivers can advance travel stages for home-service trips
  const driverActions: BookingProgressStatus[] = ["travel_started", "arrived"];
  const csrActions: BookingProgressStatus[] = ["checked_in", "no_show"];
  const isTherapistAction = therapistActions.includes(nextStatus);
  const isDriverAction = driverActions.includes(nextStatus);
  const isCsrAction = csrActions.includes(nextStatus);

  // This single-tenant workspace permits owner oversight across branches.
  // Non-owner roles operate within their own branch, except Stage C borrowed
  // providers executing session start/complete under an authorized receiving-branch assignment.
  if (role !== "owner" && (!me.branch_id || booking.branch_id !== me.branch_id)) {
    const canCheckBorrowedProviderSession =
      isAssignedProvider &&
      isTherapistAction &&
      Boolean(booking.branch_id) &&
      Boolean(booking.booking_date);
    let activeAssistance = canCheckBorrowedProviderSession
      ? await getActiveAssistanceAssignmentForStaffAtBranch({
          staffId: me.id,
          branchId: booking.branch_id,
          date: booking.booking_date,
          statuses:
            nextStatus === "completed" && booking.booking_progress_status === "session_started"
              ? ["arrived_clocked_in", "completed"]
              : ["arrived_clocked_in"],
        }).catch(() => null)
      : null;
    if (activeAssistance) {
      const nowMs = Date.now();
      const startMs = Date.parse(activeAssistance.assignment.start_at);
      const endMs = Date.parse(activeAssistance.assignment.end_at);
      const isFinishingStartedSession =
        nextStatus === "completed" && booking.booking_progress_status === "session_started";
      const withinWindow = isFinishingStartedSession
        ? !Number.isFinite(endMs) || endMs >= nowMs - 6 * 3600_000
        : (!Number.isFinite(startMs) || nowMs >= startMs - 120 * 60_000) &&
          (!Number.isFinite(endMs) || nowMs <= endMs);
      if (!withinWindow) {
        activeAssistance = null;
      }
    }
    if (
      !activeAssistance &&
      canCheckBorrowedProviderSession &&
      nextStatus === "completed" &&
      booking.booking_progress_status === "session_started"
    ) {
      const overnightCandidate = await getActiveAssistanceAssignmentForStaffAtBranch({
        staffId: me.id,
        branchId: booking.branch_id,
        date: addDaysToYmd(booking.booking_date, -1),
        statuses: ["arrived_clocked_in"],
      }).catch(() => null);
      if (
        overnightCandidate &&
        overnightCandidate.endsNextDay &&
        Date.parse(overnightCandidate.assignment.end_at) >= Date.now() - 6 * 3600_000
      ) {
        activeAssistance = overnightCandidate;
      }
    }
    if (!activeAssistance) {
      return {
        ok: false,
        code: "PERMISSION_DENIED",
        message: "This booking is outside your branch.",
      };
    }
  }

  // Driver assignment never grants Provider session or attendance authority.
  if (
    isDriver &&
    (!me.branch_id ||
      booking.branch_id !== me.branch_id ||
      !isAssignedDriver ||
      booking.delivery_type !== "home_service" ||
      !isDriverAction)
  ) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "This Driver action is not permitted.",
    };
  }

  // ── Permission checks ──
  if (isTherapistAction && !isAssignedStaff && !isManager) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "Only the assigned therapist can perform this action.",
    };
  }

  if (isDriverAction && !isAssignedProvider && !isManager && !(isDriver && isAssignedDriver)) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "Only the assigned driver or therapist can advance travel status.",
    };
  }

  if (isCsrAction && !canManageOperationalProgress && !isAssignedProvider) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      message: "You do not have permission to perform this action.",
    };
  }

  // ── Booking state checks ──
  if (["pending", "pending_payment", "pending_crm_confirmation"].includes(booking.status)) {
    return {
      ok: false,
      code: "INVALID_TRANSITION",
      message: "CRM must confirm the booking before service or travel can begin.",
    };
  }

  if (booking.status === "cancelled") {
    return {
      ok: false,
      code: "ALREADY_COMPLETED",
      message: "This appointment has been cancelled.",
    };
  }

  if (booking.status === "completed" || booking.status === "no_show") {
    if (booking.status === "completed" && nextStatus === "completed") {
      // Idempotent retry / repair path for completed appointments
      const turnoverRepairResult = await triggerUtilityRoomTurnoverOnServiceCompletion({
        bookingId,
        actorStaffId: me.id,
      }).catch((err) => {
        logError("staff_progress.turnover_repair_failed", { bookingId, error: err });
        return { ok: false, error: err instanceof Error ? err.message : String(err) } as const;
      });

      const turnoverSyncStatus: "synced" | "failed" | "skipped" = !turnoverRepairResult.ok
        ? "failed"
        : turnoverRepairResult.skipped
          ? "skipped"
          : "synced";

      const collectionWarning =
        booking.delivery_type === "home_service"
          ? await confirmDriverCollectionReady(supabase, bookingId)
          : undefined;
      revalidateStaffAndOperationalSurfaces(booking.branch_id);

      return {
        ok: true,
        bookingId,
        status: "completed",
        timestamp: new Date().toISOString(),
        turnoverSyncStatus,
        ...(collectionWarning ? { collectionWarning } : {}),
        ...(turnoverSyncStatus === "failed"
          ? {
              turnoverWarning:
                "Appointment was already completed, but room turnover task could not be synchronized.",
            }
          : {}),
      };
    }

    return {
      ok: false,
      code: "ALREADY_COMPLETED",
      message: "This appointment has already been concluded.",
    };
  }

  // ── Transition validation ──
  const currentStatus = booking.booking_progress_status as BookingProgressStatus;
  // Use delivery_type (operational discriminator) — the RPC also uses delivery_type.
  const deliveryType = (booking as { delivery_type?: string | null }).delivery_type;
  const bookingType: import("@/lib/bookings/progress").BookingTypeForProgress =
    deliveryType === "home_service" ? "home_service" : "in_spa";

  if (!canTransitionBookingProgress({ bookingType, currentStatus, nextStatus })) {
    return {
      ok: false,
      code: "INVALID_TRANSITION",
      message: getInvalidTransitionMessage(bookingType, currentStatus, nextStatus),
    };
  }

  // Session start/complete return their server timestamp in the same RPC,
  // avoiding the old read-after-write timestamp query.
  let rpcError: { message: string; code?: string } | null = null;
  let timestamp = new Date().toISOString();
  let requiresTimestampRead = true;
  let alreadyTransitioned = false;

  if (nextStatus === "session_started") {
    const resourceId = (booking as { resource_id?: string | null }).resource_id ?? null;
    if (resourceId && bookingType !== "home_service") {
      let inTurnover = false;
      try {
        inTurnover = await isResourceInActiveTurnover(resourceId);
      } catch (turnoverError) {
        logError("staff_progress.start_service_turnover_check_failed", {
          bookingId,
          resourceId,
          actorId: me.id,
          error: turnoverError,
        });
        return {
          ok: false,
          code: "TURNOVER_CHECK_UNAVAILABLE",
          message:
            "Could not verify room cleaning status. Check Utility rooms before starting service.",
        };
      }
      if (inTurnover) {
        return {
          ok: false,
          code: "ROOM_IN_TURNOVER",
          message:
            "Assigned room is awaiting or undergoing cleaning turnover. Complete room turnover in Utility before starting service.",
        };
      }
    }

    const result = await supabase.rpc("start_booking_service_session", {
      p_booking_id: bookingId,
      p_source: "staff_portal",
      p_actor_staff_id: me.id,
    });
    rpcError = result.error;
    const payload =
      result.data && typeof result.data === "object" && !Array.isArray(result.data)
        ? (result.data as Record<string, unknown>)
        : null;
    if (typeof payload?.started_at === "string") {
      timestamp = payload.started_at;
    }
    alreadyTransitioned = payload?.already_started === true;
    requiresTimestampRead = false;
  } else if (nextStatus === "completed") {
    const result = await supabase.rpc("complete_booking_service_session", {
      p_booking_id: bookingId,
      p_completion_source: "staff_manual",
      p_actor_staff_id: me.id,
    });
    rpcError = result.error;
    const payload =
      result.data && typeof result.data === "object" && !Array.isArray(result.data)
        ? (result.data as Record<string, unknown>)
        : null;
    if (typeof payload?.completed_at === "string") {
      timestamp = payload.completed_at;
    }
    alreadyTransitioned = payload?.already_completed === true;
    requiresTimestampRead = false;
  } else {
    // Early checks provide useful errors. The RPC repeats role, assignment,
    // branch, lifecycle and transition checks while holding the row locks.
    const result = await createAdminClient().rpc("advance_staff_booking_progress", {
      p_booking_id: bookingId,
      p_next_status: nextStatus,
      p_actor_staff_id: me.id,
    });
    rpcError = result.error;
  }

  if (rpcError) {
    if (nextStatus === "session_started") {
      logError("staff_progress.start_failed", { code: rpcError.code });
      return { ok: false, ...serviceStartError(rpcError) };
    }
    if (rpcError.message.includes("ROOM_IN_TURNOVER")) {
      return {
        ok: false,
        code: "ROOM_IN_TURNOVER",
        message:
          "Assigned room is awaiting or undergoing cleaning turnover. Complete room turnover in Utility before starting service.",
      };
    }
    logError("staff_progress.update_failed", {
      bookingId,
      actorId: me.id,
      branchId: booking.branch_id,
      currentStatus,
      nextStatus,
      error: rpcError,
    });
    return {
      ok: false,
      code: "DATABASE_ERROR",
      message: rpcError.message,
    };
  }

  if ((nextStatus === "travel_started" || nextStatus === "arrived") && booking.branch_id) {
    const actorLabel = me.nickname?.trim() || me.full_name?.trim() || (isDriver ? "Driver" : "Therapist");
    const isArrival = nextStatus === "arrived";
    void createNotificationOnce({
      branchId: booking.branch_id,
      targetWorkspace: "crm",
      actorStaffId: me.id,
      type: "booking_status_changed",
      title: isArrival
        ? `${actorLabel} arrived at customer location`
        : `${actorLabel} started Home Service travel`,
      body: isArrival
        ? "On-site arrival confirmed from Staff PWA."
        : "En route to customer destination.",
      entityType: "booking",
      entityId: bookingId,
      actionHref: `/crm/dispatch?bookingId=${encodeURIComponent(bookingId)}&view=map`,
      priority: "normal",
      requiresAction: false,
      dedupeKey: `crm-ops-feedback:progress:${bookingId}:${nextStatus}`,
      metadata: { crm_operational_feedback: true, feedback_kind: `booking_${nextStatus}` },
    }).catch(() => undefined);
  }

  if ((nextStatus === "session_started" || nextStatus === "completed") && !alreadyTransitioned) {
    await publishServiceTransition({
      bookingId,
      branchId: booking.branch_id,
      actorStaffId: me.id,
      transition: nextStatus === "session_started" ? "started" : "completed",
    }).catch((error) =>
      logError("staff_progress.transition_notification_failed", { bookingId, error })
    );
  }

  if (requiresTimestampRead) {
    const timestampField = getTimestampFieldForProgressStatus(nextStatus) ?? "updated_at";
    const { data: updated } = await supabase
      .from("bookings")
      .select(timestampField)
      .eq("id", bookingId)
      .single();

    timestamp = (updated?.[timestampField as keyof typeof updated] as string | null) ?? timestamp;
  }

  let turnoverSyncStatus: "synced" | "failed" | "skipped" | undefined;
  let turnoverWarning: string | undefined;

  if (nextStatus === "completed") {
    const turnoverResult = await triggerUtilityRoomTurnoverOnServiceCompletion({
      bookingId,
      actorStaffId: me.id,
    }).catch((err) => {
      logError("staff_progress.turnover_trigger_failed", { bookingId, error: err });
      return { ok: false, error: err instanceof Error ? err.message : String(err) } as const;
    });

    if (!turnoverResult.ok) {
      logError("staff_progress.turnover_sync_failed", {
        bookingId,
        branchId: booking.branch_id,
        error: turnoverResult.error,
      });
      turnoverSyncStatus = "failed";
      turnoverWarning =
        "Service completed, but room turnover task synchronization failed. Manual turnover sync required.";
    } else if (turnoverResult.skipped) {
      turnoverSyncStatus = "skipped";
    } else {
      turnoverSyncStatus = "synced";
    }
  }

  const collectionWarning =
    nextStatus === "completed" && booking.delivery_type === "home_service"
      ? await confirmDriverCollectionReady(supabase, bookingId)
      : undefined;

  logBusinessEvent("staff_progress.updated", {
    bookingId,
    branchId: booking.branch_id,
    actorId: me.id,
    workspace: me.system_role,
    previousStatus: currentStatus,
    nextStatus,
    bookingType,
  });

  revalidateStaffAndOperationalSurfaces(booking.branch_id);

  return {
    ok: true,
    bookingId,
    status: nextStatus,
    timestamp,
    ...(turnoverSyncStatus ? { turnoverSyncStatus } : {}),
    ...(turnoverWarning ? { turnoverWarning } : {}),
    ...(collectionWarning ? { collectionWarning } : {}),
  };
}

// ── Auto-complete due session ─────────────────────────────────────────────────
// Called by the countdown timer when the service duration expires.
// Server validates booking state + server time independently.
export async function autoCompleteDueSessionAction(
  bookingId: string
): Promise<BookingProgressResult> {
  void bookingId;
  return {
    ok: false,
    code: "INVALID_TRANSITION",
    message:
      "Sessions are never completed automatically. Use Complete Service when the customer is actually finished.",
  };
}

function getInvalidTransitionMessage(
  bookingType: string,
  current: BookingProgressStatus,
  next: BookingProgressStatus
): string {
  if (bookingType === "home_service") {
    if (current === "not_started" && next !== "travel_started") {
      return "You must start travel first.";
    }
    if (current === "travel_started" && next !== "arrived") {
      return "You can only mark arrived after starting travel.";
    }
    if (current === "arrived" && next !== "session_started") {
      return "You can only start the session after arriving.";
    }
    if (current === "session_started" && next !== "completed") {
      return "You can only complete after starting the session.";
    }
  }

  if (bookingType === "in_spa") {
    if (
      current === "not_started" &&
      next !== "checked_in" &&
      next !== "session_started" &&
      next !== "no_show"
    ) {
      return "You may check in, start service directly, or mark no-show.";
    }
    if (current === "checked_in" && next !== "session_started" && next !== "no_show") {
      return "You can start the session or mark no-show.";
    }
    if (current === "session_started" && next !== "completed") {
      return "You can only complete the appointment.";
    }
  }

  if (bookingType === "online") {
    if (current === "not_started" && next !== "session_started") {
      return "You can only start the session.";
    }
    if (current === "session_started" && next !== "completed") {
      return "You can only complete the appointment.";
    }
  }

  if (current === "completed" || current === "no_show") {
    return "This appointment has already been concluded.";
  }

  return "Invalid progress transition.";
}

// ── Weekly view — own bookings + schedule for the next 7 days ─────────────
export async function getMyWeekAction(fromDate: string, toDate: string) {
  const me = await getMyStaffRecord();
  if (!me) return { error: "Unauthorized" };

  const [bookings, schedule, overrides, blocks] = await Promise.all([
    getMyUpcomingBookings(me.id, fromDate, toDate),
    getStaffSchedule(me.id),
    getStaffOverrides(me.id, fromDate),
    getBlockedTimes(me.id, fromDate, toDate),
  ]);

  return { bookings, schedule, overrides, blocks, staff: me };
}

// ── Personal stats for current month ─────────────────────────────────────
export async function getMyStatsAction(year: number, month: number) {
  const me = await getMyStaffRecord();
  if (!me) return { error: "Unauthorized" };
  return getMyMonthlyStats(me.id, year, month);
}

// ── Personal profile details ─────────────────────────────────────────────
export const getMyProfileAction = cache(async () => {
  const me = await getMyStaffRecord();
  if (!me) return { error: "Unauthorized" };
  return { staff: me };
});

// ── Driver: today's dispatch jobs ─────────────────────────────────────────
import { getDispatchData } from "@/lib/queries/dispatch-queries";
import { resolveStaffPwaOperationalGroup } from "@/lib/auth/workspace-access";
import { journeyToDispatchItem, type DriverJourney } from "@/lib/driver/journey";
import { resolveScheduleForStaffDay } from "@/lib/schedule/resolve-staff-schedule";
import { formatTime12h } from "@/lib/utils/time-format";
import { getDayOfWeekFromYmd } from "@/lib/engine/slot-time";
import type { RealDispatchItem, DispatchStats } from "@/lib/queries/dispatch-queries";

export type DriverShiftSummary = {
  status: "resolved" | "day_off" | "missing" | "conflict";
  label: string;
  startTime: string | null;
  endTime: string | null;
};

export type DriverJobsResult =
  | { error: string }
  | {
      items: RealDispatchItem[];
      stats: DispatchStats;
      staff: StaffPortalStaff;
      businessDate?: string;
      shiftSummary?: DriverShiftSummary;
    };

function mergeUnifiedJourneysIntoItems(
  items: RealDispatchItem[],
  journeys: DriverJourney[],
  branchId: string,
  filterFn: (item: RealDispatchItem) => boolean
): RealDispatchItem[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const j of journeys) {
    if (byId.has(j.bookingId)) continue;
    const mapped = journeyToDispatchItem(j, branchId);
    if (filterFn(mapped)) {
      byId.set(mapped.id, mapped);
    }
  }
  return Array.from(byId.values()).sort((a, b) =>
    `${a.bookingDate}T${a.startTime}`.localeCompare(`${b.bookingDate}T${b.startTime}`)
  );
}

async function loadDriverShiftSummary(
  staff: StaffPortalStaff,
  date: string
): Promise<DriverShiftSummary> {
  try {
    const [schedules, overrides] = await Promise.all([
      getStaffSchedule(staff.id),
      getStaffOverrides(staff.id, date),
    ]);
    const dow = getDayOfWeekFromYmd(date);
    const dayRows = schedules.filter((s) => s.day_of_week === dow);
    const ov = overrides.find((o) => o.override_date === date) ?? null;
    const resolved = resolveScheduleForStaffDay({
      override: ov
        ? {
            is_day_off: ov.is_day_off,
            shift_type: ov.shift_type,
            start_time: ov.start_time,
            end_time: ov.end_time,
          }
        : null,
      individualRows: dayRows.map((s) => ({
        id: s.id,
        shift_type: s.shift_type,
        start_time: s.start_time,
        end_time: s.end_time,
        is_active: s.is_active,
        window_order: s.window_order,
        ends_next_day: s.ends_next_day,
      })),
      staff: { system_role: staff.system_role, staff_type: staff.staff_type },
      operational: true,
    });
    if (resolved.status === "resolved" && resolved.windows.length > 0) {
      const startTime = resolved.windows[0]!.startTime;
      const endTime = resolved.windows[resolved.windows.length - 1]!.endTime;
      return {
        status: "resolved",
        label: `${formatTime12h(startTime)} – ${formatTime12h(endTime)}`,
        startTime,
        endTime,
      };
    }
    if (resolved.status === "day_off") {
      return { status: "day_off", label: "Day off", startTime: null, endTime: null };
    }
    if (resolved.status === "conflict") {
      return { status: "conflict", label: "Schedule needs review", startTime: null, endTime: null };
    }
    return { status: "missing", label: "No shift scheduled", startTime: null, endTime: null };
  } catch {
    return { status: "missing", label: "Shift schedule unavailable", startTime: null, endTime: null };
  }
}

async function loadDriverWorkspace(
  options: { date?: string; history?: boolean; bookingId?: string; includeShiftSummary?: boolean } = {}
) {
  const me = await getMyStaffRecord();
  if (!me || resolveStaffPwaOperationalGroup(me.system_role, me.staff_type) !== "driver") {
    throw new Error("Unauthorized");
  }
  if (!me.branch_id) throw new Error("Driver branch unavailable.");
  const today = await getProviderBusinessDate(me.branch_id);
  const targetDate = options.date ?? today;
  const from = new Date(today + "T12:00:00Z");
  from.setUTCDate(from.getUTCDate() - 30);
  const to = new Date(today + "T12:00:00Z");
  to.setUTCDate(to.getUTCDate() + 14);
  const journeysPromise =
    process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED === "true"
      ? import("@/lib/driver/server")
          .then(({ readDriverJourneys }) => readDriverJourneys(options.bookingId))
          .catch(() => [] as DriverJourney[])
      : Promise.resolve([] as DriverJourney[]);
  const scope = {
    branchId: me.branch_id,
    date: targetDate,
    role: "driver",
    staffId: me.id,
    throwOnError: true,
  };
  const [data, history, journeys, shiftSummary] = await Promise.all([
    getDispatchData({ ...scope, ...(options.bookingId ? { bookingId: options.bookingId } : {}) }),
    options.history
      ? getDispatchData({
          ...scope,
          dateFrom: from.toISOString().slice(0, 10),
          dateTo: to.toISOString().slice(0, 10),
        })
      : Promise.resolve(null),
    journeysPromise,
    options.includeShiftSummary ? loadDriverShiftSummary(me, targetDate) : Promise.resolve(undefined),
  ]);
  return { data, history, journeys, shiftSummary, staff: me, today };
}

export async function getMyDriverJobsAction(date?: string): Promise<DriverJobsResult> {
  try {
    const { data, journeys, shiftSummary, staff, today } = await loadDriverWorkspace({
      date,
      includeShiftSummary: true,
    });
    const targetDate = date ?? today;
    const mergedItems = mergeUnifiedJourneysIntoItems(
      data.items,
      journeys,
      staff.branch_id!,
      (item) => item.bookingDate === targetDate || item.dispatchStatus === "in_route"
    );
    return {
      items: mergedItems,
      stats: data.stats,
      staff,
      businessDate: targetDate,
      shiftSummary,
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Driver work unavailable." };
  }
}

export type DriverAllJobsResult =
  | { error: string }
  | {
      today: RealDispatchItem[];
      recent: RealDispatchItem[];
      staff: StaffPortalStaff;
      businessDate?: string;
    };

export async function getMyDriverAllJobsAction(): Promise<DriverAllJobsResult> {
  try {
    const { data, history, journeys, staff, today } = await loadDriverWorkspace({ history: true });
    const mergedToday = mergeUnifiedJourneysIntoItems(
      data.items.filter((item) => item.bookingDate === today),
      journeys,
      staff.branch_id!,
      (item) => item.bookingDate === today
    );
    const mergedOther = mergeUnifiedJourneysIntoItems(
      (history?.items ?? []).filter((item) => item.bookingDate !== today),
      journeys,
      staff.branch_id!,
      (item) => item.bookingDate !== today
    );
    return {
      today: mergedToday,
      recent: mergedOther,
      staff,
      businessDate: today,
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Driver trips unavailable." };
  }
}

export type DriverJobByIdResult =
  | { error: string }
  | {
      job: RealDispatchItem & { durationMinutes: number | null; notes: string | null };
      staff: StaffPortalStaff;
    };

export async function getMyDriverJobByIdAction(bookingId: string): Promise<DriverJobByIdResult> {
  if (!bookingId) return { error: "Job not found" };
  try {
    const { data, journeys, staff } = await loadDriverWorkspace({ bookingId });
    const job =
      data.items[0] ??
      (journeys[0] ? journeyToDispatchItem(journeys[0], staff.branch_id) : undefined);
    if (!job) return { error: "Job not found" };
    // No arbitrary booking metadata or internal notes cross the Driver boundary.
    return { job: { ...job, durationMinutes: null, notes: null }, staff };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Driver trip unavailable." };
  }
}

// ── Driver: monthly stats (by driver_id) ──────────────────────────────────
export type DriverMonthlyStats = {
  totalJobs: number;
  completedJobs: number;
  cancelledJobs: number;
  inProgressJobs: number;
};

export type DriverStatsResult = { error: string } | DriverMonthlyStats;

export async function getMyDriverStatsAction(
  year: number,
  month: number
): Promise<DriverStatsResult> {
  const me = await getMyStaffRecord();
  if (!me || resolveStaffPwaOperationalGroup(me.system_role, me.staff_type) !== "driver")
    return { error: "Unauthorized" };
  if (!me.branch_id) return { error: "Driver branch unavailable." };
  if (
    !Number.isInteger(year) ||
    year < 2000 ||
    year > 2100 ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  )
    return { error: "Invalid period" };

  const supabase = await createClient();
  const fromDate = `${year}-${String(month).padStart(2, "0")}-01`;
  const toDate = new Date(year, month, 0).toISOString().split("T")[0]!;

  const { data, error } = await supabase
    .from("bookings")
    .select("id, status")
    .eq("driver_id", me.id)
    .eq("branch_id", me.branch_id)
    .eq("delivery_type", "home_service")
    .gte("booking_date", fromDate)
    .lte("booking_date", toDate);

  if (error) return { error: error.message };

  const rows = data ?? [];
  return {
    totalJobs: rows.length,
    completedJobs: rows.filter((r) => r.status === "completed").length,
    cancelledJobs: rows.filter((r) => r.status === "cancelled" || r.status === "no_show").length,
    inProgressJobs: rows.filter((r) => r.status === "in_progress").length,
  };
}

