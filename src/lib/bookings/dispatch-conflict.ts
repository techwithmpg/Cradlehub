import { createAdminClient } from "@/lib/supabase/admin";
import { isGoogleMapsEnabled, estimateTravelTime } from "@/lib/maps/google-maps";
import { bookingBlocksAvailability } from "@/lib/bookings/hold-status";

// Maximum driving minutes between two zones before a single-driver overlap is
// considered a hard conflict. Keep centralized so it can be tuned later.
const TRAVEL_TIME_HARD_CONFLICT_MINS = 30;

export const DISPATCH_ZONES = [
  "central_bacolod",
  "north_bacolod_talisay",
  "south_bacolod_alijis",
  "east_bacolod",
  "outside_bacolod",
  "unknown",
] as const;

export type DispatchZone = (typeof DISPATCH_ZONES)[number];

export const ZONE_LABELS: Record<DispatchZone, string> = {
  central_bacolod: "Central Bacolod",
  north_bacolod_talisay: "North Bacolod / Talisay",
  south_bacolod_alijis: "South Bacolod / Alijis",
  east_bacolod: "East Bacolod",
  outside_bacolod: "Outside Bacolod",
  unknown: "Not sure / Let CSR confirm",
};

// Zone pairs considered too far apart for a single driver with no buffer time.
// Checked symmetrically.
const FAR_ZONE_PAIRS: [string, string][] = [
  ["north_bacolod_talisay", "south_bacolod_alijis"],
  ["north_bacolod_talisay", "outside_bacolod"],
  ["south_bacolod_alijis", "outside_bacolod"],
  ["east_bacolod", "outside_bacolod"],
];

function isZonesFar(zoneA: string, zoneB: string): boolean {
  return FAR_ZONE_PAIRS.some(
    ([a, b]) => (zoneA === a && zoneB === b) || (zoneA === b && zoneB === a)
  );
}

function timeToMins(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function timesOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  return timeToMins(startA) < timeToMins(endB) && timeToMins(endA) > timeToMins(startB);
}

type HomeServiceAddress = {
  zone?: string | null;
  lat?: number | null;
  lng?: number | null;
};

type HomeServiceBookingRow = {
  id: string;
  order_id?: string | null;
  start_time: string;
  end_time: string;
  metadata: Record<string, unknown> | null;
  status: string | null;
  hold_expires_at: string | null;
};

/** One customer visit may contain many guest/service rows; it is not many vehicles. */
export function groupHomeServiceCommitments(
  rows: HomeServiceBookingRow[]
): HomeServiceBookingRow[] {
  const grouped = new Map<string, HomeServiceBookingRow>();
  for (const row of rows) {
    const address = row.metadata?.home_service_address;
    const place =
      address && typeof address === "object" && !Array.isArray(address)
        ? (address as Record<string, unknown>)
        : null;
    const location =
      typeof place?.place_id === "string" && place.place_id
        ? `place:${place.place_id}`
        : typeof place?.lat === "number" && typeof place?.lng === "number"
          ? `coordinates:${place.lat}:${place.lng}`
          : null;
    // No inferred pooling across unrelated orders or unverified destinations.
    const key = row.order_id && location ? `${row.order_id}:${location}` : `booking:${row.id}`;
    const existing = grouped.get(key);
    grouped.set(
      key,
      existing
        ? {
            ...existing,
            start_time:
              timeToMins(existing.start_time) <= timeToMins(row.start_time)
                ? existing.start_time
                : row.start_time,
            end_time:
              timeToMins(existing.end_time) >= timeToMins(row.end_time)
                ? existing.end_time
                : row.end_time,
          }
        : row
    );
  }
  return [...grouped.values()];
}

export type DispatchConflictResult =
  | { conflict: "hard"; message: string }
  | { conflict: "warning"; message: string; needs_location_review: boolean }
  | { conflict: "none" };

