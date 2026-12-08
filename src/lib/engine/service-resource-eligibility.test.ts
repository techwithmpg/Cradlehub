import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  rows: [] as Array<{ service_id: string; resource_id: string }>,
}));

vi.mock("@/lib/supabase/admin", () => {
  const query = {
    eq: () => query,
    in: async () => ({ data: fixture.rows, error: null }),
  };
  return { createAdminClient: () => ({ from: () => ({ select: () => query }) }) };
});

import { getServiceResourceEligibility, isEligibleTreatmentResource } from "./service-resource-eligibility";

describe("branch service-resource eligibility", () => {
  beforeEach(() => {
    fixture.rows = [];
    vi.stubEnv("CRADLEHUB_SERVICE_ROOM_ELIGIBILITY_ENABLED", "true");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("allows existing treatment rooms before eligibility is configured", async () => {
    vi.stubEnv("CRADLEHUB_SERVICE_ROOM_ELIGIBILITY_ENABLED", "false");
    const eligibility = await getServiceResourceEligibility("branch", ["massage"]);
    expect(eligibility).toBeNull();
    expect(isEligibleTreatmentResource({ id: "room", type: "room" }, eligibility)).toBe(true);
  });

  it("requires a common eligible treatment space for a guest receiving multiple services", async () => {
    fixture.rows = [
      { service_id: "massage", resource_id: "multipurpose" },
      { service_id: "massage", resource_id: "massage-only" },
      { service_id: "facial", resource_id: "multipurpose" },
      { service_id: "facial", resource_id: "facial-only" },
    ];
    const result = await getServiceResourceEligibility("branch", ["massage", "facial"]);
    expect(result).toEqual({ resourceIds: ["multipurpose"], unconfiguredServiceIds: [] });
  });

  it("fails closed when a service has no mapping", async () => {
    fixture.rows = [{ service_id: "massage", resource_id: "room" }];
    expect(await getServiceResourceEligibility("branch", ["massage", "nail"])).toEqual({
      resourceIds: [], unconfiguredServiceIds: ["nail"],
    });
  });

  it("rejects mapped equipment, transport units and inactive resources", () => {
    const eligibility = { resourceIds: ["space"], unconfiguredServiceIds: [] };
    expect(isEligibleTreatmentResource({ id: "space", type: "room" }, eligibility)).toBe(true);
    expect(isEligibleTreatmentResource({ id: "space", type: "equipment" }, eligibility)).toBe(false);
    expect(isEligibleTreatmentResource({ id: "space", type: "home_service_unit" }, eligibility)).toBe(false);
    expect(isEligibleTreatmentResource({ id: "space", type: "chair", is_active: false }, eligibility)).toBe(false);
  });
});
