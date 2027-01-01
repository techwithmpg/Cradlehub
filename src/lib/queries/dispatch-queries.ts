import {readDispatchJourneys,type DispatchJourney} from "@/lib/driver/dispatch";
import { createClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";
import { getHomeServiceBranchRouteOrigin } from "@/lib/home-service/distance-service";
import { parseLiveEta } from "@/lib/bookings/ops-warnings";
import { getStaffAdminName } from "@/lib/staff/display-name";
import { formatTime12h } from "@/lib/utils/time-format";
import type { DispatchAlert, DispatchStatus } from "@/features/dispatch/types";
import { CRM_OPERATIONAL_BOOKING_STATUSES } from "@/lib/bookings/crm-booking-status";
import { activeMapRelevanceFilter, isOpenHomeServiceBooking } from "@/lib/home-service/active-map";
import { getBranchBusinessDate } from "@/lib/engine/slot-time";
import {
  UPCOMING_BOOKING_STATUSES,
  upcomingBookingEndDate,
} from "@/lib/bookings/upcoming-bookings";

export interface RealDispatchItem {
  id: string;
  branchId?: string;
  number: string;
  bookingDate: string;
  startTime: string;
  endTime: string;
  durationMinutes?: number | null;
  customerName: string;
  serviceName: string;
  area: string | null;
  formattedAddress: string | null;
  lat: number | null;
  lng: number | null;
  branchName: string | null;
  branchLat: number | null;
  branchLng: number | null;
  needsLocationReview: boolean;
  driverId: string | null;
  driverName: string | null;
  therapistId: string;
  therapistName: string | null;
  dispatchStatus: DispatchStatus;
  bookingStatus: string;
  bookingProgressStatus: string;
  paymentStatus: string;
  etaMinutes: number | null;
  eta?: {
    minutes: number;
    source: "stored_routes_api" | "stored_dispatch_estimate";
    calculatedAt: string | null;
    origin: string | null;
  } | null;
  travelStartedAt: string | null;
  arrivedAt: string | null;
  sessionStartedAt: string | null;
  sessionDueAt?: string | null;
  sessionCompletedAt?: string | null;
  sessionCompletionSource?: string | null;
  completedAt: string | null;
  rating: null;
  collectionRequirement?: {
    decision: "required" | "not_required" | "undecided";
    reasonCode?: string | null;
    source?: string | null;
    approvedBy?: string | null;
    approvedAt?: string | null;
    collectionDriverId?: string | null;
    collectionDriverName?: string | null;
    collectionConfirmed?: boolean;
    conflictingApproval?: boolean;
  } | null;
  currentLocation: {
    lat: number;
    lng: number;
    recorded_at: string;
    accuracyMeters?: number | null;
    source?: string | null;
    staffId?: string | null;
  } | null;
}

export interface DispatchStats {
  totalToday: number;
  awaitingDispatch: number;
  activeTrips: number;
  completedToday: number;
  cancelledToday: number;
}

export interface DispatchData {
  transportJourneys?: DispatchJourney[];
  transportError?: string;
  items: RealDispatchItem[];
  stats: DispatchStats;
  alerts: DispatchAlert[];
  today: string;
}

type OneOrMany<T> = T | T[] | null | undefined;

function first<T>(value: OneOrMany<T>): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function readDestinationText(value: unknown): string | null {
  const text = readString(value);
  return text && text.toLowerCase() !== "unknown" ? text : null;
}

function readNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function resolveBookingHomeServiceDestination(
  metadata: unknown
): Pick<RealDispatchItem, "area" | "formattedAddress" | "lat" | "lng" | "needsLocationReview"> {
  const address = asRecord(asRecord(metadata)?.home_service_address);
  const rawLat = readNumber(address?.lat);
  const rawLng = readNumber(address?.lng);
  const lat = rawLat !== null && Math.abs(rawLat) <= 90 ? rawLat : null;
  const lng = rawLng !== null && Math.abs(rawLng) <= 180 ? rawLng : null;
  const formattedAddress =
    readDestinationText(address?.full_address) ??
    readDestinationText(address?.formatted_address) ??
    readDestinationText(address?.address);
  const area =
    readDestinationText(address?.barangay) ??
    readDestinationText(address?.city) ??
    readDestinationText(address?.zone);

  // Older bookings may have a zone-only review flag despite a precise place.
  // Destination completeness is determined by the authoritative booking address.
  return {
    area,
    formattedAddress,
    lat,
    lng,
    needsLocationReview: !formattedAddress || lat === null || lng === null,
  };
}

type DispatchBranchLocationRow = {
  name?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
  maps_embed_url?: string | null;
};

function numberOrNull(value: number | string | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseCoordinatesFromMapsUrl(
  value: string | null | undefined
): { lat: number; lng: number } | null {
  if (!value) return null;

  const qMatch = /[?&]q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(value);
  if (qMatch) {
    const lat = Number(qMatch[1]);
    const lng = Number(qMatch[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  }

  const atMatch = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(value);
  if (atMatch) {
    const lat = Number(atMatch[1]);
    const lng = Number(atMatch[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  }

  return null;
}

function resolveBranchOrigin(branch: DispatchBranchLocationRow | null | undefined): {
  branchName: string | null;
  branchLat: number | null;
  branchLng: number | null;
} {
  if (!branch) {
    return { branchName: null, branchLat: null, branchLng: null };
  }

  const lat = numberOrNull(branch.latitude);
  const lng = numberOrNull(branch.longitude);

  if (lat !== null && lng !== null) {
    return {
      branchName: branch.name ?? "Branch",
      branchLat: lat,
      branchLng: lng,
    };
  }

  const fallback = parseCoordinatesFromMapsUrl(branch.maps_embed_url);
  if (fallback) {
    return {
      branchName: branch.name ?? "Branch",
      branchLat: fallback.lat,
      branchLng: fallback.lng,
    };
  }

  return {
    branchName: branch.name ?? "Branch",
    branchLat: null,
    branchLng: null,
  };
}
function computeDispatchStatus(
  bookingStatus: string,
  progressStatus: string | null,
  driverId: string | null
): DispatchStatus {
  if (bookingStatus === "cancelled" || bookingStatus === "no_show") return "cancelled";
  if (
    bookingStatus === "pending" ||
    bookingStatus === "pending_payment" ||
    bookingStatus === "pending_crm_confirmation"
  ) {
    return "awaiting_driver";
  }
  if (bookingStatus === "completed" || progressStatus === "completed") return "completed";
  if (progressStatus === "session_started") return "service_started";
  if (progressStatus === "arrived") return "arrived_at_customer";
  if (progressStatus === "travel_started") return "in_route";
  if (!driverId) return "awaiting_driver";
  return "ready";
}

function timeAgoLabel(bookingDate: string, startTime: string): string {
  const diffMin = Math.round(
    (Date.now() - new Date(`${bookingDate}T${startTime}`).getTime()) / 60000
  );

  if (diffMin < 0) return `in ${Math.abs(diffMin)}m`;
  if (diffMin === 0) return "now";
  return `${diffMin}m ago`;
}

function computeAlerts(items: RealDispatchItem[]): DispatchAlert[] {
  const now = Date.now();
  const alerts: DispatchAlert[] = [];

  for (const item of items) {
    if (item.dispatchStatus === "completed" || item.dispatchStatus === "cancelled") continue;

    if (!item.driverId && item.dispatchStatus === "awaiting_driver") {
      alerts.push({
        id: `no-driver-${item.id}`,
        title: "No Driver Assigned",
        description: `${item.customerName} · ${item.serviceName} · ${formatTime12h(item.startTime)}`,
        timeAgo: timeAgoLabel(item.bookingDate, item.startTime),
        severity: "warning",
        dispatchNumber: item.number,
        bookingId: item.id,
      });
    }

    if (!item.lat || !item.lng || item.needsLocationReview) {
      alerts.push({
        id: `location-${item.id}`,
        title: "GPS Location Needed",
        description: `${item.customerName} · ${item.serviceName}`,
        timeAgo: "—",
        severity: "danger",
        dispatchNumber: item.number,
        bookingId: item.id,
      });
    }

    const appointmentMs = new Date(`${item.bookingDate}T${item.startTime}`).getTime();
    const minutesPast = (now - appointmentMs) / 60000;
    const notProgressed = ![
      "arrived_at_customer",
      "service_started",
      "completed",
      "cancelled",
    ].includes(item.dispatchStatus);

    if (minutesPast > 10 && notProgressed && item.dispatchStatus !== "awaiting_driver") {
      alerts.push({
        id: `delayed-${item.id}`,
        title: "Booking Running Late",
        description: `${item.customerName} · appointment at ${formatTime12h(item.startTime)} · ${Math.round(minutesPast)}m past`,
        timeAgo: `${Math.round(minutesPast)}m overdue`,
        severity: "danger",
        dispatchNumber: item.number,
        bookingId: item.id,
      });
    }
  }

  return alerts;
}

function computeStats(items: RealDispatchItem[]): DispatchStats {
  return {
    totalToday: items.filter((item) => item.dispatchStatus !== "cancelled").length,
    awaitingDispatch: items.filter((item) =>
      ["awaiting_driver", "ready"].includes(item.dispatchStatus)
    ).length,
    activeTrips: items.filter((item) =>
      ["in_route", "arrived_at_customer", "service_started"].includes(item.dispatchStatus)
    ).length,
    completedToday: items.filter((item) => item.dispatchStatus === "completed").length,
    cancelledToday: items.filter((item) => item.dispatchStatus === "cancelled").length,
  };
}

export interface GetDispatchDataArgs {
  branchId: string;
  date: string;
  role?: string;
  staffId?: string;
  supabase?: SupabaseClient<Database>;
  throwOnError?: boolean;
  dateFrom?: string;
  dateTo?: string;
  bookingId?: string;
  scope?: "dated" | "active_map";
  upcoming?: boolean;
  bookingIds?: string[];
  /** Only the trip counts are wanted, so names, routes and locations are not loaded. */
  statsOnly?: boolean;
}

export async function getDispatchData(args: GetDispatchDataArgs): Promise<DispatchData> {
  const businessDate = args.scope === "active_map" ? getBranchBusinessDate() : args.date;
  const empty: DispatchData = {
    items: [],
    stats: computeStats([]),
    alerts: [],
    today: businessDate,
  };

  try {
    if ((args.role === "driver" || args.role === "therapist") && !args.staffId) {
      throw new Error("Staff assignment is required.");
    }
    const supabase = args.supabase ?? (await createClient());
    // Start independent reads together instead of serializing their network round trips.
    const transportPromise =
      process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED === "true" &&
      args.role !== "driver" &&
      args.role !== "therapist" &&
      !args.upcoming &&
      !args.statsOnly
        ? readDispatchJourneys(supabase, args.branchId).then(
            (transportJourneys) => ({ transportJourneys, transportError: undefined }),
            () => ({
              transportJourneys: undefined,
              transportError:
                "Transport and collection status unavailable. Refresh before dispatching.",
            })
          )
        : Promise.resolve({ transportJourneys: undefined, transportError: undefined });
    const branchOriginPromise = (
      args.statsOnly
        ? Promise.resolve(null)
        : getHomeServiceBranchRouteOrigin(args.branchId, {
            client: supabase,
            throwOnError: args.throwOnError,
          })
    ).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error })
    );
    let query = supabase
      .from("bookings")
      .select(
        `id, branch_id, booking_date, start_time, end_time,
         status, booking_progress_status,
         driver_id, staff_id,
         payment_status, metadata,
         travel_started_at, arrived_at,
         session_started_at, session_due_at, session_completed_at, session_completion_source, session_duration_minutes_snapshot, completed_at,
         services ( name, duration_minutes ),
         therapist:staff!staff_id ( id, full_name, nickname ),
         customers ( full_name ),
         branches ( name, latitude, longitude, maps_embed_url )`
      )
      .eq("branch_id", args.branchId)
      .eq("delivery_type", "home_service");

    if (args.scope === "active_map") {
      query = query
        .in("status", [...CRM_OPERATIONAL_BOOKING_STATUSES])
        .or("booking_progress_status.is.null,booking_progress_status.not.in.(completed,no_show)")
        .or(activeMapRelevanceFilter(businessDate));
    } else if (args.bookingId) query = query.eq("id", args.bookingId);
    else if (args.upcoming)
      query = query
        .gt("booking_date", args.date)
        .lte("booking_date", upcomingBookingEndDate(args.date))
        .in("status", [...UPCOMING_BOOKING_STATUSES]);
    else if (args.dateFrom && args.dateTo)
      query = query
        .gte("booking_date", args.dateFrom)
        .lte("booking_date", args.dateTo)
        .neq("booking_date", args.date);
    else query = query.eq("booking_date", args.date);

    if (args.role === "driver" && args.staffId) {
      if (args.bookingIds && args.bookingIds.length > 0) {
        query = query
          .or(`driver_id.eq.${args.staffId},id.in.(${args.bookingIds.join(",")})`)
          .in("status", ["confirmed", "in_progress", "completed"]);
      } else {
        query = query
          .eq("driver_id", args.staffId)
          .in("status", ["confirmed", "in_progress", "completed"]);
      }
    } else if (args.role === "therapist" && args.staffId) {
      query = query.eq("staff_id", args.staffId);
    }

    query = query.order("booking_date").order("start_time");
    const paginate = args.scope === "active_map" || (args.throwOnError && args.role !== "driver");
    const { data: firstPage, error: bookingsError } = await (paginate
      ? query.order("id").range(0, 499)
      : query.order("booking_date").limit(args.upcoming || args.role === "driver" ? 100 : 50));
    const rawBookings = [...(firstPage ?? [])];
    if (paginate && !bookingsError && firstPage?.length === 500) {
      for (let offset = 500; ; offset += 500) {
        const { data: page, error } = await query.range(offset, offset + 499);
        if (error) throw error;
        rawBookings.push(...(page ?? []));
        if (!page || page.length < 500) break;
      }
    }

    const [transport, branchOrigin] = await Promise.all([
      transportPromise,
      branchOriginPromise,
    ]);
    if (transport.transportJourneys) empty.transportJourneys = transport.transportJourneys;
    if (transport.transportError) empty.transportError = transport.transportError;
    if (branchOrigin.error) throw branchOrigin.error;
    const branchRouteOrigin = branchOrigin.value;

    if (bookingsError) {
      if (args.throwOnError || args.scope === "active_map") throw bookingsError;
      return empty;
    }

    if (args.scope === "active_map") {
      for (let index = rawBookings.length - 1; index >= 0; index--) {
        const booking = rawBookings[index];
        if (!booking) continue;
        if (
          !isOpenHomeServiceBooking(
            {
              bookingDate: booking.booking_date,
              bookingStatus: booking.status,
              bookingProgressStatus: booking.booking_progress_status,
            },
            businessDate
          )
        ) {
          rawBookings.splice(index, 1);
        }
      }
    } else if (args.upcoming) {
      for (let index = rawBookings.length - 1; index >= 0; index--) {
        if (["completed", "no_show"].includes(rawBookings[index]?.booking_progress_status ?? ""))
          rawBookings.splice(index, 1);
      }
    }

    if (rawBookings.length === 0) {
      return empty;
    }

    const bookingIds = args.statsOnly ? [] : rawBookings.map((booking) => booking.id);
    const driverIds = args.statsOnly ? [] : Array.from(
      new Set(
        rawBookings
          .map((booking) => booking.driver_id)
          .filter((id): id is string => typeof id === "string" && id.length > 0)
      )
    );

    const driversPromise =
      driverIds.length > 0
        ? supabase.from("staff").select("id, full_name, nickname").in("id", driverIds)
        : Promise.resolve({
            data: [] as { id: string; full_name: string; nickname: string | null }[],
            error: null,
          });

    const snapshotsPromise =
      args.role === "driver"
        ? supabase
            .from("staff_location_snapshots")
            .select("booking_id, staff_id, lat, lng, recorded_at, accuracy_meters, source")
            .eq("branch_id", args.branchId)
            .eq("staff_id", args.staffId!)
            .in("booking_id", bookingIds)
            .order("recorded_at", { ascending: false })
            .limit(500)
        : args.throwOnError
          ? driverIds.length > 0
            ? supabase
                .from("staff_location_snapshots")
                .select("booking_id, staff_id, lat, lng, recorded_at, accuracy_meters, source")
                .eq("branch_id", args.branchId)
                .in("booking_id", bookingIds)
                .in("staff_id", driverIds)
                .order("recorded_at", { ascending: false })
            : Promise.resolve({
                data: [] as {
                  booking_id: string | null;
                  staff_id?: string | null;
                  lat: number;
                  lng: number;
                  recorded_at: string;
                  accuracy_meters?: number | null;
                  source?: string | null;
                }[],
                error: null,
              })
          : bookingIds.length > 0
            ? supabase
                .from("staff_location_snapshots")
                .select("booking_id, staff_id, lat, lng, recorded_at, accuracy_meters, source")
                .in("booking_id", bookingIds)
                .eq("branch_id", args.branchId)
                .order("recorded_at", { ascending: false })
            : Promise.resolve({
                data: [] as {
                  booking_id: string | null;
                  staff_id?: string | null;
                  lat: number;
                  lng: number;
                  recorded_at: string;
                  accuracy_meters?: number | null;
                  source?: string | null;
                }[],
                error: null,
              });

    const [driversRes, snapshotsRes] = await Promise.all([driversPromise, snapshotsPromise]);

    if (args.throwOnError && driversRes.error) {
      throw driversRes.error;
    }

    if (args.throwOnError && snapshotsRes.error) {
      throw snapshotsRes.error;
    }

    const driverNameMap = new Map<string, string>();
    for (const driver of driversRes.data ?? []) {
      driverNameMap.set(driver.id, getStaffAdminName(driver));
    }

    const driverByBooking = new Map(rawBookings.map((booking) => [booking.id, booking.driver_id]));
    const locationMap = new Map<
      string,
      {
        lat: number;
        lng: number;
        recorded_at: string;
        accuracyMeters?: number | null;
        source?: string | null;
        staffId?: string | null;
      }
    >();
    for (const snapshot of snapshotsRes.data ?? []) {
      if (!snapshot.booking_id || locationMap.has(snapshot.booking_id)) continue;
      if (
        args.scope === "active_map" &&
        (!("staff_id" in snapshot) ||
          snapshot.staff_id !== driverByBooking.get(snapshot.booking_id))
      )
        continue;
      const lat = Number(snapshot.lat);
      const lng = Number(snapshot.lng);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        Math.abs(lat) > 90 ||
        Math.abs(lng) > 180
      )
        continue;

      const accuracyRaw = "accuracy_meters" in snapshot ? Number(snapshot.accuracy_meters) : NaN;
      locationMap.set(snapshot.booking_id, {
        lat,
        lng,
        recorded_at: snapshot.recorded_at,
        ...(Number.isFinite(accuracyRaw) && accuracyRaw > 0 ? { accuracyMeters: accuracyRaw } : {}),
        ...("source" in snapshot && typeof snapshot.source === "string"
          ? { source: snapshot.source }
          : {}),
        ...("staff_id" in snapshot && typeof snapshot.staff_id === "string"
          ? { staffId: snapshot.staff_id }
          : {}),
      });
    }

    const readSafeCollectionRequirement = (
      metadataObj: Record<string, unknown> | null,
      dispatch: Record<string, unknown> | null
    ): RealDispatchItem["collectionRequirement"] => {
      const driverCollection = asRecord(metadataObj?.driver_collection);
      if (!dispatch && !driverCollection) return undefined;
      const rawReq = dispatch
        ? asRecord(dispatch.collection_requirement ?? dispatch.collectionRequirement)
        : null;
      if (!rawReq && driverCollection) {
        const dcDecision = readString(driverCollection.decision);
        if (
          dcDecision === "required" ||
          dcDecision === "not_required" ||
          dcDecision === "undecided"
        ) {
          const collectionDriverId = readString(
            driverCollection.collectionDriverId ?? driverCollection.collection_driver_id
          );
          return {
            decision: dcDecision,
            reasonCode: readString(driverCollection.reasonCode ?? driverCollection.reason_code),
            source: readString(driverCollection.source),
            approvedBy: readString(driverCollection.approvedBy ?? driverCollection.approved_by),
            approvedAt: readString(driverCollection.approvedAt ?? driverCollection.approved_at),
            collectionDriverId,
            collectionDriverName:
              readString(
                driverCollection.collectionDriverName ?? driverCollection.collection_driver_name
              ) ?? (collectionDriverId ? (driverNameMap.get(collectionDriverId) ?? null) : null),
            collectionConfirmed:
              driverCollection.collectionConfirmed === true ||
              driverCollection.collection_confirmed === true,
          };
        }
      }
      if (!dispatch) return undefined;
      if (!rawReq) {
        if (dispatch.independent_departure_approved === true) {
          return {
            decision: "not_required",
            reasonCode:
              readString(dispatch.collection_reason_code) ?? "APPROVED_INDEPENDENT_DEPARTURE",
            source: readString(dispatch.independent_departure_source),
            approvedBy: readString(dispatch.independent_departure_approved_by),
            approvedAt: readString(dispatch.independent_departure_approved_at),
            conflictingApproval: dispatch.collection_required === true,
          };
        }
        if (dispatch.collection_required === true) {
          const collectionDriverId = readString(dispatch.collection_driver_id);
          return {
            decision: "required",
            reasonCode: readString(dispatch.collection_reason_code),
            source: readString(dispatch.collection_decision_source),
            collectionDriverId,
            collectionDriverName: collectionDriverId
              ? (driverNameMap.get(collectionDriverId) ?? null)
              : null,
            collectionConfirmed: dispatch.collection_confirmed === true,
          };
        }
        return undefined;
      }

      const rawDecision = readString(rawReq.decision);
      if (
        rawDecision !== "required" &&
        rawDecision !== "not_required" &&
        rawDecision !== "undecided"
      ) {
        return undefined;
      }
      const collectionDriverId = readString(rawReq.collection_driver_id ?? rawReq.collectionDriverId);
      return {
        decision: rawDecision,
        reasonCode: readString(rawReq.reason_code ?? rawReq.reasonCode),
        source: readString(rawReq.source),
        approvedBy: readString(rawReq.approved_by ?? rawReq.approvedBy),
        approvedAt: readString(rawReq.approved_at ?? rawReq.approvedAt),
        collectionDriverId,
        collectionDriverName:
          readString(rawReq.collection_driver_name ?? rawReq.collectionDriverName) ??
          (collectionDriverId ? (driverNameMap.get(collectionDriverId) ?? null) : null),
        collectionConfirmed:
          rawReq.collection_confirmed === true || rawReq.collectionConfirmed === true,
        conflictingApproval:
          rawReq.conflicting_approval === true || rawReq.conflictingApproval === true,
      };
    };

    const mappedItems: RealDispatchItem[] = rawBookings.map((booking, index) => {
      const metadata = asRecord(booking.metadata);
      const destination = resolveBookingHomeServiceDestination(metadata);
      const dispatch = asRecord(metadata?.dispatch);
      const liveEta = parseLiveEta(dispatch?.live_eta);
      const collectionRequirement = readSafeCollectionRequirement(metadata, dispatch);

      const driverId = booking.driver_id ?? null;
      const therapistId = booking.staff_id ?? "";
      const bookingStatus = booking.status ?? "pending";
      const progressStatus = booking.booking_progress_status ?? null;

      const therapist = first(
        booking.therapist as OneOrMany<{ id: string; full_name: string; nickname?: string | null }>
      );
      const service = first(
        booking.services as OneOrMany<{ name: string; duration_minutes?: number | null }>
      );
      const customer = first(booking.customers as OneOrMany<{ full_name: string }>);
      const branch = first(
        booking.branches as OneOrMany<{
          name: string | null;
          latitude: number | string | null;
          longitude: number | string | null;
          maps_embed_url?: string | null;
        }>
      );
      const branchOrigin = resolveBranchOrigin(branch);

      const dispatchStatus = computeDispatchStatus(bookingStatus, progressStatus, driverId);

      const durationMinutes =
        typeof booking.session_duration_minutes_snapshot === "number" &&
        Number.isFinite(booking.session_duration_minutes_snapshot)
          ? booking.session_duration_minutes_snapshot
          : typeof service?.duration_minutes === "number" &&
              Number.isFinite(service.duration_minutes)
            ? service.duration_minutes
            : null;

      return {
        id: booking.id,
        branchId: booking.branch_id ?? args.branchId,
        number: `#${String(index + 1).padStart(3, "0")}`,
        bookingDate: booking.booking_date,
        startTime: booking.start_time,
        endTime: booking.end_time,
        ...(durationMinutes !== null ? { durationMinutes } : {}),
        customerName: customer?.full_name ?? "Guest Customer",
        serviceName: service?.name ?? "—",
        ...destination,
        branchName: branchOrigin.branchName ?? branchRouteOrigin?.branchName ?? null,
        branchLat: branchOrigin.branchLat ?? branchRouteOrigin?.lat ?? null,
        branchLng: branchOrigin.branchLng ?? branchRouteOrigin?.lng ?? null,
        driverId,
        driverName: driverId ? (driverNameMap.get(driverId) ?? null) : null,
        therapistId,
        therapistName: therapist ? getStaffAdminName(therapist) : null,
        dispatchStatus,
        bookingStatus,
        bookingProgressStatus: progressStatus ?? "not_started",
        paymentStatus: booking.payment_status ?? "unknown",
        etaMinutes:
          args.role === "driver"
            ? (liveEta?.eta_minutes ?? null)
            : (liveEta?.eta_minutes ?? readNumber(dispatch?.eta_minutes)),
        ...(args.throwOnError
          ? {
              eta: liveEta
                ? {
                    minutes: liveEta.eta_minutes,
                    source: "stored_routes_api" as const,
                    calculatedAt: liveEta.calculated_at,
                    origin: liveEta.origin,
                  }
                : readNumber(dispatch?.eta_minutes) !== null
                  ? {
                      minutes: readNumber(dispatch?.eta_minutes)!,
                      source: "stored_dispatch_estimate" as const,
                      calculatedAt: null,
                      origin: null,
                    }
                  : null,
            }
          : {}),
        travelStartedAt: booking.travel_started_at ?? null,
        arrivedAt: booking.arrived_at ?? null,
        sessionStartedAt: booking.session_started_at ?? null,
        ...(booking.session_due_at !== undefined
          ? { sessionDueAt: booking.session_due_at ?? null }
          : {}),
        ...(booking.session_completed_at !== undefined
          ? { sessionCompletedAt: booking.session_completed_at ?? null }
          : {}),
        ...(booking.session_completion_source !== undefined
          ? { sessionCompletionSource: booking.session_completion_source ?? null }
          : {}),
        completedAt: booking.completed_at ?? null,
        rating: null,
        ...(collectionRequirement ? { collectionRequirement } : {}),
        currentLocation: locationMap.get(booking.id) ?? null,
      };
    });

    const items = mappedItems;

    return {
      ...empty,
      items,
      stats: computeStats(items),
      alerts: computeAlerts(items),
      today: businessDate,
    };
  } catch (error) {
    if (args.throwOnError || args.scope === "active_map") throw error;
    return empty;
  }
}
