import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logInfo: vi.fn(), logError: vi.fn(), logWarn: vi.fn() }));
vi.mock("@/lib/driver/native-push", () => ({
  processDriverNativePush: vi.fn().mockResolvedValue({ processed: 0 }),
  preferredNativeDriverIds: vi.fn().mockResolvedValue(new Set()),
}));
vi.mock("@/lib/notifications/create", () => ({
  createNotificationOnce: vi.fn().mockResolvedValue(true),
  createStaffNotification: vi.fn().mockResolvedValue(undefined),
  createNotification: vi.fn().mockResolvedValue(undefined),
  resolveNotificationsForEntity: vi.fn().mockResolvedValue(undefined),
}));

import { buildLiveMapDriversViewModel, classifyDriverLocation } from "@/lib/dispatch/crm-live-map-model";
import { buildDispatchOptimizerSnapshot } from "@/lib/dispatch/optimizer-bridge";
import { evaluateUnifiedOperationsFallback } from "@/lib/optimization/fallback-evaluator";
import { scoreDriverCandidates, type RecommendationContext } from "@/lib/assignments/recommendation-engine";
import { journeyToDispatchItem } from "@/lib/driver/journey";
import type { RealDispatchItem } from "@/lib/queries/dispatch-queries";

const BRANCH_ID = "c1000000-0000-4000-8000-000000000001";
const DRV_5PM = "ad12f1f0-2b8c-4689-a9ca-10b3a2d917ed";
const DRV_DAYOFF = "35614315-6688-4599-b234-60071945333e";
const DRV_LEAVE = "22222222-2222-4222-8222-222222222202";
const TH_1 = "44444444-4444-4444-8444-444444444404";
const BK_1 = "51c2ce7f-705c-4a27-be8c-9de0de28299e";
const NOW = Date.UTC(2026, 11, 14, 1, 16, 0);

function makeItem(overrides: Partial<RealDispatchItem> = {}): RealDispatchItem {
  return {
    id: BK_1,
    branchId: BRANCH_ID,
    number: "#001",
    bookingDate: "2026-12-14",
    startTime: "14:00:00",
    endTime: "15:40:00",
    durationMinutes: 100,
    customerName: "Guest A",
    serviceName: "Home Service",
    area: "Bacolod",
    formattedAddress: "Bacolod Ave",
    lat: 10.6805,
    lng: 122.955,
    branchName: "Main Spa",
    branchLat: 10.6765,
    branchLng: 122.9509,
    needsLocationReview: false,
    driverId: DRV_5PM,
    driverName: "Grovy Crypto",
    therapistId: TH_1,
    therapistName: "Ana",
    dispatchStatus: "ready",
    bookingStatus: "confirmed",
    bookingProgressStatus: "not_started",
    paymentStatus: "paid",
    etaMinutes: null,
    travelStartedAt: null,
    arrivedAt: null,
    sessionStartedAt: null,
    completedAt: null,
    rating: null,
    currentLocation: null,
    ...overrides,
  };
}

