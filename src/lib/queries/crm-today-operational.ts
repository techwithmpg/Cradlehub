import "server-only";

import {
  getCrmPendingBookingQueue,
  getCrmUpcomingBookings,
  getCrmOrderServiceLines,
  getTodaysSchedule,
  getCrmBookingsByIds,
} from "@/lib/queries/bookings";
import { getStaffAdminName } from "@/lib/staff/display-name";
import { getActionRequiredNotificationsAction } from "@/lib/notifications/queries";
import { getCrmTodaySnapshot, type CrmTodaySnapshot } from "@/lib/queries/crm-today";
import { getCrmReadiness } from "@/lib/queries/crm-readiness";
import { createAdminClient } from "@/lib/supabase/admin";
import { withSharedReads } from "@/lib/supabase/shared-reads";
import { buildReadinessResult, type ReadinessIssue, type ReadinessStatus } from "@/types/readiness";
import { getDriverNamesByIds } from "@/lib/actions/driver-actions";
import { getLatestLocationsForActiveHomeServiceTrips } from "@/lib/actions/location-actions";
import { getActiveTrackingTokensForBookings } from "@/lib/actions/tracking-link-actions";
import { parseLiveEta } from "@/lib/bookings/ops-warnings";
import { getBranchBusinessDate } from "@/lib/engine/slot-time";
import { isUpcomingBookingDate, upcomingBookingEndDate } from "@/lib/bookings/upcoming-bookings";
import { isCrmOperationalBookingStatus } from "@/lib/bookings/crm-booking-status";
import { getOpenStaffScheduleException } from "@/lib/bookings/staff-schedule-exception";
import { readDispatchJourneys, type DispatchJourney } from "@/lib/driver/dispatch";
import { getHomeServiceJourneyLockState } from "@/lib/home-service/driver-eligibility";
import type { CradleFlowBooking } from "@/lib/crm/cradle-flow";

type Relation<T> = T | T[] | null;
type CustomerRel = { full_name: string; phone: string | null };
type ServiceRel = { name: string; duration_minutes: number };
type StaffRel = { id: string; full_name: string; nickname?: string | null };
type ResourceRel = { name: string };

type BookingRow = {
  id: string;
  requested_staff_id?: string | null;
  therapist_selection_source?: string | null;
  order_id?: string | null;
  attendee_id?: string | null;
  booking_attendees?: Relation<{
    id: string;
    sequence: number;
    display_name: string | null;
    customer_id: string | null;
  }>;
  booking_orders?: Relation<{
    id: string;
    order_number: string;
    organizer_customer_id: string;
    metadata: Record<string, unknown> | null;
  }>;
  branch_id: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  status: string;
  type: string;
  resource_id: string | null;
  delivery_type?: string | null;
  travel_buffer_mins: number | null;
  payment_status?: string;
  payment_method?: string;
  amount_paid?: number;
  payment_reference?: string | null;
  booking_progress_status?: string;
  checked_in_at?: string | null;
  session_started_at?: string | null;
  hold_expires_at?: string | null;
  session_duration_minutes_snapshot?: number | null;
  session_due_at?: string | null;
  session_completed_at?: string | null;
  created_at?: string | null;
  metadata?: Record<string, unknown> | null;
  customers: Relation<CustomerRel>;
  services: Relation<ServiceRel>;
  staff: Relation<StaffRel>;
  driver_id?: string | null;
  driver?: Relation<StaffRel>;
  branch_resources: Relation<ResourceRel>;
};

