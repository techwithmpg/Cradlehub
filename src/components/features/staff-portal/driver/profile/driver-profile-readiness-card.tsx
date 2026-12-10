import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { StaffPortalStaff } from "@/components/features/staff-portal/types";
import { evaluateStaffOperationalProfileReadiness } from "@/lib/staff/profile-completeness";

type DriverProfileReadinessCardProps = {
  staff: StaffPortalStaff;
};

export function DriverProfileReadinessCard({ staff }: DriverProfileReadinessCardProps) {
  const evaluation = evaluateStaffOperationalProfileReadiness({
    fullName: staff.full_name,
    avatarUrl: staff.avatar_url,
    phone: staff.phone,
    systemRole: staff.system_role,
    staffType: staff.staff_type,
    branchId: staff.branch_id,
    isActive: staff.is_active,
    tier: staff.tier,
    serviceCount: null,
    scheduleExists: null,
    hasRegisteredDevice: null,
    notificationPermission: "unavailable",
    pushSubscribed: null,
    pushConfigured: null,
  });

  const score = evaluation.percentComplete;
  const missing = evaluation.outstandingItems.map((item) => item.label);

  return (
    <Link
      href="/staff/driver/more#profile-readiness"
      className="block rounded-3xl border border-stone-200/90 bg-white/95 p-4 shadow-sm transition hover:border-stone-300"
    >
      <div className="flex items-center gap-4">
        <div className="grid h-20 w-20 shrink-0 place-items-center rounded-full border-[6px] border-emerald-100 bg-white">
          <span className="text-xl font-black text-emerald-950">{score}%</span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-lg font-black text-stone-950">Profile readiness</h3>
            <ChevronRight className="h-5 w-5 shrink-0 text-stone-500" />
          </div>
          <p className="mt-1 text-sm font-medium text-stone-500">
            {score === 100
              ? "Verified profile details are ready."
              : "Tap to view full setup checklist in More."}
          </p>
          {missing.length > 0 ? (
            <p className="mt-1 text-sm font-bold text-amber-700">Missing: {missing.join(", ")}</p>
          ) : null}
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-stone-100">
            <div
              className="h-full rounded-full bg-emerald-700 transition-[width]"
              style={{ width: `${score}%` }}
            />
          </div>
        </div>
      </div>
    </Link>
  );
}
