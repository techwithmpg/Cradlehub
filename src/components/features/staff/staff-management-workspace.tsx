"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { LinkIcon, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StaffBranchSection } from "./staff-branch-section";
import { StaffEmptyList } from "./staff-empty-list";
import { StaffFilterBar } from "./staff-filter-bar";
import { StaffPreviewPanel } from "./staff-preview-panel";
import { StaffStatsCards } from "./staff-stats-cards";
import { StaffTabs } from "./staff-tabs";
import {
  getStaffStatus,
  getSystemRoleLabel,
  groupStaffByBranch,
  staffMatchesFilters,
  UNASSIGNED_BRANCH_ID,
  type StaffFilters,
  type StaffMember,
  type StaffTab,
} from "./staff-management-utils";
import type { StaffMemberReadinessOverview } from "@/lib/staff/staff-readiness-summary";

type StaffManagementWorkspaceProps = {
  allStaff: StaffMember[];
  pendingStaff: StaffMember[];
  initialTab: StaffTab;
  workspaceContext?: "owner" | "manager" | "crm";
  readinessMap?: Record<string, StaffMemberReadinessOverview>;
  initialReadinessFilter?: string;
  initialSelectedStaffId?: string | null;
  /** Open the authorized inline staff editor when available. */
  onEditStaff?: (staff: StaffMember) => void;
  /** Open the authorized inline service capability editor when available. */
  onManageServices?: (staff: StaffMember) => void;
  /** Owner-only: open the existing staff work setup editor */
  onEditWorkSetup?: (staff: StaffMember) => void;
  /** CRM-only: callback to toggle staff active/inactive */
  onToggleActive?: (staff: StaffMember) => void;
};

const initialFilters: StaffFilters = {
  search: "",
  branchId: "all",
  role: "all",
  status: "all",
  readiness: "all",
};

