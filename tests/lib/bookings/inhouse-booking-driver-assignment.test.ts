import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDatabase } from "../../helpers/stage08a-db";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  notify: vi.fn(),
  resolve: vi.fn(),
  assignDriver: vi.fn(),
  revalidate: vi.fn(),
  invalidate: vi.fn(),
  reevaluate: vi.fn(),
  validateRules: vi.fn(),
  validateCatalog: vi.fn(),
  resolveQuotes: vi.fn(),
  dispatchConflict: vi.fn(),
  distanceQuote: vi.fn(),
  assignTherapists: vi.fn(),
  exactTime: vi.fn(),
  businessDate: vi.fn(),
  prospectiveDriverContext: vi.fn(),
  scoreDrivers: vi.fn(),
}));
vi.mock("@/lib/queries/assignment-recommendations",()=>({buildProspectiveDriverRecommendationContext:mocks.prospectiveDriverContext}));
vi.mock("@/lib/assignments/recommendation-engine",()=>({scoreDriverCandidates:mocks.scoreDrivers}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/notifications/create", () => ({
  createNotification: mocks.notify,
  resolveNotificationsForEntity: mocks.resolve,
}));
vi.mock("@/lib/home-service/dispatch-operations", () => ({
  assignHomeServiceDriver: mocks.assignDriver,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/cache/cache-tags", () => ({ invalidateCrmWorkspace: mocks.invalidate }));
vi.mock("@/lib/bookings/revalidate-booking-surfaces", () => ({
  revalidateOperationalBookingSurfaces: vi.fn(),
}));
vi.mock("@/lib/optimization/auto-reevaluate", () => ({
  scheduleBranchOptimizationReevaluation: mocks.reevaluate,
}));
vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logBusinessEvent: vi.fn() }));
vi.mock("@/lib/queries/branch-booking-rules", () => ({
  validateBookingAgainstBranchRules: mocks.validateRules,
  getBranchBookingRulesOrDefault: vi.fn(),
}));
vi.mock("@/lib/services/service-catalog", () => ({
  validateBranchServiceEligibility: mocks.validateCatalog,
}));
vi.mock("@/lib/services/resolve-booking-line-quotes", () => ({
  resolveBookingLineQuotes: mocks.resolveQuotes,
  resolveBookingLineQuotesForAttendees: vi.fn().mockImplementation(async ({ attendees }: {
    attendees: Array<{ serviceIds: string[]; serviceLines?: Array<{ requestedDurationMinutes?: number }> }>;
  }) => Promise.all(attendees.map((attendee) => mocks.resolveQuotes(attendee)))),
}));
vi.mock("@/lib/bookings/dispatch-conflict", () => ({
  checkHomeServiceDispatchConflict: mocks.dispatchConflict,
}));
vi.mock("@/lib/home-service/distance-service", () => ({
  calculateHomeServiceDistanceQuote: mocks.distanceQuote,
  buildHomeServicePricingBreakdown: vi.fn(() => ({ totalAmount: 1500 })),
}));
vi.mock("@/lib/engine/availability", () => ({
  assignTherapistsForOrder: mocks.assignTherapists,
}));
vi.mock("@/lib/engine/exact-crm-booking-time", () => ({
  resolveExactCrmBookingTime: mocks.exactTime,
}));
vi.mock("@/lib/engine/slot-time", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/engine/slot-time")>();
  return {
    ...actual,
    getBranchBusinessDate: mocks.businessDate,
  };
});

import { createInhouseBookingMultiSchema } from "@/lib/validations/booking";
import { executeInhouseBookingCreation } from "@/lib/bookings/inhouse-booking-engine";

const BRANCH_ID = "c1000000-0000-0000-0000-000000000001";
const OTHER_BRANCH = "c1000000-0000-0000-0000-000000000002";
const SERVICE_ID = "11111111-1111-4111-8111-111111111111";
const CUSTOMER_ID = "22222222-2222-4222-8222-222222222222";
const THERAPIST_ID = "33333333-3333-4333-8333-333333333333";
const DRIVER_MV = "35614315-6688-4599-b234-60071945333e";
const CRM_STAFF_ID = "99999999-9999-4999-8999-999999999901";

