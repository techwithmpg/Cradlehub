import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  logError: vi.fn(),
  logBusinessEvent: vi.fn(),
}));

vi.mock("@/lib/queries/assignment-recommendations", () => ({
  buildRecommendationContext: vi.fn(),
}));

vi.mock("@/lib/assignments/recommendation-engine", () => ({
  scoreTherapistCandidates: vi.fn(),
}));

vi.mock("@/lib/engine/booking-time", () => ({
  computeEndTime: vi.fn().mockResolvedValue("15:00:00"),
}));

vi.mock("@/lib/engine/resource-availability", () => ({
  isResourceAvailable: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/notifications/create", () => ({
  createNotification: vi.fn().mockResolvedValue({ id: "notif-1" }),
  resolveNotificationsForEntity: vi.fn().mockResolvedValue(undefined),
  getNotificationTargetPath: vi
    .fn()
    .mockReturnValue("/staff-portal/bookings/550e8400-e29b-41d4-a716-446655440000"),
}));

vi.mock("@/lib/bookings/staff-schedule-exception-signals", () => ({
  resolveStaffScheduleExceptionSignals: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/bookings/revalidate-booking-surfaces", () => ({
  revalidateOperationalBookingSurfaces: vi.fn(),
}));

vi.mock("@/lib/home-service/distance-service", () => ({
  calculateHomeServiceDistanceQuote: vi.fn().mockResolvedValue({
    ok: true,
    quote: { distanceKm: 6, distanceSource: "google_driving", travelFee: 100 },
  }),
}));

vi.mock("@/lib/cache/cache-tags", () => ({
  invalidateCrmWorkspace: vi.fn(),
  invalidateManagerWorkspace: vi.fn(),
}));

const mockAdminClient = {
  from: vi.fn(),
  rpc: vi.fn(),
};

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => mockAdminClient,
}));

import { rescheduleBooking } from "@/lib/bookings/crm-booking-operations";
import { buildRecommendationContext } from "@/lib/queries/assignment-recommendations";
import { scoreTherapistCandidates } from "@/lib/assignments/recommendation-engine";
import { createNotification, resolveNotificationsForEntity } from "@/lib/notifications/create";
import { resolveStaffScheduleExceptionSignals } from "@/lib/bookings/staff-schedule-exception-signals";
import { calculateHomeServiceDistanceQuote } from "@/lib/home-service/distance-service";

const mockedBuildRec = vi.mocked(buildRecommendationContext);
const mockedScore = vi.mocked(scoreTherapistCandidates);
const mockedCreateNotification = vi.mocked(createNotification);
const mockedResolveNotifications = vi.mocked(resolveNotificationsForEntity);
const mockedResolveSignals = vi.mocked(resolveStaffScheduleExceptionSignals);

const BOOKING_ID = "550e8400-e29b-41d4-a716-446655440000";
const THERAPIST_CURRENT = "550e8400-e29b-41d4-a716-446655440001";
const THERAPIST_OLD = "550e8400-e29b-41d4-a716-446655440002";
const THERAPIST_NEW = "550e8400-e29b-41d4-a716-446655440003";
const THERAPIST_BUSY = "550e8400-e29b-41d4-a716-446655440004";
const THERAPIST_UNQUALIFIED = "550e8400-e29b-41d4-a716-446655440005";
const THERAPIST_INACTIVE = "550e8400-e29b-41d4-a716-446655440006";
const THERAPIST_NORTH = "550e8400-e29b-41d4-a716-446655440007";
const DRIVER_ID = "550e8400-e29b-41d4-a716-446655440008";
const CUSTOMER_ID = "550e8400-e29b-41d4-a716-446655440009";
const SERVICE_ID = "550e8400-e29b-41d4-a716-446655440010";
const BRANCH_MAIN = "550e8400-e29b-41d4-a716-446655440011";
const BRANCH_NORTH = "550e8400-e29b-41d4-a716-446655440012";
const USER_CRM = "550e8400-e29b-41d4-a716-446655440013";
const STAFF_CRM = "550e8400-e29b-41d4-a716-446655440014";

