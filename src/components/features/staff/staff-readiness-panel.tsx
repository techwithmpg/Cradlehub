"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  Clock,
  HelpCircle,
  Lock,
  MinusCircle,
  Send,
  Smartphone,
  Sparkles,
  UserCog,
  WifiOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { sendTargetedStaffReadinessReminderAction } from "@/lib/actions/staff-readiness-actions";
import type {
  ProfileChecklistItem,
  ProfileChecklistItemId,
  ProfileRequirementStatus,
} from "@/lib/staff/profile-completeness";
import type { StaffMemberReadinessOverview } from "@/lib/staff/staff-readiness-summary";
import type { StaffMember } from "./staff-management-utils";

const REMINDABLE_SET = new Set<ProfileChecklistItemId>([
  "full_name",
  "avatar_url",
  "attendance_phone",
  "notification_permission",
  "push_subscription",
]);

function formatVerifiedTimestamp(iso: string | null | undefined): string {
  if (!iso) return "Not recorded";
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "Not recorded";
  return new Date(ms).toLocaleString("en-PH", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function requirementBadge(status: ProfileRequirementStatus) {
  switch (status) {
    case "complete":
      return {
        label: "Complete",
        className: "border-emerald-200 bg-emerald-50 text-emerald-800",
        Icon: CheckCircle2,
      };
    case "incomplete":
      return {
        label: "Staff action",
        className: "border-amber-200 bg-amber-50 text-amber-800",
        Icon: AlertCircle,
      };
    case "requires_management":
      return {
        label: "Management",
        className: "border-red-200 bg-red-50 text-red-800",
        Icon: Lock,
      };
    case "not_applicable":
      return {
        label: "N/A",
        className:
          "border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)] text-[var(--cs-text-muted)]",
        Icon: MinusCircle,
      };
    default:
      return {
        label: "Unverified",
        className:
          "border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)] text-[var(--cs-text-secondary)]",
        Icon: HelpCircle,
      };
  }
}

function deviceStatusLabel(
  status: StaffMemberReadinessOverview["evaluation"]["operationalReadiness"]["deviceStatus"]
) {
  switch (status) {
    case "trusted":
      return {
        label: "Trusted active phone",
        tone: "text-emerald-800 bg-emerald-50 border-emerald-200",
      };
    case "pending_trust":
      return {
        label: "Registered (trust pending)",
        tone: "text-amber-800 bg-amber-50 border-amber-200",
      };
    case "security_blocked":
      return { label: "Security restricted", tone: "text-red-800 bg-red-50 border-red-200" };
    case "revoked":
      return { label: "Previous phone revoked", tone: "text-red-800 bg-red-50 border-red-200" };
    case "unregistered":
      return { label: "Not registered", tone: "text-amber-800 bg-amber-50 border-amber-200" };
    case "not_required":
      return {
        label: "Not required for role",
        tone: "text-[var(--cs-text-muted)] bg-[var(--cs-surface-warm)] border-[var(--cs-border-soft)]",
      };
    default:
      return {
        label: "Unavailable",
        tone: "text-[var(--cs-text-secondary)] bg-[var(--cs-surface-warm)] border-[var(--cs-border-soft)]",
      };
  }
}

export function StaffReadinessPanel({
  staff,
  overview,
  workspaceContext,
  onEditStaff,
  onManageServices,
}: {
  staff: StaffMember;
  overview: StaffMemberReadinessOverview;
  workspaceContext: "owner" | "manager" | "crm";
  onEditStaff?: (staff: StaffMember) => void;
  onManageServices?: (staff: StaffMember) => void;
}) {
  const [sendingItemId, setSendingItemId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const { evaluation, deviceSummary } = overview;
  const { operationalReadiness } = evaluation;
  const deviceMeta = deviceStatusLabel(operationalReadiness.deviceStatus);

  const managementItems = evaluation.items.filter(
    (item) => item.managementManaged && item.status !== "not_applicable"
  );
  const staffItems = evaluation.items.filter(
    (item) => !item.managementManaged && item.status !== "not_applicable"
  );
  const excludedItems = evaluation.items.filter((item) => item.status === "not_applicable");

  const handleSendReminder = (requirementId: ProfileChecklistItemId) => {
    setSendingItemId(requirementId);
    startTransition(async () => {
      try {
        const result = await sendTargetedStaffReadinessReminderAction({
          staffId: staff.id,
          requirementId,
        });
        if (result.ok) {
          toast.success(result.message);
        } else {
          toast.error(result.message);
        }
      } finally {
        setSendingItemId(null);
      }
    });
  };

  const renderChecklistAction = (item: ProfileChecklistItem) => {
    if (item.status === "complete" || item.status === "not_applicable") return null;

    if (item.id === "service_capabilities" && onManageServices) {
      return (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs"
          onClick={() => onManageServices(staff)}
        >
          <Sparkles className="size-3.5" aria-hidden="true" />
          Manage Services
        </Button>
      );
    }

    if (
      item.managementManaged &&
      [
        "contact_phone",
        "professional_level",
        "staff_role",
        "account_active",
        "branch_assignment",
      ].includes(item.id) &&
      onEditStaff
    ) {
      return (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs"
          onClick={() => onEditStaff(staff)}
        >
          <UserCog className="size-3.5" aria-hidden="true" />
          Edit Profile
        </Button>
      );
    }

    const canSendStaffReminder =
      !item.managementManaged &&
      staff.is_active &&
      !staff.archived_at &&
      !staff.merged_into_staff_id &&
      Boolean(staff.branch_id) &&
      REMINDABLE_SET.has(item.id);

    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {item.actionHref && item.actionLabel && (
          <Button asChild type="button" variant="outline" size="sm" className="h-7 px-2.5 text-xs">
            <Link href={item.actionHref}>{item.actionLabel}</Link>
          </Button>
        )}
        {canSendStaffReminder && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isPending && sendingItemId === item.id}
            className="h-7 border-[var(--cs-sand)]/40 bg-[var(--cs-sand-tint)] px-2.5 text-xs text-[var(--cs-sand-dark)] hover:bg-[var(--cs-sand-mist)]"
            onClick={() => handleSendReminder(item.id)}
          >
            <Send className="size-3" aria-hidden="true" />
            {isPending && sendingItemId === item.id ? "Sending…" : "Remind Staff"}
          </Button>
        )}
      </div>
    );
  };

  const renderGroup = (title: string, subtitle: string, items: ProfileChecklistItem[]) => (
    <div className="rounded-xl border border-[var(--cs-border)] p-3.5">
      <div className="mb-2.5">
        <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-[var(--cs-text-muted)]">
          {title}
        </h4>
        <p className="mt-0.5 text-xs text-[var(--cs-text-muted)]">{subtitle}</p>
      </div>
      <ul className="divide-y divide-[var(--cs-border-soft)]">
        {items.map((item) => {
          const badge = requirementBadge(item.status);
          const BadgeIcon = badge.Icon;
          return (
            <li key={item.id} className="space-y-1.5 py-2.5 first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--cs-text)]">{item.label}</div>
                  <p className="mt-0.5 text-xs text-[var(--cs-text-secondary)]">{item.detail}</p>
                </div>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[0.6875rem] font-semibold ${badge.className}`}
                >
                  <BadgeIcon className="size-3" aria-hidden="true" />
                  {badge.label}
                </span>
              </div>
              {renderChecklistAction(item)}
            </li>
          );
        })}
      </ul>
    </div>
  );

  return (
    <div className="mt-3 space-y-3">
      {/* Persistent Profile Completion (never affected by connection/push/telemetry state) */}
      <div className="rounded-xl border border-[var(--cs-border)] bg-[var(--cs-surface-warm)] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="m-0 text-sm font-semibold text-[var(--cs-text)]">Profile Completion</h3>
            <p className="mt-0.5 text-xs text-[var(--cs-text-muted)]">
              Persistent configuration ({evaluation.completedCount}/
              {evaluation.applicableVerifiedCount} verified). Temporary outages do not reduce this
              score.
            </p>
          </div>
          <span
            className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-bold ${
              evaluation.percentComplete >= 100
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-amber-200 bg-amber-50 text-amber-800"
            }`}
          >
            {evaluation.percentComplete}%
          </span>
        </div>

        <div
          role="progressbar"
          aria-label="Staff profile completion percentage"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={evaluation.percentComplete}
          className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[var(--cs-border)]"
        >
          <div
            className="h-full rounded-full bg-[var(--cs-sand-dark)] transition-[width]"
            style={{ width: `${evaluation.percentComplete}%` }}
          />
        </div>

        {evaluation.outstandingCount > 0 && (
          <p className="mt-2 text-xs text-[var(--cs-text-secondary)]">
            {evaluation.managementActionCount > 0
              ? `${evaluation.managementActionCount} management action${evaluation.managementActionCount === 1 ? "" : "s"}`
              : null}
            {evaluation.managementActionCount > 0 && evaluation.staffActionCount > 0 ? " · " : null}
            {evaluation.staffActionCount > 0
              ? `${evaluation.staffActionCount} staff action${evaluation.staffActionCount === 1 ? "" : "s"}`
              : null}
          </p>
        )}
      </div>

      {/* Operational Readiness & Verified Telemetry */}
      <div className="rounded-xl border border-[var(--cs-border)] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Smartphone className="size-4 text-[var(--cs-sand-dark)]" aria-hidden="true" />
            <h3 className="m-0 text-sm font-semibold text-[var(--cs-text)]">
              Operational &amp; Device Readiness
            </h3>
          </div>
          <span
            className={`rounded-full border px-2 py-0.5 text-[0.6875rem] font-semibold ${deviceMeta.tone}`}
          >
            {operationalReadiness.summaryLabel}
          </span>
        </div>
        <p className="mt-1 text-xs text-[var(--cs-text-muted)]">{operationalReadiness.detail}</p>

        <dl className="mt-3 space-y-2 border-t border-[var(--cs-border-soft)] pt-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[var(--cs-text-muted)]">Attendance phone state</dt>
            <dd className="m-0 font-semibold text-[var(--cs-text)]">
              {deviceMeta.label}
              {deviceSummary?.primaryDeviceLabel ? ` (${deviceSummary.primaryDeviceLabel})` : ""}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="flex items-center gap-1 text-[var(--cs-text-muted)]">
              <Clock className="size-3" aria-hidden="true" />
              Last device seen
            </dt>
            <dd className="m-0 font-medium text-[var(--cs-text)]">
              {formatVerifiedTimestamp(operationalReadiness.timestamps.deviceLastSeenAt)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[var(--cs-text-muted)]">Last QR/service scan</dt>
            <dd className="m-0 font-medium text-[var(--cs-text)]">
              {formatVerifiedTimestamp(operationalReadiness.timestamps.deviceLastScanAt)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="flex items-center gap-1 text-[var(--cs-text-muted)]">
              <Bell className="size-3" aria-hidden="true" />
              Push subscription
            </dt>
            <dd className="m-0 font-medium text-[var(--cs-text)]">
              {operationalReadiness.pushSubscriptionStatus === "active"
                ? `Active (${operationalReadiness.verifiedCounts.activePushSubscriptions})`
                : operationalReadiness.pushSubscriptionStatus === "failing"
                  ? "Registered (latest delivery failed)"
                  : operationalReadiness.pushSubscriptionStatus === "missing"
                    ? "Not registered"
                    : operationalReadiness.pushSubscriptionStatus === "not_configured"
                      ? "Push not configured on server"
                      : "Unavailable"}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[var(--cs-text-muted)]">Browser permission</dt>
            <dd className="m-0 font-medium text-[var(--cs-text-secondary)]">
              Unavailable remotely (device-only)
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[var(--cs-text-muted)]">Last push accepted by provider</dt>
            <dd className="m-0 font-medium text-[var(--cs-text)]">
              {formatVerifiedTimestamp(operationalReadiness.timestamps.pushLastSuccessAt)}
            </dd>
          </div>
          {operationalReadiness.timestamps.pushLastFailureAt && (
            <div className="flex items-center justify-between gap-2">
              <dt className="text-red-700">Last push delivery failure</dt>
              <dd className="m-0 font-medium text-red-700">
                {formatVerifiedTimestamp(operationalReadiness.timestamps.pushLastFailureAt)}
              </dd>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <dt className="flex items-center gap-1 text-[var(--cs-text-muted)]">
              <WifiOff className="size-3" aria-hidden="true" />
              Live realtime session
            </dt>
            <dd className="m-0 font-medium text-[var(--cs-text-secondary)]">
              Not verifiable remotely
            </dd>
          </div>
        </dl>
        <p className="mt-2 text-[0.6875rem] text-[var(--cs-text-muted)]">
          Push provider acceptance indicates handoff to the browser push service only and does not
          confirm the notification was opened or read. Historical device activity does not prove
          current live connectivity.
        </p>
      </div>

      {renderGroup(
        "Management-Controlled Requirements",
        `Actions completed in ${workspaceContext.toUpperCase()} / branch setup`,
        managementItems
      )}

      {renderGroup(
        "Staff-Controlled Requirements",
        "Self-service setup on the employee's Staff PWA",
        staffItems
      )}

      {excludedItems.length > 0 && (
        <p className="px-1 text-[0.7rem] text-[var(--cs-text-muted)]">
          Excluded for role (not applicable): {excludedItems.map((i) => i.label).join(", ")}.
        </p>
      )}
    </div>
  );
}
