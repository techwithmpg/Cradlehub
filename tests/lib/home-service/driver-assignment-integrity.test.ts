import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDatabase } from "../../helpers/stage08a-db";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  notify: vi.fn(),
  resolve: vi.fn(),
  revalidate: vi.fn(),
  invalidate: vi.fn(),
  reevaluate: vi.fn(),
  readJourneys: vi.fn(),
  nativePush: vi.fn(),
  businessDate: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/notifications/create", () => ({
  createNotification: mocks.notify,
  resolveNotificationsForEntity: mocks.resolve,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/cache/cache-tags", () => ({ invalidateCrmWorkspace: mocks.invalidate }));
vi.mock("@/lib/optimization/auto-reevaluate", () => ({
  scheduleBranchOptimizationReevaluation: mocks.reevaluate,
}));
vi.mock("@/lib/driver/dispatch", () => ({ readDispatchJourneys: mocks.readJourneys }));
vi.mock("@/lib/driver/native-push", () => ({ processDriverNativePush: mocks.nativePush }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn(), logBusinessEvent: vi.fn() }));
vi.mock("@/lib/engine/slot-time", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/engine/slot-time")>();
  return {
    ...actual,
    getBranchBusinessDate: mocks.businessDate,
  };
});

import { assignHomeServiceDriver } from "@/lib/home-service/dispatch-operations";
import {
  scoreDriverCandidates,
  type RecommendationContext,
} from "@/lib/assignments/recommendation-engine";
import { evaluateDriverEligibilityForWindow } from "@/lib/home-service/driver-eligibility";

const BRANCH_ID = "c1000000-0000-0000-0000-000000000001";
const OTHER_BRANCH_ID = "c1000000-0000-0000-0000-000000000002";
const ORDER_ID = "11111111-1111-4111-8111-111111111100";
const BOOKING_1 = "11111111-1111-4111-8111-111111111101";
const BOOKING_2 = "11111111-1111-4111-8111-111111111102";
const OTHER_BOOKING = "11111111-1111-4111-8111-111111111109";
const DRIVER_MV = "35614315-6688-4599-b234-60071945333e";
const OLD_DRIVER = "22222222-2222-4222-8222-222222222202";
const STAFF_THERAPIST = "44444444-4444-4444-8444-444444444404";
const CRM_ACTOR = "99999999-9999-4999-8999-999999999901";
const VJ_EXISTING = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

const crmActor = {
  staffId: CRM_ACTOR,
  branchId: BRANCH_ID,
  role: "crm",
  allowOwnerCrossBranch: true,
};

function baseBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_1,
    branch_id: BRANCH_ID,
    order_id: null,
    delivery_type: "home_service",
    type: "home_service",
    driver_id: null,
    booking_date: "2026-12-12",
    start_time: "14:00:00",
    end_time: "15:00:00",
    status: "confirmed",
    booking_progress_status: "not_started",
    home_service_tracking_status: "awaiting_driver",
    travel_buffer_mins: 30,
    metadata: {},
    ...overrides,
  };
}

function mvDriver(overrides: Record<string, unknown> = {}) {
  return {
    id: DRIVER_MV,
    branch_id: BRANCH_ID,
    full_name: "malcom patem",
    nickname: "mv",
    system_role: "driver",
    staff_type: "driver",
    tier: null,
    is_active: true,
    archived_at: null,
    merged_into_staff_id: null,
    ...overrides,
  };
}

function mvSchedule(dayOfWeek: number, start = "09:00:00", end = "21:00:00") {
  return {
    id: `sched-${dayOfWeek}`,
    staff_id: DRIVER_MV,
    day_of_week: dayOfWeek,
    shift_type: "single",
    start_time: start,
    end_time: end,
    is_active: true,
    window_order: 1,
    ends_next_day: false,
  };
}