export function StaffManagementWorkspace({
  allStaff,
  pendingStaff,
  initialTab,
  workspaceContext = "owner",
  readinessMap,
  initialReadinessFilter,
  initialSelectedStaffId = null,
  onEditStaff,
  onManageServices,
  onEditWorkSetup,
  onToggleActive,
}: StaffManagementWorkspaceProps) {
  const isOwner = workspaceContext === "owner";
  const isCrm = workspaceContext === "crm";
  const basePath = isCrm ? "#" : `/${workspaceContext}/staff`;

  const [activeTab, setActiveTab] = useState<StaffTab>(initialTab);
  const [filters, setFilters] = useState<StaffFilters>(() => ({
    ...initialFilters,
    readiness: initialReadinessFilter || "all",
  }));
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(initialSelectedStaffId);
  const [expandedBranches, setExpandedBranches] = useState<Set<string>>(() => new Set());

  const activeStaff = useMemo(
    () =>
      allStaff.filter(
        (member) => member.is_active && !member.archived_at && !member.merged_into_staff_id
      ),
    [allStaff]
  );
  const pendingStaffList = useMemo(
    () =>
      pendingStaff.filter((member) => {
        if (member.archived_at || member.merged_into_staff_id) return false;
        const status = getStaffStatus(member);
        return status === "awaiting" || status === "invited";
      }),
    [pendingStaff]
  );
  const inactiveStaffList = useMemo(() => {
    const combined = [...allStaff, ...pendingStaff];
    const seen = new Set<string>();
    return combined.filter((member) => {
      if (seen.has(member.id)) return false;
      seen.add(member.id);
      return getStaffStatus(member) === "inactive";
    });
  }, [allStaff, pendingStaff]);

  const staffForCurrentTab = useMemo(() => {
    if (filters.status !== "all") {
      const combined = [...allStaff, ...pendingStaff];
      const seen = new Set<string>();
      return combined.filter((member) => {
        if (seen.has(member.id)) return false;
        seen.add(member.id);
        return true;
      });
    }
    if (activeTab === "active") return activeStaff;
    if (activeTab === "pending") return pendingStaffList;
    if (activeTab === "inactive") return inactiveStaffList;
    return activeStaff;
  }, [
    activeTab,
    activeStaff,
    pendingStaffList,
    inactiveStaffList,
    filters.status,
    allStaff,
    pendingStaff,
  ]);

  const filteredStaff = useMemo(
    () =>
      staffForCurrentTab.filter((member) =>
        staffMatchesFilters(member, filters, readinessMap?.[member.id])
      ),
    [filters, staffForCurrentTab, readinessMap]
  );
  const groupedStaff = useMemo(() => groupStaffByBranch(filteredStaff), [filteredStaff]);
  const visibleStaff = useMemo(() => groupedStaff.flatMap((group) => group.staff), [groupedStaff]);
  const selectedStaff =
    selectedStaffId === ""
      ? null
      : selectedStaffId
        ? (visibleStaff.find((member) => member.id === selectedStaffId) ?? visibleStaff[0] ?? null)
        : (visibleStaff[0] ?? null);

  const awaitingCount = pendingStaff.filter(
    (member) => getStaffStatus(member) === "awaiting"
  ).length;
  const invitedCount = pendingStaff.filter((member) => getStaffStatus(member) === "invited").length;
  const branchCount = getKnownBranchCount([
    ...activeStaff,
    ...pendingStaffList,
    ...inactiveStaffList,
  ]);

  const branchOptions = useMemo(() => {
    const groups = groupStaffByBranch([...activeStaff, ...pendingStaffList, ...inactiveStaffList]);
    return [
      { value: "all", label: "All branches" },
      ...groups.map((group) => ({
        value: group.branchId,
        label: group.branchName,
      })),
    ];
  }, [activeStaff, pendingStaffList, inactiveStaffList]);

  const roleOptions = useMemo(() => {
    const roles = Array.from(
      new Set(
        [...activeStaff, ...pendingStaffList, ...inactiveStaffList].map(
          (member) => member.system_role
        )
      )
    ).sort((a, b) => getSystemRoleLabel(a).localeCompare(getSystemRoleLabel(b)));

    return [
      { value: "all", label: "All access roles" },
      ...roles.map((role) => ({ value: role, label: getSystemRoleLabel(role) })),
    ];
  }, [activeStaff, pendingStaffList, inactiveStaffList]);

  const statusOptions = useMemo(
    () => [
      { value: "all", label: "All statuses" },
      { value: "active", label: "Active" },
      { value: "awaiting", label: "Awaiting approval" },
      { value: "invited", label: "Invite sent" },
      { value: "inactive", label: "Inactive" },
      { value: "archived", label: "Archived" },
    ],
    []
  );

  const readinessOptions = useMemo(
    () =>
      readinessMap
        ? [
            { value: "all", label: "All readiness" },
            { value: "incomplete", label: "Incomplete profiles (<100%)" },
            { value: "missing_schedule", label: "Missing / conflicted schedule" },
            { value: "missing_services", label: "Missing service capabilities" },
            { value: "unregistered_device", label: "Unregistered attendance phone" },
            { value: "notification_issues", label: "Notification setup issues" },
          ]
        : undefined,
    [readinessMap]
  );

  function toggleExpanded(branchId: string) {
    setExpandedBranches((current) => {
      const next = new Set(current);
      if (next.has(branchId)) {
        next.delete(branchId);
      } else {
        next.add(branchId);
      }
      return next;
    });
  }

  return (
    <div className="space-y-4">
      {!isCrm && (
        <header className="flex flex-col gap-3 rounded-xl border border-[var(--cs-border)] bg-[var(--cs-surface)] px-4 py-4 shadow-[var(--cs-shadow-xs)] sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h1 className="m-0 text-2xl font-semibold leading-tight text-[var(--cs-text)]">
              Staff & Access
            </h1>
            <p className="mt-1 mb-0 text-sm text-[var(--cs-text-muted)]">
              {activeStaff.length} active · {awaitingCount} awaiting approval · {invitedCount}{" "}
              invites sent
            </p>
          </div>

          {isOwner && (
            <div className="flex flex-wrap gap-2">
              <Button
                asChild
                variant="outline"
                size="lg"
                className="border-[var(--cs-border)] bg-[var(--cs-surface)] text-[var(--cs-text-secondary)] hover:bg-[var(--cs-surface-warm)]"
              >
                <Link href={`${basePath}/invite`}>
                  <LinkIcon className="size-4" aria-hidden="true" />
                  Invite Link
                </Link>
              </Button>
              <Button
                asChild
                size="lg"
                className="bg-[var(--cs-text)] text-[var(--cs-text-inverse)] hover:bg-[var(--cs-sand-dark)]"
              >
                <Link href={`${basePath}/new`}>
                  <UserPlus className="size-4" aria-hidden="true" />
                  Direct Invite
                </Link>
              </Button>
            </div>
          )}
        </header>
      )}

      <StaffStatsCards
        activeCount={activeStaff.length}
        pendingCount={awaitingCount}
        branchCount={branchCount}
        invitesCount={invitedCount}
      />

      <StaffFilterBar
        filters={filters}
        branchOptions={branchOptions}
        roleOptions={roleOptions}
        statusOptions={statusOptions}
        readinessOptions={readinessOptions}
        onFiltersChange={setFilters}
        onClear={() => setFilters(initialFilters)}
        hideBranchFilter={!isOwner}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <StaffTabs
          activeTab={activeTab}
          activeCount={activeStaff.length}
          pendingCount={pendingStaffList.length}
          inactiveCount={inactiveStaffList.length}
          onTabChange={setActiveTab}
        />
        <p className="m-0 text-sm text-[var(--cs-text-muted)]">
          Showing {filteredStaff.length} of {staffForCurrentTab.length} staff
        </p>
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.85fr)_minmax(360px,1fr)]">
        <div className="min-w-0 space-y-4">
          {groupedStaff.length > 0 ? (
            groupedStaff.map((group) => (
              <StaffBranchSection
                key={group.branchId}
                group={group}
                activeTab={activeTab}
                selectedStaffId={selectedStaff?.id ?? null}
                isExpanded={expandedBranches.has(group.branchId)}
                onSelectStaff={(member) => setSelectedStaffId(member.id)}
                onToggleExpanded={toggleExpanded}
                workspaceContext={workspaceContext}
                readinessMap={readinessMap}
              />
            ))
          ) : (
            <StaffEmptyList activeTab={activeTab} hasFilters={hasActiveFilters(filters)} />
          )}
        </div>

        <StaffPreviewPanel
          staff={selectedStaff}
          onClearSelection={() => setSelectedStaffId("")}
          workspaceContext={workspaceContext}
          onEditStaff={onEditStaff}
          onManageServices={onManageServices}
          onEditWorkSetup={onEditWorkSetup}
          onToggleActive={onToggleActive}
          readiness={selectedStaff ? readinessMap?.[selectedStaff.id] : undefined}
        />
      </div>
    </div>
  );
}

function getKnownBranchCount(staff: StaffMember[]): number {
  return new Set(
    staff
      .map((member) => member.branch_id ?? UNASSIGNED_BRANCH_ID)
      .filter((branchId) => branchId !== UNASSIGNED_BRANCH_ID)
  ).size;
}

function hasActiveFilters(filters: StaffFilters): boolean {
  return (
    filters.search.trim().length > 0 ||
    filters.branchId !== "all" ||
    filters.role !== "all" ||
    filters.status !== "all" ||
    (filters.readiness ?? "all") !== "all"
  );
}