function basePayload(overrides: Record<string, unknown> = {}) {
  return {
    branchId: BRANCH_ID,
    customerId: CUSTOMER_ID,
    serviceIds: [SERVICE_ID],
    date: "2026-12-15",
    startTime: "14:00:00",
    type: "home_service" as const,
    deliveryType: "home_service" as const,
    crmBookingMode: "home_service" as const,
    markArrived: false,
    fullName: "Test Guest",
    phone: "09171234567",
    homeServiceAddress: "123 Bonifacio High Street",
    homeServiceCity: "Taguig",
    homeServiceLat: 14.5502,
    homeServiceLng: 121.0504,
    homeServicePlaceId: "place_test_123",
    homeServiceFormattedAddress: "123 Bonifacio High Street, Taguig",
    idempotencyKey: "12345678-1234-4123-8123-1234567890ab",
    ...overrides,
  };
}

describe("In-house home-service booking + driver integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.businessDate.mockReturnValue("2026-12-10");
    mocks.validateRules.mockResolvedValue({
      ok: true,
      rules: { travelBufferMins: 30 },
    });
    mocks.validateCatalog.mockResolvedValue({ ok: true });
    mocks.resolveQuotes.mockResolvedValue([
      {
        serviceId: SERVICE_ID,
        selectedDurationMinutes: 60,
        calculatedPrice: 1500,
        quoteVersion: "qv1",
      },
    ]);
    mocks.dispatchConflict.mockResolvedValue({
      hasConflict: false,
      needsLocationReview: false,
    });
    mocks.distanceQuote.mockResolvedValue({
      ok: true,
      quote: {
        distanceKm: 3.5,
        distanceSource: "google_driving",
        freeKm: 5,
        extraKm: 0,
        feePerExtraKm: 50,
        travelFee: 0,
        estimatedTravelMinutes: 20,
        routeSource: "google_routes",
      },
    });
    mocks.exactTime.mockResolvedValue({
      available: true,
      warning: null,
      providers: [
        {
          staffId: THERAPIST_ID,
          selectable: true,
          warning: null,
          scheduleStartTime: "09:00:00",
          scheduleEndTime: "21:00:00",
          serviceEndTime: "15:00:00",
          operationalStartTime: "14:00:00",
          operationalEndTime: "15:00:00",
          overtimeMinutes: 0,
          operationalOvertimeMinutes: 0,
          operationalStartsBeforeShift: false,
        },
      ],
    });
    mocks.assignTherapists.mockResolvedValue({
      assignments: [{ attendeeIndex: 0, staffId: THERAPIST_ID, ok: true }],
      warnings: [],
    });
    mocks.assignDriver.mockResolvedValue({ ok: true });
    mocks.prospectiveDriverContext.mockResolvedValue({});
    mocks.scoreDrivers.mockReturnValue([{staffId:DRIVER_MV,status:"recommended"}]);
  });

  it("validates driverId only for home_service in strict Zod schema", () => {
    const hsOk = createInhouseBookingMultiSchema.safeParse(basePayload({ driverId: DRIVER_MV }));
    expect(hsOk.success).toBe(true);

    const walkinWithDriver = createInhouseBookingMultiSchema.safeParse(
      basePayload({
        type: "walkin",
        deliveryType: "in_spa",
        crmBookingMode: "walkin",
        driverId: DRIVER_MV,
      })
    );
    expect(walkinWithDriver.success).toBe(false);
  });

  it("rejects wrong-branch driver before creating any booking rows", async () => {
    const db = fakeDatabase({
      booking_orders: [],
      services: [
        {
          id: SERVICE_ID,
          name: "Ventosa Signature",
          price: 1500,
          duration_minutes: 60,
          buffer_before: 0,
          buffer_after: 0,
          is_active: true,
          metadata: {},
          service_categories: { name: "Massage" },
        },
      ],
      branch_services: [
        {
          branch_id: BRANCH_ID,
          service_id: SERVICE_ID,
          custom_price: null,
          custom_duration_minutes: null,
          is_active: true,
        },
      ],
      staff: [
        {
          id: DRIVER_MV,
          branch_id: OTHER_BRANCH,
          system_role: "driver",
          staff_type: "driver",
          is_active: true,
          archived_at: null,
          merged_into_staff_id: null,
        },
      ],
    });
    mocks.admin.mockReturnValue(db.client);

    const res = await executeInhouseBookingCreation(basePayload({ driverId: DRIVER_MV }), {
      authUserId: "auth-1",
      staff: { id: CRM_STAFF_ID, branch_id: BRANCH_ID, system_role: "crm" },
      staffRole: "crm",
      isDevBypass: false,
      supabase: db.client as never,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.field).toBe("driverId");
      expect(res.code).toBe("DRIVER_WRONG_BRANCH");
    }
    expect(db.client.rpc).not.toHaveBeenCalled();
  });

  it.each(["manual","automatic"] as const)("commits booking with %s eligible driver through the existing dispatch authority", async (driverArrangement) => {
    const createdBookingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const createdOrderId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
    const db = fakeDatabase({
      booking_orders: [],
      services: [
        {
          id: SERVICE_ID,
          name: "Ventosa Signature",
          price: 1500,
          duration_minutes: 60,
          buffer_before: 0,
          buffer_after: 0,
          is_active: true,
          metadata: {},
          service_categories: { name: "Massage" },
        },
      ],
      branch_services: [
        {
          branch_id: BRANCH_ID,
          service_id: SERVICE_ID,
          custom_price: null,
          custom_duration_minutes: null,
          is_active: true,
        },
      ],
      branch_hours_overrides: [],
      customers: [{ id: CUSTOMER_ID, full_name: "Test Guest", phone: "09171234567" }],
      staff: [
        {
          id: DRIVER_MV,
          branch_id: BRANCH_ID,
          system_role: "driver",
          staff_type: "driver",
          is_active: true,
          archived_at: null,
          merged_into_staff_id: null,
        },
      ],
      staff_schedules: [
        {
          id: "sched-2",
          staff_id: DRIVER_MV,
          day_of_week: 2,
          shift_type: "single",
          start_time: "09:00:00",
          end_time: "21:00:00",
          is_active: true,
          window_order: 1,
          ends_next_day: false,
        },
      ],
      schedule_overrides: [],
      blocked_times: [],
      bookings: [],
    });
    mocks.admin.mockReturnValue(db.client);
    db.client.rpc.mockResolvedValue({
      data: {
        service_line_ids: [createdBookingId],
        order_id: createdOrderId,
        order_number: "CH-TEST-1",
        attendee_ids: ["att-1"],
        customer_id: CUSTOMER_ID,
        idempotency_status: "created",
      },
      error: null,
    });

    const res = await executeInhouseBookingCreation(basePayload({ driverId: driverArrangement === "manual" ? DRIVER_MV : undefined,driverArrangement }), {
      authUserId: "auth-1",
      staff: { id: CRM_STAFF_ID, branch_id: BRANCH_ID, system_role: "crm" },
      staffRole: "crm",
      isDevBypass: false,
      supabase: db.client as never,
    });

    expect(res).toEqual({
      ok: true,
      bookingId: createdBookingId,
      orderId: createdOrderId,
      orderNumber: "CH-TEST-1",
      serviceLineIds: [createdBookingId],
      attendeeIds: ["att-1"],
      serviceCount: 1,
      attendeeCount: 1,
      warning: undefined,
      driverId: DRIVER_MV,
      driverAssignmentStatus: "assigned",
      driverAssignmentError: null,
    });
    expect(mocks.assignDriver).toHaveBeenCalledWith(
      db.client,
      expect.objectContaining({ branchId: BRANCH_ID, staffId: CRM_STAFF_ID }),
      expect.objectContaining({
        bookingId: createdBookingId,
        bookingIds: [createdBookingId],
        driverId: DRIVER_MV,
        applyToGroupOrder: true,
        expectedDriverId: null,
      }),
      { onlyIfUnassigned: false }
    );
  });

  it("retains committed booking and returns attention_required when post-commit driver assignment fails", async () => {
    const createdBookingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    const createdOrderId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
    const db = fakeDatabase({
      booking_orders: [],
      services: [
        {
          id: SERVICE_ID,
          name: "Ventosa Signature",
          price: 1500,
          duration_minutes: 60,
          buffer_before: 0,
          buffer_after: 0,
          is_active: true,
          metadata: {},
          service_categories: { name: "Massage" },
        },
      ],
      branch_services: [
        {
          branch_id: BRANCH_ID,
          service_id: SERVICE_ID,
          custom_price: null,
          custom_duration_minutes: null,
          is_active: true,
        },
      ],
      branch_hours_overrides: [],
      customers: [{ id: CUSTOMER_ID, full_name: "Test Guest", phone: "09171234567" }],
      staff: [
        {
          id: DRIVER_MV,
          branch_id: BRANCH_ID,
          system_role: "driver",
          staff_type: "driver",
          is_active: true,
          archived_at: null,
          merged_into_staff_id: null,
        },
      ],
      staff_schedules: [],
      schedule_overrides: [],
      blocked_times: [],
      bookings: [],
    });
    mocks.admin.mockReturnValue(db.client);
    db.client.rpc.mockResolvedValue({
      data: {
        service_line_ids: [createdBookingId],
        order_id: createdOrderId,
        order_number: "CH-TEST-2",
        attendee_ids: ["att-1"],
        customer_id: CUSTOMER_ID,
        idempotency_status: "created",
      },
      error: null,
    });
    mocks.assignDriver.mockResolvedValue({
      ok: false,
      code: "TRANSPORT_CONFLICT",
      message: "Driver was concurrently committed to another dispatch trip.",
    });

    const res = await executeInhouseBookingCreation(basePayload({ driverId: DRIVER_MV }), {
      authUserId: "auth-1",
      staff: { id: CRM_STAFF_ID, branch_id: BRANCH_ID, system_role: "crm" },
      staffRole: "crm",
      isDevBypass: false,
      supabase: db.client as never,
    });

    expect(res).toEqual({
      ok: true,
      bookingId: createdBookingId,
      orderId: createdOrderId,
      orderNumber: "CH-TEST-2",
      serviceLineIds: [createdBookingId],
      attendeeIds: ["att-1"],
      serviceCount: 1,
      attendeeCount: 1,
      warning: undefined,
      driverId: null,
      driverAssignmentStatus: "attention_required",
      driverAssignmentError: "Driver was concurrently committed to another dispatch trip.",
    });
  });

  it("does not overwrite a newer driver assignment or re-invoke assignHomeServiceDriver on booking creation replay", async () => {
    const existingBookingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
    const existingOrderId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
    const newerDriverId = "44444444-4444-4444-8444-444444444444";
    const replayKey = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const db = fakeDatabase({
      booking_orders: [],
      services: [
        {
          id: SERVICE_ID,
          name: "Ventosa Signature",
          price: 1500,
          duration_minutes: 60,
          buffer_before: 0,
          buffer_after: 0,
          is_active: true,
          metadata: {},
          service_categories: { name: "Massage" },
        },
      ],
      branch_services: [
        {
          branch_id: BRANCH_ID,
          service_id: SERVICE_ID,
          custom_price: null,
          custom_duration_minutes: null,
          is_active: true,
        },
      ],
      branch_hours_overrides: [],
      customers: [{ id: CUSTOMER_ID, full_name: "Test Guest", phone: "09171234567" }],
      staff: [
        {
          id: DRIVER_MV,
          branch_id: BRANCH_ID,
          system_role: "driver",
          staff_type: "driver",
          is_active: true,
          archived_at: null,
          merged_into_staff_id: null,
        },
      ],
      staff_schedules: [],
      schedule_overrides: [],
      blocked_times: [],
      bookings: [
        {
          id: existingBookingId,
          order_id: existingOrderId,
          branch_id: BRANCH_ID,
          driver_id: newerDriverId,
          booking_date: "2026-12-15",
          start_time: "14:00:00",
          end_time: "15:00:00",
          status: "confirmed",
        },
      ],
    });
    mocks.admin.mockReturnValue(db.client);
    db.client.rpc.mockResolvedValue({
      data: {
        service_line_ids: [existingBookingId],
        order_id: existingOrderId,
        order_number: "CH-REPLAY-1",
        attendee_ids: ["att-replay-1"],
        customer_id: CUSTOMER_ID,
        idempotency_status: "replayed",
      },
      error: null,
    });

    const res = await executeInhouseBookingCreation(
      basePayload({ driverId: DRIVER_MV, idempotencyKey: replayKey }),
      {
        authUserId: "auth-1",
        staff: { id: CRM_STAFF_ID, branch_id: BRANCH_ID, system_role: "crm" },
        staffRole: "crm",
        isDevBypass: false,
        supabase: db.client as never,
      }
    );

    expect(res).toMatchObject({
      ok: true,
      bookingId: existingBookingId,
      orderId: existingOrderId,
      driverId: newerDriverId,
      driverAssignmentStatus: "assigned",
    });
    expect(mocks.assignDriver).not.toHaveBeenCalled();
  });

  it("auto-assigns an unpaid home-service booking even when driverArrangement is omitted", async () => {
    const createdBookingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
    const createdOrderId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4";
    const db = fakeDatabase({
      booking_orders: [],
      services: [
        {
          id: SERVICE_ID,
          name: "Ventosa Signature",
          price: 1500,
          duration_minutes: 60,
          buffer_before: 0,
          buffer_after: 0,
          is_active: true,
          metadata: {},
          service_categories: { name: "Massage" },
        },
      ],
      branch_services: [
        {
          branch_id: BRANCH_ID,
          service_id: SERVICE_ID,
          custom_price: null,
          custom_duration_minutes: null,
          is_active: true,
        },
      ],
      branch_hours_overrides: [],
      customers: [{ id: CUSTOMER_ID, full_name: "Test Guest", phone: "09171234567" }],
      staff: [
        {
          id: DRIVER_MV,
          branch_id: BRANCH_ID,
          system_role: "driver",
          staff_type: "driver",
          is_active: true,
          archived_at: null,
          merged_into_staff_id: null,
        },
      ],
      staff_schedules: [],
      schedule_overrides: [],
      blocked_times: [],
      bookings: [],
    });
    mocks.admin.mockReturnValue(db.client);
    db.client.rpc.mockResolvedValue({
      data: {
        service_line_ids: [createdBookingId],
        order_id: createdOrderId,
        order_number: "CH-TEST-UNPAID",
        attendee_ids: ["att-1"],
        customer_id: CUSTOMER_ID,
        idempotency_status: "created",
      },
      error: null,
    });

    const res = await executeInhouseBookingCreation(
      basePayload({ driverId: undefined, driverArrangement: undefined, paymentReceived: false }),
      {
        authUserId: "auth-1",
        staff: { id: CRM_STAFF_ID, branch_id: BRANCH_ID, system_role: "crm" },
        staffRole: "crm",
        isDevBypass: false,
        supabase: db.client as never,
      }
    );

    expect(res).toMatchObject({
      ok: true,
      bookingId: createdBookingId,
      driverId: DRIVER_MV,
      driverAssignmentStatus: "assigned",
    });
    expect(mocks.assignDriver).toHaveBeenCalledTimes(1);
  });
});