describe("Home-Service Driver Assignment Integrity", () => {
  const prevDriverJourneysEnv = process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.businessDate.mockReturnValue("2026-12-10");
    mocks.readJourneys.mockResolvedValue([]);
    mocks.nativePush.mockResolvedValue(undefined);
    delete process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED;
  });

  afterEach(() => {
    if (prevDriverJourneysEnv === undefined) {
      delete process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED;
    } else {
      process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED = prevDriverJourneysEnv;
    }
  });

  it("syncs via driver_o4_commit_plan and preserves existing collection decisions and pooled vehicleJourneyId", async () => {
    process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED = "true";
    const db = fakeDatabase({
      bookings: [
        baseBooking({ id: BOOKING_1, order_id: ORDER_ID }),
        baseBooking({
          id: BOOKING_2,
          order_id: ORDER_ID,
          start_time: "14:15:00",
          end_time: "15:15:00",
        }),
      ],
      staff: [mvDriver()],
      staff_schedules: [mvSchedule(6)], // Saturday 2026-12-12
      schedule_overrides: [],
      blocked_times: [],
    });
    mocks.admin.mockReturnValue(db.client);
    mocks.readJourneys.mockResolvedValue([
      {
        journey: {
          bookingId: BOOKING_1,
          revision: 2,
          stage: "pickup_pending",
          vehicleJourneyId: VJ_EXISTING,
          stopOrder: 1,
          collectionDecision: "required",
          collectionApprovalMetadata: { decision: "required", source: "optimizer" },
          collectionDriverId: OLD_DRIVER,
          returnDestination: "branch",
        },
        driverName: null,
      },
    ]);

    db.client.rpc.mockImplementation(async (fn: string) => {
      if (fn === "assign_home_service_driver_atomic") {
        return { data: null, error: { code: "42883", message: "function does not exist" } };
      }
      if (fn === "driver_o4_commit_plan") {
        return { data: { snapshotId: "crm-direct", committed: 2 }, error: null };
      }
      return { data: null, error: null };
    });

    const result = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      bookingIds: [BOOKING_1, BOOKING_2],
      driverId: DRIVER_MV,
      applyToGroupOrder: true,
    });

    expect(result).toEqual({ ok: true });
    const o4Call = db.client.rpc.mock.calls.find(([fn]) => fn === "driver_o4_commit_plan");
    expect(o4Call).toBeDefined();
    expect(o4Call?.[1]).toMatchObject({
      p_branch_id: BRANCH_ID,
      p_plan: {
        bookingUpdates: [
          expect.objectContaining({
            bookingId: BOOKING_1,
            vehicleJourneyId: VJ_EXISTING,
            deliveryDriverId: DRIVER_MV,
            collectionDriverId: OLD_DRIVER,
            stopOrder: 1,
            collectionDecision: "required",
            collectionApprovalMetadata: { decision: "required", source: "optimizer" },
            returnDestination: "branch",
          }),
          expect.objectContaining({
            bookingId: BOOKING_2,
            vehicleJourneyId: VJ_EXISTING,
            deliveryDriverId: DRIVER_MV,
            stopOrder: 2,
            collectionDecision: "undecided",
          }),
        ],
      },
    });
    expect(mocks.resolve).toHaveBeenCalledWith(
      "booking",
      BOOKING_1,
      "crm",
      "home_service_dispatch_conflict"
    );
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientStaffId: DRIVER_MV,
        type: "home_service_assigned",
        dedupeKey: `booking:${BOOKING_1}:confirmed:driver:${DRIVER_MV}`,
      })
    );
    expect(mocks.nativePush).toHaveBeenCalledTimes(1);
    expect(mocks.revalidate).toHaveBeenCalledWith("/crm/dispatch");
    expect(mocks.revalidate).toHaveBeenCalledWith("/cradle-live");
    expect(mocks.revalidate).toHaveBeenCalledWith("/staff/driver/map");
  });

  it("rejects locked delivery/collection/completed journeys before mutating", async () => {
    process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED = "true";
    const db = fakeDatabase({
      bookings: [baseBooking({ id: BOOKING_1, driver_id: OLD_DRIVER })],
      staff: [mvDriver()],
    });
    mocks.admin.mockReturnValue(db.client);
    mocks.readJourneys.mockResolvedValue([
      {
        journey: {
          bookingId: BOOKING_1,
          revision: 4,
          stage: "delivery_enroute",
          driverId: OLD_DRIVER,
          deliveryDriverId: OLD_DRIVER,
        },
        driverName: "Old Driver",
      },
    ]);

    const res = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      driverId: DRIVER_MV,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("JOURNEY_LOCKED");
    }
    expect(db.writes).toHaveLength(0);
    expect(db.client.rpc).not.toHaveBeenCalled();
  });

  it("rejects overlapping transport commitment including travel buffers on another order", async () => {
    const db = fakeDatabase({
      bookings: [
        baseBooking({ id: BOOKING_1, start_time: "14:00:00", end_time: "15:00:00" }),
        baseBooking({
          id: OTHER_BOOKING,
          order_id: "11111111-1111-4111-8111-111111111199",
          driver_id: DRIVER_MV,
          start_time: "15:15:00",
          end_time: "16:15:00",
          travel_buffer_mins: 30,
        }),
      ],
      staff: [mvDriver()],
      staff_schedules: [mvSchedule(6)],
      schedule_overrides: [],
      blocked_times: [],
    });
    mocks.admin.mockReturnValue(db.client);

    const res = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      driverId: DRIVER_MV,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("TRANSPORT_CONFLICT");
    }
    expect(db.writes).toHaveLength(0);
  });

  it("rejects driver on approved day-off override or outside scheduled shift", async () => {
    const db = fakeDatabase({
      bookings: [baseBooking({ id: BOOKING_1, booking_date: "2026-12-12" })],
      staff: [mvDriver()],
      staff_schedules: [mvSchedule(6)],
      schedule_overrides: [
        {
          id: "ov-1",
          staff_id: DRIVER_MV,
          override_date: "2026-12-12",
          is_day_off: true,
          shift_type: "single",
          start_time: null,
          end_time: null,
        },
      ],
    });
    mocks.admin.mockReturnValue(db.client);

    const res = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      driverId: DRIVER_MV,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("SCHEDULE_CONFLICT");
    }
  });

  it("rejects pooled group assignment when passenger load exceeds vehicle capacity", async () => {
    const result = evaluateDriverEligibilityForWindow({
      driver: mvDriver(),
      targetBranchId: BRANCH_ID,
      bookingDate: "2026-12-12",
      businessDate: "2026-12-10",
      startTime: "14:00:00",
      endTime: "15:00:00",
      targetBookingIds: [BOOKING_1, BOOKING_2],
      targetOrderId: ORDER_ID,
      requestedPassengerCount: 5,
      vehicleCapacity: 4,
      schedules: [],
      overrides: [],
      blockedTimes: [],
      existingTrips: [],
    });

    expect(result.eligible).toBe(false);
    expect(result.code).toBe("POOL_CAPACITY_EXCEEDED");
  });

  it("propagates concurrent advisory lock/conflict exceptions from assign_home_service_driver_atomic", async () => {
    const db = fakeDatabase({
      bookings: [baseBooking({ id: BOOKING_1 })],
      staff: [mvDriver()],
    });
    mocks.admin.mockReturnValue(db.client);
    db.client.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0001", message: "driver_transport_window_conflict" },
    });

    const res = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      driverId: DRIVER_MV,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("TRANSPORT_CONFLICT");
    }
    expect(db.writes).toHaveLength(0);
  });

  it("rejects non-driver staff, inactive drivers, and cross-branch drivers", async () => {
    const db = fakeDatabase({
      bookings: [baseBooking({ id: BOOKING_1 })],
      staff: [
        mvDriver({ id: STAFF_THERAPIST, system_role: "staff", staff_type: "therapist" }),
        mvDriver({ id: OLD_DRIVER, branch_id: OTHER_BRANCH_ID }),
        mvDriver({ id: DRIVER_MV, is_active: false }),
      ],
    });
    mocks.admin.mockReturnValue(db.client);

    const rInactive = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      driverId: DRIVER_MV,
    });
    expect(rInactive).toMatchObject({ ok: false, code: "DRIVER_INACTIVE" });

    const rWrongBranch = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      driverId: OLD_DRIVER,
    });
    expect(rWrongBranch).toMatchObject({ ok: false, code: "DRIVER_WRONG_BRANCH" });

    const rWrongRole = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      driverId: STAFF_THERAPIST,
    });
    expect(rWrongRole).toMatchObject({ ok: false, code: "DRIVER_ROLE_INVALID" });
  });

  it("scores future-date prospective drivers without today attendance and flags buffer/pooled compatibility", () => {
    const ctx: RecommendationContext = {
      branchId: BRANCH_ID,
      bookingDate: "2026-12-15", // future relative to mocked 2026-12-10 (Tuesday = 2)
      bookingStartTime: "14:00:00",
      bookingEndTime: "15:00:00",
      bookingMode: "home_service",
      isHomeService: true,
      targetBookingIds: [],
      targetOrderId: ORDER_ID,
      requestedPassengerCount: 1,
      service: null,
      staffList: [
        mvDriver({ full_name: "malcom patem", tier: null }),
        mvDriver({ id: OLD_DRIVER, full_name: "Busy Driver", tier: null }),
      ],
      staffServices: [],
      schedules: [
        mvSchedule(2, "09:00:00", "21:00:00"),
        { ...mvSchedule(2, "09:00:00", "21:00:00"), staff_id: OLD_DRIVER },
      ],
      overrides: [],
      blockedTimes: [],
      checkins: [], // neither clocked in today; should still allow future schedule
      existingBookings: [
        {
          booking_id: BOOKING_2,
          order_id: ORDER_ID, // same order -> pooled compatible for MV
          staff_id: DRIVER_MV,
          start_time: "14:00:00",
          end_time: "15:00:00",
          status: "confirmed",
        },
        {
          booking_id: OTHER_BOOKING,
          order_id: "11111111-1111-4111-8111-111111111199",
          staff_id: OLD_DRIVER,
          start_time: "15:20:00",
          end_time: "16:20:00",
          travel_buffer_mins: 30, // overlaps 14:00-15:00 + return buffer
          status: "confirmed",
        },
      ],
      preferences: [],
    };

    const candidates = scoreDriverCandidates(ctx);
    const mv = candidates.find((c) => c.staffId === DRIVER_MV);
    const busy = candidates.find((c) => c.staffId === OLD_DRIVER);

    expect(mv?.status).not.toBe("unavailable");
    expect(mv?.eligibilityStatusLabel).toBe("Pooled trip compatible");
    expect(busy?.status).toBe("unavailable");
    expect(busy?.eligibilityStatusLabel).toBe("Transport conflict");
  });

  it("refuses unsafe plain bookings.driver_id fallback when unified journeys are active and RPCs are missing", async () => {
    process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED = "true";
    const db = fakeDatabase({
      bookings: [baseBooking({ id: BOOKING_1, driver_id: null })],
      staff: [mvDriver()],
      staff_schedules: [mvSchedule(6)],
      schedule_overrides: [],
      blocked_times: [],
    });
    mocks.admin.mockReturnValue(db.client);
    db.client.rpc.mockResolvedValue({
      data: null,
      error: { code: "42883", message: "function does not exist" },
    });

    const assignRes = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      driverId: DRIVER_MV,
    });
    expect(assignRes.ok).toBe(false);
    if (!assignRes.ok) {
      expect(assignRes.code).toBe("SERVER_ERROR");
    }

    const dbAssigned = fakeDatabase({
      bookings: [baseBooking({ id: BOOKING_1, driver_id: OLD_DRIVER })],
      staff: [mvDriver()],
    });
    mocks.admin.mockReturnValue(dbAssigned.client);
    dbAssigned.client.rpc.mockResolvedValue({
      data: null,
      error: { code: "42883", message: "function does not exist" },
    });

    const unassignRes = await assignHomeServiceDriver(dbAssigned.client as never, crmActor, {
      bookingId: BOOKING_1,
      driverId: null,
    });
    expect(unassignRes.ok).toBe(false);
    if (!unassignRes.ok) {
      expect(unassignRes.code).toBe("SERVER_ERROR");
    }
  });

  it("enforces optimistic expectedDriverId guard and honors idempotent requestId retries without duplicate notifications", async () => {
    const db = fakeDatabase({
      bookings: [
        baseBooking({
          id: BOOKING_1,
          driver_id: OLD_DRIVER,
          metadata: { driver_assignment: { requestId: "req-done-1", driverId: OLD_DRIVER } },
        }),
      ],
      staff: [mvDriver()],
      staff_schedules: [mvSchedule(6)],
      schedule_overrides: [],
      blocked_times: [],
    });
    mocks.admin.mockReturnValue(db.client);

    const conflict = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      driverId: DRIVER_MV,
      expectedDriverId: null,
      requestId: "req-new-2",
    });
    expect(conflict).toMatchObject({ ok: false, code: "CONCURRENT_MODIFICATION" });

    const replay = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      driverId: OLD_DRIVER,
      expectedDriverId: null,
      requestId: "req-done-1",
    });
    expect(replay).toEqual({ ok: true, idempotentReplay: true });
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("counts distinct customers (not service lines) for passenger capacity and keeps committed assignments intact if notifications fail", async () => {
    const CUST_1 = "99999999-9999-4999-8999-999999999901";
    const CUST_2 = "99999999-9999-4999-8999-999999999902";
    const db = fakeDatabase({
      bookings: [
        baseBooking({ id: BOOKING_1, order_id: ORDER_ID, customer_id: CUST_1 }),
        baseBooking({ id: BOOKING_2, order_id: ORDER_ID, customer_id: CUST_1 }),
        baseBooking({ id: OTHER_BOOKING, order_id: ORDER_ID, customer_id: CUST_2 }),
      ],
      staff: [mvDriver({ metadata: { vehicle_capacity: 2 } })],
      staff_schedules: [mvSchedule(6)],
      schedule_overrides: [],
      blocked_times: [],
    });
    mocks.admin.mockReturnValue(db.client);
    mocks.notify.mockRejectedValue(new Error("Notification channel unavailable"));

    const res = await assignHomeServiceDriver(db.client as never, crmActor, {
      bookingId: BOOKING_1,
      bookingIds: [BOOKING_1, BOOKING_2, OTHER_BOOKING],
      driverId: DRIVER_MV,
      applyToGroupOrder: true,
    });

    // 3 booking lines across 2 distinct customers fit capacity=2; notification failure does not fail commit.
    expect(res.ok).toBe(true);
  });
});
