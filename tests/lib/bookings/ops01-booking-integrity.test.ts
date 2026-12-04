import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  serverFrom: vi.fn(),
  adminFrom: vi.fn(),
  adminRpc: vi.fn(),
  validateBranchServiceEligibility: vi.fn(),
  resolveBookingLineQuotes: vi.fn(),
  buildRecommendationContext: vi.fn(),
  scoreTherapistCandidates: vi.fn(),
  computeEndTime: vi.fn().mockResolvedValue("11:00:00"),
  isResourceAvailable: vi.fn().mockResolvedValue(true),
  createNotification: vi.fn().mockResolvedValue({ id: "notif-1" }),
  resolveNotificationsForEntity: vi.fn().mockResolvedValue(undefined),
  revalidateOperationalBookingSurfaces: vi.fn(),
  scheduleBranchOptimizationReevaluation: vi.fn(),
  resolveStaffScheduleExceptionSignals: vi.fn().mockResolvedValue(undefined),
  recordBookingPaymentChange: vi.fn(),
  getBookingPaymentGate: vi.fn().mockReturnValue({ allowed: true }),
  getBranchBookingRulesOrDefault: vi.fn().mockResolvedValue({
    inSpaStartTime: "09:00",
    inSpaEndTime: "21:00",
    homeServiceStartTime: "09:00",
    homeServiceEndTime: "21:00",
    homeServiceEnabled: true,
    maxAdvanceBookingDays: 30,
    travelBufferMins: 30,
  }),
  isBookingTimeAllowedByRules: vi.fn().mockReturnValue({ allowed: true }),
  getActiveAssistanceAssignmentsForBranchDate: vi.fn().mockResolvedValue([]),
  loadUnifiedOperationalSnapshot: vi.fn(),
  solveOnsiteWithEngine: vi.fn().mockResolvedValue({ alternatives: [] }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: mocks.authGetUser },
    from: mocks.serverFrom,
  })),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: mocks.adminFrom,
    rpc: (fn: string, args: unknown) => ({
      range: async () => mocks.adminRpc(fn, args),
    }),
  }),
}));
vi.mock("@/lib/dev-bypass", () => ({
  isDevAuthBypassEnabled: vi.fn(() => false),
  getDevBypassLayoutStaff: vi.fn(),
}));
vi.mock("@/lib/services/service-catalog", () => ({
  validateBranchServiceEligibility: mocks.validateBranchServiceEligibility,
}));
vi.mock("@/lib/services/resolve-booking-line-quotes", () => ({
  resolveBookingLineQuotes: mocks.resolveBookingLineQuotes,
}));
vi.mock("@/lib/queries/branch-booking-rules", () => ({
  getBranchBookingRulesOrDefault: mocks.getBranchBookingRulesOrDefault,
  isBookingTimeAllowedByRules: mocks.isBookingTimeAllowedByRules,
}));
vi.mock("@/lib/staff/interbranch-assistance-eligibility", () => ({
  getActiveAssistanceAssignmentsForBranchDate: mocks.getActiveAssistanceAssignmentsForBranchDate,
}));
vi.mock("@/lib/optimization/snapshot-loader", () => ({
  loadUnifiedOperationalSnapshot: mocks.loadUnifiedOperationalSnapshot,
}));
vi.mock("@/lib/optimization/client", () => ({
  solveOnsiteWithEngine: mocks.solveOnsiteWithEngine,
}));
vi.mock("@/lib/queries/assignment-recommendations", () => ({
  buildRecommendationContext: mocks.buildRecommendationContext,
}));
vi.mock("@/lib/assignments/recommendation-engine", () => ({
  scoreTherapistCandidates: mocks.scoreTherapistCandidates,
}));
vi.mock("@/lib/engine/booking-time", () => ({
  computeEndTime: mocks.computeEndTime,
}));
vi.mock("@/lib/engine/resource-availability", () => ({
  isResourceAvailable: mocks.isResourceAvailable,
}));
vi.mock("@/lib/notifications/create", () => ({
  createNotification: mocks.createNotification,
  resolveNotificationsForEntity: mocks.resolveNotificationsForEntity,
  getNotificationTargetPath: () => "/staff-portal",
}));
vi.mock("@/lib/bookings/revalidate-booking-surfaces", () => ({
  revalidateOperationalBookingSurfaces: mocks.revalidateOperationalBookingSurfaces,
}));
vi.mock("@/lib/optimization/auto-reevaluate", () => ({
  scheduleBranchOptimizationReevaluation: mocks.scheduleBranchOptimizationReevaluation,
}));
vi.mock("@/lib/bookings/staff-schedule-exception-signals", () => ({
  resolveStaffScheduleExceptionSignals: mocks.resolveStaffScheduleExceptionSignals,
}));
vi.mock("@/lib/logger", () => ({
  logError: vi.fn(),
  logBusinessEvent: vi.fn(),
}));
vi.mock("@/lib/bookings/payment-transaction", () => ({
  recordBookingPaymentChange: mocks.recordBookingPaymentChange,
}));
vi.mock("@/lib/bookings/payment-gate", () => ({
  getBookingPaymentGate: mocks.getBookingPaymentGate,
}));
vi.mock("@/lib/cache/cache-tags", () => ({
  invalidateCrmWorkspace: vi.fn(),
  invalidateManagerWorkspace: vi.fn(),
}));
vi.mock("@/lib/notifications/workflow-notifications-store", () => ({
  createOrUpdateNotification: vi.fn().mockResolvedValue(undefined),
}));

