import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  resolveBookingLineQuotes,
  resolveBookingLineQuotesForAttendees,
} from "@/lib/services/resolve-booking-line-quotes";
import { quoteVersionFor } from "@/lib/services/resolve-service-line-quote";
import {
  calculateServiceLineQuote,
  ServiceLineQuoteError,
} from "@/lib/services/service-line-quote";
import { fakeDatabase } from "../../helpers/stage08a-db";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  validateEligibility: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/services/service-catalog", () => ({
  validateBranchServiceEligibility: mocks.validateEligibility,
}));

const branchId = "11111111-1111-4111-8111-111111111111";
const extendableService = {
  id: "svc-extendable-1",
  duration_policy: "extendable",
  duration_minutes: 60,
  price: 500,
  extension_increment_minutes: 30,
  extension_price: 250,
  maximum_duration_minutes: 180,
};
const fixedService = {
  id: "svc-fixed-1",
  duration_policy: "fixed",
  duration_minutes: 45,
  price: 400,
  extension_increment_minutes: null,
  extension_price: null,
  maximum_duration_minutes: null,
};
const noOverride = { custom_price: null, custom_duration_minutes: null };

function arrangeCatalog() {
  const db = fakeDatabase({
    services: [extendableService, fixedService],
    branch_services: [extendableService, fixedService].map((service) => ({
      branch_id: branchId,
      service_id: service.id,
      is_active: true,
      ...noOverride,
    })),
  });
  mocks.admin.mockReturnValue(db.client);
  return db;
}

function expectedQuote(service: typeof extendableService, requestedDurationMinutes: number) {
  const quote = calculateServiceLineQuote({ service, branch: noOverride, requestedDurationMinutes });
  return { ...quote, quoteVersion: quoteVersionFor(branchId, quote) };
}

describe("batched booking line quotes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.validateEligibility.mockResolvedValue({ ok: true });
  });

  it("uses one eligibility check and one bulk read per catalog table for all attendees", async () => {
    const db = arrangeCatalog();
    const quotes = await resolveBookingLineQuotesForAttendees({
      branchId,
      audience: "public",
      deliveryMode: "in_spa",
      attendees: [
        {
          serviceIds: [extendableService.id, fixedService.id],
          serviceLines: [
            { serviceId: extendableService.id, requestedDurationMinutes: 90 },
            { serviceId: fixedService.id },
          ],
        },
        {
          serviceIds: [extendableService.id],
          serviceLines: [{ serviceId: extendableService.id, requestedDurationMinutes: 120 }],
        },
      ],
    });

    expect(mocks.validateEligibility).toHaveBeenCalledTimes(1);
    expect(mocks.validateEligibility).toHaveBeenCalledWith(expect.objectContaining({
      serviceIds: [extendableService.id, fixedService.id],
    }));
    expect(db.reads.map((read) => read.table)).toEqual(["services", "branch_services"]);
    expect(db.reads[0]!.filters).toContainEqual(["id", [extendableService.id, fixedService.id]]);
    expect(quotes[0]![0]).toEqual(expectedQuote(extendableService, 90));
    expect(quotes[1]![0]).toEqual(expectedQuote(extendableService, 120));
    expect(quotes[0]![1]!.selectedDurationMinutes).toBe(45);
    expect(quotes[0]![1]!.calculatedPrice).toBe(400);
  });

  it("retains the single-attendee resolver contract", async () => {
    arrangeCatalog();
    const quotes = await resolveBookingLineQuotes({
      branchId,
      audience: "crm",
      deliveryMode: "in_spa",
      serviceIds: [extendableService.id],
      serviceLines: [{ serviceId: extendableService.id, requestedDurationMinutes: 150 }],
    });
    expect(quotes).toEqual([expectedQuote(extendableService, 150)]);
  });

  it("validates every line before issuing any database read", async () => {
    await expect(resolveBookingLineQuotesForAttendees({
      branchId,
      audience: "public",
      deliveryMode: "in_spa",
      attendees: [{
        serviceIds: [extendableService.id],
        serviceLines: [{ serviceId: fixedService.id, requestedDurationMinutes: 45 }],
      }],
    })).rejects.toThrowError(new ServiceLineQuoteError("INVALID_SERVICE_DURATION"));
    expect(mocks.validateEligibility).not.toHaveBeenCalled();
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it("fails closed on ineligible services without loading commercial terms", async () => {
    mocks.validateEligibility.mockResolvedValue({ ok: false });
    await expect(resolveBookingLineQuotes({
      branchId,
      audience: "public",
      deliveryMode: "in_spa",
      serviceIds: [extendableService.id],
    })).rejects.toThrowError(new ServiceLineQuoteError("SERVICE_INELIGIBLE"));
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it("preserves stale quote rejection after resolving the current authoritative terms", async () => {
    arrangeCatalog();
    await expect(resolveBookingLineQuotes({
      branchId,
      audience: "crm",
      deliveryMode: "in_spa",
      serviceIds: [extendableService.id],
      serviceLines: [{
        serviceId: extendableService.id,
        requestedDurationMinutes: 90,
        expectedQuoteVersion: "0".repeat(64),
      }],
    })).rejects.toThrowError(new ServiceLineQuoteError("SERVICE_QUOTE_CHANGED"));
  });

  it.each(["missing", "duplicate"])("fails closed on %s active branch terms", async (mode) => {
    const db = fakeDatabase({
      services: [extendableService],
      branch_services: Array.from({ length: mode === "duplicate" ? 2 : 0 }, () => ({
        branch_id: branchId,
        service_id: extendableService.id,
        is_active: true,
        ...noOverride,
      })),
    });
    mocks.admin.mockReturnValue(db.client);
    await expect(resolveBookingLineQuotes({
      branchId,
      audience: "public",
      deliveryMode: "in_spa",
      serviceIds: [extendableService.id],
    })).rejects.toThrowError(new ServiceLineQuoteError("SERVICE_DURATION_CONFIGURATION_INVALID"));
  });

  it("returns empty groups without database reads", async () => {
    await expect(resolveBookingLineQuotesForAttendees({
      branchId,
      audience: "public",
      deliveryMode: "in_spa",
      attendees: [{ serviceIds: [] }, { serviceIds: [] }],
    })).resolves.toEqual([[], []]);
    expect(mocks.validateEligibility).not.toHaveBeenCalled();
    expect(mocks.admin).not.toHaveBeenCalled();
  });
});
