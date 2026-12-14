import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getCrmApiContext: vi.fn(),
  createClient: vi.fn(),
  getFrontDeskReadiness: vi.fn(),
  revalidatePath: vi.fn(),
  resolveNotificationsForEntity: vi.fn(),
  createNotificationOnce: vi.fn(),
}));

vi.mock("@/lib/api/get-api-context", () => ({
  getCrmApiContext: mocks.getCrmApiContext,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));
vi.mock("@/lib/queries/front-desk-readiness", () => ({
  getFrontDeskReadiness: mocks.getFrontDeskReadiness,
}));
vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));
vi.mock("@/lib/notifications/create", () => ({
  resolveNotificationsForEntity: mocks.resolveNotificationsForEntity,
  createNotificationOnce: mocks.createNotificationOnce,
}));

import { POST } from "@/app/api/crm/station-handover/route";

function makeRequest(body: Record<string, unknown>): NextRequest {
  return new Request("https://www.cradlewellnessliving.com/api/crm/station-handover", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

const VALID_BRANCH = "c1000000-0000-0000-0000-000000000001";
const OTHER_BRANCH = "c1000000-0000-0000-0000-000000000002";
const STAFF_ID = "19a5eede-62a1-44fd-90e3-abfe76e6a6e7";
const CASH_SESSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("POST /api/crm/station-handover security & concurrency guarantees", () => {
  const rpcMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCrmApiContext.mockResolvedValue({
      ok: true,
      context: {
        userId: "auth-1",
        staffId: STAFF_ID,
        branchId: VALID_BRANCH,
        branchName: "Main Spa",
        role: "crm",
      },
    });
    mocks.createClient.mockResolvedValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { full_name: "Diana Ann Pagadora", nickname: "Ann" },
            }),
          }),
        }),
      }),
      rpc: rpcMock,
    });
    mocks.getFrontDeskReadiness.mockResolvedValue({
      branchId: VALID_BRANCH,
      businessDate: "2026-12-14",
      requiredAction: "none",
      stations: {
        intake: { activeStaffId: STAFF_ID, activeStaffName: "Ann", version: 2 },
        cashier: { activeStaffId: STAFF_ID, activeStaffName: "Ann", version: 2 },
      },
    });
    mocks.resolveNotificationsForEntity.mockResolvedValue(undefined);
    mocks.createNotificationOnce.mockResolvedValue(undefined);
  });

  it("blocks unauthorized cross-branch workstation acceptance with 403", async () => {
    const res = await POST(
      makeRequest({
        action: "accept",
        branchId: OTHER_BRANCH,
        stationRoles: ["intake"],
        businessDate: "2026-12-14",
        dutySessionKey: "checkin:1",
        idempotencyKey: "key-cross-branch",
      })
    );
    expect(res.status).toBe(403);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("returns 409 and refreshed readiness when two CSRs race on the same workstation version", async () => {
    rpcMock.mockResolvedValue({
      data: null,
      error: {
        message: "STATION_VERSION_CONFLICT: Cashier workstation ownership changed while reconciling.",
      },
    });

    const res = await POST(
      makeRequest({
        action: "accept",
        branchId: VALID_BRANCH,
        stationRoles: ["cashier"],
        businessDate: "2026-12-14",
        dutySessionKey: "checkin:1",
        expectedVersions: [1],
        mode: "handover",
        idempotencyKey: "key-race-1",
      })
    );
    const json = await res.json();
    expect(res.status).toBe(409);
    expect(json.code).toBe("STATION_VERSION_CONFLICT");
    expect(json.readiness).toBeDefined();
  });

  it("returns 422 when incoming CSR has not clocked in at the branch", async () => {
    rpcMock.mockResolvedValue({
      data: null,
      error: {
        message: "INCOMING_STAFF_NOT_CLOCKED_IN: Operator must be clocked in",
      },
    });

    const res = await POST(
      makeRequest({
        action: "accept",
        branchId: VALID_BRANCH,
        stationRoles: ["cashier"],
        businessDate: "2026-12-14",
        dutySessionKey: "checkin:none",
        expectedVersions: [1],
        mode: "handover",
        idempotencyKey: "key-unclocked",
      })
    );
    const json = await res.json();
    expect(res.status).toBe(422);
    expect(json.code).toBe("INCOMING_STAFF_NOT_CLOCKED_IN");
  });

  it("executes idempotent handover cleanly and preserves cash variance audit data", async () => {
    rpcMock.mockResolvedValue({
      data: {
        ok: true,
        idempotentReplay: false,
        cashTransferred: true,
        cashHandoverId: "hh-1",
        expectedCash: 4500,
        countedCash: 4450,
        variance: -50,
        stations: [],
      },
      error: null,
    });

    const res = await POST(
      makeRequest({
        action: "accept",
        branchId: VALID_BRANCH,
        stationRoles: ["cashier"],
        businessDate: "2026-12-14",
        dutySessionKey: "checkin:1",
        expectedVersions: [2],
        mode: "handover",
        cashSessionId: CASH_SESSION_ID,
        countedCash: 4450,
        notes: "Short ₱50 change coin pack",
        idempotencyKey: "key-variance-1",
      })
    );

    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.variance).toBe(-50);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/crm/today");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/crm/cash-flow");
  });

  it("executes Day Close by closing active drawer and releasing stations without altering ledger", async () => {
    rpcMock
      .mockResolvedValueOnce({ data: { sessionId: CASH_SESSION_ID }, error: null })
      .mockResolvedValueOnce({ data: { ok: true, releasedCount: 2 }, error: null });

    const res = await POST(
      makeRequest({
        action: "day_close",
        branchId: VALID_BRANCH,
        businessDate: "2026-12-14",
        cashSessionId: CASH_SESSION_ID,
        countedCash: 5000,
        closingNote: "Balanced close",
        idempotencyKey: "key-dayclose-1",
      })
    );

    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(rpcMock).toHaveBeenNthCalledWith(
      1,
      "close_cash_session_atomic",
      expect.objectContaining({ p_session_id: CASH_SESSION_ID, p_counted_cash: 5000 })
    );
    expect(rpcMock).toHaveBeenNthCalledWith(
      2,
      "release_crm_stations_on_day_close_atomic",
      expect.objectContaining({ p_branch_id: VALID_BRANCH, p_business_date: "2026-12-14" })
    );
  });
});