import { POST as crmAvailabilityPost } from "@/app/api/booking/crm-availability/route";
import { resolveExactCrmBookingTime } from "@/lib/engine/exact-crm-booking-time";
import { getCrmRoomSummaryAndAlternatives } from "@/lib/optimization/onsite-availability-adapter";
import { getAvailableSlotsMulti } from "@/lib/engine/availability";
import {
  rescheduleBooking,
  shouldNotifyBookingStaff,
  updateBookingNotes,
} from "@/lib/bookings/crm-booking-operations";
import { updateBookingPaymentAction } from "@/app/(dashboard)/manager/bookings/actions";
import { ownerUpdateBookingPaymentAction } from "@/app/(dashboard)/owner/bookings/actions";
import { commitSessionExtensionAction } from "@/lib/bookings/session-extension-actions";
import { legacyBookingModules } from "@/components/features/dashboard/workspace-domain-events";

const BRANCH_ID = "550e8400-e29b-41d4-a716-446655440011";
const OTHER_BRANCH_ID = "550e8400-e29b-41d4-a716-446655440012";
const SERVICE_ID = "550e8400-e29b-41d4-a716-446655440020";
const BOOKING_ID = "550e8400-e29b-41d4-a716-446655440030";
const ORDER_ID = "550e8400-e29b-41d4-a716-446655440040";
const STAFF_OLD = "550e8400-e29b-41d4-a716-446655440050";
const STAFF_NEW = "550e8400-e29b-41d4-a716-446655440051";
const CRM_STAFF_ID = "550e8400-e29b-41d4-a716-446655440060";
const CUSTOMER_ID = "550e8400-e29b-41d4-a716-446655440070";
const ROOM_OLD = "550e8400-e29b-41d4-a716-446655440080";
const ROOM_NEW = "550e8400-e29b-41d4-a716-446655440081";

function createQueryChain(resolved: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "neq", "is", "not", "in", "gte", "lte", "order", "limit"]) {
    chain[m] = vi.fn(() => chain);
  }
  chain.maybeSingle = vi.fn(async () => resolved);
  chain.single = vi.fn(async () => resolved);
  chain.then = (
    onFulfilled: (val: { data: unknown; error: unknown }) => unknown,
    onRejected?: (reason: unknown) => unknown
  ) => Promise.resolve(resolved).then(onFulfilled, onRejected);
  return chain;
}