function makeOptimizerDb(planningDate: string) {
  const dow = new Date(`${planningDate}T00:00:00Z`).getUTCDay(); // Monday = 1 for 2026-12-14
  const otherDow = (dow + 1) % 7;
  const tables: Record<string, unknown[]> = {
    branches: [{ id: BRANCH_ID, name: "Main Spa", latitude: 10.6765, longitude: 122.9509 }],
    staff: [
      {
        id: DRV_5PM,
        branch_id: BRANCH_ID,
        full_name: "Grovy Crypto",
        nickname: "GC",
        system_role: "driver",
        staff_type: "driver",
        is_active: true,
        metadata: { vehicle_capacity: 4 },
      },
      {
        id: DRV_DAYOFF,
        branch_id: BRANCH_ID,
        full_name: "Off Day Driver",
        nickname: "OD",
        system_role: "driver",
        staff_type: "driver",
        is_active: true,
        metadata: { vehicle_capacity: 4 },
      },
      {
        id: DRV_LEAVE,
        branch_id: BRANCH_ID,
        full_name: "Leave Driver",
        nickname: "LV",
        system_role: "driver",
        staff_type: "driver",
        is_active: true,
        metadata: { vehicle_capacity: 4 },
      },
      {
        id: TH_1,
        branch_id: BRANCH_ID,
        full_name: "Therapist 1",
        nickname: "T1",
        system_role: "therapist",
        staff_type: "therapist",
        is_active: true,
        metadata: null,
      },
    ],
    bookings: [
      {
        id: BK_1,
        branch_id: BRANCH_ID,
        staff_id: TH_1,
        driver_id: DRV_5PM,
        booking_date: planningDate,
        start_time: "18:00:00",
        end_time: "19:30:00",
        status: "confirmed",
        booking_progress_status: "not_started",
        delivery_type: "home_service",
        home_service_tracking_status: "ready",
        session_started_at: null,
        session_due_at: null,
        session_completed_at: null,
        metadata: {
          home_service_address: { lat: 10.6805, lng: 122.955, full_address: "Mandalagan" },
        },
      },
    ],
    staff_schedules: [
      // Late / overnight shift: 5 PM to 2 AM (ends_next_day)
      {
        staff_id: DRV_5PM,
        day_of_week: dow,
        start_time: "17:00:00",
        end_time: "02:00:00",
        ends_next_day: true,
        is_active: true,
      },
      // Works only other days -> OFF on planningDate
      {
        staff_id: DRV_DAYOFF,
        day_of_week: otherDow,
        start_time: "09:00:00",
        end_time: "18:00:00",
        ends_next_day: false,
        is_active: true,
      },
      // Scheduled on planningDate, but blocked by leave
      {
        staff_id: DRV_LEAVE,
        day_of_week: dow,
        start_time: "09:00:00",
        end_time: "21:00:00",
        ends_next_day: false,
        is_active: true,
      },
      {
        staff_id: TH_1,
        day_of_week: dow,
        start_time: "09:00:00",
        end_time: "23:00:00",
        ends_next_day: false,
        is_active: true,
      },
    ],
    schedule_overrides: [],
    staff_location_snapshots: [],
    blocked_times: [
      {
        staff_id: DRV_LEAVE,
        block_date: planningDate,
        start_time: "09:00:00",
        end_time: "21:00:00",
      },
    ],
  };

  function makeQuery(table: string) {
    let rows = [...(tables[table] ?? [])] as Record<string, unknown>[];
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (col: string, val: unknown) => {
        rows = rows.filter((r) => r[col] === val);
        return q;
      },
      neq: (col: string, val: unknown) => {
        rows = rows.filter((r) => r[col] !== val);
        return q;
      },
      not: () => q,
      in: (col: string, vals: unknown[]) => {
        const set = new Set(vals);
        rows = rows.filter((r) => set.has(r[col]));
        return q;
      },
      is: (col: string, val: unknown) => {
        rows = rows.filter((r) => (r[col] ?? null) === val);
        return q;
      },
      order: () => q,
      limit: () => q,
      single: async () => ({
        data: rows[0] ?? null,
        error: rows[0] ? null : { message: "not found" },
      }),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (resolve: (v: { data: unknown[]; error: null }) => void) =>
        resolve({ data: rows, error: null }),
    };
    return q;
  }

  return {
    from: vi.fn((table: string) => makeQuery(table)),
  } as unknown as Parameters<typeof buildDispatchOptimizerSnapshot>[0]["supabase"];
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("Pre-shift dispatch, GPS warning suppression, and optimizer scheduling", () => {
  it("suppresses stale GPS alerts and hides live route metrics before travel starts while keeping active-journey GPS alerts accurate", () => {
    const routeMetricsByDriver = new Map([
      [
        DRV_5PM,
        {
          etaMinutes: 14,
          distanceMeters: 4200,
          estimatedArrivalIso: "2026-12-14T01:30:00Z",
        },
      ],
    ]);
    const preShiftVm = buildLiveMapDriversViewModel({
      items: [makeItem({ dispatchStatus: "ready", bookingProgressStatus: "not_started" })],
      routeMetricsByDriver,
      nowMs: NOW,
    });
    expect(preShiftVm.drivers).toHaveLength(1);
    expect(preShiftVm.drivers[0]!.reliability.isStale).toBe(false);
    expect(preShiftVm.drivers[0]!.reliability.isLive).toBe(false);
    expect(preShiftVm.drivers[0]!.reliability.badgeText).toBe("Pre-departure");
    expect(preShiftVm.drivers[0]!.location).toBeNull();
    expect(preShiftVm.drivers[0]!.etaMinutes).toBeNull();
    expect(preShiftVm.drivers[0]!.estimatedArrivalIso).toBeNull();
    expect(preShiftVm.drivers[0]!.distanceMeters).toBeNull();

    const preShiftDirect = classifyDriverLocation(null, { nowMs: NOW, trackingRequired: false });
    expect(preShiftDirect.isStale).toBe(false);

    const activeStaleVm = buildLiveMapDriversViewModel({
      items: [makeItem({ dispatchStatus: "in_route", bookingProgressStatus: "travel_started" })],
      routeMetricsByDriver,
      nowMs: NOW,
    });
    expect(activeStaleVm.drivers[0]!.reliability.isStale).toBe(true);
    expect(activeStaleVm.drivers[0]!.reliability.badgeText).toBe("No GPS yet");
    expect(activeStaleVm.drivers[0]!.etaMinutes).toBeNull();
    expect(activeStaleVm.drivers[0]!.distanceMeters).toBeNull();

    const activeLiveVm = buildLiveMapDriversViewModel({
      items: [
        makeItem({
          dispatchStatus: "in_route",
          bookingProgressStatus: "travel_started",
          currentLocation: {
            lat: 10.677,
            lng: 122.952,
            accuracyMeters: 10,
            recorded_at: new Date(NOW - 10_000).toISOString(),
            staffId: DRV_5PM,
          },
        }),
      ],
      routeMetricsByDriver,
      nowMs: NOW,
    });
    expect(activeLiveVm.drivers[0]!.reliability.isLive).toBe(true);
    expect(activeLiveVm.drivers[0]!.etaMinutes).toBe(14);
    expect(activeLiveVm.drivers[0]!.distanceMeters).toBe(4200);
  });

  it("never emits location_or_gps_degraded in fallback evaluator when trip is awaiting departure", () => {
    const evalPreShift = evaluateUnifiedOperationsFallback({
      branch_id: BRANCH_ID,
      branch_name: "Main Spa",
      date: "2026-12-14",
      now_minute: 820,
      source_snapshot_version: "snap-pre",
      rules: {
        travel_buffer_minutes: 30,
        scheduling_home_buffer_minutes: 30,
        room_reset_buffer_minutes: 10,
        in_spa_open_minute: 600,
        in_spa_close_minute: 1320,
        home_open_minute: 600,
        home_close_minute: 1320,
        min_daily_therapists: 1,
      },
      therapists: [],
      drivers: [
        {
          driver_id: DRV_5PM,
          name: "Grovy Crypto",
          home_branch_id: BRANCH_ID,
          allowed_branch_ids: [BRANCH_ID],
          shift_windows: [{ start_minute: 840, end_minute: 1320 }],
          checked_in: false,
          gps_age_seconds: 3600,
          gps_accuracy_meters: null,
          gps_offline: false,
          gps_permission_missing: false,
          lat: null,
          lng: null,
        },
      ],
      resources: [],
      bookings: [
        {
          booking_id: BK_1,
          order_id: null,
          customer_name: "Guest",
          service_id: "svc-1",
          service_name: "Massage",
          delivery_type: "home_service",
          status: "confirmed",
          booking_progress_status: "not_started",
          tracking_status: "ready",
          therapist_id: TH_1,
          therapist_selection_source: null,
          driver_id: DRV_5PM,
          collection_driver_id: null,
          resource_id: null,
          start_minute: 840,
          end_minute: 940,
          duration_minutes: 100,
          buffer_before_minutes: 0,
          buffer_after_minutes: 0,
          travel_buffer_minutes: 30,
          live_eta_minutes: null,
          distance_km: null,
          session_started_minute: null,
          session_due_minute: null,
          projected_end_minute: null,
          collection_decision: "undecided",
          has_valid_customer_location: true,
          requires_room: false,
        },
      ],
      room_turnovers: [],
      assistance_requests: [],
    });

    expect(
      evalPreShift.conflicts_and_opportunities.some((c) => c.issue_type === "location_or_gps_degraded")
    ).toBe(false);
  });

  it("supports 5 PM / overnight driver shifts, respects day-off and leave blocks, and falls back to branch origin pre-shift", async () => {
    const { request } = await buildDispatchOptimizerSnapshot({
      supabase: makeOptimizerDb("2026-12-14"),
      branchId: BRANCH_ID,
      planningDate: "2026-12-14",
    });

    const gc = request.drivers.find((d) => d.driver_id === DRV_5PM);
    const dayOff = request.drivers.find((d) => d.driver_id === DRV_DAYOFF);
    const leave = request.drivers.find((d) => d.driver_id === DRV_LEAVE);

    expect(gc).toBeDefined();
    expect(gc?.is_available).toBe(true);
    expect(gc?.shift_start_minute).toBe(1020); // 17:00
    expect(gc?.shift_end_minute).toBe(1560); // 02:00 next day
    expect(gc?.start_location_id).toBe(`branch:${BRANCH_ID}`);
    expect(request.horizon_end_minute).toBeGreaterThanOrEqual(1620);

    expect(dayOff?.is_available).toBe(false);
    expect(leave?.is_available).toBe(false);
  });

  it("scores off-duty drivers for later-shift home-service bookings without active-trip false penalty", () => {
    const ctx: RecommendationContext = {
      branchId: BRANCH_ID,
      bookingDate: "2026-12-14",
      bookingStartTime: "18:00:00",
      bookingEndTime: "19:30:00",
      bookingMode: "home_service",
      isHomeService: true,
      service: null,
      staffList: [
        {
          id: DRV_5PM,
          full_name: "Grovy Crypto",
          staff_type: "driver",
          system_role: "driver",
          tier: null,
          is_active: true,
          branch_id: BRANCH_ID,
        },
      ],
      staffServices: [],
      schedules: [
        {
          staff_id: DRV_5PM,
          day_of_week: 1,
          start_time: "17:00:00",
          end_time: "23:30:00",
          is_active: true,
          shift_type: "closing",
        },
      ],
      overrides: [],
      blockedTimes: [],
      checkins: [], // Off duty at 9 AM before 5 PM shift
      existingBookings: [
        {
          booking_id: "other-morning-confirmed",
          staff_id: DRV_5PM,
          start_time: "10:00:00",
          end_time: "11:00:00",
          status: "confirmed",
          booking_progress_status: "not_started",
        },
      ],
      preferences: [],
    };

    const scored = scoreDriverCandidates(ctx);
    expect(scored).toHaveLength(1);
    expect(scored[0]!.warnings).not.toContain("Has active trip/dispatch");
    expect(scored[0]!.warnings).not.toContain("Not checked in for today");
  });

  it("projects split collection unified journeys into dispatch queue items cleanly", () => {
    const item = journeyToDispatchItem(
      {
        bookingId: BK_1,
        revision: 3,
        stage: "collection_pending",
        leg: "collection",
        destination: { lat: 10.6805, lng: 122.955, label: "Customer Home" },
        observedAt: "2026-12-14T08:00:00Z",
        therapistName: "Ana",
        customerName: "Guest A",
        branchName: "Main Spa",
        bookingDate: "2026-12-14",
        startTime: "14:00:00",
        endTime: "15:40:00",
        deliveryDriverId: DRV_DAYOFF,
        collectionDriverId: DRV_5PM,
        activeDriverId: DRV_5PM,
        viewerDriverId: DRV_5PM,
        collectionDecision: "required",
      },
      BRANCH_ID
    );

    expect(item.id).toBe(BK_1);
    expect(item.driverId).toBe(DRV_5PM);
    expect(item.collectionRequirement?.decision).toBe("required");
    expect(item.collectionRequirement?.collectionDriverId).toBe(DRV_5PM);
    expect(item.dispatchStatus).toBe("ready");
  });
});
