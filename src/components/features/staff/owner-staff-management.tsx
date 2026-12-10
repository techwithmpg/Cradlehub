"use client";

import { useState } from "react";
import { StaffManagementWorkspace } from "./staff-management-workspace";
import { OwnerStaffQuickEditModal, type OwnerStaffEditMode } from "./owner-staff-quick-edit-modal";
import type { StaffMember, StaffTab } from "./staff-management-utils";
import type { StaffMemberReadinessOverview } from "@/lib/staff/staff-readiness-summary";

export function OwnerStaffManagement({
  allStaff,
  pendingStaff,
  initialTab,
  readinessMap,
  initialReadinessFilter,
  initialSelectedStaffId,
}: {
  allStaff: StaffMember[];
  pendingStaff: StaffMember[];
  initialTab: StaffTab;
  readinessMap?: Record<string, StaffMemberReadinessOverview>;
  initialReadinessFilter?: string;
  initialSelectedStaffId?: string | null;
}) {
  const [editor, setEditor] = useState<{
    staffMember: StaffMember;
    mode: OwnerStaffEditMode;
  } | null>(null);

  return (
    <>
      <StaffManagementWorkspace
        allStaff={allStaff}
        pendingStaff={pendingStaff}
        initialTab={initialTab}
        workspaceContext="owner"
        readinessMap={readinessMap}
        initialReadinessFilter={initialReadinessFilter}
        initialSelectedStaffId={initialSelectedStaffId}
        onEditStaff={(staffMember) => setEditor({ staffMember, mode: "profile" })}
        onManageServices={(staffMember) => setEditor({ staffMember, mode: "services" })}
        onEditWorkSetup={(staffMember) => setEditor({ staffMember, mode: "work" })}
      />
      {editor && (
        <OwnerStaffQuickEditModal
          key={editor.staffMember.id + ":" + editor.mode}
          staffMember={editor.staffMember}
          mode={editor.mode}
          onClose={() => setEditor(null)}
        />
      )}
    </>
  );
}