describe("OPS01-D01 CRM availability excludeBookingId authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authGetUser.mockResolvedValue({ data: { user: { id: "auth-crm-1" } } });
    mocks.serverFrom.mockReturnValue(
      createQueryChain({
        data: { branch_id: BRANCH_ID, system_role: "crm" },
        error: null,
      })
    );
    mocks.validateBranchServiceEligibility.mockResolvedValue({ ok: true });
    mocks.resolveBookingLineQuotes.mockResolvedValue([{ selectedDurationMinutes: 60 }]);
  });

  it("rejects (403) cross-branch excludeBookingId so arbitrary booking IDs cannot bypass conflicts", async () => {
    mocks.adminFrom.mockImplementation((table: string) => {
      if (table === "bookings") {
        return createQueryChain({
          data: {
            id: BOOKING_ID,
            branch_id: OTHER_BRANCH_ID,
            status: "confirmed",
            booking_progress_status: "pending",
          },
          error: null,
        });
      }
      return createQueryChain({ data: [], error: null });
    });

    const req = new NextRequest("http://localhost/api/booking/crm-availability", {
      method: "POST",
      body: JSON.stringify({
        branchId: BRANCH_ID,
        serviceIds: [SERVICE_ID],
        date: "2099-12-10",
        time: "10:00",
        excludeBookingId: BOOKING_ID,
        bookingMode: "phone",
        deliveryType: "in_spa",
      }),
    });

    const res = await crmAvailabilityPost(req);
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.reasonCode).toBe("invalid_exclude_booking");
  });

  it("rejects (400) closed or already-started bookings passed as excludeBookingId", async () => {
    mocks.adminFrom.mockImplementation((table: string) => {
      if (table === "bookings") {
        return createQueryChain({
          data: {
            id: BOOKING_ID,
            branch_id: BRANCH_ID,
            status: "completed",
            booking_progress_status: "completed",
          },
          error: null,
        });
      }
      return createQueryChain({ data: [], error: null });
    });

    const req = new NextRequest("http://localhost/api/booking/crm-availability", {
      method: "POST",
      body: JSON.stringify({
        branchId: BRANCH_ID,
        serviceIds: [SERVICE_ID],
        date: "2099-12-10",
        time: "10:00",
        excludeBookingId: BOOKING_ID,
        bookingMode: "phone",
        deliveryType: "in_spa",
      }),
    });

    const res = await crmAvailabilityPost(req);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.reasonCode).toBe("booking_not_reschedulable");
  });
});

describe("OPS01-D01 resolveExactCrmBookingTime & room adapter self-exclusion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("excludes only the authorized booking ID from therapist conflicts when rescheduling", async () => {
    mocks.adminFrom.mockImplementation((table: string) => {
      switch (table) {
        case "staff":
          return createQueryChain({
            data: [
              {
                id: STAFF_OLD,
                full_name: "Ana Therapist",
                nickname: null,
                branch_id: BRANCH_ID,
                is_active: true,
                staff_type: "therapist",
                system_role: "staff",
                tier: "senior",
                archived_at: null,
                merged_into_staff_id: null,
                metadata: null,
              },
            ],
            error: null,
          });
        case "staff_services":
          return createQueryChain({ data: [{ staff_id: STAFF_OLD, service_id: SERVICE_ID }], error: null });
        case "services":
          return createQueryChain({
            data: [
              {
                id: SERVICE_ID,
                name: "Signature Massage",
                duration_minutes: 60,
                buffer_before: 0,
                buffer_after: 0,
                service_categories: { name: "Massage" },
              },
            ],
            error: null,
          });
        case "branch_services":
          return createQueryChain({ data: [{ service_id: SERVICE_ID, custom_duration_minutes: null }], error: null });
        case "staff_shift_checkins":
          return createQueryChain({
            data: [{ staff_id: STAFF_OLD, status: "checked_in", checked_in_at: "2099-12-20T01:00:00Z", checked_out_at: null }],
            error: null,
          });
        case "staff_schedules":
          return createQueryChain({
            data: [{ id: "sched-1", staff_id: STAFF_OLD, shift_type: "regular", start_time: "09:00:00", end_time: "21:00:00", is_active: true, window_order: 1, ends_next_day: false }],
            error: null,
          });
        case "schedule_overrides":
          return createQueryChain({ data: [], error: null });
        case "bookings":
          return createQueryChain({
            data: [
              {
                id: BOOKING_ID,
                staff_id: STAFF_OLD,
                start_time: "14:00:00",
                end_time: "15:00:00",
                status: "confirmed",
                hold_expires_at: null,
                delivery_type: "in_spa",
                travel_buffer_mins: 0,
              },
            ],
            error: null,
          });
        default:
          return createQueryChain({ data: [], error: null });
      }
    });

    const withoutExclusion = await resolveExactCrmBookingTime({
      branchId: BRANCH_ID,
      serviceIds: [SERVICE_ID],
      date: "2099-12-20",
      startTime: "14:00",
      bookingMode: "phone",
      deliveryType: "in_spa",
    });
    expect(withoutExclusion.available).toBe(false);
    expect(withoutExclusion.providers[0]?.reasonCode).toBe("booking_conflict");

    const withExclusion = await resolveExactCrmBookingTime({
      branchId: BRANCH_ID,
      serviceIds: [SERVICE_ID],
      date: "2099-12-20",
      startTime: "14:00",
      bookingMode: "phone",
      deliveryType: "in_spa",
      excludeBookingId: BOOKING_ID,
    });
    expect(withExclusion.available).toBe(true);
    expect(withExclusion.providers[0]?.selectable).toBe(true);
  });

  it("excludes the booking's own room busy window in getCrmRoomSummaryAndAlternatives", async () => {
    mocks.loadUnifiedOperationalSnapshot.mockResolvedValue({
      request: {
        rules: {
          room_reset_buffer_minutes: 0,
          in_spa_open_minute: 540,
          in_spa_close_minute: 1260,
        },
        room_turnovers: [],
        resources: [
          {
            resource_id: ROOM_OLD,
            name: "Suite A",
            is_active: true,
            capacity: 1,
            reset_buffer_minutes: 0,
            active_turnover_until_minute: null,
            busy_windows: [
              {
                booking_id: BOOKING_ID,
                start_minute: 840,
                end_minute: 900,
                reset_after_minutes: 0,
              },
            ],
          },
        ],
        therapists: [],
      },
    });

    const withoutExclude = await getCrmRoomSummaryAndAlternatives({
      branchId: BRANCH_ID,
      date: "2099-12-20",
      serviceIds: [SERVICE_ID],
      durationsMinutes: [60],
      requestedStartTime: "14:00:00",
      deliveryType: "in_spa",
      findAlternatives: false,
    });
    expect(withoutExclude.roomSummary.availableRooms).toBe(0);

    const withExclude = await getCrmRoomSummaryAndAlternatives({
      branchId: BRANCH_ID,
      date: "2099-12-20",
      serviceIds: [SERVICE_ID],
      durationsMinutes: [60],
      requestedStartTime: "14:00:00",
      deliveryType: "in_spa",
      excludeBookingId: BOOKING_ID,
      findAlternatives: false,
    });
    expect(withExclude.roomSummary.availableRooms).toBe(1);
    expect(withExclude.roomSummary.recommendedRoomId).toBe(ROOM_OLD);
  });
});

