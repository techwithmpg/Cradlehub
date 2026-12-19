import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/booking/available-slots/route";
import { ServiceLineQuoteError } from "@/lib/services/service-line-quote";

const mocks = vi.hoisted(() => ({
  getAvailableSlots: vi.fn(),
  getAvailableSlotsMulti: vi.fn(),
  getAvailableSlotsForOrder: vi.fn(),
  validateEligibility: vi.fn(),
  resolveAttendees: vi.fn(),
  resolveSingle: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/engine/availability", () => ({
  getAvailableSlots: mocks.getAvailableSlots,
  getAvailableSlotsMulti: mocks.getAvailableSlotsMulti,
  getAvailableSlotsForOrder: mocks.getAvailableSlotsForOrder,
}));
vi.mock("@/lib/services/service-catalog", () => ({
  validateBranchServiceEligibility: mocks.validateEligibility,
}));
vi.mock("@/lib/services/resolve-booking-line-quotes", () => ({
  resolveBookingLineQuotesForAttendees: mocks.resolveAttendees,
}));
vi.mock("@/lib/services/resolve-service-line-quote", () => ({
  resolveServiceLineQuote: mocks.resolveSingle,
}));
vi.mock("@/lib/logger", () => ({ logError: mocks.logError }));

const branchId = "11111111-1111-4111-8111-111111111111";
const serviceA = "22222222-2222-4222-8222-222222222222";
const serviceB = "33333333-3333-4333-8333-333333333333";

function request(query: Record<string, string>) {
  return new NextRequest(`http://localhost/api/booking/available-slots?${new URLSearchParams(query)}`);
}

describe("available slots quote batching", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAvailableSlots.mockResolvedValue([]);
    mocks.getAvailableSlotsMulti.mockResolvedValue([]);
    mocks.getAvailableSlotsForOrder.mockResolvedValue([]);
    mocks.validateEligibility.mockResolvedValue({ ok: true });
    mocks.resolveAttendees.mockImplementation(async ({ attendees }: {
      attendees: Array<{ serviceIds: string[] }>;
    }) => attendees.map((attendee) => attendee.serviceIds.map((serviceId) => ({
      serviceId,
      selectedDurationMinutes: serviceId === serviceA ? 90 : 60,
    }))));
  });

  it("resolves every attendee with one batch before order availability", async () => {
    const response = await GET(request({
      branchId,
      date: "2026-12-20",
      attendees: JSON.stringify([
        { id: "guest-1", serviceIds: [serviceA] },
        { id: "guest-2", serviceIds: [serviceA, serviceB] },
      ]),
    }));

    expect(response.status).toBe(200);
    expect(mocks.resolveAttendees).toHaveBeenCalledTimes(1);
    expect(mocks.validateEligibility).not.toHaveBeenCalled();
    expect(mocks.getAvailableSlotsForOrder).toHaveBeenCalledWith(expect.objectContaining({
      attendees: [
        { id: "guest-1", serviceIds: [serviceA], selectedDurationMinutes: [90] },
        { id: "guest-2", serviceIds: [serviceA, serviceB], selectedDurationMinutes: [90, 60] },
      ],
    }));
  });

  it("retains the order service_ineligible HTTP response", async () => {
    mocks.resolveAttendees.mockRejectedValue(new ServiceLineQuoteError("SERVICE_INELIGIBLE"));
    const response = await GET(request({
      branchId,
      date: "2026-12-20",
      attendees: JSON.stringify([{ serviceIds: [serviceA] }]),
    }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ reason: { code: "service_ineligible" } });
    expect(mocks.getAvailableSlotsForOrder).not.toHaveBeenCalled();
  });

  it("uses the same batch without a duplicate eligibility call for multiple services", async () => {
    const response = await GET(request({
      branchId,
      date: "2026-12-20",
      serviceIds: `${serviceA},${serviceB}`,
    }));
    expect(response.status).toBe(200);
    expect(mocks.resolveAttendees).toHaveBeenCalledTimes(1);
    expect(mocks.validateEligibility).not.toHaveBeenCalled();
    expect(mocks.getAvailableSlotsMulti).toHaveBeenCalledWith(expect.objectContaining({
      selectedDurationMinutes: [90, 60],
    }));
  });

  it("does not add a quote read to a default-duration single-service lookup", async () => {
    const response = await GET(request({
      branchId,
      date: "2026-12-20",
      serviceId: serviceA,
    }));
    expect(response.status).toBe(200);
    expect(mocks.validateEligibility).toHaveBeenCalledTimes(1);
    expect(mocks.resolveAttendees).not.toHaveBeenCalled();
    expect(mocks.resolveSingle).not.toHaveBeenCalled();
  });
});