type QueryChain = {
  eq: ReturnType<typeof vi.fn>;
  select?: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
};

function makeSelectChain(data: unknown): QueryChain {
  const chain: QueryChain = {
    eq: vi.fn(() => chain),
    maybeSingle: vi.fn().mockResolvedValue({ data, error: null }),
  };
  return chain;
}

function makeOrderLinesChain(ids: string[]) {
  const chain = {
    eq: vi.fn(() => chain),
    limit: vi.fn().mockResolvedValue({ data: ids.map((id) => ({ id })), error: null }),
  };
  return chain;
}

type UpdateChain = {
  eq: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
};

function makeUpdateChain(
  updatedRows: unknown[],
  capturePayload?: (payload: Record<string, unknown>) => void
) {
  return vi.fn().mockImplementation((payload: Record<string, unknown>) => {
    if (capturePayload) capturePayload(payload);
    const chain: UpdateChain = {
      eq: vi.fn(() => chain),
      select: vi.fn().mockResolvedValue({ data: updatedRows, error: null }),
    };
    return chain;
  });
}

function makeCtx(booking: ReturnType<typeof makeBooking>, role = "crm", branchId = BRANCH_MAIN) {
  const ctxChain: QueryChain = {
    eq: vi.fn(() => ctxChain),
    maybeSingle: vi.fn().mockResolvedValue({
      data: { ...booking },
      error: null,
    }),
  };
  return {
    supabase: {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue(ctxChain),
      }),
      rpc: vi.fn().mockResolvedValue({ data: "15:00:00", error: null }),
    } as unknown as Parameters<typeof rescheduleBooking>[0]["supabase"],
    authUserId: USER_CRM,
    me: { id: STAFF_CRM, branch_id: branchId, system_role: role } as Parameters<
      typeof rescheduleBooking
    >[0]["me"],
    allowOwnerCrossBranch: false,
  };
}

function makeBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    order_id: null,
    branch_id: BRANCH_MAIN,
    status: "confirmed",
    booking_progress_status: "pending",
    customer_id: CUSTOMER_ID,
    service_id: SERVICE_ID,
    staff_id: THERAPIST_OLD,
    resource_id: null,
    driver_id: null,
    checked_in_at: null,
    session_started_at: null,
    booking_date: "2026-09-15",
    start_time: "10:00:00",
    end_time: "11:00:00",
    payment_status: "paid",
    delivery_type: "in_store",
    type: "in_store",
    metadata: {},
    staff: [{ full_name: "Old Therapist" }],
    service: [{ duration_minutes: 60, name: "Massage" }],
    ...overrides,
  };
}

function setupDefaultStaffTable() {
  return {
    select: vi.fn().mockReturnValue({
      eq: vi.fn().mockImplementation((_col: string, val: string) => {
        let staffData: Record<string, unknown> = {
          id: val,
          branch_id: BRANCH_MAIN,
          full_name: "Staff Member",
          is_active: true,
        };
        if (val === THERAPIST_NORTH) {
          staffData = {
            id: THERAPIST_NORTH,
            branch_id: BRANCH_NORTH,
            full_name: "North Staff",
            is_active: true,
          };
        } else if (val === THERAPIST_INACTIVE) {
          staffData = {
            id: THERAPIST_INACTIVE,
            branch_id: BRANCH_MAIN,
            full_name: "Inactive Staff",
            is_active: false,
          };
        }
        return {
          maybeSingle: vi.fn().mockResolvedValue({ data: staffData, error: null }),
        };
      }),
    }),
  };
}

