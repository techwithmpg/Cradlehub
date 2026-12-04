import { redirect } from "next/navigation";
import { getMyProfileAction } from "../../staff-portal/actions";
import { resolveStaffPwaOperationalGroup } from "@/lib/auth/workspace-access";
import { getStaffShiftRequestsPortalAction } from "@/lib/schedule/shift-swap-actions";
import { StaffShiftRequestsView } from "@/components/features/staff-pwa/staff-shift-requests-view";

export const metadata = { title: "Shift Requests | CradleHub" };
export const dynamic = "force-dynamic";

export default async function StaffShiftRequestsPage() {
  const profileResult = await getMyProfileAction();
  const staff =
    profileResult && !("error" in profileResult) ? profileResult.staff : null;

  if (!staff) {
    redirect("/staff/login");
  }

  const group = resolveStaffPwaOperationalGroup(staff.system_role, staff.staff_type);
  const backHref =
    group === "driver"
      ? "/staff/driver/more"
      : group === "utility"
        ? "/staff/utility/more"
        : "/staff/more";

  const data = await getStaffShiftRequestsPortalAction();
  if (!data.ok) {
    return (
      <main className="mx-auto max-w-[460px] px-[18px] py-8">
        <div className="rounded-[22px] border border-[#DFC2BD] bg-[#FAF0EE] p-5 text-sm text-[#A44B3F]">
          {data.error}
        </div>
      </main>
    );
  }

  return <StaffShiftRequestsView initialData={data} backHref={backHref} />;
}
