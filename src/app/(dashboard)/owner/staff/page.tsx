import { OwnerStaffManagement } from "@/components/features/staff/owner-staff-management";
import type { StaffMember, StaffTab } from "@/components/features/staff/staff-management-utils";
import { getAllStaff, getPendingStaff } from "@/lib/queries/staff";
import { loadStaffReadinessMapForAuthorizedScope } from "@/lib/staff/staff-readiness-server";

export default async function OwnerStaffPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; readiness?: string; staffId?: string }>;
}) {
  const resolvedSearchParams = await searchParams;
  const initialTab: StaffTab =
    resolvedSearchParams.tab === "pending"
      ? "pending"
      : resolvedSearchParams.tab === "inactive"
        ? "inactive"
        : "active";

  const [allStaff, pendingStaff] = await Promise.all([getAllStaff(), getPendingStaff()]);

  const combinedById = new Map<string, StaffMember>();
  for (const member of [...(allStaff as StaffMember[]), ...(pendingStaff as StaffMember[])]) {
    if (!combinedById.has(member.id)) combinedById.set(member.id, member);
  }

  const readinessMap = await loadStaffReadinessMapForAuthorizedScope({
    staffMembers: Array.from(combinedById.values()),
    actorRole: "owner",
    actorBranchId: null,
    surface: "owner",
  });

  return (
    <OwnerStaffManagement
      allStaff={allStaff as StaffMember[]}
      pendingStaff={pendingStaff as StaffMember[]}
      initialTab={initialTab}
      readinessMap={readinessMap}
      initialReadinessFilter={resolvedSearchParams.readiness}
      initialSelectedStaffId={resolvedSearchParams.staffId ?? null}
    />
  );
}
