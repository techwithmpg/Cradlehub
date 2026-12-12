import { canonicalizeSystemRole } from "@/constants/staff-roles";
import { canManageBookings } from "@/lib/auth/crm-permissions";
import { resolveStaffPwaOperationalGroup } from "@/lib/auth/workspace-access";
import type { WorkspaceNotification } from "@/lib/notifications/types";
import { sanitizeStaffNoticeText } from "./notice-formatting";

export type NoticeStaff = { id: string; branch_id: string; system_role: string; staff_type?: string | null };

export function staffNotificationWorkspace(staff: Pick<NoticeStaff, "system_role" | "staff_type">) {
  const group = resolveStaffPwaOperationalGroup(staff.system_role, staff.staff_type);
  if (group === "crm_general") return canManageBookings(staff.system_role) ? "crm" : "staff";
  return group === "provider" ? "staff" : group;
}

export function isCurrentNotice(notice: WorkspaceNotification, now = Date.now()) {
  if (!["unread", "read"].includes(notice.status) || notice.resolved_at) return false;
  const created = Date.parse(notice.created_at);
  if (!Number.isFinite(created) || created < now - 30 * 86400000) return false;
  const metadata = notice.metadata && typeof notice.metadata === "object" && !Array.isArray(notice.metadata) ? notice.metadata : {};
  const expires = typeof metadata.expires_at === "string" ? Date.parse(metadata.expires_at) : null;
  return expires === null || (Number.isFinite(expires) && expires > now);
}

export type NoticeMatchOptions = {
  allowedBranchIds?: ReadonlySet<string>;
};

export function noticeMatchesStaff(
  notice: WorkspaceNotification,
  staff: NoticeStaff,
  now = Date.now(),
  options?: NoticeMatchOptions
) {
  if (!isCurrentNotice(notice, now)) return false;
  const workspace = staffNotificationWorkspace(staff);
  if (!workspace || notice.target_workspace !== workspace) return false;
  if (notice.recipient_staff_id && notice.recipient_staff_id !== staff.id) return false;
  if (workspace === "crm") {
    if (notice.branch_id !== staff.branch_id) return false;
  } else {
    if (!notice.recipient_staff_id) return false;
    const branchAllowed = Boolean(
      notice.branch_id &&
        (notice.branch_id === staff.branch_id || options?.allowedBranchIds?.has(notice.branch_id))
    );
    if (!branchAllowed) return false;
  }
  return !notice.target_role || canonicalizeSystemRole(notice.target_role) === canonicalizeSystemRole(staff.system_role);
}

export function staffNoticeHref(
  notice: Pick<WorkspaceNotification, "type" | "entity_type" | "entity_id" | "action_href">,
  workspace: string
): string {
  if (notice.type === "attendance_clock_in_reminder") return "/staff/scan";
  if (notice.type.startsWith("shift_swap_")) return "/staff/shift-requests";
  if (notice.type === "attendance_device_recovery" && notice.action_href) return notice.action_href;
  if (notice.type === "staff_profile_incomplete" && notice.action_href) return notice.action_href;
  if (notice.type.startsWith("attendance_")) return "/staff/attendance";
  if (workspace === "driver" && notice.entity_type === "booking" && notice.entity_id) {
    const id = encodeURIComponent(notice.entity_id);
    return notice.type === "home_service_assigned"
      ? `/staff/driver/map?bookingId=${id}`
      : `/staff/driver/trips/${id}`;
  }
  if (workspace === "driver") return "/staff/driver";
  if (workspace === "utility") {
    return notice.entity_id
      ? `/staff/utility/work?bookingId=${encodeURIComponent(notice.entity_id)}`
      : "/staff/utility/work";
  }
  if (workspace === "crm") {
    if (notice.type.startsWith("attendance_")) return "/crm/attendance?tab=exceptions";
    return notice.entity_type === "booking" && notice.entity_id
      ? `/crm/bookings?bookingId=${encodeURIComponent(notice.entity_id)}`
      : "/crm/today";
  }
  if (notice.entity_type === "booking") {
    return "/staff/progress";
  }
  return "/staff/notices";
}

export function safeAttendanceNoticeCopy(
  notice: Pick<WorkspaceNotification, "type" | "title" | "body"> &
    Partial<Pick<WorkspaceNotification, "dedupe_key" | "metadata" | "created_at">>
) {
  if (
    notice.type === "attendance_clock_out_reminder" &&
    notice.dedupe_key?.startsWith("staff-clock-out-reminder:")
  ) {
    const metadata =
      notice.metadata && typeof notice.metadata === "object" && !Array.isArray(notice.metadata)
        ? (notice.metadata as Record<string, unknown>)
        : null;
    if (metadata?.attendanceVersion === 2) {
      const portalEligible = metadata.portalClockOutEligible === true;
      const isFinalHomeService = metadata.reminderKind === "final_home_service";
      const sanitized = sanitizeStaffNoticeText({
        type: notice.type,
        title:
          metadata.interval === 1
            ? "Time to clock out"
            : metadata.interval === 2
              ? "Clock-out reminder"
              : metadata.interval === 3
                ? "Clock-out overdue"
                : "You forgot to clock out",
        body: isFinalHomeService
          ? portalEligible
            ? 'Your final home-service assignment and wrap-up buffer are complete with no remaining duty. Open My Attendance and tap "Clock out" if eligible, or use the branch QR.'
            : "Your final home-service assignment and wrap-up buffer are complete with no remaining duty. Open My Attendance to scan the branch QR or contact CRM for help."
          : portalEligible
            ? 'Your authorized shift has ended with no active duty remaining. Open My Attendance and tap "Clock out" if eligible, or use the branch QR.'
            : "Your authorized shift has ended with no active duty remaining. Open My Attendance to scan the branch QR to clock out, or contact CRM for assistance.",
        createdAt: notice.created_at,
        metadata: notice.metadata,
      });
      return {
        title: sanitized.title,
        body: sanitized.body,
        isExpiredHistorical: sanitized.isExpiredHistorical,
        historicalDateLabel: sanitized.historicalDateLabel,
      };
    }
    const sanitized = sanitizeStaffNoticeText({
      type: notice.type,
      title: "You forgot to clock out",
      body: "Your expected shift has ended, but your attendance is still open. Clock out here if eligible, use the branch QR, or contact CRM for assistance.",
      createdAt: notice.created_at,
      metadata: notice.metadata,
    });
    return {
      title: sanitized.title,
      body: sanitized.body,
      isExpiredHistorical: sanitized.isExpiredHistorical,
      historicalDateLabel: sanitized.historicalDateLabel,
    };
  }
  if (["attendance_clock_out_reminder", "attendance_closing_escalation"].includes(notice.type)) {
    const sanitized = sanitizeStaffNoticeText({
      type: notice.type,
      title: "Attendance needs review",
      body: "Review your current attendance and work. Clock-out eligibility is checked by the server; this notice does not end your shift.",
      createdAt: notice.created_at,
      metadata: notice.metadata,
    });
    return {
      title: sanitized.title,
      body: sanitized.body,
      isExpiredHistorical: sanitized.isExpiredHistorical,
      historicalDateLabel: sanitized.historicalDateLabel,
    };
  }
  return sanitizeStaffNoticeText({
    type: notice.type,
    title: notice.title,
    body: notice.body,
    createdAt: notice.created_at,
    metadata: notice.metadata,
  });
}


