import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  createNotification: vi.fn(),
  resolveNotificationsForEntity: vi.fn(),
  logError: vi.fn(),
  revalidateOperationalBookingSurfaces: vi.fn(),
  isDevAuthBypassEnabled: vi.fn(() => false),
  recordBookingPaymentChange: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/dev-bypass", () => ({
  isDevAuthBypassEnabled: mocks.isDevAuthBypassEnabled,
  getDevBypassLayoutStaff: vi.fn(),
}));
vi.mock("@/lib/notifications/create", () => ({
  createNotification: mocks.createNotification,
  resolveNotificationsForEntity: mocks.resolveNotificationsForEntity,
}));
vi.mock("@/lib/notifications/notification-targets", () => ({
  getNotificationTargetPath: () => "/staff-portal",
}));
vi.mock("@/lib/bookings/revalidate-booking-surfaces", () => ({
  revalidateOperationalBookingSurfaces: mocks.revalidateOperationalBookingSurfaces,
}));
vi.mock("@/lib/bookings/payment-transaction", () => ({
  recordBookingPaymentChange: mocks.recordBookingPaymentChange,
}));
vi.mock("@/lib/bookings/staff-schedule-exception-signals", () => ({
  resolveStaffScheduleExceptionSignals: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({
  logError: mocks.logError,
  logBusinessEvent: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  markBookingConfirmedAction,
  recordBookingFollowupAction,
} from "@/app/(dashboard)/crm/bookings/actions";

const BOOKING_ID = "1ea3ce31-6ead-49e0-9ff4-43501d5cf20d";
const BRANCH_ID = "20a30d2a-2899-48c8-b643-c12ce26715f1";
const OTHER_BRANCH_ID = "e9f18631-858d-44e5-9985-ddd7e31f3e31";
const STAFF_ID = "3e7a6a0a-6cf1-4621-97ce-f7a63fde00f2";
const AUTH_USER_ID = "ac927cb1-8687-4da6-a4ac-9c3d58f42d80";

type QueryResult = { data: unknown; error: unknown };

function queryBuilder({
  maybeSingle = { data: null, error: null },
  awaited = { data: null, error: null },
}: {
  maybeSingle?: QueryResult;
  awaited?: QueryResult;
} = {}) {
  const builder: Record<string, unknown> = {};
  for (const method of ["eq", "neq", "not", "order", "limit"]) {
    builder[method] = vi.fn(() => builder);
  }
  builder.select = vi.fn(() => builder);
  builder.update = vi.fn(() => builder);
  builder.insert = vi.fn(() => builder);
  builder.maybeSingle = vi.fn(async () => maybeSingle);
  builder.single = vi.fn(async () => maybeSingle);
  builder.then = (
    onFulfilled: (value: QueryResult) => unknown,
    onRejected?: (reason: unknown) => unknown
  ) => Promise.resolve(awaited).then(onFulfilled, onRejected);
  return builder as {
    select: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    insert: ReturnType<typeof vi.fn>;
    maybeSingle: ReturnType<typeof vi.fn>;
    [key: string]: unknown;
  };
}

type SetupOptions = {
  staffData?: Record<string, unknown> | null;
  authUserId?: string | null;
  baseData?: Record<string, unknown> | null;
  baseError?: unknown;
  details?: Record<string, unknown> | null;
  diagnostic?: Record<string, unknown> | null;
  paymentStatus?: string;
  updateError?: unknown;
  confirmRpcResult?: QueryResult;
};

function setup(options: SetupOptions = {}) {
  const defaultBooking = {
    id: BOOKING_ID,
    order_id: null,
    branch_id: BRANCH_ID,
    customer_id: null,
    service_id: null,
    booking_date: "2026-07-14",
    start_time: "10:00:00",
    end_time: "11:00:00",
    type: "online",
    delivery_type: "in_spa",
    staff_id: STAFF_ID,
    driver_id: null,
    payment_status: options.paymentStatus ?? "paid",
    status: "pending",
    booking_progress_status: "not_started",
    checked_in_at: null,
    session_started_at: null,
    resource_id: null,
    metadata: {},
  };

  // The authenticated booking lookup owns the operational row.
  // Explicit null still represents a missing or RLS-hidden booking.
  const baseData =
    options.baseData === null || options.details === null
      ? null
      : {
          ...defaultBooking,
          ...options.details,
          ...options.baseData,
        };

  const staffQuery = queryBuilder({
    maybeSingle: {
      data:
        options.staffData === undefined
          ? { id: STAFF_ID, branch_id: BRANCH_ID, system_role: "crm" }
          : options.staffData,
      error: null,
    },
  });
  const baseQuery = queryBuilder({
    maybeSingle: { data: baseData, error: options.baseError ?? null },
  });
  const client = {
    auth: {
      getUser: vi.fn(async () => ({
        data: {
          user: options.authUserId === null ? null : { id: options.authUserId ?? AUTH_USER_ID },
        },
      })),
    },
    from: vi.fn((table: string) => (table === "staff" ? staffQuery : baseQuery)),
  };

  const detailsQuery = queryBuilder({ maybeSingle: { data: baseData, error: null } });
  const diagnosticQuery = queryBuilder({
    maybeSingle: { data: options.diagnostic ?? null, error: null },
  });
  const updateQuery = queryBuilder({
    awaited: options.updateError
      ? { data: null, error: options.updateError }
      : { data: [{ id: BOOKING_ID }], error: null },
  });
  const eventQuery = queryBuilder({ maybeSingle: { data: null, error: null } });
  const admin = {
    rpc: vi.fn(
      async () =>
        options.confirmRpcResult ?? {
          data: { ok: true, changed_ids: [BOOKING_ID] },
          error: null,
        }
    ),
    from: vi.fn((table: string) => {
      if (table === "booking_events") return eventQuery;
      if (table !== "bookings") return queryBuilder();
      // Route by operation rather than obsolete query order.
      return {
        select: baseData ? detailsQuery.select : diagnosticQuery.select,
        update: updateQuery.update,
      };
    }),
  };

  mocks.createClient.mockResolvedValue(client);
  mocks.createAdminClient.mockReturnValue(admin);
  return { baseQuery, detailsQuery, diagnosticQuery, updateQuery, eventQuery, client, admin };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isDevAuthBypassEnabled.mockReturnValue(false);
  mocks.createNotification.mockResolvedValue(undefined);
  mocks.resolveNotificationsForEntity.mockResolvedValue(undefined);
});

afterEach(() => vi.restoreAllMocks());

describe("CRM booking action identifier and lookup boundary", () => {
  it("requires an authenticated real CRM staff member for confirmation", async () => {
    const unauthenticated = setup({ authUserId: null });
    expect(await markBookingConfirmedAction({ bookingId: BOOKING_ID })).toEqual({
      success: false,
      error: "Unauthorized",
    });
    expect(unauthenticated.admin.rpc).not.toHaveBeenCalled();

    vi.clearAllMocks();
    const noStaff = setup({ staffData: null });
    mocks.isDevAuthBypassEnabled.mockReturnValue(true);
    expect(await markBookingConfirmedAction({ bookingId: BOOKING_ID })).toEqual({
      success: false,
      error: "Unauthorized",
    });
    expect(noStaff.admin.rpc).not.toHaveBeenCalled();
  });

  it("rejects undefined and malformed booking identifiers before querying", async () => {
    // Auth runs before domain validation: getCrmActionsContext() calls createClient() before
    // confirmCrmBooking() validates the booking ID. Provide a valid CRM context so that
    // execution reaches the Zod validation layer, then assert the validation error.
    const staffQuery = queryBuilder({
      maybeSingle: {
        data: { id: STAFF_ID, branch_id: BRANCH_ID, system_role: "crm" },
        error: null,
      },
    });
    const client = {
      auth: { getUser: vi.fn(async () => ({ data: { user: { id: AUTH_USER_ID } } })) },
      from: vi.fn(() => staffQuery),
    };
    mocks.createClient.mockResolvedValue(client);

    expect(await markBookingConfirmedAction({ bookingId: undefined })).toEqual({
      success: false,
      error: "Invalid booking identifier.",
    });
    expect(await markBookingConfirmedAction({ bookingId: "BOOK-1042" })).toEqual({
      success: false,
      error: "Invalid booking identifier.",
    });
    // createClient is called to authenticate the actor before validation runs
    expect(mocks.createClient).toHaveBeenCalled();
  });

  it("loads the authoritative operational booking row through the authenticated client", async () => {
    const { baseQuery, updateQuery } = setup();
    const result = await markBookingConfirmedAction({ bookingId: BOOKING_ID });

    expect(result).toEqual({
      success: true,
      bookingId: BOOKING_ID,
      bookingDate: "2026-07-14",
      deliveryType: "in_spa",
    });
    expect(baseQuery.select).toHaveBeenCalledWith(
      "id, order_id, branch_id, customer_id, service_id, booking_date, start_time, end_time, type, delivery_type, staff_id, driver_id, status, payment_status, booking_progress_status, checked_in_at, session_started_at, resource_id, metadata"
    );
    expect(baseQuery.eq).toHaveBeenCalledWith("id", BOOKING_ID);
    expect(updateQuery.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "confirmed" })
    );
  });

  it("confirms a pending online order through one privileged sibling-line operation", async () => {
    const { admin, updateQuery } = setup({
      details: {
        id: BOOKING_ID,
        order_id: "8e401bdc-ff22-4c60-855c-c1922e99ddff",
        branch_id: BRANCH_ID,
        customer_id: null,
        service_id: null,
        booking_date: "2026-07-14",
        start_time: "10:00:00",
        end_time: "11:00:00",
        type: "online",
        delivery_type: "home_service",
        staff_id: STAFF_ID,
        driver_id: null,
        payment_status: "unpaid",
        status: "pending_crm_confirmation",
        booking_progress_status: "not_started",
        checked_in_at: null,
        session_started_at: null,
        resource_id: null,
        metadata: {},
      },
    });

    expect(await markBookingConfirmedAction({ bookingId: BOOKING_ID })).toEqual({
      success: true,
      bookingId: BOOKING_ID,
      bookingDate: "2026-07-14",
      deliveryType: "home_service",
    });
    expect(admin.rpc).toHaveBeenCalledTimes(1);
    expect(admin.rpc).toHaveBeenCalledWith("confirm_online_booking_order_atomic", {
      p_booking_id: BOOKING_ID,
      p_branch_id: BRANCH_ID,
    });
    expect(updateQuery.update).not.toHaveBeenCalled();
    expect(mocks.recordBookingPaymentChange).not.toHaveBeenCalled();
  });

  it("treats a replayed online confirmation as success without line updates", async () => {
    const { admin, updateQuery } = setup({
      details: {
        id: BOOKING_ID,
        order_id: "8e401bdc-ff22-4c60-855c-c1922e99ddff",
        branch_id: BRANCH_ID,
        type: "online",
        delivery_type: "in_spa",
        status: "confirmed",
        booking_progress_status: "not_started",
      },
      confirmRpcResult: { data: { ok: true, changed_ids: [] }, error: null },
    });

    expect(await markBookingConfirmedAction({ bookingId: BOOKING_ID })).toEqual({
      success: true,
      bookingId: BOOKING_ID,
      bookingDate: "2026-07-14",
      deliveryType: "in_spa",
    });
    expect(admin.rpc).toHaveBeenCalledTimes(1);
    expect(updateQuery.update).not.toHaveBeenCalled();
  });

  it("returns a branch-access error instead of Booking not found", async () => {
    setup({ baseData: null, diagnostic: { id: BOOKING_ID, branch_id: OTHER_BRANCH_ID } });
    const result = await markBookingConfirmedAction({ bookingId: BOOKING_ID });

    expect(result).toEqual({
      success: false,
      code: "booking_wrong_branch",
      error: "Booking belongs to another branch.",
    });
    expect(result.error).not.toContain("not found");
  });

  it("distinguishes RLS permission denial, missing rows, and database failures", async () => {
    setup({ baseData: null, diagnostic: { id: BOOKING_ID, branch_id: BRANCH_ID } });
    expect(await markBookingConfirmedAction({ bookingId: BOOKING_ID })).toEqual({
      success: false,
      code: "booking_permission_denied",
      error: "You do not have permission to access this booking.",
    });

    vi.clearAllMocks();
    setup({ baseData: null, diagnostic: null });
    expect(await markBookingConfirmedAction({ bookingId: BOOKING_ID })).toEqual({
      success: false,
      code: "booking_missing",
      error: "Booking does not exist.",
    });

    vi.clearAllMocks();
    setup({ baseError: { code: "PGRST500", message: "database unavailable" } });
    expect(await markBookingConfirmedAction({ bookingId: BOOKING_ID })).toEqual({
      success: false,
      code: "booking_load_failed",
      error: "Booking could not be loaded. Please try again.",
    });
  });
});

describe("CRM direct follow-up and cancellation actions", () => {
  it("records no-answer metadata with actor and timestamp without changing status", async () => {
    const { updateQuery, eventQuery } = setup();
    const result = await recordBookingFollowupAction({
      bookingId: BOOKING_ID,
      result: "no_answer",
    });

    expect(result).toEqual({ success: true });
    const update = updateQuery.update.mock.calls[0]?.[0] as {
      status: string;
      metadata: { crm_followup: { result: string; updated_at: string; updated_by: string } };
    };
    expect(update.status).toBe("pending");
    expect(update.metadata.crm_followup.result).toBe("no_answer");
    expect(update.metadata.crm_followup.updated_by).toBe(STAFF_ID);
    expect(Number.isNaN(Date.parse(update.metadata.crm_followup.updated_at))).toBe(false);
    expect(eventQuery.insert).toHaveBeenCalled();
  });

  it("keeps confirm-later in the existing pending state", async () => {
    const { updateQuery } = setup();
    const result = await recordBookingFollowupAction({
      bookingId: BOOKING_ID,
      result: "confirm_later",
    });

    expect(result).toEqual({ success: true });
    expect(updateQuery.update).toHaveBeenCalledWith(expect.objectContaining({ status: "pending" }));
  });

  it("records not-arrived as a follow-up observation without closing the booking", async () => {
    const { updateQuery, eventQuery } = setup();
    const result = await recordBookingFollowupAction({
      bookingId: BOOKING_ID,
      result: "not_arrived",
      note: "Customer not yet arrived for scheduled service.",
    });

    expect(result).toEqual({ success: true });
    expect(updateQuery.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "pending",
        metadata: expect.objectContaining({
          crm_followup: expect.objectContaining({ result: "not_arrived" }),
        }),
      })
    );
    expect(eventQuery.insert).toHaveBeenCalled();
  });

  it("blocks already-cancelled and completed bookings", async () => {
    setup({
      baseData: {
        id: BOOKING_ID,
        branch_id: BRANCH_ID,
        status: "cancelled",
        booking_progress_status: "not_started",
        customer_id: null,
      },
      details: {
        id: BOOKING_ID,
        branch_id: BRANCH_ID,
        customer_id: null,
        service_id: null,
        booking_date: "2026-07-14",
        start_time: "10:00:00",
        end_time: "11:00:00",
        type: "online",
        delivery_type: "in_spa",
        staff_id: null,
        driver_id: null,
        status: "cancelled",
        booking_progress_status: "not_started",
        checked_in_at: null,
        session_started_at: null,
        resource_id: null,
        metadata: {},
      },
    });
    expect(
      await recordBookingFollowupAction({
        bookingId: BOOKING_ID,
        result: "cancel",
        note: "Legacy reason",
      })
    ).toEqual({
      success: false,
      error: "Booking is already cancelled.",
    });

    vi.clearAllMocks();
    setup({
      baseData: {
        id: BOOKING_ID,
        branch_id: BRANCH_ID,
        status: "completed",
        booking_progress_status: "completed",
        customer_id: null,
      },
      details: {
        id: BOOKING_ID,
        branch_id: BRANCH_ID,
        customer_id: null,
        service_id: null,
        booking_date: "2026-07-14",
        start_time: "10:00:00",
        end_time: "11:00:00",
        type: "online",
        delivery_type: "in_spa",
        staff_id: null,
        driver_id: null,
        status: "completed",
        booking_progress_status: "completed",
        checked_in_at: null,
        session_started_at: null,
        resource_id: null,
        metadata: {},
      },
    });
    expect(
      await recordBookingFollowupAction({
        bookingId: BOOKING_ID,
        result: "cancel",
        note: "Legacy reason",
      })
    ).toEqual({
      success: false,
      error: "Completed bookings cannot be cancelled.",
    });
  });

  it("returns specific wrong-branch and missing-booking cancellation errors", async () => {
    setup({ baseData: null, diagnostic: { id: BOOKING_ID, branch_id: OTHER_BRANCH_ID } });
    expect(
      await recordBookingFollowupAction({
        bookingId: BOOKING_ID,
        result: "cancel",
        note: "Legacy reason",
      })
    ).toEqual({
      success: false,
      code: "booking_wrong_branch",
      error: "Booking belongs to another branch.",
    });

    vi.clearAllMocks();
    setup({ baseData: null, diagnostic: null });
    expect(
      await recordBookingFollowupAction({
        bookingId: BOOKING_ID,
        result: "cancel",
        note: "Legacy reason",
      })
    ).toEqual({
      success: false,
      code: "booking_missing",
      error: "Booking does not exist.",
    });
  });

  it("records a structured cancellation reason, note, event, and staff notification", async () => {
    const { updateQuery } = setup();
    const result = await recordBookingFollowupAction({
      bookingId: BOOKING_ID,
      result: "cancel",
      cancellationReason: "scheduling_conflict",
      note: "Customer requested another date.",
    });

    expect(result).toEqual({ success: true });
    const update = updateQuery.update.mock.calls[0]?.[0] as {
      status: string;
      metadata: { cancellation: { reason: string; note: string; cancelled_by: string } };
    };
    expect(update.status).toBe("cancelled");
    expect(update.metadata.cancellation).toEqual(
      expect.objectContaining({
        reason: "Scheduling conflict",
        note: "Customer requested another date.",
        cancelled_by: STAFF_ID,
      })
    );
    expect(mocks.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: BOOKING_ID,
        recipientStaffId: STAFF_ID,
        type: "booking_cancelled",
      })
    );
  });

  it("does not alert assigned staff when an unpaid booking is cancelled", async () => {
    setup({ paymentStatus: "pending" });

    await expect(
      recordBookingFollowupAction({
        bookingId: BOOKING_ID,
        result: "cancel",
        cancellationReason: "scheduling_conflict",
      })
    ).resolves.toEqual({ success: true });

    expect(mocks.createNotification).not.toHaveBeenCalled();
  });

  it("returns update failures without misreporting the booking as missing", async () => {
    setup({ updateError: { code: "23514", message: "constraint failed" } });
    const result = await recordBookingFollowupAction({
      bookingId: BOOKING_ID,
      result: "no_answer",
    });

    expect(result).toEqual({ success: false, error: "Booking update failed. Please try again." });
    expect(result.error).not.toContain("not found");
  });
});
