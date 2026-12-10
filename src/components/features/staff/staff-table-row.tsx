"use client";

import Link from "next/link";
import Image from "next/image";
import { MoreHorizontal, Pencil, UserCheck } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StaffRoleBadge, StaffStatusBadge } from "./staff-badges";
import {
  getStaffDisplayMeta,
  getInitials,
  getStaffInternalName,
  getStaffStatus,
  type StaffMember,
  type StaffTab,
} from "./staff-management-utils";
import type { StaffMemberReadinessOverview } from "@/lib/staff/staff-readiness-summary";

type StaffTableRowProps = {
  member: StaffMember;
  activeTab: StaffTab;
  isSelected: boolean;
  onSelectStaff: (staff: StaffMember) => void;
  workspaceContext?: "owner" | "manager" | "crm";
  readiness?: StaffMemberReadinessOverview;
};

export function StaffTableRow({
  member,
  activeTab,
  isSelected,
  onSelectStaff,
  workspaceContext = "owner",
  readiness,
}: StaffTableRowProps) {
  const status = getStaffStatus(member);
  const meta = getStaffDisplayMeta(member);
  const displayName = status === "invited" ? "Invite link generated" : getStaffInternalName(member);
  const position =
    status === "invited"
      ? "Pending invitation"
      : [meta.staffTypeLabel, member.is_head ? "Head / Supervisor" : null, meta.tierLabel]
          .filter(Boolean)
          .join(" · ");
  const subtitle = status === "invited" ? "Pending invitation" : meta.subtitle;
  const basePath = `/${workspaceContext}/staff`;

  return (
    <tr
      aria-selected={isSelected}
      className={[
        "border-b border-[var(--cs-border-soft)] last:border-b-0",
        isSelected ? "bg-[var(--cs-success-bg)]" : "bg-[var(--cs-surface)]",
      ].join(" ")}
    >
      <td className="px-4 py-2.5 align-middle">
        <input
          type="checkbox"
          checked={isSelected}
          onChange={() => onSelectStaff(member)}
          aria-label={`Select ${displayName}`}
          className="size-4 rounded border-[var(--cs-border-strong)] accent-[var(--cs-sand)]"
        />
      </td>
      <td className="min-w-[230px] px-3 py-2.5 align-middle">
        <button
          type="button"
          onClick={() => onSelectStaff(member)}
          className="flex max-w-full items-center gap-3 text-left"
          aria-current={isSelected ? "true" : undefined}
        >
          <StaffAvatar member={member} label={displayName} />
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold text-[var(--cs-text)]">
              {displayName}
            </span>
            <span className="mt-0.5 block truncate text-xs text-[var(--cs-text-muted)]">
              {subtitle}
            </span>
          </span>
        </button>
      </td>
      <td className="max-w-[190px] px-3 py-2.5 align-middle text-sm text-[var(--cs-text-secondary)]">
        <span className="block truncate">{position}</span>
      </td>
      <td className="px-3 py-2.5 align-middle text-sm text-[var(--cs-text-secondary)]">
        <span className="block truncate">
          {member.phone && member.phone !== "0000000000" ? member.phone : "—"}
        </span>
      </td>
      <td className="px-3 py-2.5 align-middle">
        <div className="flex flex-col items-start gap-1">
          <StaffStatusBadge status={status} />
          {readiness && (
            <div className="flex flex-wrap items-center gap-1">
              <span
                className={[
                  "inline-flex items-center rounded-full border px-2 py-0.5 text-[0.6875rem] font-semibold",
                  readiness.evaluation.percentComplete >= 100
                    ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                    : "border-amber-200 bg-amber-50 text-amber-800",
                ].join(" ")}
                title={`${readiness.evaluation.completedCount} of ${readiness.evaluation.applicableVerifiedCount} profile requirements verified`}
              >
                {readiness.evaluation.percentComplete}% profile
              </span>
              {readiness.evaluation.operationalReadiness.status !== "ready" && (
                <span
                  className="inline-flex items-center rounded-full border border-[var(--cs-border)] bg-[var(--cs-surface-warm)] px-1.5 py-0.5 text-[0.65rem] font-medium text-[var(--cs-text-muted)]"
                  title={readiness.evaluation.operationalReadiness.detail}
                >
                  {readiness.evaluation.operationalReadiness.status === "action_required"
                    ? "Setup needed"
                    : readiness.evaluation.operationalReadiness.status === "degraded"
                      ? "Alert issue"
                      : "Partial checks"}
                </span>
              )}
            </div>
          )}
        </div>
      </td>
      <td className="px-3 py-2.5 align-middle">
        <StaffRoleBadge staff={member} />
      </td>
      <td className="px-3 py-2.5 align-middle">
        <StaffRowActions
          member={member}
          activeTab={activeTab}
          onSelectStaff={onSelectStaff}
          basePath={basePath}
        />
      </td>
    </tr>
  );
}

function StaffAvatar({ member, label }: { member: StaffMember; label: string }) {
  if (member.avatar_url) {
    return (
      <Image
        src={member.avatar_url}
        alt=""
        width={36}
        height={36}
        unoptimized
        className="size-9 shrink-0 rounded-full border border-[var(--cs-border)] object-cover"
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-full border border-[var(--cs-border)] bg-[var(--cs-sand-mist)] text-xs font-semibold text-[var(--cs-sand-dark)]"
      title={label}
    >
      {getInitials(label)}
    </span>
  );
}

function StaffRowActions({
  member,
  activeTab,
  onSelectStaff,
  basePath,
}: {
  member: StaffMember;
  activeTab: StaffTab;
  onSelectStaff: (staff: StaffMember) => void;
  basePath: string;
}) {
  const hasEditLink = basePath !== "#";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="flex size-8 items-center justify-center rounded-lg text-[var(--cs-text-muted)] transition hover:bg-[var(--cs-surface-warm)] hover:text-[var(--cs-text)]"
            aria-label={`Open actions for ${getStaffInternalName(member)}`}
          >
            <MoreHorizontal className="size-4" aria-hidden="true" />
          </button>
        }
      />
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuItem onClick={() => onSelectStaff(member)} className="cursor-pointer">
          <UserCheck className="mr-2 size-4" aria-hidden="true" />
          View in panel
        </DropdownMenuItem>
        {hasEditLink && (
          <DropdownMenuItem>
            <Link href={`${basePath}/${member.id}`} className="flex w-full items-center gap-2">
              <Pencil className="size-4" aria-hidden="true" />
              {activeTab === "pending" ? "Review profile" : "Edit profile"}
            </Link>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
