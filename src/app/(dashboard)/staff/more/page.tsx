import { BasicStaffMoreMenu } from "@/components/features/staff-portal/basic/basic-staff-more-menu";
import { TherapistMoreMenu } from "@/components/features/staff-portal/therapist/therapist-more-menu";
import { DriverMoreMenu } from "@/components/features/staff-portal/driver/driver-more-menu";
import { getMyProfileAction } from "../../staff-portal/actions";
import { getPureAttendanceSnapshot } from "@/lib/staff-portal/attendance";
import { getStaffProfileReadinessServerSnapshot } from "@/lib/staff-pwa/profile-readiness-server";
import {
  resolveStaffOperationalRole,
  resolveNavigationProfile,
} from "@/components/features/staff-pwa/role-navigation";
import {
  getStaffPortalMode,
  isBasicStaffMode,
} from "@/lib/staff/get-staff-portal-mode";
import type { StaffPortalStaff } from "@/components/features/staff-portal/types";

export default async function StaffMorePage() {
  const [profileResult, attendance] = await Promise.all([
    getMyProfileAction(),
    getPureAttendanceSnapshot(1).catch(() => null),
  ]);

  const staff =
    profileResult && !("error" in profileResult)
      ? (profileResult.staff as StaffPortalStaff)
      : null;

  const readiness = staff
    ? await getStaffProfileReadinessServerSnapshot(staff).catch(() => null)
    : null;

  if (staff) {
    const operationalRole = resolveStaffOperationalRole({
      system_role: staff.system_role,
      staff_type: staff.staff_type,
    });

    const profile = resolveNavigationProfile(operationalRole);

    if (profile === "driver") {
      return <DriverMoreMenu isCanonical staff={staff} readiness={readiness} />;
    }

    if (profile === "provider") {
      return (
        <TherapistMoreMenu
          isCanonical
          staff={staff}
          attendance={attendance}
          readiness={readiness}
        />
      );
    }

    if (profile === "crm_general") {
      return <BasicStaffMoreMenu isCanonical attendance={attendance} readiness={readiness} />;
    }
  }

  const mode = staff ? getStaffPortalMode(staff) : "basic";
  const isBasic = isBasicStaffMode(mode);
  const isDriver = mode === "driver";

  if (isBasic) {
    return <BasicStaffMoreMenu isCanonical attendance={attendance} readiness={readiness} />;
  }

  if (isDriver) {
    return <DriverMoreMenu isCanonical staff={staff} readiness={readiness} />;
  }

  return (
    <TherapistMoreMenu
      isCanonical
      staff={staff}
      attendance={attendance}
      readiness={readiness}
    />
  );
}