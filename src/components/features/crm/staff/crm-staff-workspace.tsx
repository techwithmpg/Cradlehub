"use client";

import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CrmModuleTabs } from "@/components/features/crm/shared/crm-module-tabs";
import { CrmTabPanel } from "@/components/features/crm/shared/crm-workspace-primitives";
import {
  getStaffStatus,
  type StaffMember,
} from "@/components/features/staff/staff-management-utils";
import type {
  BranchAssignmentIssue,
  BranchAssignmentResolutionResult,
} from "@/lib/staff/branch-correction-types";
import { replaceStaffServiceAssignmentRows } from "@/lib/staff/service-assignment-state";
import { evaluateStaffOperationalProfileReadiness } from "@/lib/staff/profile-completeness";
import type { StaffMemberReadinessOverview } from "@/lib/staff/staff-readiness-summary";
import { CrmStaffApplicationsTab } from "./crm-staff-applications-tab";
import { CrmStaffManagementTab } from "./crm-staff-management-tab";
import { CrmStaffAssignmentsTab } from "./crm-staff-assignments-tab";
import { CrmStaffStatusTab } from "./crm-staff-status-tab";
import { CrmStaffBranchCorrectionsTab } from "./crm-staff-branch-corrections-tab";
import {
  normalizeCrmStaffTab,
  type CrmStaffTab,
  type CrmStaffWorkspaceData,
} from "./crm-staff-workspace-data";
import { useLiveCrmStaffData } from "./use-live-crm-staff-data";

const STAFF_TAB_KEYS: CrmStaffTab[] = [
  "applications",
  "branch-corrections",
  "management",
  "assignments",
  "status",
];

const TAB_URL_PARAM: Record<CrmStaffTab, string> = {
  applications: "applications",
  "branch-corrections": "branch-corrections",
  management: "management",
  assignments: "assignments",
  status: "status",
};

function isStaffTab(tab: string): tab is CrmStaffTab {
  return STAFF_TAB_KEYS.includes(tab as CrmStaffTab);
}

type CrmStaffWorkspaceProps = {
  initialTab: CrmStaffTab;
  initialData: CrmStaffWorkspaceData;
};

