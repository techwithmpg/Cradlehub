import { getMyDriverJobByIdAction } from "../../../../staff-portal/actions";
import { DriverNativeDetail } from "@/components/features/staff-pwa/driver/driver-native-detail";
import { DriverJourneyTasks } from "@/components/features/staff-pwa/driver/driver-journey-tasks";
import { readDriverJourneys } from "@/lib/driver/server";

export default async function StaffDriverTripPage({
  params,
}: {
  params: Promise<{ bookingId: string }>;
}) {
  const { bookingId } = await params;

  if (process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED === "true") {
    const journeys = await readDriverJourneys(bookingId).catch(() => []);
    if (journeys.length > 0) {
      return (
        <main className="mx-auto max-w-md p-4">
          <DriverJourneyTasks journeys={journeys} />
        </main>
      );
    }
  }

  const result = await getMyDriverJobByIdAction(bookingId);
  if ("error" in result)
    return (
      <p role="alert" className="p-6">
        {result.error}
      </p>
    );
  return (
    <DriverNativeDetail
      key={`${result.job.id}:${result.job.bookingProgressStatus}`}
      job={result.job}
    />
  );
}
