import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  getFrontDeskContext: vi.fn(),
  getBranchBusinessDate: vi.fn(() => "2026-10-17"),
  getTodaysSchedule: vi.fn(),
  getCrmPendingBookingQueue: vi.fn(),
  getCrmUpcomingBookings: vi.fn(),
  getCrmBookingsByIds: vi.fn(),
  getCrmOrderServiceLines: vi.fn(),
  getCrmTodaySnapshot: vi.fn(),
  getActionRequiredNotificationsAction: vi.fn(),
  getCrmReadiness: vi.fn(),
  createAdminClient: vi.fn(),
  readDispatchJourneys: vi.fn(),
  getDriverNamesByIds: vi.fn(),
  getLatestLocationsForActiveHomeServiceTrips: vi.fn(),
  getActiveTrackingTokensForBookings: vi.fn(),
  parseLiveEta: vi.fn((val) => val ?? null),
  upcomingBookingEndDate: vi.fn(() => "2026-10-24"),
  isUpcomingBookingDate: vi.fn(
    (bookingDate: string, businessDate: string) =>
      bookingDate > businessDate && bookingDate <= "2026-10-24"
  ),
  getOpenStaffScheduleException: vi.fn(() => null),
  getStaffAdminName: vi.fn((s: { full_name: string }) => s.full_name),
  buildReadinessResult: vi.fn((issues) => ({ issues, status: "ok" })),
}));

