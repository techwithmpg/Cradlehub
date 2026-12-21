import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  getBranchServiceCatalog: vi.fn(async () => []),
  getActiveAssistanceAssignmentsForBranchDate: vi.fn(async () => []),
  getBranchBookingRulesOrDefault: vi.fn(async () => ({})),
  getBranchBusinessDate: vi.fn(() => "2026-12-21"),
  isServiceRoomEligibilityEnabled: vi.fn(() => false),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: mocks.from }),
}));
vi.mock("@/lib/services/service-catalog", () => ({
  getBranchServiceCatalog: mocks.getBranchServiceCatalog,
}));
vi.mock("@/lib/staff/interbranch-assistance-eligibility", () => ({
  getActiveAssistanceAssignmentsForBranchDate: mocks.getActiveAssistanceAssignmentsForBranchDate,
}));
vi.mock("@/lib/queries/branch-booking-rules", () => ({
  getBranchBookingRulesOrDefault: mocks.getBranchBookingRulesOrDefault,
}));
vi.mock("@/lib/engine/slot-time", () => ({
  getBranchBusinessDate: mocks.getBranchBusinessDate,
}));
vi.mock("@/lib/engine/service-resource-eligibility", () => ({
  isServiceRoomEligibilityEnabled: mocks.isServiceRoomEligibilityEnabled,
}));

import { getQuickBookingOptions } from "@/lib/queries/quick-booking-options";

function makeThenableOnly<T>(resolver: () => Promise<T>): PromiseLike<T> {
  // Intentionally omits `.catch` to match Supabase PostgREST filter builders at runtime.
  return {
    then(onfulfilled, onrejected) {
      return resolver().then(onfulfilled, onrejected);
    },
  };
}

function makeStaffChain() {
  const result = { data: [], error: null };
  const chain = {
    select: () => chain,
    eq: () => chain,
    is: () => chain,
    order: () => makeThenableOnly(async () => result),
  };
  return chain;
}

function makeResourcesChain() {
  const result = {
    data: [
      { id: "room-calmante", name: "CALMANTE 1", type: "treatment_room", capacity: 2 },
      { id: "room-vip", name: "VIP DOORKNOB", type: "treatment_room", capacity: 3 },
    ],
    error: null,
  };
  const chain = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    then: makeThenableOnly(async () => result).then,
  };
  return chain;
}

describe("getQuickBookingOptions PostgREST thenable bed query", () => {
  it("loads branch_resource_beds without calling .catch on the PostgREST builder and excludes VIP beds", async () => {
    mocks.from.mockImplementation((table: string) => {
      if (table === "staff") return makeStaffChain();
      if (table === "branch_resources") return makeResourcesChain();
      if (table === "branch_resource_beds") {
        return {
          select: () => ({
            order: () =>
              makeThenableOnly(async () => ({
                data: [
                  { id: "bed-c1", resource_id: "room-calmante", bed_number: 1 },
                  { id: "bed-c2", resource_id: "room-calmante", bed_number: 2 },
                  { id: "bed-v1", resource_id: "room-vip", bed_number: 1 },
                  { id: "bed-v2", resource_id: "room-vip", bed_number: 2 },
                ],
                error: null,
              })),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    });

    const options = await getQuickBookingOptions("branch-1");
    expect(options.resources).toEqual([
      {
        id: "room-calmante",
        name: "CALMANTE 1",
        type: "treatment_room",
        capacity: 2,
        beds: [
          { id: "bed-c1", bedNumber: 1 },
          { id: "bed-c2", bedNumber: 2 },
        ],
        eligibleServiceIds: undefined,
      },
      {
        id: "room-vip",
        name: "VIP DOORKNOB",
        type: "treatment_room",
        capacity: 3,
        beds: undefined,
        eligibleServiceIds: undefined,
      },
    ]);
  });

  it("falls back to empty beds if branch_resource_beds rejects", async () => {
    mocks.from.mockImplementation((table: string) => {
      if (table === "staff") return makeStaffChain();
      if (table === "branch_resources") return makeResourcesChain();
      if (table === "branch_resource_beds") {
        return {
          select: () => ({
            order: () =>
              makeThenableOnly(async () => {
                throw new Error("relation does not exist");
              }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    });

    const options = await getQuickBookingOptions("branch-1");
    expect(options.resources).toHaveLength(2);
    expect(options.resources[0]?.beds).toBeUndefined();
    expect(options.resources[1]?.beds).toBeUndefined();
  });
});