describe("OPS01-D02, OPS01-D10, OPS01-D15 crm-booking-operations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isResourceAvailable.mockResolvedValue(true);
    mocks.computeEndTime.mockResolvedValue("15:00:00");
  });

  function makeActionCtx(overrides: Record<string, unknown> = {}) {
    const baseBooking = {
      id: BOOKING_ID,
      order_id: null,
      branch_id: BRANCH_ID,
      customer_id: CUSTOMER_ID,
      service_id: SERVICE_ID,
      booking_date: "2026-12-10",
      start_time: "10:00:00",
      end_time: "11:00:00",
      type: "walkin",
      delivery_type: "in_spa",
      staff_id: STAFF_OLD,
      driver_id: null,
      status: "confirmed",
      payment_status: "unpaid",
      booking_progress_status: "pending",
      checked_in_at: null,
      session_started_at: null,
      resource_id: ROOM_OLD,
      metadata: {},
      ...overrides,
    };

    const ctxChain = createQueryChain({ data: baseBooking, error: null });
    return {
      supabase: {
        from: vi.fn(() => ctxChain),
        rpc: vi.fn().mockResolvedValue({ data: "15:00:00", error: null }),
      } as never,
      authUserId: "auth-crm",
      me: { id: CRM_STAFF_ID, branch_id: BRANCH_ID, system_role: "crm" },
      allowOwnerCrossBranch: false,
    };
  }

  it("OPS01-D02: atomically commits schedule + therapist + resource in one single UPDATE and notifies unpaid confirmed in-spa staff", async () => {
    let capturedUpdate: Record<string, unknown> | null = null;
    let bookingUpdateCount = 0;

    mocks.buildRecommendationContext.mockResolvedValueOnce({} as never);
    mocks.scoreTherapistCandidates.mockReturnValueOnce([
      { staffId: STAFF_NEW, status: "available", warnings: [] },
    ] as never);

    mocks.adminFrom.mockImplementation((table: string) => {
      if (table === "staff") {
        return createQueryChain({
          data: { id: STAFF_NEW, branch_id: BRANCH_ID, full_name: "New Therapist", is_active: true },
          error: null,
        });
      }
      if (table === "branch_resources") {
        return createQueryChain({
          data: { id: ROOM_NEW, branch_id: BRANCH_ID, is_active: true },
          error: null,
        });
      }
      if (table === "bookings") {
        return {
          update: vi.fn((payload: Record<string, unknown>) => {
            bookingUpdateCount += 1;
            capturedUpdate = payload;
            return createQueryChain({ data: [{ id: BOOKING_ID }], error: null });
          }),
        };
      }
      if (table === "booking_events") {
        return { insert: vi.fn(async () => ({ error: null })) };
      }
      if (table === "customers") {
        return createQueryChain({ data: { full_name: "Guest" }, error: null });
      }
      if (table === "services") {
        return createQueryChain({ data: { name: "Massage" }, error: null });
      }
      if (table === "branches") {
        return createQueryChain({ data: { name: "Main" }, error: null });
      }
      return createQueryChain({ data: [], error: null });
    });

    const result = await rescheduleBooking(makeActionCtx(), {
      bookingId: BOOKING_ID,
      date: "2026-12-11",
      startTime: "14:00",
      therapistId: STAFF_NEW,
      resourceId: ROOM_NEW,
      overrideReason: "customer_requested",
      note: "Moved guest request",
    });

    expect(result.success).toBe(true);
    expect(bookingUpdateCount).toBe(1);
    expect(capturedUpdate).toMatchObject({
      booking_date: "2026-12-11",
      start_time: "14:00:00",
      end_time: "15:00:00",
      staff_id: STAFF_NEW,
      resource_id: ROOM_NEW,
    });
    expect(mocks.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientStaffId: STAFF_OLD,
        type: "booking_reassigned",
      })
    );
    expect(mocks.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientStaffId: STAFF_NEW,
        type: "booking_assigned",
      })
    );
  });

  it("OPS01-D02: maps PostgreSQL 23P01 trigger conflicts to clean SLOT_CONFLICT errors", async () => {
    mocks.buildRecommendationContext.mockResolvedValueOnce({} as never);
    mocks.scoreTherapistCandidates.mockReturnValueOnce([
      { staffId: STAFF_NEW, status: "available", warnings: [] },
    ] as never);

    mocks.adminFrom.mockImplementation((table: string) => {
      if (table === "staff") {
        return createQueryChain({
          data: { id: STAFF_NEW, branch_id: BRANCH_ID, full_name: "New Therapist", is_active: true },
          error: null,
        });
      }
      if (table === "branch_resources") {
        return createQueryChain({
          data: { id: ROOM_NEW, branch_id: BRANCH_ID, is_active: true },
          error: null,
        });
      }
      if (table === "bookings") {
        return {
          update: vi.fn(() =>
            createQueryChain({
              data: null,
              error: { code: "23P01", message: "BOOKING_RESOURCE_TIME_CONFLICT: room busy" },
            })
          ),
        };
      }
      return createQueryChain({ data: { full_name: "Test", name: "Room" }, error: null });
    });

    const result = await rescheduleBooking(makeActionCtx(), {
      bookingId: BOOKING_ID,
      date: "2026-12-11",
      startTime: "14:00",
      therapistId: STAFF_NEW,
      resourceId: ROOM_NEW,
    });

    expect(result.success).toBe(false);
    expect(result.code).toBe("SLOT_CONFLICT");
    expect(result.error).toContain("selected room");
  });

  it("OPS01-D15: notifies therapist on cancel/reschedule for unpaid confirmed in-spa, skips pending unpaid holds", () => {
    expect(
      shouldNotifyBookingStaff({
        status: "confirmed",
        payment_status: "unpaid",
        delivery_type: "in_spa",
      })
    ).toBe(true);
    expect(
      shouldNotifyBookingStaff({
        status: "in_progress",
        payment_status: "pending",
        delivery_type: "in_spa",
      })
    ).toBe(true);
    expect(
      shouldNotifyBookingStaff({
        status: "pending",
        payment_status: "unpaid",
        delivery_type: "in_spa",
      })
    ).toBe(false);
  });

  it("OPS01-D10: updateBookingNotes persists notes during in_progress without schedule conflict", async () => {
    let savedMeta: Record<string, unknown> | null = null;
    mocks.adminFrom.mockImplementation((table: string) => {
      if (table === "bookings") {
        return {
          update: vi.fn((payload: { metadata: Record<string, unknown> }) => {
            savedMeta = payload.metadata;
            return createQueryChain({ data: [{ id: BOOKING_ID }], error: null });
          }),
        };
      }
      if (table === "booking_events") {
        return { insert: vi.fn(async () => ({ error: null })) };
      }
      return createQueryChain({ data: null, error: null });
    });

    const result = await updateBookingNotes(
      makeActionCtx({ status: "in_progress", booking_progress_status: "session_started" }),
      { bookingId: BOOKING_ID, notes: "Extra warm compress" }
    );

    expect(result.success).toBe(true);
    expect((savedMeta as { customer_notes?: string } | null)?.customer_notes).toBe(
      "Extra warm compress"
    );
  });
});

