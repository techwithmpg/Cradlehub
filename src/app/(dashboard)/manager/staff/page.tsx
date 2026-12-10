import { StaffManagementWorkspace } from "@/components/features/staff/staff-management-workspace";
import type { StaffMember, StaffTab } from "@/components/features/staff/staff-management-utils";
import { getStaffByBranchWithBranches, getPendingStaffByBranch } from "@/lib/queries/staff";
import { getManagerBranchId } from "@/lib/queries/manager-context";
import { loadStaffReadinessMapForAuthorizedScope } from "@/lib/staff/staff-readiness-server";

export default async function ManagerStaffPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; readiness?: string; staffId?: string }>;
}) {
  const branchId = await getManagerBranchId();
  const resolvedSearchParams = await searchParams;
  const initialTab: StaffTab =
    resolvedSearchParams.tab === "pending"
      ? "pending"
      : resolvedSearchParams.tab === "inactive"
        ? "inactive"
        : "active";

  const [allStaff, pendingStaff] = await Promise.all([
    getStaffByBranchWithBranches(branchId),
    getPendingStaffByBranch(branchId),
  ]);

  const combinedById = new Map<string, StaffMember>();
  for (const member of [...(allStaff as StaffMember[]), ...(pendingStaff as StaffMember[])]) {
    if (!combinedById.has(member.id)) combinedById.set(member.id, member);
  }

  const readinessMap = await loadStaffReadinessMapForAuthorizedScope({
    staffMembers: Array.from(combinedById.values()),
    actorRole: "manager",
    actorBranchId: branchId,
    surface: "manager",
  });

  return (
    <StaffManagementWorkspace
      allStaff={allStaff as StaffMember[]}
      pendingStaff={pendingStaff as StaffMember[]}
      initialTab={initialTab}
      workspaceContext="manager"
      readinessMap={readinessMap}
      initialReadinessFilter={resolvedSearchParams.readiness}
      initialSelectedStaffId={resolvedSearchParams.staffId ?? null}
    />
  );
}