export async function checkHomeServiceDispatchConflict({
  branchId,
  bookingDate,
  startTime,
  endTime,
  selectedZone,
  selectedLat,
  selectedLng,
  driverCapacity,
  excludeBookingId,
}: {
  branchId: string;
  bookingDate: string;
  startTime: string;
  endTime: string;
  selectedZone?: string | null;
  selectedLat?: number | null;
  selectedLng?: number | null;
  driverCapacity: number;
  excludeBookingId?: string;
}): Promise<DispatchConflictResult> {
  // Driver capacity 0 means home service is disabled — treat as hard block.
  if (driverCapacity === 0) {
    return {
      conflict: "hard",
      message: "Home Service is not available at this time. Please contact us to arrange.",
    };
  }

  const admin = createAdminClient();

  const { data: existing, error } = await admin
    .from("bookings")
    .select("id, order_id, start_time, end_time, metadata, status, hold_expires_at")
    .eq("branch_id", branchId)
    .eq("booking_date", bookingDate)
    .eq("delivery_type", "home_service");

  if (error) {
    throw new Error(
      `Failed to query existing home service bookings for dispatch conflict check: ${error.message}`
    );
  }

  const now = new Date();
  const rows = ((existing ?? []) as HomeServiceBookingRow[]).filter(
    (r) => r.id !== excludeBookingId && bookingBlocksAvailability(r, now)
  );

  // A driver is actively engaged during the Drop-Off transit window (start ± 25m)
  // and Pick-Up transit window (end ± 25m), NOT sitting idle during a 2-hour massage!
  const DRIVER_TRANSIT_WINDOW_MINS = 25;
  const reqStart = timeToMins(startTime);
  const reqEnd = timeToMins(endTime);
  const reqDropoff = [
    reqStart - DRIVER_TRANSIT_WINDOW_MINS,
    reqStart + DRIVER_TRANSIT_WINDOW_MINS,
  ] as const;
  const reqPickup = [
    reqEnd - DRIVER_TRANSIT_WINDOW_MINS,
    reqEnd + DRIVER_TRANSIT_WINDOW_MINS,
  ] as const;

  const rangesCollide = (a: readonly [number, number], b: readonly [number, number]) =>
    a[0] < b[1] && a[1] > b[0];

  const overlapping = groupHomeServiceCommitments(rows).filter((r) => {
    const exStart = timeToMins(r.start_time);
    const exEnd = timeToMins(r.end_time);
    const exDropoff = [
      exStart - DRIVER_TRANSIT_WINDOW_MINS,
      exStart + DRIVER_TRANSIT_WINDOW_MINS,
    ] as const;
    const exPickup = [
      exEnd - DRIVER_TRANSIT_WINDOW_MINS,
      exEnd + DRIVER_TRANSIT_WINDOW_MINS,
    ] as const;
    return (
      rangesCollide(reqDropoff, exDropoff) ||
      rangesCollide(reqDropoff, exPickup) ||
      rangesCollide(reqPickup, exDropoff) ||
      rangesCollide(reqPickup, exPickup)
    );
  });

  // Hard conflict: capacity fully consumed
  if (overlapping.length >= driverCapacity) {
    return {
      conflict: "hard",
      message:
        "Home Service is already fully scheduled for this time. Please choose another time or contact the front desk.",
    };
  }

  // A selected place with coordinates is usable even without a classified zone.
  if (
    (!selectedZone || selectedZone === "unknown") &&
    (selectedLat == null || selectedLng == null)
  ) {
    return {
      conflict: "warning",
      message:
        "Location needs review. Update the Home Service location before operational handoff.",
      needs_location_review: true,
    };
  }

  // Single-driver far-zone check
  if (driverCapacity === 1 && overlapping.length > 0) {
    for (const row of overlapping) {
      const meta = row.metadata as Record<string, unknown> | null;
      const hsAddr = (meta?.home_service_address ?? null) as HomeServiceAddress | null;
      const existingZone = hsAddr?.zone ?? "unknown";

      if (existingZone === "unknown") {
        // Existing booking has unknown zone — soft warning
        return {
          conflict: "warning",
          message:
            "An overlapping Home Service booking has an unconfirmed location. Review the location before operational handoff.",
          needs_location_review: true,
        };
      }

      if (selectedZone && isZonesFar(selectedZone, existingZone)) {
        // Try Google travel time if both coords are available
        if (
          isGoogleMapsEnabled() &&
          selectedLat != null &&
          selectedLng != null &&
          hsAddr?.lat != null &&
          hsAddr?.lng != null
        ) {
          const travelMins = await estimateTravelTime(
            Number(hsAddr.lat),
            Number(hsAddr.lng),
            selectedLat,
            selectedLng
          );

          if (travelMins !== null && travelMins > TRAVEL_TIME_HARD_CONFLICT_MINS) {
            return {
              conflict: "hard",
              message: `Home Service at this location conflicts with another booking. Estimated travel time between locations is ${travelMins} minutes, which exceeds the available window. Please choose another time.`,
            };
          }
          // Travel estimate available and within threshold — allow
        } else {
          // Zone-only fallback: far zones = hard conflict for single driver
          return {
            conflict: "hard",
            message:
              "Home Service locations for overlapping bookings are too far apart for a single driver. Please choose another time.",
          };
        }
      }
    }
  }

  return { conflict: "none" };
}
