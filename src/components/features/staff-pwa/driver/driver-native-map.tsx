import Link from "next/link";
import { ChevronRight, MapPin, Navigation, Route } from "lucide-react";
import {
  StaffCard,
  StaffEmptyState,
  StaffScreen,
  StaffScreenHeader,
  StaffStatusChip,
} from "@/components/features/staff-pwa/native-foundation";
import { StaffSnapshotRecorder } from "@/components/features/staff-pwa/safe-memory";
import { buildDriverRoutePageViewModel } from "@/components/features/staff-portal/driver/map/driver-route-view-model";
import { DriverStartTravelButton } from "@/components/features/staff-portal/driver/map/driver-start-travel-button";
import type { RealDispatchItem } from "@/lib/queries/dispatch-queries";

export function DriverNativeMap({
  items,
  businessDate,
}: {
  items: RealDispatchItem[];
  businessDate: string;
}) {
  const route = buildDriverRoutePageViewModel([...items], {
    detailsBasePath: "/staff/driver/trips",
    today: new Date(`${businessDate}T12:00:00Z`),
  });
  const next = route.nextStop;

  return (
    <StaffScreen>
      <StaffSnapshotRecorder
        snapshot={{
          screen: "driverMap",
          label: "Driver map",
          counts: [
            { label: "Stops", value: route.totalStops },
            { label: "Completed", value: route.completedStops },
            { label: "Active", value: route.activeStops },
          ],
        }}
      />
      <div className="sp-eyebrow mb-2">Live dispatch route</div>
      <StaffScreenHeader
        title="Map"
        subtitle={`${route.dateLabel} · ${route.totalStops} assigned stops`}
      />
      {next ? (
        <>
          <StaffCard className="overflow-hidden border-[#DEDFD5] bg-[#FFFDF8]">
            <div className="relative flex min-h-[200px] flex-col justify-end bg-[#DFE5D9] p-5">
              <div className="absolute left-5 top-5 grid size-12 place-items-center rounded-2xl bg-[#FFFDF8] text-[#163A2B] shadow-sm">
                <MapPin size={22} aria-hidden="true" />
              </div>
              <div className="relative rounded-2xl border border-[#DEDFD5] bg-[#FFFDF8]/95 p-4 backdrop-blur-sm">
                <p className="text-sm font-bold text-[#163A2B]">Directions open in Maps</p>
                <p className="mt-1 text-xs leading-5 text-[#6C746D]">
                  Your live driving route opens within the CradleHub Driver PWA.
                </p>
              </div>
            </div>
            <div className="p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="sp-eyebrow text-[#785925]">
                  Stop {next.stopNumber} of {route.totalStops}
                </p>
                <StaffStatusChip tone="gold">
                  {next.routeState.replaceAll("_", " ")}
                </StaffStatusChip>
              </div>
              <h2
                className="mt-2 text-[23px] font-medium leading-tight text-[#163A2B]"
                style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
              >
                {next.customerName}
              </h2>
              <p className="mt-1 text-xs text-[#6C746D]">{next.serviceName}</p>
              <p className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-[#1B2821]">
                <MapPin size={15} className="mt-0.5 shrink-0 text-[#163A2B]" aria-hidden="true" />{" "}
                {next.address}
              </p>
              {next.etaMinutes !== null ? (
                <p className="mt-2 font-mono text-xs font-semibold text-[#163A2B]">{next.etaLabel}</p>
              ) : null}
              <div className="mt-4 grid gap-2">
                {next.bookingProgressStatus === "not_started" ? (
                  <DriverStartTravelButton bookingId={next.id} navigationUrl={next.navigationUrl} />
                ) : next.bookingProgressStatus === "travel_started" ? (
                  <Link
                    href={`/staff/driver/map?bookingId=${encodeURIComponent(next.id)}`}
                    className="sp-primary-btn w-full"
                  >
                    <Navigation size={17} aria-hidden="true" /> Continue in-app route
                  </Link>
                ) : null}
                <Link
                  href={next.detailsHref}
                  className="sp-secondary-btn w-full"
                >
                  Trip details <ChevronRight size={16} aria-hidden="true" />
                </Link>
              </div>
            </div>
          </StaffCard>
          <h2 className="mt-6 text-[14px] font-bold text-[#0E2B20]">Today&apos;s stops</h2>
          <div className="sp-divider-list mt-2">
            {route.stops.map((stop) => (
              <Link
                key={stop.id}
                href={stop.detailsHref}
                className="sp-list-row"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[#EEE3CA] text-xs font-bold text-[#785925]">
                  {stop.stopNumber}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold text-[#1B2821]">{stop.customerName}</span>
                  <span className="block truncate text-xs text-[#6C746D]">
                    {stop.startTimeLabel} · {stop.address}
                  </span>
                </span>
                <ChevronRight size={16} className="shrink-0 text-[#8B9189]" aria-hidden="true" />
              </Link>
            ))}
          </div>
        </>
      ) : (
        <StaffEmptyState
          icon={<Route size={22} />}
          title="No active route"
          description="Assigned stops appear here when available."
        />
      )}
    </StaffScreen>
  );
}