describe("rescheduleBooking — Service-Level Combined Authority", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedBuildRec.mockReset();
    mockedScore.mockReset();
    // Existing row fixtures model the result of the new atomic database boundary.
    mockAdminClient.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      expect(name).toBe("revise_crm_booking_atomic");
      expect(args.p_expected).toEqual(
        expect.objectContaining({ metadata: expect.any(Object), status: expect.any(String) })
      );
      const result = await mockAdminClient
        .from("bookings")
        .update(args.p_patch)
        .eq("id", args.p_booking_id)
        .select("id");
      return {
        data: result.data?.length ? { booking_id: args.p_booking_id } : null,
        error: result.error,
      };
    });
  });

  it("repairs an existing Home Service destination without revalidating the unchanged therapist schedule", async () => {
    const booking = makeBooking({
      delivery_type: "home_service",
      type: "home_service",
      metadata: { home_service_address: { full_address: "Old address", travel_fee: 100 } },
    });
    const capture: { payload?: Record<string, unknown> } = {};
    const updateMock = makeUpdateChain([{ id: BOOKING_ID }], (payload) => {
      capture.payload = payload;
    });
    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings")
        return {
          select: vi.fn().mockReturnValue(makeSelectChain(booking)),
          update: updateMock,
        };
      if (table === "staff") return setupDefaultStaffTable();
      if (table === "booking_events")
        return {
          insert: vi.fn().mockResolvedValue({ error: null }),
        };
      return {};
    });

    const rejected = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: booking.booking_date,
      startTime: booking.start_time,
      homeServiceAddress: "123 Sample Street, Bacolod City",
    });
    expect(rejected.success).toBe(false);
    expect(updateMock).not.toHaveBeenCalled();

    const corrected = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: booking.booking_date,
      startTime: booking.start_time,
      homeServiceAddress: "123 Sample Street, Bacolod City",
      homeServicePlaceId: "google-place-1",
      homeServiceFormattedAddress: "123 Sample Street, Bacolod City",
      homeServiceLat: 10.67,
      homeServiceLng: 122.95,
    });
    expect(corrected.success).toBe(true);
    expect(mockedBuildRec).not.toHaveBeenCalled();
    expect(capture.payload?.metadata).toMatchObject({
      home_service_distance_km: 6,
      home_service_distance_source: "google_driving",
      home_service_address: {
        full_address: "123 Sample Street, Bacolod City",
        lat: 10.67,
        lng: 122.95,
        travel_fee: 100,
      },
      dispatch: { needs_location_review: false, live_eta: null },
    });
  });

  it("blocks an address change when the new driving quote changes the booked fee", async () => {
    const booking = makeBooking({
      delivery_type: "home_service",
      type: "home_service",
      metadata: { home_service_address: { full_address: "Old address", travel_fee: 300 } },
    });
    const updateMock = makeUpdateChain([{ id: BOOKING_ID }]);
    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings")
        return { select: vi.fn().mockReturnValue(makeSelectChain(booking)), update: updateMock };
      if (table === "staff") return setupDefaultStaffTable();
      return {};
    });

    const result = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: booking.booking_date,
      startTime: booking.start_time,
      homeServiceAddress: "123 Sample Street, Bacolod City",
      homeServicePlaceId: "google-place-1",
      homeServiceFormattedAddress: "123 Sample Street, Bacolod City",
      homeServiceLat: 10.67,
      homeServiceLng: 122.95,
    });
    expect(result).toMatchObject({ success: false, code: "HOME_SERVICE_REPRICE_REQUIRED" });
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("blocks an address change when driving distance cannot be calculated", async () => {
    vi.mocked(calculateHomeServiceDistanceQuote).mockResolvedValueOnce({
      ok: false,
      code: "HOME_SERVICE_DISTANCE_UNAVAILABLE",
      message: "Distance unavailable",
    });
    const booking = makeBooking({
      delivery_type: "home_service",
      type: "home_service",
      metadata: { home_service_address: { full_address: "Old address", travel_fee: 100 } },
    });
    const updateMock = makeUpdateChain([{ id: BOOKING_ID }]);
    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings")
        return { select: vi.fn().mockReturnValue(makeSelectChain(booking)), update: updateMock };
      if (table === "staff") return setupDefaultStaffTable();
      return {};
    });

    const result = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: booking.booking_date,
      startTime: booking.start_time,
      homeServiceAddress: "123 Sample Street, Bacolod City",
      homeServicePlaceId: "google-place-1",
      homeServiceFormattedAddress: "123 Sample Street, Bacolod City",
      homeServiceLat: 10.67,
      homeServiceLng: 122.95,
    });
    expect(result).toMatchObject({ success: false, code: "HOME_SERVICE_DISTANCE_UNAVAILABLE" });
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("uses the canonical order fee when checking an address change", async () => {
    const booking = makeBooking({
      order_id: "550e8400-e29b-41d4-a716-446655440015",
      delivery_type: "home_service",
      type: "home_service",
      metadata: { home_service_address: { full_address: "Old address", travel_fee: 100 } },
    });
    const updateMock = makeUpdateChain([{ id: BOOKING_ID }]);
    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings")
        return {
          select: vi
            .fn()
            .mockImplementation((columns: string) =>
              columns === "id" ? makeOrderLinesChain([BOOKING_ID]) : makeSelectChain(booking)
            ),
          update: updateMock,
        };
      if (table === "booking_orders")
        return {
          select: vi.fn().mockReturnValue(makeSelectChain({ metadata: { home_service_fee: 300 } })),
        };
      if (table === "staff") return setupDefaultStaffTable();
      return {};
    });

    const result = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: booking.booking_date,
      startTime: booking.start_time,
      homeServiceAddress: "123 Sample Street, Bacolod City",
      homeServicePlaceId: "google-place-1",
      homeServiceFormattedAddress: "123 Sample Street, Bacolod City",
      homeServiceLat: 10.67,
      homeServiceLng: 122.95,
    });
    expect(result).toMatchObject({ success: false, code: "HOME_SERVICE_REPRICE_REQUIRED" });
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("rejects an empty canonical order fee instead of coercing it to zero", async () => {
    vi.mocked(calculateHomeServiceDistanceQuote).mockResolvedValueOnce({
      ok: true,
      quote: {
        branchId: BRANCH_MAIN,
        branchName: "Main Spa",
        distanceKm: 1,
        drivingDistanceKm: 1,
        distanceSource: "google_driving",
        baseFee: 0,
        includedKm: 1,
        perKmFee: 0,
        billableDistanceKm: 0,
        rawFee: 0,
        travelFee: 0,
        freeKm: 1,
        extraKm: 0,
        feePerExtraKm: 0,
        transportSnapshot: {
          pricing_version: 1,
          distance_source: "google_routes",
          driving_distance_km: 1,
          base_fee: 0,
          included_km: 1,
          per_km_fee: 0,
          billable_distance_km: 0,
          raw_fee: 0,
          calculated_fee: 0,
        },
      },
    });
    const booking = makeBooking({
      order_id: "550e8400-e29b-41d4-a716-446655440015",
      delivery_type: "home_service",
      type: "home_service",
      metadata: { home_service_address: { full_address: "Old address" } },
    });
    const updateMock = makeUpdateChain([{ id: BOOKING_ID }]);
    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings")
        return {
          select: vi
            .fn()
            .mockImplementation((columns: string) =>
              columns === "id" ? makeOrderLinesChain([BOOKING_ID]) : makeSelectChain(booking)
            ),
          update: updateMock,
        };
      if (table === "booking_orders")
        return {
          select: vi.fn().mockReturnValue(makeSelectChain({ metadata: { home_service_fee: "" } })),
        };
      if (table === "staff") return setupDefaultStaffTable();
      return {};
    });

    const result = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: booking.booking_date,
      startTime: booking.start_time,
      homeServiceAddress: "123 Sample Street, Bacolod City",
      homeServicePlaceId: "google-place-1",
      homeServiceFormattedAddress: "123 Sample Street, Bacolod City",
      homeServiceLat: 10.67,
      homeServiceLng: 122.95,
    });
    expect(result).toMatchObject({ success: false, code: "HOME_SERVICE_REPRICE_REQUIRED" });
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("blocks a one-line address edit that would leave sibling order lines at the old destination", async () => {
    const booking = makeBooking({
      order_id: "550e8400-e29b-41d4-a716-446655440015",
      delivery_type: "home_service",
      type: "home_service",
      metadata: { home_service_address: { full_address: "Old address", travel_fee: 100 } },
    });
    const updateMock = makeUpdateChain([{ id: BOOKING_ID }]);
    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings")
        return {
          select: vi
            .fn()
            .mockImplementation((columns: string) =>
              columns === "id"
                ? makeOrderLinesChain([BOOKING_ID, "550e8400-e29b-41d4-a716-446655440016"])
                : makeSelectChain(booking)
            ),
          update: updateMock,
        };
      if (table === "staff") return setupDefaultStaffTable();
      return {};
    });

    const result = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: booking.booking_date,
      startTime: booking.start_time,
      homeServiceAddress: "123 Sample Street, Bacolod City",
      homeServicePlaceId: "google-place-1",
      homeServiceFormattedAddress: "123 Sample Street, Bacolod City",
      homeServiceLat: 10.67,
      homeServiceLng: 122.95,
    });
    expect(result).toMatchObject({
      success: false,
      code: "HOME_SERVICE_GROUP_LOCATION_EDIT_REQUIRED",
    });
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("allows an equal-fee destination change for a single-line order with no copied line fee", async () => {
    const booking = makeBooking({
      order_id: "550e8400-e29b-41d4-a716-446655440015",
      delivery_type: "home_service",
      type: "home_service",
      metadata: { home_service_address: { full_address: "Old address" } },
    });
    const capture: { payload?: Record<string, unknown> } = {};
    const updateMock = makeUpdateChain([{ id: BOOKING_ID }], (payload) => {
      capture.payload = payload;
    });
    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings")
        return {
          select: vi
            .fn()
            .mockImplementation((columns: string) =>
              columns === "id" ? makeOrderLinesChain([BOOKING_ID]) : makeSelectChain(booking)
            ),
          update: updateMock,
        };
      if (table === "booking_orders")
        return {
          select: vi.fn().mockReturnValue(makeSelectChain({ metadata: { home_service_fee: 100 } })),
        };
      if (table === "staff") return setupDefaultStaffTable();
      if (table === "booking_events") return { insert: vi.fn().mockResolvedValue({ error: null }) };
      return {};
    });

    const result = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: booking.booking_date,
      startTime: booking.start_time,
      homeServiceAddress: "123 Sample Street, Bacolod City",
      homeServicePlaceId: "google-place-1",
      homeServiceFormattedAddress: "123 Sample Street, Bacolod City",
      homeServiceLat: 10.67,
      homeServiceLng: 122.95,
    });
    expect(result.success).toBe(true);
    expect(capture.payload?.metadata).toMatchObject({
      home_service_distance_km: 6,
      home_service_address: { full_address: "123 Sample Street, Bacolod City" },
    });
  });

  it("1. schedule-only change saves and flags an unavailable therapist", async () => {
    const booking = makeBooking({ staff_id: THERAPIST_CURRENT });
    const updateMock = makeUpdateChain([{ id: BOOKING_ID }]);

    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain(booking)),
          update: updateMock,
        };
      }
      if (table === "staff") {
        return setupDefaultStaffTable();
      }
      if (table === "services") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain({ duration_minutes: 60 })),
        };
      }
      if (table === "booking_events") {
        return { insert: vi.fn().mockResolvedValue({ error: null }) };
      }
      return {};
    });

    mockedBuildRec.mockResolvedValueOnce({} as never);
    mockedScore.mockReturnValueOnce([
      { staffId: THERAPIST_CURRENT, status: "unavailable", warnings: ["Therapist on break"] },
    ] as never);

    const res = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: "2026-09-20",
      startTime: "14:00",
    });

    expect(res).toMatchObject({ success: true, warning: "Therapist on break" });
    expect(mockedCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ targetWorkspace: "crm", type: "staff_availability_conflict" })
    );
  });

  it("2. replacement therapist is validated against PROPOSED schedule, not old schedule", async () => {
    const booking = makeBooking();
    const updateMock = makeUpdateChain([{ id: BOOKING_ID }]);

    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain(booking)),
          update: updateMock,
        };
      }
      if (table === "staff") {
        return setupDefaultStaffTable();
      }
      if (table === "services") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain({ duration_minutes: 60 })),
        };
      }
      if (table === "booking_events") {
        return { insert: vi.fn().mockResolvedValue({ error: null }) };
      }
      return {};
    });

    mockedBuildRec.mockResolvedValueOnce({} as never);
    mockedScore.mockReturnValueOnce([
      { staffId: THERAPIST_NEW, status: "available", warnings: [] },
    ] as never);

    const res = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: "2026-09-20",
      startTime: "14:00",
      therapistId: THERAPIST_NEW,
    });

    expect(res.success).toBe(true);
    expect(mockedBuildRec).toHaveBeenCalledWith(
      BOOKING_ID,
      expect.objectContaining({
        booking_date: "2026-09-20",
        start_time: "14:00:00",
        end_time: "15:00:00",
      }),
      expect.anything()
    );
  });

  it("3. old therapist being unavailable at proposed time does NOT reject when a valid replacement therapist is supplied", async () => {
    const booking = makeBooking({ staff_id: THERAPIST_OLD });
    const updateMock = makeUpdateChain([{ id: BOOKING_ID }]);

    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain(booking)),
          update: updateMock,
        };
      }
      if (table === "staff") {
        return setupDefaultStaffTable();
      }
      if (table === "services") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain({ duration_minutes: 60 })),
        };
      }
      if (table === "booking_events") {
        return { insert: vi.fn().mockResolvedValue({ error: null }) };
      }
      return {};
    });

    mockedBuildRec.mockResolvedValueOnce({} as never);
    // Old therapist is unavailable, but new therapist is available
    mockedScore.mockReturnValueOnce([
      { staffId: THERAPIST_OLD, status: "unavailable", warnings: ["Booked"] },
      { staffId: THERAPIST_NEW, status: "available", warnings: [] },
    ] as never);

    const res = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: "2026-09-20",
      startTime: "14:00",
      therapistId: THERAPIST_NEW,
    });

    expect(res.success).toBe(true);
  });

  it("4. proposed therapist wrong branch -> rejected", async () => {
    const booking = makeBooking({ branch_id: BRANCH_MAIN });

    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain(booking)),
        };
      }
      if (table === "staff") {
        return setupDefaultStaffTable();
      }
      if (table === "services") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain({ duration_minutes: 60 })),
        };
      }
      return {};
    });

    mockedBuildRec.mockResolvedValueOnce({} as never);
    mockedScore.mockReturnValueOnce([] as never);

    const res = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: "2026-09-20",
      startTime: "14:00",
      therapistId: THERAPIST_NORTH,
    });

    expect(res.success).toBe(false);
    expect(res.error).toBe("Selected therapist is not available for this branch.");
  });

  it("5. proposed therapist inactive -> rejected", async () => {
    const booking = makeBooking({ branch_id: BRANCH_MAIN });

    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain(booking)),
        };
      }
      if (table === "staff") {
        return setupDefaultStaffTable();
      }
      if (table === "services") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain({ duration_minutes: 60 })),
        };
      }
      return {};
    });

    mockedBuildRec.mockResolvedValueOnce({} as never);
    mockedScore.mockReturnValueOnce([] as never);

    const res = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: "2026-09-20",
      startTime: "14:00",
      therapistId: THERAPIST_INACTIVE,
    });

    expect(res.success).toBe(false);
    expect(res.error).toBe("Selected therapist is not available for this branch.");
  });

  it("6. proposed therapist not listed for the service -> saved and flagged", async () => {
    const booking = makeBooking({ branch_id: BRANCH_MAIN });

    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain(booking)),
          update: makeUpdateChain([{ id: BOOKING_ID }]),
        };
      }
      if (table === "staff") {
        return setupDefaultStaffTable();
      }
      if (table === "services") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain({ duration_minutes: 60 })),
        };
      }
      return {};
    });

    mockedBuildRec.mockResolvedValueOnce({} as never);
    // Unqualified therapist not in scored list
    mockedScore.mockReturnValueOnce([] as never);

    const res = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: "2026-09-20",
      startTime: "14:00",
      therapistId: THERAPIST_UNQUALIFIED,
    });

    expect(res).toMatchObject({ success: true, warning: "The therapist is not listed for this service." });
    expect(mockedCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ targetWorkspace: "crm", type: "staff_availability_conflict" })
    );
  });

  it("7. proposed therapist unavailable -> saved and flagged", async () => {
    const booking = makeBooking({ branch_id: BRANCH_MAIN });

    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain(booking)),
          update: makeUpdateChain([{ id: BOOKING_ID }]),
        };
      }
      if (table === "staff") {
        return setupDefaultStaffTable();
      }
      if (table === "services") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain({ duration_minutes: 60 })),
        };
      }
      return {};
    });

    mockedBuildRec.mockResolvedValueOnce({} as never);
    mockedScore.mockReturnValueOnce([
      { staffId: THERAPIST_BUSY, status: "unavailable", warnings: ["Therapist on leave"] },
    ] as never);

    const res = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: "2026-09-20",
      startTime: "14:00",
      therapistId: THERAPIST_BUSY,
    });

    expect(res).toMatchObject({ success: true, warning: "Therapist on leave" });
    expect(mockedCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({ targetWorkspace: "crm", type: "staff_availability_conflict" })
    );
  });

  it("8-16. combined reschedule & reassignment side effects and audit verification", async () => {
    const openException = {
      version: 1,
      status: "open",
      reason_code: "selected_staff_on_leave",
      reason_label: "Selected staff leave",
      selected_staff_id: THERAPIST_OLD,
      selected_staff_name: "Old Therapist",
      customer_name: "Customer One",
      branch_id: BRANCH_MAIN,
      booking_date: "2026-09-15",
      start_time: "10:00:00",
      end_time: "11:00:00",
      created_at: "2026-09-15T00:00:00.000Z",
    };
    const booking = makeBooking({
      staff_id: THERAPIST_OLD,
      delivery_type: "home_service",
      type: "home_service",
      driver_id: DRIVER_ID,
      metadata: {
        staff_schedule_exception: openException,
      },
    });

    const updateCapture: { payload?: Record<string, unknown> } = {};
    const updateMock = makeUpdateChain(
      [
        {
          id: BOOKING_ID,
          branch_id: BRANCH_MAIN,
          booking_date: "2026-09-20",
          start_time: "14:00:00",
        },
      ],
      (payload) => {
        updateCapture.payload = payload;
      }
    );

    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "bookings") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain(booking)),
          update: updateMock,
        };
      }
      if (table === "staff") {
        return setupDefaultStaffTable();
      }
      if (table === "services") {
        return {
          select: vi.fn().mockReturnValue(makeSelectChain({ duration_minutes: 60 })),
        };
      }
      if (table === "booking_events") {
        return { insert: vi.fn().mockResolvedValue({ error: null }) };
      }
      return {};
    });

    mockedBuildRec.mockResolvedValueOnce({} as never);
    mockedScore.mockReturnValueOnce([
      { staffId: THERAPIST_NEW, status: "available", warnings: [] },
    ] as never);

    const res = await rescheduleBooking(makeCtx(booking), {
      bookingId: BOOKING_ID,
      date: "2026-09-20",
      startTime: "14:00",
      therapistId: THERAPIST_NEW,
      overrideReason: "workload_balance",
    });

    expect(res.success).toBe(true);

    // 8. ONE bookings update containing booking_date, start_time, end_time, staff_id, metadata
    expect(updateCapture.payload).toMatchObject({
      booking_date: "2026-09-20",
      start_time: "14:00:00",
      end_time: "15:00:00",
      staff_id: THERAPIST_NEW,
    });
    expect(updateCapture.payload?.metadata).toBeDefined();

    // 9. Previous therapist receives canonical reassignment consequence (booking_reassigned)
    expect(mockedCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientStaffId: THERAPIST_OLD,
        type: "booking_reassigned",
      })
    );

    // 10. Stale assignment notifications resolved
    expect(mockedResolveNotifications).toHaveBeenCalledWith(
      "booking",
      BOOKING_ID,
      "staff",
      "booking_assigned"
    );
    expect(mockedResolveNotifications).toHaveBeenCalledWith(
      "booking",
      BOOKING_ID,
      "staff",
      "home_service_assigned"
    );

    // 11 & 12. New therapist receives home_service_assigned for Home Service
    expect(mockedCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientStaffId: THERAPIST_NEW,
        type: "home_service_assigned",
      })
    );

    // 13. Paid Home Service driver reschedule notification preserved
    expect(mockedCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientStaffId: DRIVER_ID,
        targetWorkspace: "driver",
        type: "booking_rescheduled",
      })
    );

    // 14. Staff schedule exception resolved for reassigned_staff
    const meta = updateCapture.payload?.metadata as {
      staff_schedule_exception?: {
        resolution?: string;
        previous_staff_id?: string;
        new_staff_id?: string;
      };
    };
    expect(meta?.staff_schedule_exception?.resolution).toBe("reassigned_staff");
    expect(meta?.staff_schedule_exception?.previous_staff_id).toBe(THERAPIST_OLD);
    expect(meta?.staff_schedule_exception?.new_staff_id).toBe(THERAPIST_NEW);
    expect(mockedResolveSignals).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: BOOKING_ID,
        staffId: THERAPIST_OLD,
        reasonCode: "selected_staff_on_leave",
      })
    );

    // 16. No contradictory duplicate notifications: therapist-new only receives home_service_assigned, not booking_rescheduled
    const newTherapistNotifs = mockedCreateNotification.mock.calls.filter(
      (call) => call[0].recipientStaffId === THERAPIST_NEW
    );
    expect(newTherapistNotifs.length).toBe(1);
    expect(newTherapistNotifs[0]?.[0]?.type).toBe("home_service_assigned");
  });

  it("preserves extended commercial booking duration when rescheduling and blocks midnight overflow", async () => {
    const extendedBooking = makeBooking({
      order_id: "550e8400-e29b-41d4-a716-446655440099",
      start_time: "10:00:00",
      end_time: "12:00:00",
      metadata: {
        duration_minutes: 120,
        price_paid: 1200,
      },
    });
    const ctx = makeCtx(extendedBooking);
    let capturedPatch: Record<string, unknown> | undefined;
    mockAdminClient.from.mockImplementation((table: string) => {
      if (table === "staff") return setupDefaultStaffTable();
      if (table === "customers") return { select: vi.fn().mockReturnValue(makeSelectChain({ full_name: "Customer One" })) };
      if (table === "services") return { select: vi.fn().mockReturnValue(makeSelectChain({ name: "Massage" })) };
      if (table === "branches") return { select: vi.fn().mockReturnValue(makeSelectChain({ name: "Main" })) };
      return {};
    });
    mockAdminClient.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "revise_crm_booking_atomic") {
        capturedPatch = args.p_patch as Record<string, unknown>;
        return { data: { booking_id: BOOKING_ID }, error: null };
      }
      return { data: null, error: null };
    });
    mockedBuildRec.mockResolvedValueOnce({} as never);
    mockedScore.mockReturnValueOnce([{ staffId: THERAPIST_OLD, status: "available", warnings: [] }] as never);

    const ok = await rescheduleBooking(ctx, {
      bookingId: BOOKING_ID,
      date: "2026-09-20",
      startTime: "14:00",
    });
    expect(ok.success).toBe(true);
    expect(mockedBuildRec).toHaveBeenCalledWith(
      BOOKING_ID,
      expect.objectContaining({ start_time: "14:00:00", end_time: "16:00:00" }),
      expect.anything()
    );
    expect(capturedPatch).toMatchObject({
      booking_date: "2026-09-20",
      start_time: "14:00:00",
      end_time: "16:00:00",
    });

    const overflow = await rescheduleBooking(ctx, {
      bookingId: BOOKING_ID,
      date: "2026-09-20",
      startTime: "22:30",
    });
    expect(overflow.success).toBe(false);
    expect(overflow.error).toContain("midnight");
  });
});
