import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    throw new Error("Unexpected database access in waitlist unit test");
  },
}));

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  createBooking: vi.fn(),
  revalidatePath: vi.fn(),
  resolveNotifications: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));

vi.mock("@/lib/actions/inhouse-booking", () => ({
  createInhouseBookingMultiAction: mocks.createBooking,
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock("@/lib/notifications/create", () => ({
  resolveNotificationsForEntity: mocks.resolveNotifications,
}));

vi.mock("@/lib/dev-bypass", () => ({
  isDevAuthBypassEnabled: () => false,
  getDevBypassLayoutStaff: vi.fn(),
}));

import { convertWaitlistToBookingSlotAction } from "@/app/(dashboard)/crm/waitlist/actions";

const branchId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const waitlistId = "11111111-1111-4111-8111-111111111111";
const bookingId = "22222222-2222-4222-8222-222222222222";
const serviceId = "33333333-3333-4333-8333-333333333333";

const input = {
  waitlistId,
  serviceId,
  date: "2026-12-15",
  startTime: "14:00:00",
};

const makeRequest = () => ({
  id: waitlistId,
  customer_name: "Test Customer",
  customer_phone: "09123456789",
  customer_email: null,
  service_id: serviceId,
  visit_type: "in_spa",
  notes: null,
  status: "waiting",
  converted_to_booking_id: null as string | null,
});

let request: ReturnType<typeof makeRequest> | null;
let readError: { message: string } | null;
let updateError: { message: string } | null;
let updatedRows: Array<{ id: string }>;
let authorized: boolean;

beforeEach(() => {
  vi.resetAllMocks();

  request = makeRequest();
  readError = null;
  updateError = null;
  updatedRows = [{ id: waitlistId }];
  authorized = true;

  mocks.createBooking.mockResolvedValue({
    ok: true,
    bookingId,
  });

  const staffQuery = {
    select: () => staffQuery,
    eq: () => staffQuery,
    maybeSingle: async () => ({
      data: {
        id: "csr-1",
        branch_id: branchId,
        system_role: "crm",
      },
      error: null,
    }),
  };

  const readQuery = {
    eq: vi.fn(() => readQuery),
    maybeSingle: async () => ({
      data: request,
      error: readError,
    }),
  };

  const updateQuery = {
    eq: vi.fn(() => updateQuery),
    select: async () => ({
      data: updatedRows,
      error: updateError,
    }),
  };

  mocks.update.mockReturnValue(updateQuery);

  mocks.createClient.mockResolvedValue({
    auth: {
      getUser: async () => ({
        data: {
          user: authorized ? { id: "auth-csr-1" } : null,
        },
      }),
    },
    from: (table: string) => {
      if (table === "staff") return staffQuery;

      if (table === "waitlist_requests") {
        return {
          select: () => readQuery,
          update: mocks.update,
        };
      }

      throw new Error("Unexpected table: " + table);
    },
  });
});

describe("Waitlist conversion integrity", () => {
  it("uses the same booking key for simultaneous conversion attempts", async () => {
    const bookingModule = await import("@/lib/actions/inhouse-booking");

    expect(bookingModule.createInhouseBookingMultiAction).toBe(mocks.createBooking);

    expect(vi.isMockFunction(bookingModule.createInhouseBookingMultiAction)).toBe(true);

    let markFirstEntered!: () => void;
    let releaseFirst!: () => void;

    const firstEntered = new Promise<void>((resolve) => {
      markFirstEntered = resolve;
    });

    const firstPending = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    mocks.createBooking.mockImplementationOnce(async () => {
      markFirstEntered();
      await firstPending;

      return {
        ok: true,
        bookingId,
      };
    });

    const firstAttempt = convertWaitlistToBookingSlotAction(input);

    try {
      await Promise.race([
        firstEntered,
        firstAttempt.then(() => {
          throw new Error("First conversion finished before reaching the mocked booking boundary");
        }),
      ]);

      const secondResult = await convertWaitlistToBookingSlotAction({
        ...input,
        startTime: "15:00:00",
      });

      expect(secondResult.ok).toBe(true);
    } finally {
      releaseFirst();
    }

    expect((await firstAttempt).ok).toBe(true);

    expect(mocks.createBooking).toHaveBeenCalledTimes(2);

    const first = mocks.createBooking.mock.calls[0]?.[0];
    const second = mocks.createBooking.mock.calls[1]?.[0];

    expect(first.idempotencyKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );

    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.startTime).not.toBe(first.startTime);
  });

  it("uses a different booking key for another waitlist request", async () => {
    await convertWaitlistToBookingSlotAction(input);

    const first = mocks.createBooking.mock.calls[0]?.[0];

    const otherId = "44444444-4444-4444-8444-444444444444";

    request = {
      ...makeRequest(),
      id: otherId,
    };

    await convertWaitlistToBookingSlotAction({
      ...input,
      waitlistId: otherId,
    });

    const second = mocks.createBooking.mock.calls[1]?.[0];

    expect(first.idempotencyKey).toBeTruthy();
    expect(second.idempotencyKey).toBeTruthy();
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it("retains the same booking key after an unconfirmed waitlist update", async () => {
    updateError = { message: "Update failed" };

    const firstResult = await convertWaitlistToBookingSlotAction(input);

    expect(firstResult.ok).toBe(false);
    expect(firstResult.bookingId).toBe(bookingId);

    const first = mocks.createBooking.mock.calls[0]?.[0];

    updateError = null;

    await convertWaitlistToBookingSlotAction(input);

    const second = mocks.createBooking.mock.calls[1]?.[0];

    expect(first.idempotencyKey).toBeTruthy();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });

  it("preserves the existing home-service conversion payload", async () => {
    request!.visit_type = "home_service";

    await convertWaitlistToBookingSlotAction(input);

    const payload = mocks.createBooking.mock.calls[0]?.[0];

    expect(payload.deliveryType).toBe("home_service");
    expect(payload).not.toHaveProperty("idempotencyKey");
  });

  it("confirms successful booking and waitlist linkage", async () => {
    const result = await convertWaitlistToBookingSlotAction(input);

    expect(result.ok).toBe(true);
    expect(result.bookingId).toBe(bookingId);

    expect(mocks.createBooking).toHaveBeenCalledOnce();

    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "converted",
        converted_to_booking_id: bookingId,
      })
    );
  });

  it.each(["expired", "cancelled", "converted"])(
    "rejects an inactive %s request",
    async (status) => {
      request!.status = status;

      const result = await convertWaitlistToBookingSlotAction(input);

      expect(result.ok).toBe(false);
      expect(mocks.createBooking).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    }
  );

  it("does not recreate an already linked booking", async () => {
    request!.converted_to_booking_id = bookingId;

    const result = await convertWaitlistToBookingSlotAction(input);

    expect(result.ok).toBe(false);
    expect(result.bookingId).toBe(bookingId);
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });

  it("rejects unauthorized callers", async () => {
    authorized = false;

    const result = await convertWaitlistToBookingSlotAction(input);

    expect(result.ok).toBe(false);
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });

  it("does not create a booking when waitlist lookup fails", async () => {
    readError = { message: "Database unavailable" };

    const result = await convertWaitlistToBookingSlotAction(input);

    expect(result.ok).toBe(false);
    expect(mocks.createBooking).not.toHaveBeenCalled();
  });

  it("does not convert the waitlist when booking creation fails", async () => {
    mocks.createBooking.mockResolvedValue({
      ok: false,
      message: "No therapist available.",
    });

    const result = await convertWaitlistToBookingSlotAction(input);

    expect(result.ok).toBe(false);
    expect(result.message).toBe("No therapist available.");
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("reports partial success when waitlist update fails", async () => {
    updateError = { message: "Update failed" };

    const result = await convertWaitlistToBookingSlotAction(input);

    expect(result.ok).toBe(false);
    expect(result.bookingId).toBe(bookingId);
    expect(result.message).toContain("Booking saved");
    expect(result.message).toContain("Do not create another booking");
    expect(mocks.createBooking).toHaveBeenCalledOnce();
  });

  it("reports partial success when zero waitlist rows are updated", async () => {
    updatedRows = [];

    const result = await convertWaitlistToBookingSlotAction(input);

    expect(result.ok).toBe(false);
    expect(result.bookingId).toBe(bookingId);
    expect(result.message).toContain("Booking saved");
  });

  it("reports partial success when reconciliation throws", async () => {
    mocks.update.mockImplementation(() => {
      throw new Error("Interrupted connection");
    });

    const result = await convertWaitlistToBookingSlotAction(input);

    expect(result.ok).toBe(false);
    expect(result.bookingId).toBe(bookingId);
    expect(result.message).toContain("Booking saved");
  });
});