describe("OPS01-D04 order_id server payment guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authGetUser.mockResolvedValue({ data: { user: { id: "auth-owner-1" } } });
    mocks.serverFrom.mockImplementation((table: string) => {
      if (table === "staff") {
        return createQueryChain({
          data: { id: CRM_STAFF_ID, branch_id: BRANCH_ID, system_role: "owner" },
          error: null,
        });
      }
      if (table === "bookings") {
        return createQueryChain({
          data: {
            order_id: ORDER_ID,
            branch_id: BRANCH_ID,
            status: "completed",
            booking_progress_status: "completed",
            session_completed_at: "2026-12-10T11:00:00Z",
            payment_method: "pay_on_site",
            payment_status: "unpaid",
            amount_paid: 0,
            payment_reference: null,
          },
          error: null,
        });
      }
      return createQueryChain({ data: null, error: null });
    });
  });

  it("blocks updateBookingPaymentAction and ownerUpdateBookingPaymentAction when booking has order_id", async () => {
    const managerRes = await updateBookingPaymentAction({
      bookingId: BOOKING_ID,
      paymentMethod: "cash",
      paymentStatus: "paid",
      amountPaid: 1000,
    });
    expect(managerRes.success).toBe(false);
    expect(managerRes.error).toContain("Order-backed");
    expect(mocks.recordBookingPaymentChange).not.toHaveBeenCalled();

    const ownerRes = await ownerUpdateBookingPaymentAction({
      bookingId: BOOKING_ID,
      paymentMethod: "cash",
      paymentStatus: "paid",
      amountPaid: 1000,
    });
    expect(ownerRes.success).toBe(false);
    expect(ownerRes.error).toContain("Order-backed");
    expect(mocks.recordBookingPaymentChange).not.toHaveBeenCalled();
  });
});