vi.mock("@/lib/queries/crm-context", () => ({
  getFrontDeskContext: mocks.getFrontDeskContext,
}));
vi.mock("@/lib/engine/slot-time", () => ({
  getBranchBusinessDate: mocks.getBranchBusinessDate,
}));
vi.mock("@/lib/queries/bookings", () => ({
  getTodaysSchedule: mocks.getTodaysSchedule,
  getCrmPendingBookingQueue: mocks.getCrmPendingBookingQueue,
  getCrmUpcomingBookings: mocks.getCrmUpcomingBookings,
  getCrmBookingsByIds: mocks.getCrmBookingsByIds,
  getCrmOrderServiceLines: mocks.getCrmOrderServiceLines,
}));
vi.mock("@/lib/queries/crm-today", () => ({
  getCrmTodaySnapshot: mocks.getCrmTodaySnapshot,
}));
vi.mock("@/lib/notifications/queries", () => ({
  getActionRequiredNotificationsAction: mocks.getActionRequiredNotificationsAction,
}));
vi.mock("@/lib/queries/crm-readiness", () => ({
  getCrmReadiness: mocks.getCrmReadiness,
}));
vi.mock("@/lib/driver/dispatch", () => ({
  readDispatchJourneys: mocks.readDispatchJourneys,
}));
vi.mock("@/lib/actions/driver-actions", () => ({
  getBranchBookingDriverIds: vi.fn().mockResolvedValue({}),
  getDriverNamesByIds: mocks.getDriverNamesByIds,
}));
vi.mock("@/lib/actions/location-actions", () => ({
  getLatestLocationsForActiveHomeServiceTrips: mocks.getLatestLocationsForActiveHomeServiceTrips,
}));
vi.mock("@/lib/actions/tracking-link-actions", () => ({
  getActiveTrackingTokensForBookings: mocks.getActiveTrackingTokensForBookings,
}));
vi.mock("@/lib/bookings/ops-warnings", () => ({
  parseLiveEta: mocks.parseLiveEta,
}));
vi.mock("@/lib/bookings/upcoming-bookings", () => ({
  upcomingBookingEndDate: mocks.upcomingBookingEndDate,
  isUpcomingBookingDate: mocks.isUpcomingBookingDate,
}));
vi.mock("@/lib/bookings/staff-schedule-exception", () => ({
  getOpenStaffScheduleException: mocks.getOpenStaffScheduleException,
}));
vi.mock("@/lib/staff/display-name", () => ({
  getStaffAdminName: mocks.getStaffAdminName,
}));
vi.mock("@/types/readiness", () => ({
  buildReadinessResult: mocks.buildReadinessResult,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

import {
  getCrmTodayOperationalData,
  type CrmTodayOperationalData,
} from "@/lib/queries/crm-today-operational";
import {
  refreshCrmTodayCreatedBookingsAction,
  refreshCrmTodayOperationalDataAction,
} from "@/app/(dashboard)/crm/today/actions";

const BASE_CANONICAL_KEYS = [
  "id",
  "order_id",
  "attendee_id",
  "booking_attendees",
  "booking_orders",
  "order_payment_status",
  "order_amount_paid",
  "order_total_amount",
  "branch_id",
  "booking_date",
  "start_time",
  "end_time",
  "status",
  "type",
  "travel_buffer_mins",
  "payment_status",
  "payment_method",
  "amount_paid",
  "price_paid",
  "payment_reference",
  "customer_name",
  "customer_phone",
  "service_name",
  "service_duration",
  "staff_name",
  "staff_id",
  "requested_staff_id",
  "therapist_selection_source",
  "resource_name",
  "booking_progress_status",
  "checked_in_at",
  "session_started_at",
  "session_due_at",
  "session_completed_at",
  "created_at",
  "resource_id",
  "delivery_type",
  "metadata",
  "hs_zone",
  "hs_address",
  "hs_city",
  "hs_map_url",
  "dispatch_warning",
  "needs_location_review",
  "needs_staff_schedule_review",
  "staff_schedule_exception_label",
  "staff_schedule_exception_reason",
  "driver_id",
  "driver_name",
  "no_driver_warning",
  "last_location_at",
  "tracking_token",
  "tracking_url",
  "tracking_message",
  "dest_lat",
  "dest_lng",
  "live_eta",
] as const;

const HOME_SERVICE_JOURNEY_KEYS = [
  "journey_stage",
  "journey_locked",
  "journey_lock_reason",
  "vehicle_journey_id",
  "collection_decision",
] as const;

describe("CRM Today canonical operational builder & server action", () => {
  const prevJourneysEnv = process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (prevJourneysEnv === undefined) {
      delete process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED;
    } else {
      process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED = prevJourneysEnv;
    }
  });

  it("derives branch strictly from server Front Desk context and ignores client-provided branch override", async () => {
    mocks.getFrontDeskContext.mockResolvedValue({
      userId: "user-123",
      role: "crm",
      branchId: "authoritative-branch-456",
      branchName: "Authoritative Branch",
    });
    mocks.getTodaysSchedule.mockResolvedValue([]);
    mocks.getCrmPendingBookingQueue.mockResolvedValue([]);
    mocks.getCrmUpcomingBookings.mockResolvedValue([]);
    mocks.getCrmTodaySnapshot.mockResolvedValue({
      date: "2026-10-17",
      branchId: "authoritative-branch-456",
    });
    mocks.getActionRequiredNotificationsAction.mockResolvedValue([]);
    mocks.getCrmReadiness.mockResolvedValue(null);
    mocks.readDispatchJourneys.mockResolvedValue([]);
    mocks.getLatestLocationsForActiveHomeServiceTrips.mockResolvedValue({});
    mocks.getActiveTrackingTokensForBookings.mockResolvedValue({});
    mocks.getDriverNamesByIds.mockResolvedValue({});

    // Attempt to pass malicious browser branch override
    const result = await (
      refreshCrmTodayOperationalDataAction as unknown as (
        override: unknown
      ) => Promise<CrmTodayOperationalData>
    )({ branchId: "malicious-branch-999" });

    expect(mocks.getFrontDeskContext).toHaveBeenCalled();
    expect(mocks.getTodaysSchedule).toHaveBeenCalledWith("authoritative-branch-456", "2026-10-17");
    expect(mocks.getCrmTodaySnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.getCrmTodaySnapshot).toHaveBeenCalledWith({
      branchId: "authoritative-branch-456",
      date: "2026-10-17",
    });
    expect(mocks.getCrmReadiness).toHaveBeenCalledWith("authoritative-branch-456", {
      todaySnapshot: expect.any(Promise),
    });
    expect(result).toBeDefined();
    expect(result.queueData).toEqual([]);
  });

  it("loads all created IDs through server-derived scope without running the full Intake projection", async () => {
    const todayId = "10000000-0000-4000-8000-000000000001";
    const futureId = "10000000-0000-4000-8000-000000000002";
    const todayBooking = {
      id: todayId,
      order_id: null,
      attendee_id: null,
      booking_attendees: null,
      booking_orders: null,
      branch_id: "authoritative-branch-456",
      booking_date: "2026-10-17",
      start_time: "10:00",
      end_time: "11:00",
      status: "confirmed",
      type: "walkin",
      delivery_type: "in_spa",
      resource_id: null,
      travel_buffer_mins: 0,
      payment_status: "unpaid",
      payment_method: "cash",
      amount_paid: 0,
      payment_reference: null,
      booking_progress_status: "waiting",
      checked_in_at: null,
      session_started_at: null,
      session_due_at: null,
      session_completed_at: null,
      created_at: "2026-10-17T08:00:00Z",
      requested_staff_id: "staff-1",
      therapist_selection_source: "customer_selected",
      customers: { full_name: "Created Customer", phone: "09171234567" },
      services: { name: "Created Service", duration_minutes: 60 },
      staff: { id: "staff-1", full_name: "Created Therapist", nickname: null },
      driver_id: null,
      driver: null,
      branch_resources: null,
      metadata: { price_paid: 1200 },
    };
    const futureBooking = {
      ...todayBooking,
      id: futureId,
      booking_date: "2026-10-18",
      start_time: "11:00",
      end_time: "12:00",
      customers: { full_name: "Future Customer", phone: "09170000000" },
    };

    mocks.getFrontDeskContext.mockResolvedValue({
      userId: "user-123",
      role: "crm",
      branchId: "authoritative-branch-456",
      branchName: "Authoritative Branch",
    });
    mocks.getCrmBookingsByIds.mockResolvedValue([futureBooking, todayBooking]);
    mocks.createAdminClient.mockReturnValue({});

    const result = await refreshCrmTodayCreatedBookingsAction({
      bookingIds: [futureId, todayId, futureId],
      branchId: "malicious-branch-999",
      date: "2030-01-01",
    });

    expect(mocks.getCrmBookingsByIds).toHaveBeenCalledWith("authoritative-branch-456", [
      futureId,
      todayId,
    ]);
    expect(result.map((booking) => booking.id)).toEqual([futureId, todayId]);
    const created = result.find((booking) => booking.id === todayId)!;
    expect(Object.keys(created).sort()).toEqual([...BASE_CANONICAL_KEYS].sort());
    expect(created).toMatchObject({
      branch_id: "authoritative-branch-456",
      booking_date: "2026-10-17",
      customer_name: "Created Customer",
      service_name: "Created Service",
      service_duration: 60,
      staff_id: "staff-1",
      staff_name: "Created Therapist",
      price_paid: 1200,
      order_payment_status: null,
      order_amount_paid: null,
      order_total_amount: null,
    });
    expect(mocks.getTodaysSchedule).not.toHaveBeenCalled();
    expect(mocks.getCrmPendingBookingQueue).not.toHaveBeenCalled();
    expect(mocks.getCrmUpcomingBookings).not.toHaveBeenCalled();
    expect(mocks.getCrmTodaySnapshot).not.toHaveBeenCalled();
    expect(mocks.getActionRequiredNotificationsAction).not.toHaveBeenCalled();
    expect(mocks.getCrmReadiness).not.toHaveBeenCalled();
    expect(mocks.getLatestLocationsForActiveHomeServiceTrips).not.toHaveBeenCalled();
  });

  it("rejects malformed creation selections before reading authentication or booking data", async () => {
    await expect(
      refreshCrmTodayCreatedBookingsAction({ bookingIds: ["not-a-booking-id"] })
    ).rejects.toThrow("A valid saved booking selection is required.");
    await expect(refreshCrmTodayCreatedBookingsAction({ bookingIds: [] })).rejects.toThrow(
      "A valid saved booking selection is required."
    );
    expect(mocks.getFrontDeskContext).not.toHaveBeenCalled();
    expect(mocks.getCrmBookingsByIds).not.toHaveBeenCalled();
  });

  it("preserves exact 57 base keys for in-spa bookings and attaches typed/nullable journey fields exclusively for home-service bookings", async () => {
    process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED = "true";

    const homeServiceBooking = {
      id: "b-1",
      order_id: "order-1",
      attendee_id: "att-1",
      booking_attendees: { id: "att-1", sequence: 1, display_name: "Guest 1", customer_id: "c-1" },
      booking_orders: {
        id: "order-1",
        order_number: "ORD-001",
        organizer_customer_id: "c-1",
        metadata: null,
      },
      branch_id: "branch-a",
      booking_date: "2026-10-17",
      start_time: "14:00",
      end_time: "15:00",
      status: "confirmed",
      type: "home_service",
      delivery_type: "home_service",
      driver_id: "driver-1",
      driver: { id: "driver-1", full_name: "Kuya John" },
      resource_id: "res-1",
      travel_buffer_mins: 30,
      payment_status: "paid",
      payment_method: "gcash",
      amount_paid: 1500,
      payment_reference: "REF-12345",
      booking_progress_status: "waiting",
      checked_in_at: null,
      session_started_at: null,
      session_due_at: null,
      session_completed_at: null,
      created_at: "2026-10-17T07:00:00Z",
      requested_staff_id: "staff-99",
      therapist_selection_source: "customer_selected",
      customers: { full_name: "Maria Santos", phone: "09181234567" },
      services: { name: "Signature Massage", duration_minutes: 60 },
      staff: { id: "staff-99", full_name: "Therapist Elena" },
      branch_resources: { name: "Van 1 Alpha" },
      metadata: {
        price_paid: 1500,
        home_service_address: {
          full_address: "123 Coral St, Pasig",
          zone: "Zone 1",
          city: "Pasig",
          map_url: "https://maps.google.com/?q=123",
          lat: 14.58,
          lng: 121.06,
        },
        dispatch: {
          dispatch_warning: "Heavy traffic along Ortigas",
          needs_location_review: false,
          live_eta: "13:45",
        },
      },
    };

    const unassignedHsBooking = {
      ...homeServiceBooking,
      id: "b-hs-unassigned",
      driver_id: null,
      driver: null,
      start_time: "16:00",
      end_time: "17:00",
    };

    const inSpaBooking = {
      ...homeServiceBooking,
      id: "b-inspa-1",
      order_id: null,
      attendee_id: null,
      booking_attendees: null,
      booking_orders: null,
      type: "walkin",
      delivery_type: "in_spa",
      start_time: "18:00",
      end_time: "19:00",
      driver_id: null,
      driver: null,
      resource_id: "res-inspa",
      branch_resources: null,
      travel_buffer_mins: 0,
      metadata: { price_paid: 1200 },
    };

    mocks.getTodaysSchedule.mockResolvedValue([
      homeServiceBooking,
      unassignedHsBooking,
      inSpaBooking,
    ]);
    mocks.getCrmPendingBookingQueue.mockResolvedValue([]);
    mocks.getCrmUpcomingBookings.mockResolvedValue([]);
    mocks.getCrmTodaySnapshot.mockResolvedValue({ date: "2026-10-17", branchId: "branch-a" });
    mocks.getActionRequiredNotificationsAction.mockResolvedValue([
      { id: "notif-1", title: "Action Required" },
    ]);
    mocks.getCrmReadiness.mockResolvedValue({
      issues: [{ id: "iss-1", message: "Low towels" }],
      status: "warning",
    });
    mocks.getDriverNamesByIds.mockResolvedValue({});
    mocks.getLatestLocationsForActiveHomeServiceTrips.mockResolvedValue({
      "b-1": { recorded_at: "2026-10-17T13:30:00Z" },
    });
    mocks.getActiveTrackingTokensForBookings.mockResolvedValue({
      "b-1": { token: "trk-token-abc", url: "https://track/abc", message: "Driver on the way" },
    });
    mocks.readDispatchJourneys.mockResolvedValue([
      {
        journey: {
          bookingId: "b-1",
          stage: "delivery_enroute",
          vehicleJourneyId: "vj-1",
          collectionDecision: "required",
        },
        driverName: "Kuya John",
      },
    ]);

    const mockAdmin = {
      from: vi.fn((table: string) => {
        if (table === "v_booking_order_financial_summaries") {
          return {
            select: vi.fn().mockReturnThis(),
            in: vi.fn().mockResolvedValue({
              data: [
                {
                  order_id: "order-1",
                  total_payable: 1500,
                  net_allocated: 1500,
                  payment_state: "paid",
                },
              ],
              error: null,
            }),
          };
        }
        if (table === "branch_resources") {
          return {
            select: vi.fn().mockReturnThis(),
            in: vi.fn().mockResolvedValue({
              data: [{ id: "res-inspa", name: "Room 2 Beta" }],
              error: null,
            }),
          };
        }
        return {
          select: vi.fn().mockReturnThis(),
          in: vi.fn().mockResolvedValue({ data: [], error: null }),
        };
      }),
    };
    mocks.createAdminClient.mockReturnValue(mockAdmin);

    const data = await getCrmTodayOperationalData({ branchId: "branch-a", date: "2026-10-17" });

    expect(data.queueData).toHaveLength(3);
    const item = data.queueData.find((row) => row.id === "b-1")!;
    const unassignedHs = data.queueData.find((row) => row.id === "b-hs-unassigned")!;
    const inSpaItem = data.queueData.find((row) => row.id === "b-inspa-1")!;

    // Verify exact canonical keys: 62 for home-service, 57 for in-spa (no journey key leakage)
    expect(Object.keys(item).sort()).toEqual(
      [...BASE_CANONICAL_KEYS, ...HOME_SERVICE_JOURNEY_KEYS].sort()
    );
    expect(Object.keys(inSpaItem).sort()).toEqual([...BASE_CANONICAL_KEYS].sort());
    for (const key of HOME_SERVICE_JOURNEY_KEYS) {
      expect(key in inSpaItem).toBe(false);
    }

    // 1-5: Identity & Grouping
    expect(item.id).toBe("b-1");
    expect(item.order_id).toBe("order-1");
    expect(item.attendee_id).toBe("att-1");
    expect(item.booking_attendees).toEqual(homeServiceBooking.booking_attendees);
    expect(item.booking_orders).toEqual(homeServiceBooking.booking_orders);

    // 6-8: Order financials
    expect(item.order_payment_status).toBe("paid");
    expect(item.order_amount_paid).toBe(1500);
    expect(item.order_total_amount).toBe(1500);

    // 9-15: Schedule & Status
    expect(item.branch_id).toBe("branch-a");
    expect(item.booking_date).toBe("2026-10-17");
    expect(item.start_time).toBe("14:00");
    expect(item.end_time).toBe("15:00");
    expect(item.status).toBe("confirmed");
    expect(item.type).toBe("home_service");
    expect(item.travel_buffer_mins).toBe(30);

    // 16-20: Line Payment
    expect(item.payment_status).toBe("paid");
    expect(item.payment_method).toBe("gcash");
    expect(item.amount_paid).toBe(1500);
    expect(item.price_paid).toBe(1500);
    expect(item.payment_reference).toBe("REF-12345");

    // 21-29: Customer, Service, Staff & Resources
    expect(item.customer_name).toBe("Maria Santos");
    expect(item.customer_phone).toBe("09181234567");
    expect(item.service_name).toBe("Signature Massage");
    expect(item.service_duration).toBe(60);
    expect(item.staff_name).toBe("Therapist Elena");
    expect(item.staff_id).toBe("staff-99");
    expect(item.requested_staff_id).toBe("staff-99");
    expect(item.therapist_selection_source).toBe("customer_selected");
    expect(item.resource_name).toBe("Van 1 Alpha");
    expect(inSpaItem.resource_name).toBe("Room 2 Beta");

    // 30-36: Progress Timestamps & Lifecycle
    expect(item.booking_progress_status).toBe("waiting");
    expect(item.checked_in_at).toBeNull();
    expect(item.session_started_at).toBeNull();
    expect(item.session_due_at).toBeNull();
    expect(item.session_completed_at).toBeNull();
    expect(item.created_at).toBe("2026-10-17T07:00:00Z");
    expect(item.resource_id).toBe("res-1");

    // 37-38: Delivery & Metadata
    expect(item.delivery_type).toBe("home_service");
    expect(item.metadata).toEqual(homeServiceBooking.metadata);

    // 39-44: Home Service Destination & Dispatch
    expect(item.hs_zone).toBe("Zone 1");
    expect(item.hs_address).toBe("123 Coral St, Pasig");
    expect(item.hs_city).toBe("Pasig");
    expect(item.hs_map_url).toBe("https://maps.google.com/?q=123");
    expect(item.dispatch_warning).toBe("Heavy traffic along Ortigas");
    expect(item.needs_location_review).toBe(false);

    // 45-47: Staff Schedule Exception Review
    expect(item.needs_staff_schedule_review).toBe(false);
    expect(item.staff_schedule_exception_label).toBeNull();
    expect(item.staff_schedule_exception_reason).toBeNull();

    // 48-51: Driver Assignment & Realtime Coordinates
    expect(item.driver_id).toBe("driver-1");
    expect(item.driver_name).toBe("Kuya John");
    expect(item.no_driver_warning).toBe(false);
    expect(unassignedHs.no_driver_warning).toBe(true);
    expect(inSpaItem.no_driver_warning).toBe(false);
    expect(item.last_location_at).toBe("2026-10-17T13:30:00Z");

    // 52-54: Customer Tracking Links
    expect(item.tracking_token).toBe("trk-token-abc");
    expect(item.tracking_url).toBe("https://track/abc");
    expect(item.tracking_message).toBe("Driver on the way");

    // 55-57: Geometry & Live ETA
    expect(item.dest_lat).toBe(14.58);
    expect(item.dest_lng).toBe(121.06);
    expect(item.live_eta).toBe("13:45");

    // 58-62: Home-Service Journey Fields (types, nullability & active lock semantics)
    expect(item.journey_stage).toBe("delivery_enroute");
    expect(item.journey_locked).toBe(true);
    expect(typeof item.journey_lock_reason).toBe("string");
    expect(item.journey_lock_reason).toBeTruthy();
    expect(item.vehicle_journey_id).toBe("vj-1");
    expect(item.collection_decision).toBe("required");

    expect(unassignedHs.journey_stage).toBeNull();
    expect(unassignedHs.journey_locked).toBe(false);
    expect(unassignedHs.journey_lock_reason).toBeNull();
    expect(unassignedHs.vehicle_journey_id).toBeNull();
    expect(unassignedHs.collection_decision).toBeNull();

    // Notifications & readiness
    expect(data.actionNotifications).toHaveLength(1);
    expect(data.actionNotifications[0]!.title).toBe("Action Required");
    expect(data.readinessIssues).toHaveLength(1);
    expect(data.readinessStatus).toBe("warning");
  });
});
