import { describe, expect, it } from "vitest";
import { candidateError, handoverError } from "@/lib/cash-flow/handover-errors";
import { serviceStartError } from "@/lib/bookings/service-start-errors";

describe("canonical operational errors", () => {
  it.each([
    "INCOMING_STAFF_NOT_CLOCKED_IN",
    "INCOMING_STAFF_NOT_ELIGIBLE",
    "INCOMING_STAFF_BRANCH_MISMATCH",
    "INCOMING_STAFF_INACTIVE",
    "INCOMING_STAFF_ROLE_UNAUTHORIZED",
    "IDENTICAL_CUSTODIAN",
    "BRANCH_UNAUTHORIZED",
    "CASH_ROLE_UNAUTHORIZED",
    "SESSION_NOT_OPEN",
    "IDEMPOTENCY_PAYLOAD_MISMATCH",
    "AUTH_REQUIRED",
  ])("translates PostgreSQL-raised %s without exposing details", (code) => {
    const result = handoverError({ code: "P0001", message: `${code}: private diagnostic` });
    expect(result.code).toBe(code);
    expect(result.message).not.toContain("private diagnostic");
    expect(result.message).not.toContain(code);
  });
  it("separates denial, verification failure and lock conflicts", () => {
    expect(candidateError({ code: "42501" })).toContain("not authorized");
    expect(candidateError({ message: "network private details" })).toContain(
      "could not be verified"
    );
    expect(candidateError({ code: "55P03" })).toContain("being processed");
    expect(handoverError({ code: "55P03" }).code).toBe("55P03");
  });
  it.each([
    ["SERVICE_PROVIDER_NOT_CLOCKED_IN", "SERVICE_PROVIDER_NOT_CLOCKED_IN", "clock in"],
    ["SERVICE_SESSION_RECOVERY_NOT_AUTHORIZED", "FORBIDDEN", "not authorized"],
    ["SERVICE_SESSION_START_SOURCE_INVALID", "FORBIDDEN", "normal service-start"],
    ["ROOM_IN_TURNOVER", "ROOM_IN_TURNOVER", "Utility"],
    ["SERVICE_SESSION_RESOURCE_CONFLICT", "RESOURCE_CONFLICT", "room assignment"],
  ])("translates service start %s", (message, code, wording) => {
    expect(serviceStartError({ message })).toMatchObject({
      code,
      message: expect.stringContaining(wording),
    });
  });
  it("does not leak unexpected SQL errors through any entry point", () => {
    expect(serviceStartError({ message: "private SQL" }).message).not.toContain("private SQL");
    expect(serviceStartError({ code: "55P03" }).message).toContain("retry");
    expect(handoverError({ message: "private SQL" }).message).not.toContain("private SQL");
  });
});