describe("OPS01-D05 session extension order_payable_items ledger synchronization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authGetUser.mockResolvedValue({ data: { user: { id: "auth-crm-1" } } });
    mocks.serverFrom.mockReturnValue(createQueryChain({ data: null, error: null }));
  });

  it("inserts surcharge row into order_payable_items for materialized orders (including repeat extensions) and rolls back on payable insert error", async () => {
    const insertedPayables: Array<Record<string, unknown>> = [];
    const orderUpdates: Array<Record<string, unknown>> = [];
    let shouldFailPayableInsert = false;

    mocks.adminFrom.mockImplementation((table: string) => {
      switch (table) {
        case "staff":
          return createQueryChain({
            data: {
              id: CRM_STAFF_ID,
              branch_id: BRANCH_ID,
              system_role: "crm",
              full_name: "Ana Therapist",
              nickname: null,
              is_active: true,
              staff_type: "therapist",
              tier: "senior",
              archived_at: null,
              merged_into_staff_id: null,
              metadata: null,
            },
            error: null,
          });
        case "staff_services":
          return createQueryChain({ data: [{ staff_id: STAFF_OLD, service_id: SERVICE_ID }], error: null });
        case "services":
          return createQueryChain({
            data: [
              {
                id: SERVICE_ID,
                name: "Massage",
                duration_minutes: 60,
                buffer_before: 0,
                buffer_after: 0,
                service_categories: { name: "Massage" },
              },
            ],
            error: null,
          });
        case "branch_services":
          return createQueryChain({ data: [{ service_id: SERVICE_ID, custom_duration_minutes: null }], error: null });
        case "staff_shift_checkins":
          return createQueryChain({ data: [], error: null });
        case "staff_schedules":
          return createQueryChain({ data: [], error: null });
        case "schedule_overrides":
          return createQueryChain({ data: [], error: null });
        case "bookings":
          return {
            select: vi.fn((cols: string) => {
              // previewSessionExtensionAction & commitSessionExtensionAction single-row select vs day schedule query
              if (cols.includes("session_due_at")) {
                return createQueryChain({
                  data: {
                    id: BOOKING_ID,
                    order_id: ORDER_ID,
                    branch_id: BRANCH_ID,
                    booking_date: "2099-12-20",
                    start_time: "14:00:00",
                    end_time: "15:00:00",
                    status: "in_progress",
                    booking_progress_status: "session_started",
                    staff_id: STAFF_OLD,
                    service_id: SERVICE_ID,
                    session_started_at: "2099-12-20T06:00:00.000Z",
                    session_due_at: "2099-12-20T07:00:00.000Z",
                    payment_status: "partial",
                    amount_paid: 500,
                    metadata: { duration_minutes: 60, price_paid: 1000 },
                    services: {
                      id: SERVICE_ID,
                      name: "Massage",
                      duration_minutes: 60,
                      price: 1000,
                      duration_policy: "extendable",
                    },
                    customers: { full_name: "Guest One" },
                  },
                  error: null,
                });
              }
              return createQueryChain({ data: [], error: null });
            }),
            update: vi.fn(() => createQueryChain({ data: [{ id: BOOKING_ID }], error: null })),
          };
        case "booking_orders":
          return {
            select: vi.fn(() =>
              createQueryChain({
                data: {
                  id: ORDER_ID,
                  metadata: { total_amount: 1000, subtotal_amount: 1000, payment_received: true },
                },
                error: null,
              })
            ),
            update: vi.fn((payload: Record<string, unknown>) => {
              orderUpdates.push(payload);
              return createQueryChain({ data: [{ id: ORDER_ID }], error: null });
            }),
          };
        case "order_payable_items":
          return {
            select: vi.fn(() =>
              createQueryChain({
                data: [
                  { id: "pi-2", sequence: 2 },
                  { id: "pi-1", sequence: 1 },
                ],
                error: null,
              })
            ),
            insert: vi.fn(async (payload: Record<string, unknown>) => {
              if (shouldFailPayableInsert) {
                return { error: { message: "constraint failure" } };
              }
              insertedPayables.push(payload);
              return { error: null };
            }),
          };
        default:
          return createQueryChain({ data: [], error: null });
      }
    });

    const okRes = await commitSessionExtensionAction({
      bookingId: BOOKING_ID,
      extraMinutes: 30,
    });
    expect(okRes.ok).toBe(true);
    expect(insertedPayables).toHaveLength(1);
    expect(insertedPayables[0]).toMatchObject({
      order_id: ORDER_ID,
      booking_id: BOOKING_ID,
      charge_type: "surcharge",
      amount: 500,
      currency: "PHP",
      sequence: 3,
      source_type: "service_continuation",
      created_by: CRM_STAFF_ID,
    });

    shouldFailPayableInsert = true;
    const failRes = await commitSessionExtensionAction({
      bookingId: BOOKING_ID,
      extraMinutes: 30,
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.message).toContain("order payables");
    expect(orderUpdates.at(-1)?.metadata).toEqual({
      total_amount: 1000,
      subtotal_amount: 1000,
      payment_received: true,
    });
  });
});

