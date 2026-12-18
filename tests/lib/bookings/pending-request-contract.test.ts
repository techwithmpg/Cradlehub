import { describe, expect, it } from "vitest";
import {
  parsePendingBookingInput,
  pendingRequestErrorMessage,
  savePendingBookingRequestSchema,
} from "@/lib/bookings/pending-request-contract";
import {
  createInhouseBookingMultiSchema,
  createOnlineBookingSchema,
} from "@/lib/validations/booking";

const branchId = "10000000-0000-4000-8000-000000000001";
const serviceId = "20000000-0000-4000-8000-000000000001";
const requestId = "30000000-0000-4000-8000-000000000001";
const input = {
  fullName: "Synthetic Request",
  phone: "09171234567",
  serviceIds: [serviceId],
  date: "2026-12-20",
  startTime: "10:07",
  crmBookingMode: "standard_future" as const,
};

describe("CRM request intake and confirmation policy separation", () => {
  it("retains a valid exact-minute request without fabricated staff, room or driver", () => {
    const result = parsePendingBookingInput(input, branchId);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.branchId).toBe(branchId);
    expect(result.data.staffId).toBeUndefined();
    expect(result.data.resourceId).toBeUndefined();
    expect(result.data.driverId).toBeUndefined();
    expect(result.data.startTime).toMatch(/^10:07/);
  });

  it("retains an unresolved therapist preference while confirmation remains strict", () => {
    const request = { ...input, customerRequestedTherapist: true };
    expect(parsePendingBookingInput(request, branchId).success).toBe(true);
    expect(createInhouseBookingMultiSchema.safeParse(request).success).toBe(false);
  });

  it("retains an essential Home Service address while precise dispatch preparation remains outstanding", () => {
    const request = { ...input, type: "home_service", homeServiceAddress: "LOCAL fixture address" };
    expect(parsePendingBookingInput(request, branchId).success).toBe(true);
    expect(createInhouseBookingMultiSchema.safeParse(request).success).toBe(false);
    expect(parsePendingBookingInput({ ...request, homeServiceAddress: "" }, branchId).success).toBe(
      false
    );
  });

  it("keeps customer, service and contact requirements at intake", () => {
    expect(parsePendingBookingInput({ ...input, fullName: "" }, branchId).success).toBe(false);
    expect(parsePendingBookingInput({ ...input, serviceIds: [] }, branchId).success).toBe(false);
    expect(parsePendingBookingInput({ ...input, phone: "" }, branchId).success).toBe(false);
  });

  it("removes payment commands, confirmation keys and arrival flags before saving a request", () => {
    const result = parsePendingBookingInput(
      {
        ...input,
        idempotencyKey: requestId,
        pendingRequestId: requestId,
        pendingRequestRevision: 3,
        paymentReceived: true,
        paymentMethod: "invalid",
        payments: [{ amount: -1 }],
        paymentReference: "NOT COLLECTED",
        financialAccountId: requestId,
        markArrived: true,
      },
      branchId
    );
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.paymentReceived).toBe(false);
    expect(result.data.markArrived).toBe(false);
    expect(result.data.payments).toBeUndefined();
    expect(result.data.paymentReference).toBeUndefined();
    expect(result.data.idempotencyKey).toBeUndefined();
    expect(result.data.pendingRequestId).toBeUndefined();
  });

  it("preserves the shared group identity and service-union guards", () => {
    const attendees = [
      { id: requestId, name: input.fullName, isOrganizer: true, serviceIds: [serviceId] },
      { id: requestId, name: "Synthetic Guest", isOrganizer: false, serviceIds: [serviceId] },
    ];
    expect(
      parsePendingBookingInput({ ...input, bookingFor: "me_and_others", attendees }, branchId)
        .success
    ).toBe(false);
  });

  it("requires a stable request identity and a bounded revision for retry-safe persistence", () => {
    expect(
      savePendingBookingRequestSchema.safeParse({ requestId, expectedRevision: 0, input }).success
    ).toBe(true);
    expect(
      savePendingBookingRequestSchema.safeParse({ requestId, expectedRevision: -1, input }).success
    ).toBe(false);
    expect(
      savePendingBookingRequestSchema.safeParse({
        requestId,
        expectedRevision: 0,
        input,
        isOwner: true,
      }).success
    ).toBe(false);
  });

  it("keeps CRM-only request fields inaccessible through public booking payloads", () => {
    expect(
      createOnlineBookingSchema.safeParse({
        branchId,
        serviceId,
        date: input.date,
        startTime: input.startTime,
        fullName: input.fullName,
        phone: input.phone,
        pendingRequestId: requestId,
      }).success
    ).toBe(false);
    expect(parsePendingBookingInput({ ...input, isDevBypass: true }, branchId).success).toBe(false);
  });

  it("does not expose raw server errors and directs stale revisions to reload", () => {
    expect(pendingRequestErrorMessage("REQUEST_REVISION_CONFLICT")).toContain(
      "Another staff member"
    );
    expect(pendingRequestErrorMessage("private server data")).not.toContain("private server data");
  });
});
