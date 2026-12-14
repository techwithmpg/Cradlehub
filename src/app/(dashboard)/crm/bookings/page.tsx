import { getFrontDeskContext } from "@/lib/queries/crm-context";
import { PendingBookingRequests } from "@/components/features/bookings/pending-booking-requests";
import { CrmBookingsView } from "@/components/features/bookings/crm-bookings-view";
import { updateBookingPaymentAction } from "@/app/(dashboard)/manager/bookings/actions";
import { confirmBookingPaymentAction } from "./actions";
import { RetainedWorkspaceModule } from "@/components/features/dashboard/retained-workspace-provider";
import { getCrmBookingsOperationalData } from "@/lib/queries/crm-bookings-operational";
import { evaluateBranchSummarySafe } from "@/lib/optimization/auto-reevaluate";

export default async function CrmBookingsPage({
  searchParams,
}: {
  searchParams: Promise<{
    date?: string;
    status?: string;
    type?: string;
    delivery?: string;
    payment?: string;
    assignment?: string;
    page?: string;
    branchId?: string;
    highlight?: string;
    search?: string;
    bookingId?: string;
    tab?: string;
    dateScope?: string;
    openRoomAssignment?: string;
  }>;
}) {
  const { branchId, branchName, role } = await getFrontDeskContext();
  const params = await searchParams;
  const upcoming = params.tab === "upcoming";
  const dateScope = params.dateScope === "past" ? "past" : undefined;
  const bookingId = params.bookingId ?? params.highlight;

  const [initialData, optResult] = await Promise.all([
    getCrmBookingsOperationalData({
      branchId,
      branchName,
      role,
      date: params.date,
      upcoming,
      dateScope,
      bookingId,
    }),
    !upcoming
      ? evaluateBranchSummarySafe({
          branchId,
          branchName,
          date: params.date,
          syncAlerts: false,
          timeoutMs: 2200,
        })
      : Promise.resolve(null),
  ]);

  return (
    <RetainedWorkspaceModule moduleId="crm-bookings">
      <PendingBookingRequests />
      <CrmBookingsView
        initialData={initialData}
        initialOptimizationSummary={optResult?.summary ?? null}
        paymentAction={updateBookingPaymentAction}
        confirmPaymentAction={confirmBookingPaymentAction}
      />
    </RetainedWorkspaceModule>
  );
}