function first<T>(v: Relation<T>): T | null {
  if (!v) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

export type CrmTodayOperationalData = {
  queueData: CradleFlowBooking[];
  snapshot: CrmTodaySnapshot;
  actionNotifications: { id: string; title: string; message?: string }[];
  readinessIssues: ReadinessIssue[];
  readinessStatus: ReadinessStatus;
  readinessAvailable: boolean;
};

async function buildCrmTodayQueueData({
  bookings,
  branchId,
  includeOpenTreatments = false,
  locationMap,
}: {
  bookings: BookingRow[];
  branchId: string;
  includeOpenTreatments?: boolean;
  locationMap: Awaited<ReturnType<typeof getLatestLocationsForActiveHomeServiceTrips>>;
}): Promise<CradleFlowBooking[]> {
  const orderIds = [...new Set(bookings.flatMap((b) => (b.order_id ? [b.order_id] : [])))];
  const orderStates = new Map<
    string,
    {
      status: string;
      paid: number;
      total: number;
    }
  >();

  // Extract order quotes and resource names already present on the joined booking rows first!
  const quotes = new Map<string, number>();
  const resourceNameMap = new Map<string, string>();
  for (const b of bookings) {
    const orderRel = first(b.booking_orders);
    if (orderRel?.id && !quotes.has(orderRel.id)) {
      quotes.set(
        orderRel.id,
        Number((orderRel.metadata as Record<string, unknown> | null)?.total_amount) || 0
      );
    }
    const resRel = first(b.branch_resources);
    if (b.resource_id && resRel?.name) {
      resourceNameMap.set(b.resource_id, resRel.name);
    }
  }

  const missingResourceIds = [
    ...new Set(
      bookings
        .map((booking) => booking.resource_id)
        .filter((id): id is string => Boolean(id && !resourceNameMap.has(id)))
    ),
  ];
  const driverIdMap: Record<string, string | null> = {};
  const joinedDriverNames = new Map<string, string>();
  for (const b of bookings) {
    if (b.driver_id) {
      driverIdMap[b.id] = b.driver_id;
      const drvRel = first(b.driver);
      if (drvRel?.full_name) {
        joinedDriverNames.set(b.driver_id, drvRel.full_name);
      }
    }
  }

  // Only used for tracking links and journey locks, which the live board does not show.
  const hsBookingIds = (includeOpenTreatments ? [] : bookings)
    .filter((b) => b.type === "home_service" || b.delivery_type === "home_service")
    .map((b) => b.id);
  const missingDriverIds = [
    ...new Set(
      Object.values(driverIdMap).filter((id): id is string =>
        Boolean(id && !joinedDriverNames.has(id))
      )
    ),
  ];

  const admin = createAdminClient();
  const [
    summariesResult,
    missingResourcesResult,
    trackingMap,
    fetchedDriverNameMap,
    dispatchJourneys,
  ] = await Promise.all([
    orderIds.length > 0
      ? admin
          .from("v_booking_order_financial_summaries")
          .select("order_id, total_payable, net_allocated, payment_state")
          .in("order_id", orderIds)
      : Promise.resolve({ data: [], error: null }),
    missingResourceIds.length > 0
      ? admin.from("branch_resources").select("id, name").in("id", missingResourceIds)
      : Promise.resolve({ data: [], error: null }),
    hsBookingIds.length > 0
      ? getActiveTrackingTokensForBookings(hsBookingIds)
      : Promise.resolve({} as Record<string, { token: string; url: string; message: string }>),
    missingDriverIds.length > 0
      ? getDriverNamesByIds(missingDriverIds)
      : Promise.resolve({} as Record<string, string>),
    hsBookingIds.length > 0 && process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED === "true"
      ? readDispatchJourneys(admin, branchId).catch(() => [] as DispatchJourney[])
      : Promise.resolve([] as DispatchJourney[]),
  ]);
  const journeyByBookingId = new Map(
    dispatchJourneys.map((item) => [item.journey.bookingId, item])
  );
  const driverNameMap: Record<string, string> = {
    ...Object.fromEntries(joinedDriverNames),
    ...fetchedDriverNameMap,
  };

  if (summariesResult.error) throw new Error("Could not load order payment status.");
  for (const summary of summariesResult.data ?? []) {
    if (!summary.order_id) continue;
    const payable = Number(summary.total_payable) || 0;
    const total = payable > 0 ? payable : (quotes.get(summary.order_id) ?? 0);
    orderStates.set(summary.order_id, {
      status: payable > 0 || total === 0 ? (summary.payment_state ?? "unpaid") : "unpaid",
      paid: Number(summary.net_allocated) || 0,
      total,
    });
  }
  for (const resource of missingResourcesResult.data ?? []) {
    resourceNameMap.set(resource.id, resource.name);
  }

  const queueData: CradleFlowBooking[] = bookings.map((b) => {
    const meta = b.metadata ?? null;
    const hsAddr = meta?.home_service_address as Record<string, unknown> | null;
    const dispatch = meta?.dispatch as Record<string, unknown> | null;
    const staffScheduleException = getOpenStaffScheduleException(meta);
    const priceRaw = meta?.price_paid;
    const pricePaid = typeof priceRaw === "number" && Number.isFinite(priceRaw) ? priceRaw : 0;
    const rawLat = hsAddr?.lat;
    const rawLng = hsAddr?.lng;
    const destLat =
      typeof rawLat === "number" ? rawLat : typeof rawLat === "string" ? parseFloat(rawLat) : null;
    const destLng =
      typeof rawLng === "number" ? rawLng : typeof rawLng === "string" ? parseFloat(rawLng) : null;
    const liveEta = parseLiveEta(dispatch?.live_eta);
    const isHomeService = b.type === "home_service" || b.delivery_type === "home_service";

    return {
      id: b.id,
      order_id: b.order_id ?? null,
      attendee_id: b.attendee_id ?? null,
      booking_attendees: b.booking_attendees ?? null,
      booking_orders: b.booking_orders ?? null,
      order_payment_status: b.order_id ? (orderStates.get(b.order_id)?.status ?? null) : null,
      order_amount_paid: b.order_id ? (orderStates.get(b.order_id)?.paid ?? null) : null,
      order_total_amount: b.order_id ? (orderStates.get(b.order_id)?.total ?? null) : null,
      branch_id: b.branch_id,
      booking_date: b.booking_date,
      start_time: b.start_time,
      end_time: b.end_time,
      status: b.status,
      type: b.type,
      travel_buffer_mins: b.travel_buffer_mins,
      payment_status: b.payment_status,
      payment_method: b.payment_method,
      amount_paid: b.amount_paid,
      price_paid: pricePaid,
      payment_reference: b.payment_reference ?? null,
      customer_name: first(b.customers)?.full_name ?? null,
      customer_phone: first(b.customers)?.phone ?? null,
      service_name: first(b.services)?.name ?? null,
      service_duration:
        (includeOpenTreatments ? b.session_duration_minutes_snapshot : null) ??
        first(b.services)?.duration_minutes ??
        null,
      staff_name: first(b.staff)
        ? first(b.staff)!.nickname?.trim() ||
          first(b.staff)!.full_name?.trim() ||
          getStaffAdminName(first(b.staff)!)
        : null,
      staff_id: first(b.staff)?.id ?? null,
      requested_staff_id: b.requested_staff_id ?? null,
      therapist_selection_source: b.therapist_selection_source ?? "legacy_unknown",
      resource_name: b.resource_id
        ? (resourceNameMap.get(b.resource_id) ?? first(b.branch_resources)?.name ?? null)
        : (first(b.branch_resources)?.name ?? null),
      booking_progress_status: b.booking_progress_status,
      ...(includeOpenTreatments ? { hold_expires_at: b.hold_expires_at ?? null } : {}),
      checked_in_at: b.checked_in_at ?? null,
      session_started_at: b.session_started_at ?? null,
      session_due_at: b.session_due_at ?? null,
      session_completed_at: b.session_completed_at ?? null,
      created_at: b.created_at ?? null,
      resource_id: b.resource_id,
      delivery_type: b.delivery_type ?? null,
      metadata: meta,
      hs_zone: typeof hsAddr?.zone === "string" ? hsAddr.zone : null,
      hs_address: typeof hsAddr?.full_address === "string" ? hsAddr.full_address : null,
      hs_city: typeof hsAddr?.city === "string" ? hsAddr.city : null,
      hs_map_url: typeof hsAddr?.map_url === "string" ? hsAddr.map_url : null,
      dispatch_warning:
        typeof dispatch?.dispatch_warning === "string" ? dispatch.dispatch_warning : null,
      needs_location_review: dispatch?.needs_location_review === true,
      needs_staff_schedule_review: Boolean(staffScheduleException),
      staff_schedule_exception_label: staffScheduleException?.reasonLabel ?? null,
      staff_schedule_exception_reason: staffScheduleException?.reasonCode ?? null,
      driver_id: driverIdMap[b.id] ?? b.driver_id ?? null,
      driver_name:
        first(b.driver)?.full_name ??
        (driverIdMap[b.id] ? (driverNameMap[driverIdMap[b.id]!] ?? null) : null),
      no_driver_warning: isHomeService && !(driverIdMap[b.id] ?? b.driver_id),
      ...(() => {
        if (!isHomeService) return {};
        const journeyItem = journeyByBookingId.get(b.id)?.journey ?? null;
        const lockState = getHomeServiceJourneyLockState({
          bookingStatus: b.status,
          bookingProgressStatus: b.booking_progress_status,
          homeServiceTrackingStatus: null,
          journey: journeyItem,
        });
        return {
          journey_stage: journeyItem?.stage ?? null,
          journey_locked: lockState.locked,
          journey_lock_reason: lockState.reason,
          vehicle_journey_id: journeyItem?.vehicleJourneyId ?? null,
          collection_decision: journeyItem?.collectionDecision ?? null,
        };
      })(),
      last_location_at: locationMap[b.id]?.recorded_at ?? null,
      tracking_token: trackingMap[b.id]?.token ?? null,
      tracking_url: trackingMap[b.id]?.url ?? null,
      tracking_message: trackingMap[b.id]?.message ?? null,
      dest_lat: typeof destLat === "number" && Number.isFinite(destLat) ? destLat : null,
      dest_lng: typeof destLng === "number" && Number.isFinite(destLng) ? destLng : null,
      live_eta: liveEta,
    };
  });

  return queueData;
}

type CrmTodayOperationalParams = {
  branchId: string;
  date?: string;
  /** Set by the live board, which also shows no notifications or tracking links. */
  includeOpenTreatments?: boolean;
};

export function getCrmTodayOperationalData(
  params: CrmTodayOperationalParams
): Promise<CrmTodayOperationalData> {
  return withSharedReads(() => loadCrmTodayOperationalData(params));
}

async function loadCrmTodayOperationalData(
  params: CrmTodayOperationalParams
): Promise<CrmTodayOperationalData> {
  const { branchId } = params;
  const date = params.date ?? getBranchBusinessDate();
  const snapshotPromise = getCrmTodaySnapshot({ branchId, date });

  const [
    rawBookings,
    pendingQueue,
    upcomingBookings,
    snapshot,
    actionNotifications,
    readiness,
    locationMap,
  ] = await Promise.all([
    params.includeOpenTreatments
      ? getTodaysSchedule(branchId, date, undefined, true)
      : getTodaysSchedule(branchId, date),
    // The live board gets the same bookings from today's schedule and the upcoming list.
    params.includeOpenTreatments
      ? []
      : getCrmPendingBookingQueue(branchId, date, undefined, upcomingBookingEndDate(date)),
    getCrmUpcomingBookings(branchId, date),
    snapshotPromise,
    params.includeOpenTreatments ? [] : getActionRequiredNotificationsAction(3),
    getCrmReadiness(branchId, { todaySnapshot: snapshotPromise }).catch(() => null),
    params.includeOpenTreatments ? {} : getLatestLocationsForActiveHomeServiceTrips(branchId, date),
  ]);

  const futureOrderIds = [
    ...new Set(
      [...pendingQueue, ...upcomingBookings].flatMap((row) =>
        row.booking_date > date && row.order_id ? [row.order_id] : []
      )
    ),
  ];
  const futureOrderLines =
    futureOrderIds.length > 0 && !params.includeOpenTreatments
      ? await getCrmOrderServiceLines(branchId, futureOrderIds)
      : [];

  const bookingsById = new Map<string, BookingRow>();
  for (const booking of rawBookings as BookingRow[]) {
    bookingsById.set(booking.id, booking);
  }
  for (const booking of pendingQueue as BookingRow[]) {
    if (!bookingsById.has(booking.id)) {
      bookingsById.set(booking.id, booking);
    }
  }
  for (const booking of upcomingBookings as BookingRow[]) {
    if (!bookingsById.has(booking.id)) bookingsById.set(booking.id, booking);
  }
  for (const booking of futureOrderLines as BookingRow[]) {
    if (!bookingsById.has(booking.id)) bookingsById.set(booking.id, booking);
  }

  const bookings = Array.from(bookingsById.values()).sort((a, b) => {
    const dateCompare = a.booking_date.localeCompare(b.booking_date);
    return dateCompare !== 0 ? dateCompare : a.start_time.localeCompare(b.start_time);
  });

  const queueData = await buildCrmTodayQueueData({
    bookings,
    branchId,
    includeOpenTreatments: params.includeOpenTreatments,
    locationMap,
  });

  const readinessResult = readiness ?? buildReadinessResult([]);
  const readinessIssues = readinessResult.issues;
  const readinessStatus = readinessResult.status;

  return {
    queueData,
    snapshot,
    actionNotifications,
    readinessIssues,
    readinessStatus,
    readinessAvailable: readiness !== null,
  };
}

/** Loads only confirmed creation results needed by the active Intake queue. */
export async function getCrmTodayOperationalBookings(params: {
  branchId: string;
  bookingIds: string[];
  date?: string;
}): Promise<CradleFlowBooking[]> {
  if (params.bookingIds.length === 0) return [];
  const date = params.date ?? getBranchBusinessDate();
  const bookings = await getCrmBookingsByIds(params.branchId, params.bookingIds);
  const queueData = await buildCrmTodayQueueData({
    bookings: bookings as BookingRow[],
    branchId: params.branchId,
    locationMap: {},
  });

  return queueData.filter(
    (booking) =>
      booking.booking_date === date ||
      (isUpcomingBookingDate(booking.booking_date, date) &&
        isCrmOperationalBookingStatus(booking.status) &&
        !["completed", "no_show"].includes(String(booking.booking_progress_status ?? "")))
  );
}