describe("OPS01-D14 assignTherapistsForOrder index-0 preference isolation & OPS01-D16e", () => {
  it("prioritizes preferredStaffId only for attendee index 0", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(
      new URL("../../../src/lib/engine/availability.ts", import.meta.url),
      "utf8"
    );
    expect(src).toContain("attendees.map(async (attendee, idx) =>");
    expect(src).toContain("if (idx === 0 && preferredStaffId && staffIds.includes(preferredStaffId))");
  });

  it("OPS01-D16e: includes crm-cash-flow in legacyBookingModules('crm')", () => {
    expect(legacyBookingModules("crm")).toContain("crm-cash-flow");
  });
});

describe("OPS01-D01 getAvailableSlotsMulti slot & room self-exclusion", () => {
  const SERVICE_2_ID = "550e8400-e29b-41d4-a716-446655440021";
  const OTHER_BOOKING_ID = "550e8400-e29b-41d4-a716-446655440031";

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.validateBranchServiceEligibility.mockResolvedValue({ ok: true });
    mocks.getActiveAssistanceAssignmentsForBranchDate.mockResolvedValue([]);
  });

  function setupSlotAdminMocks() {
    mocks.adminRpc.mockResolvedValue({
      data: [
        {
          staff_id: STAFF_OLD,
          staff_name: "Ana Therapist",
          staff_tier: "senior",
          slot_time: "14:00:00",
          available: false,
        },
        {
          staff_id: STAFF_OLD,
          staff_name: "Ana Therapist",
          staff_tier: "senior",
          slot_time: "16:00:00",
          available: false,
        },
      ],
      error: null,
    });

    mocks.adminFrom.mockImplementation((table: string) => {
      switch (table) {
        case "services":
          return createQueryChain({
            data: [
              {
                id: SERVICE_ID,
                name: "Massage",
                duration_minutes: 60,
                buffer_before: 0,
                buffer_after: 0,
                service_categories: { name: "Massage" },
              },
              {
                id: SERVICE_2_ID,
                name: "Add-on",
                duration_minutes: 30,
                buffer_before: 0,
                buffer_after: 0,
                service_categories: { name: "Massage" },
              },
            ],
            error: null,
          });
        case "branch_services":
        case "schedule_overrides":
        case "room_turnovers":
        case "blocked_times":
          return createQueryChain({ data: [], error: null });
        case "staff":
          return createQueryChain({
            data: [
              {
                id: STAFF_OLD,
                full_name: "Ana Therapist",
                branch_id: BRANCH_ID,
                is_active: true,
                staff_type: "therapist",
                system_role: "staff",
                archived_at: null,
                merged_into_staff_id: null,
                metadata: null,
              },
            ],
            error: null,
          });
        case "staff_services":
          return createQueryChain({
            data: [
              { staff_id: STAFF_OLD, service_id: SERVICE_ID },
              { staff_id: STAFF_OLD, service_id: SERVICE_2_ID },
            ],
            error: null,
          });
        case "staff_schedules":
          return createQueryChain({
            data: [
              {
                id: "sched-1",
                staff_id: STAFF_OLD,
                shift_type: "regular",
                start_time: "09:00:00",
                end_time: "19:00:00",
                is_active: true,
                window_order: 1,
                ends_next_day: false,
              },
            ],
            error: null,
          });
        case "branch_resources":
          return createQueryChain({
            data: [{ id: ROOM_OLD, capacity: 1 }],
            error: null,
          });
        case "branch_booking_rules":
          return createQueryChain({ data: { travel_buffer_mins: 30 }, error: null });
        case "scheduling_rules":
          return createQueryChain({
            data: { home_service_travel_buffer_minutes: 30, room_reset_buffer_minutes: 0 },
            error: null,
          });
        case "bookings":
          return createQueryChain({
            data: [
              {
                id: BOOKING_ID,
                staff_id: STAFF_OLD,
                resource_id: ROOM_OLD,
                start_time: "14:00:00",
                end_time: "15:00:00",
                status: "confirmed",
                hold_expires_at: null,
                delivery_type: "in_spa",
                travel_buffer_mins: null,
                session_due_at: null,
                metadata: null,
              },
              {
                id: OTHER_BOOKING_ID,
                staff_id: STAFF_OLD,
                resource_id: ROOM_OLD,
                start_time: "16:00:00",
                end_time: "17:00:00",
                status: "confirmed",
                hold_expires_at: null,
                delivery_type: "in_spa",
                travel_buffer_mins: null,
                session_due_at: null,
                metadata: null,
              },
            ],
            error: null,
          });
        default:
          return createQueryChain({ data: [], error: null });
      }
    });
  }

  it("unblocks slots occupied solely by excludeBookingId for single-service and preserves other conflicts", async () => {
    setupSlotAdminMocks();

    const withoutExclude = await getAvailableSlotsMulti({
      branchId: BRANCH_ID,
      serviceIds: [SERVICE_ID],
      date: "2099-12-20",
      deliveryMode: "in_spa",
    });
    expect(withoutExclude.find((s) => s.slot_time === "14:00:00")?.available).toBe(false);
    expect(withoutExclude.find((s) => s.slot_time === "16:00:00")?.available).toBe(false);

    const withExclude = await getAvailableSlotsMulti({
      branchId: BRANCH_ID,
      serviceIds: [SERVICE_ID],
      date: "2099-12-20",
      deliveryMode: "in_spa",
      excludeBookingId: BOOKING_ID,
    });
    expect(withExclude.find((s) => s.slot_time === "14:00:00")?.available).toBe(true);
    expect(withExclude.find((s) => s.slot_time === "16:00:00")?.available).toBe(false);
  });

  it("unblocks slots occupied solely by excludeBookingId for multi-service combined windows", async () => {
    setupSlotAdminMocks();

    const withExclude = await getAvailableSlotsMulti({
      branchId: BRANCH_ID,
      serviceIds: [SERVICE_ID, SERVICE_2_ID],
      date: "2099-12-20",
      deliveryMode: "in_spa",
      excludeBookingId: BOOKING_ID,
    });
    expect(withExclude.find((s) => s.slot_time === "14:00:00")?.available).toBe(true);
    expect(withExclude.find((s) => s.slot_time === "16:00:00")?.available).toBe(false);
  });
});