export function CrmStaffWorkspace({
  initialTab,
  initialData,
}: CrmStaffWorkspaceProps) {
  const searchParams = useSearchParams();
  const activeTab = normalizeCrmStaffTab(
    searchParams.get("tab") ?? initialTab
  );
  const initialReadinessFilter = searchParams.get("readiness") ?? "all";
  const initialSelectedStaffId = searchParams.get("staffId");
  const live = useLiveCrmStaffData(initialData);
  const canonicalData = live.data ?? initialData;

  type LocalOverlay = {
    base: CrmStaffWorkspaceData;
    assignmentOverrides: Record<string, string[]>;
    staffPatches: Record<string, Partial<StaffMember>>;
    branchIssuePatches: Record<string, Partial<BranchAssignmentIssue>>;
    resolvedOnboardingIds: string[];
  };

  const [overlay, setOverlay] = useState<LocalOverlay>(() => ({
    base: canonicalData,
    assignmentOverrides: {},
    staffPatches: {},
    branchIssuePatches: {},
    resolvedOnboardingIds: [],
  }));

  const currentOverlay =
    overlay.base === canonicalData
      ? overlay
      : {
          base: canonicalData,
          assignmentOverrides: {},
          staffPatches: {},
          branchIssuePatches: {},
          resolvedOnboardingIds: [],
        };

  const rebaseOverlay = useCallback(
    (current: LocalOverlay): LocalOverlay =>
      current.base === canonicalData
        ? current
        : {
            base: canonicalData,
            assignmentOverrides: {},
            staffPatches: {},
            branchIssuePatches: {},
            resolvedOnboardingIds: [],
          },
    [canonicalData]
  );

  const workspaceAllStaff = useMemo(
    () =>
      canonicalData.allStaff.map((member) => ({
        ...member,
        ...(currentOverlay.staffPatches[member.id] ?? {}),
      })),
    [canonicalData.allStaff, currentOverlay.staffPatches]
  );

  const workspacePendingStaff = useMemo(
    () =>
      canonicalData.pendingStaff.map((member) => ({
        ...member,
        ...(currentOverlay.staffPatches[member.id] ?? {}),
      })),
    [canonicalData.pendingStaff, currentOverlay.staffPatches]
  );

  const workspaceBranchCorrectionRequests = useMemo(
    () =>
      canonicalData.branchCorrectionRequests.map((issue) => ({
        ...issue,
        ...(currentOverlay.branchIssuePatches[issue.id] ?? {}),
      })),
    [
      canonicalData.branchCorrectionRequests,
      currentOverlay.branchIssuePatches,
    ]
  );

  const workspaceOnboardingRequests = useMemo(
    () => {
      const resolved = new Set(currentOverlay.resolvedOnboardingIds);
      return canonicalData.onboardingRequests.filter(
        (request) => !resolved.has(request.id)
      );
    },
    [
      canonicalData.onboardingRequests,
      currentOverlay.resolvedOnboardingIds,
    ]
  );

  const invalidateCanonicalStaff = useCallback(() => {
    live.generation.store?.invalidate("crm-staff");
    void Promise.resolve(live.revalidate?.()).catch(() => undefined);
  }, [live]);

  const handleStaffChanged = useCallback(
    (patch: Partial<StaffMember> & { id: string }) => {
      setOverlay((current) => {
        const rebased = rebaseOverlay(current);
        return {
          ...rebased,
          staffPatches: {
            ...rebased.staffPatches,
            [patch.id]: {
              ...(rebased.staffPatches[patch.id] ?? {}),
              ...patch,
            },
          },
        };
      });
    },
    [rebaseOverlay]
  );

  const handleBranchIssueResolved = useCallback(
    (
      result: Extract<
        BranchAssignmentResolutionResult,
        { ok: true }
      >
    ) => {
      setOverlay((current) => {
        const rebased = rebaseOverlay(current);
        return {
          ...rebased,
          branchIssuePatches: {
            ...rebased.branchIssuePatches,
            [result.issueId]: {
              status: result.issueStatus,
              resolutionType: result.resolutionType,
              nextAction: result.nextAction,
              decidedAt: new Date().toISOString(),
            },
          },
        };
      });
      invalidateCanonicalStaff();
    },
    [invalidateCanonicalStaff, rebaseOverlay]
  );

  const handleOnboardingResolved = useCallback(
    (requestId: string) => {
      setOverlay((current) => {
        const rebased = rebaseOverlay(current);
        return {
          ...rebased,
          resolvedOnboardingIds: Array.from(
            new Set([...rebased.resolvedOnboardingIds, requestId])
          ),
        };
      });
      invalidateCanonicalStaff();
    },
    [invalidateCanonicalStaff, rebaseOverlay]
  );

  const providerAssignments = useMemo(
    () =>
      Object.entries(currentOverlay.assignmentOverrides).reduce(
        (rows, [staffId, serviceIds]) =>
          replaceStaffServiceAssignmentRows(
            rows,
            staffId,
            serviceIds
          ),
        canonicalData.providerAssignments
      ),
    [
      canonicalData.providerAssignments,
      currentOverlay.assignmentOverrides,
    ]
  );

  const handleStaffServicesSaved = useCallback(
    (staffId: string, serviceIds: string[]) => {
      setOverlay((current) => {
        const rebased = rebaseOverlay(current);
        return {
          ...rebased,
          assignmentOverrides: {
            ...rebased.assignmentOverrides,
            [staffId]: serviceIds,
          },
        };
      });
      invalidateCanonicalStaff();
    },
    [invalidateCanonicalStaff, rebaseOverlay]
  );

  const readinessMap = useMemo(() => {
    const baseMap = canonicalData.readinessByStaffId ?? {};
    const patchKeys = Object.keys(currentOverlay.staffPatches);
    const assignmentKeys = Object.keys(currentOverlay.assignmentOverrides);
    if (patchKeys.length === 0 && assignmentKeys.length === 0) {
      return baseMap;
    }

    const updated: Record<string, StaffMemberReadinessOverview> = { ...baseMap };
    const touchedIds = new Set([...patchKeys, ...assignmentKeys]);
    for (const member of [...workspaceAllStaff, ...workspacePendingStaff]) {
      if (!touchedIds.has(member.id)) continue;
      const existing = baseMap[member.id];
      if (!existing) continue;
      const overrideServiceIds = currentOverlay.assignmentOverrides[member.id];
      const nextServiceCount = overrideServiceIds
        ? overrideServiceIds.length
        : existing.authorizedServiceCount;

      const nextEvaluation = evaluateStaffOperationalProfileReadiness({
        staffId: member.id,
        surface: "crm",
        fullName: member.full_name,
        avatarUrl: member.avatar_url ?? null,
        phone: member.phone ?? null,
        systemRole: member.system_role,
        staffType: member.staff_type,
        branchId: member.branch_id,
        isActive: member.is_active === true,
        tier: member.tier,
        isScheduleExempt: existing.scheduleSummary.isExempt,
        serviceCount: nextServiceCount,
        scheduleExists: existing.scheduleSummary.scheduleExists,
        scheduleDetail: existing.scheduleSummary.detail,
        scheduleConflictReason: existing.scheduleSummary.conflictReason,
        hasRegisteredDevice: existing.deviceSummary ? existing.deviceSummary.hasRegisteredDevice : null,
        deviceStatus: existing.deviceSummary ? existing.deviceSummary.deviceStatus : null,
        activeDeviceCount: existing.deviceSummary ? existing.deviceSummary.activeDeviceCount : null,
        trustedDeviceCount: existing.deviceSummary ? existing.deviceSummary.trustedDeviceCount : null,
        revokedDeviceCount: existing.deviceSummary ? existing.deviceSummary.revokedDeviceCount : null,
        deviceLastSeenAt: existing.deviceSummary ? existing.deviceSummary.lastSeenAt : null,
        deviceLastScanAt: existing.deviceSummary ? existing.deviceSummary.lastScanAt : null,
        deviceLastActivityAt: existing.deviceSummary ? existing.deviceSummary.lastActivityAt : null,
        deviceTrustedAfter: existing.deviceSummary ? existing.deviceSummary.trustedAfter : null,
        notificationPermission: "unavailable",
        pushSubscribed: existing.pushSummary ? existing.pushSummary.pushSubscribed : null,
        pushConfigured: existing.evaluation.operationalReadiness.pushSubscriptionStatus !== "not_configured",
        pushSubscriptionCount: existing.pushSummary ? existing.pushSummary.activeCount : null,
        pushLastSuccessAt: existing.pushSummary ? existing.pushSummary.lastSuccessAt : null,
        pushLastFailureAt: existing.pushSummary ? existing.pushSummary.lastFailureAt : null,
        pushUpdatedAt: existing.pushSummary ? existing.pushSummary.updatedAt : null,
        realtimeStatus: "unavailable",
      });

      updated[member.id] = {
        ...existing,
        authorizedServiceCount: nextServiceCount,
        evaluation: nextEvaluation,
      };
    }
    return updated;
  }, [
    canonicalData.readinessByStaffId,
    currentOverlay.assignmentOverrides,
    currentOverlay.staffPatches,
    workspaceAllStaff,
    workspacePendingStaff,
  ]);

  const pendingBranchCorrectionCount =
    workspaceBranchCorrectionRequests.filter(
      (request) =>
        request.status === "open" ||
        request.status === "requires_review"
    ).length;

  const pendingStatusCount = useMemo(
    () =>
      workspacePendingStaff.filter((member) => {
        const s = getStaffStatus(member);
        return s === "awaiting" || s === "invited";
      }).length,
    [workspacePendingStaff]
  );

  const tabs = useMemo<
    { key: CrmStaffTab; label: string; count?: number }[]
  >(
    () => [
      {
        key: "management",
        label: "Staff Management",
        count: workspaceAllStaff.length,
      },
      {
        key: "applications",
        label: "Applications",
        count: canonicalData.canReviewOnboarding
          ? workspaceOnboardingRequests.length
          : undefined,
      },
      {
        key: "branch-corrections",
        label: "Branch Corrections",
        count: pendingBranchCorrectionCount,
      },
      {
        key: "assignments",
        label: "Service Assignments",
        count: providerAssignments.length,
      },
      {
        key: "status",
        label: "Status",
        count: pendingStatusCount,
      }
    ],
    [
      canonicalData.canReviewOnboarding,
      pendingBranchCorrectionCount,
      pendingStatusCount,
      providerAssignments.length,
      workspaceAllStaff.length,
      workspaceOnboardingRequests.length,
    ]
  );

  const handleTabChange = useCallback((nextTab: string) => {
    if (!isStaffTab(nextTab)) return;

    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", TAB_URL_PARAM[nextTab]);
      window.history.pushState(null, "", url.toString());
    }
  }, []);

  const moduleTabs = useMemo(
    () =>
      tabs.map((tab) => ({
        key: tab.key,
        label: tab.label,
        count: tab.count,
        id: `staff-tab-${tab.key}`,
        controls: `staff-panel-${tab.key}`,
      })),
    [tabs]
  );

  return (
    <div className="space-y-6">
      {live.error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"
        >
          <span>
            Staff data could not refresh. The last validated view is
            preserved.
          </span>
          <button
            type="button"
            className="cs-btn cs-btn-secondary cs-btn-sm"
            onClick={() => void live.revalidate()}
          >
            Retry
          </button>
        </div>
      ) : null}

      <CrmModuleTabs
        tabs={moduleTabs}
        activeKey={activeTab}
        onChange={handleTabChange}
        ariaLabel="Staff sections"
      />

      <CrmTabPanel
        id="staff-panel-applications"
        labelledBy="staff-tab-applications"
        active={activeTab === "applications"}
      >
        <CrmStaffApplicationsTab
          requests={workspaceOnboardingRequests}
          branches={canonicalData.branches}
          reviewerSystemRole={canonicalData.reviewerSystemRole}
          reviewerBranchId={canonicalData.reviewerBranchId}
          canReviewOnboarding={canonicalData.canReviewOnboarding}
          onRequestResolved={handleOnboardingResolved}
        />
      </CrmTabPanel>

      <CrmTabPanel
        id="staff-panel-branch-corrections"
        labelledBy="staff-tab-branch-corrections"
        active={activeTab === "branch-corrections"}
      >
        <CrmStaffBranchCorrectionsTab
          requests={workspaceBranchCorrectionRequests}
          onResolved={handleBranchIssueResolved}
        />
      </CrmTabPanel>

      <CrmTabPanel
        id="staff-panel-management"
        labelledBy="staff-tab-management"
        active={activeTab === "management"}
      >
        <CrmStaffManagementTab
          allStaff={workspaceAllStaff}
          pendingStaff={workspacePendingStaff}
          branches={canonicalData.branches}
          activeServices={canonicalData.activeServices}
          providerAssignments={providerAssignments}
          providerAssignmentsError={
            canonicalData.providerAssignmentsError
          }
          reviewerSystemRole={canonicalData.reviewerSystemRole}
          readinessMap={readinessMap}
          initialReadinessFilter={initialReadinessFilter}
          initialSelectedStaffId={initialSelectedStaffId}
          onStaffServicesSaved={handleStaffServicesSaved}
          onStaffChanged={handleStaffChanged}
          onStaffMutationCommitted={invalidateCanonicalStaff}
        />
      </CrmTabPanel>

      <CrmTabPanel
        id="staff-panel-assignments"
        labelledBy="staff-tab-assignments"
        active={activeTab === "assignments"}
      >
        <CrmStaffAssignmentsTab
          branchId={canonicalData.branchId}
          activeServices={canonicalData.activeServices}
          providerStaff={canonicalData.providerStaff}
          providerAssignments={providerAssignments}
          providerAssignmentsError={
            canonicalData.providerAssignmentsError
          }
          onStaffServicesSaved={handleStaffServicesSaved}
        />
      </CrmTabPanel>

      <CrmTabPanel
        id="staff-panel-status"
        labelledBy="staff-tab-status"
        active={activeTab === "status"}
      >
        <CrmStaffStatusTab
          allStaff={workspaceAllStaff}
          pendingStaff={workspacePendingStaff}
        />
      </CrmTabPanel>
    </div>
  );
}
