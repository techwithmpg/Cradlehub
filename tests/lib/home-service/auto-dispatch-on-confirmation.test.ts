import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDatabase } from "../../helpers/stage08a-db";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  notify: vi.fn().mockResolvedValue(undefined),
  notifyOnce: vi.fn().mockResolvedValue(true),
  resolve: vi.fn().mockResolvedValue(undefined),
  nativePush: vi.fn().mockResolvedValue({ processed: 0 }),
  revalidatePath: vi.fn(),
  invalidate: vi.fn(),
  reevaluate: vi.fn(),
  readDispatchJourneys: vi.fn().mockResolvedValue([]),
  getBranchBusinessDate: vi.fn(() => "2026-12-14"),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/notifications/create", () => ({
  createNotification: mocks.notify,
  createNotificationOnce: mocks.notifyOnce,
  resolveNotificationsForEntity: mocks.resolve,
}));
vi.mock("@/lib/driver/native-push", () => ({
  processDriverNativePush: mocks.nativePush,
}));
vi.mock("@/lib/driver/dispatch", () => ({
  readDispatchJourneys: mocks.readDispatchJourneys,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/cache/cache-tags", () => ({ invalidateCrmWorkspace: mocks.invalidate }));
vi.mock("@/lib/optimization/auto-reevaluate", () => ({
  scheduleBranchOptimizationReevaluation: mocks.reevaluate,
}));
vi.mock("@/lib/engine/slot-time", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/engine/slot-time")>();
  return {
    ...actual,
    getBranchBusinessDate: mocks.getBranchBusinessDate,
  };
});
vi.mock("@/lib/logger", () => ({
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
  logBusinessEvent: vi.fn(),
}));

import {
  autoAssignAndDispatchConfirmedHomeService,
  computeHomeServiceDispatchScheduleState,
  releaseDueScheduledHomeServiceDispatches,
} from "@/lib/home-service/auto-dispatch";

const BRANCH_ID = "c1000000-0000-0000-0000-000000000001";
const BK_FUTURE = "11111111-1111-4111-8111-111111111101";
const BK_DUE = "22222222-2222-4222-8222-222222222202";
const DRIVER_MV = "35614315-6688-4599-b234-60071945333e";
const CRM_ACTOR = "99999999-9999-4999-8999-999999999901";

function buildDb(extraBookings: Record<string, unknown>[] = []) {
  return fakeDatabase({
    staff: [
      {
        id: DRIVER_MV,
        branch_id: BRANCH_ID,
        full_name: "malcom patem",
        nickname: "mv",
        system_role: "driver",
        staff_type: "driver",
        is_active: true,
        auth_user_id: "ecacb2f8-1d6b-40db-b56a-6c9dcfd908a8",
        archived_at: null,
        merged_into_staff_id: null,
        metadata: { vehicle_capacity: 4 },
      },
    ],
    staff_schedules: [
      {
        id: "sched-mv-mon",
        staff_id: DRIVER_MV,
        day_of_week: 1, // Monday 2026-12-14
        shift_type: "single",
        start_time: "09:00:00",
        end_time: "22:00:00",
        is_active: true,
        window_order: 1,
        ends_next_day: false,
      },
    ],
    schedule_overrides: [],
    blocked_times: [],
    staff_shift_checkins: [], // Off-duty / not yet clocked in
    staff_preferences: [],
    staff_services: [],
    services: [],
    bookings: [
      {
        id: BK_FUTURE,
        order_id: null,
        branch_id: BRANCH_ID,
        customer_id: null,
        service_id: null,
        staff_id: "04464230-ed6e-4519-aa72-500631d28a01",
        driver_id: null,
        booking_date: "2026-12-14",
        start_time: "18:00:00",
        end_time: "19:30:00",
        type: "online",
        delivery_type: "home_service",
        status: "confirmed",
        payment_status: "unpaid",
        booking_progress_status: "not_started",
        home_service_tracking_status: "not_started",
        travel_buffer_mins: 30,
        metadata: {},
      },
      ...extraBookings,
    ],
    booking_events: [],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  // 10:30 AM Manila = 02:30Z
  vi.setSystemTime(new Date("2026-12-14T02:30:00Z"));
  vi.stubEnv("CRADLEHUB_DRIVER_JOURNEYS_ENABLED", "true");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Automatic Home Service confirmation -> driver assignment & dispatch", () => {
  it("computes scheduled vs released_to_driver in Manila +08:00 regardless of server UTC timezone", () => {
    // 10:30 AM Manila (02:30Z): 6:00 PM Manila trip with 25+10m buffer releases at 5:25 PM -> scheduled
    const future = computeHomeServiceDispatchScheduleState({
      bookingDate: "2026-12-14",
      startTime: "18:00:00",
      etaMinutes: 25,
      bufferMinutes: 10,
      now: new Date("2026-12-14T02:30:00Z"),
    });
    expect(future.dispatchStatus).toBe("scheduled");
    expect(future.releasedNow).toBe(false);
    expect(future.releasedAtIso).toBeNull();

    // 10:30 AM Manila (02:30Z): 11:00 AM Manila trip releases at 10:25 AM -> released_to_driver
    const due = computeHomeServiceDispatchScheduleState({
      bookingDate: "2026-12-14",
      startTime: "11:00:00",
      etaMinutes: 25,
      bufferMinutes: 10,
      now: new Date("2026-12-14T02:30:00Z"),
    });
    expect(due.dispatchStatus).toBe("released_to_driver");
    expect(due.releasedNow).toBe(true);
    expect(due.releasedAtIso).toBe("2026-12-14T02:30:00.000Z");
  });

  it("auto-assigns an unpaid confirmed public Home Service booking to an off-duty scheduled driver and queues scheduled dispatch immediately", async () => {
    const db = buildDb();
    mocks.admin.mockReturnValue(db.client);
    db.client.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === "assign_home_service_driver_atomic") {
        db.rows.bookings![0]!.driver_id = args.p_driver_id;
        return { data: { ok: true, idempotentReplay: false }, error: null };
      }
      if (fn === "driver_o4_commit_plan") {
        db.rows.bookings![0]!.driver_id = DRIVER_MV;
        return { data: { ok: true, committedCount: 1, notifiedDriverIds: [DRIVER_MV] }, error: null };
      }
      return { data: null, error: null };
    });

    const result = await autoAssignAndDispatchConfirmedHomeService({
      admin: db.client as never,
      actor: {
        staffId: CRM_ACTOR,
        branchId: BRANCH_ID,
        role: "crm",
        allowOwnerCrossBranch: true,
      },
      branchId: BRANCH_ID,
      bookingIds: [BK_FUTURE],
      triggerSource: "confirm_online_order",
    });

    expect(result.assignedDriverIds).toEqual([DRIVER_MV]);
    expect(result.unassignedBookingIds).toEqual([]);
    expect(db.rows.bookings![0]!.driver_id).toBe(DRIVER_MV);
    const dispatchWrite = db.writes.find(
      (w) => w.table === "bookings" && w.filters.some(([k, v]) => k === "id" && v === BK_FUTURE)
    );
    expect(dispatchWrite?.values).toMatchObject({
      home_service_tracking_status: "ready",
      metadata: {
        dispatch: {
          status: "scheduled",
          ready: true,
        },
      },
    });
    expect(mocks.notifyOnce).toHaveBeenCalledWith(
      expect.objectContaining({
        targetWorkspace: "driver",
        recipientStaffId: DRIVER_MV,
        entityId: BK_FUTURE,
      })
    );
  });

  it("auto-releases due scheduled dispatches when the home-service departure window arrives regardless of payment", async () => {
    const db = buildDb([
      {
        id: BK_DUE,
        order_id: null,
        branch_id: BRANCH_ID,
        customer_id: null,
        service_id: null,
        staff_id: "04464230-ed6e-4519-aa72-500631d28a01",
        driver_id: DRIVER_MV,
        booking_date: "2026-12-14",
        start_time: "11:00:00",
        end_time: "12:00:00",
        type: "online",
        delivery_type: "home_service",
        status: "confirmed",
        payment_status: "unpaid",
        booking_progress_status: "not_started",
        home_service_tracking_status: "ready",
        metadata: {
          dispatch: {
            status: "scheduled",
            release_at: "2026-12-14T02:25:00.000Z", // 10:25 AM Manila <= 10:30 AM now
            eta_minutes: 25,
            buffer_minutes: 10,
          },
        },
      },
    ]);
    // Put future scheduled item cleanly at status="scheduled" too so we verify it stays queued
    db.rows.bookings![0]!.driver_id = DRIVER_MV;
    db.rows.bookings![0]!.metadata = {
      dispatch: {
        status: "scheduled",
        release_at: "2026-12-14T09:25:00.000Z", // 5:25 PM Manila > 10:30 AM now
        eta_minutes: 25,
        buffer_minutes: 10,
      },
    };
    mocks.admin.mockReturnValue(db.client);

    const released = await releaseDueScheduledHomeServiceDispatches({
      admin: db.client as never,
      now: new Date("2026-12-14T02:30:00Z"),
    });

    expect(released.checked).toBe(2);
    expect(released.released).toBe(1);
    const dueWrite = db.writes.find(
      (w) => w.table === "bookings" && w.filters.some(([k, v]) => k === "id" && v === BK_DUE)
    );
    const futureWrite = db.writes.find(
      (w) => w.table === "bookings" && w.filters.some(([k, v]) => k === "id" && v === BK_FUTURE)
    );
    expect(futureWrite).toBeUndefined();
    expect(dueWrite?.values).toMatchObject({
      metadata: {
        dispatch: {
          status: "released_to_driver",
          ready: true,
        },
      },
    });
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        targetWorkspace: "driver",
        recipientStaffId: DRIVER_MV,
        entityId: BK_DUE,
        dedupeKey: `dispatch:released:${BK_DUE}`,
      })
    );
  });
});
