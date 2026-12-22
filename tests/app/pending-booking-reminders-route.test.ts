import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ run: vi.fn(), drainPush: vi.fn(), logError: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/notifications/pending-booking-push", () => ({
  runPendingBookingPushReminders: mocks.run,
}));
vi.mock("@/lib/notifications/push/service-transition-outbox", () => ({
  drainServiceTransitionPushOutbox: mocks.drainPush,
}));
vi.mock("@/lib/logger", () => ({ logError: mocks.logError }));

import { GET } from "@/app/api/notifications/pending-booking-reminders/route";

function request(token?: string) {
  return new NextRequest("http://localhost/api/notifications/pending-booking-reminders", {
    headers: token ? { authorization: "Bearer " + token } : {},
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  mocks.drainPush.mockResolvedValue({ claimed: 0, completed: 0, pending: 0 });
  vi.stubEnv("CRON_SECRET", "test-secret");
  vi.stubEnv("CRADLEHUB_PENDING_BOOKING_ALERTS_ENABLED", "true");
  mocks.run.mockResolvedValue({
    branchesChecked: 2,
    queuedOffDuty: 1,
    notDue: 0,
    attempted: 1,
    delivered: 1,
    failed: 0,
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("Web P1 protected pending-booking reminder route", () => {
  it("never scans the queue without the server-side cron secret", async () => {
    expect((await GET(request())).status).toBe(401);
    expect((await GET(request("incorrect"))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(request("test-secret"))).status).toBe(401);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("keeps reminders disabled while retaining authorized session completion and immediate push drain", async () => {
    vi.stubEnv("CRADLEHUB_PENDING_BOOKING_ALERTS_ENABLED", "");
    mocks.rpc.mockResolvedValueOnce({ data: [{ booking_id: "b-1" }], error: null });
    const response = await GET(request("test-secret"));
    expect(response.status).toBe(200);
    expect((await response.json()).reminders).toBe("disabled");
    expect(mocks.rpc).toHaveBeenCalledWith("complete_due_service_sessions", { p_limit: 100 });
    expect(mocks.drainPush).toHaveBeenCalledWith({ limit: 20 });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("runs only when authorized and enabled, and reports actual delivery totals", async () => {
    const response = await GET(request("test-secret"));
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.stats.delivered).toBe(1);
    expect(data.stats.queuedOffDuty).toBe(1);
    expect(mocks.run).toHaveBeenCalledOnce();
  });

  it("fails visibly on a partial failure or missing test SQL function", async () => {
    mocks.run.mockResolvedValueOnce({ branchesChecked: 2, failed: 1 });
    expect((await GET(request("test-secret"))).status).toBe(500);
    mocks.run.mockRejectedValueOnce(new Error("Missing RPC"));
    expect((await GET(request("test-secret"))).status).toBe(500);
    expect(mocks.logError).toHaveBeenCalledOnce();
  });
});
