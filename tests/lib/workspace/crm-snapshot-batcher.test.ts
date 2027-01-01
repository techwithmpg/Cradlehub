import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const action = vi.hoisted(() => vi.fn());
vi.mock("@/app/(dashboard)/crm/snapshot-actions", () => ({ getCrmSnapshotsAction: action }));

import {
  CRM_POLL_MS,
  requestCrmSnapshot,
  subscribeToCrmPoll,
} from "@/lib/workspace/crm-snapshot-batcher";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  action.mockReset();
});

describe("CRM background check batching", () => {
  it("joins checks that fall due together into one request", async () => {
    action.mockResolvedValue({ serviceStart: { ok: true }, pendingBookings: { ok: false } });
    const both = Promise.all([
      requestCrmSnapshot("serviceStart"),
      requestCrmSnapshot("pendingBookings"),
      requestCrmSnapshot("serviceStart"),
    ]);
    await vi.advanceTimersByTimeAsync(50);
    expect(await both).toEqual([{ ok: true }, { ok: false }, { ok: true }]);
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith(["serviceStart", "pendingBookings"]);
  });

  it("fails only the missing part, and starts a new request afterwards", async () => {
    action.mockResolvedValue({ serviceStart: { ok: true } });
    const good = requestCrmSnapshot("serviceStart");
    const bad = expect(requestCrmSnapshot("paymentReady")).rejects.toThrow("paymentReady");
    await vi.advanceTimersByTimeAsync(50);
    await expect(good).resolves.toEqual({ ok: true });
    await bad;
    const next = requestCrmSnapshot("serviceStart");
    await vi.advanceTimersByTimeAsync(50);
    await next;
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("makes 120 requests an hour for all three checks, and stops when unmounted", async () => {
    action.mockResolvedValue({ serviceStart: {}, pendingBookings: {}, paymentReady: {} });
    const stops = [
      subscribeToCrmPoll(() => void requestCrmSnapshot("serviceStart")),
      subscribeToCrmPoll(() => void requestCrmSnapshot("pendingBookings")),
      subscribeToCrmPoll(() => void requestCrmSnapshot("paymentReady"), 2),
    ];
    await vi.advanceTimersByTimeAsync(CRM_POLL_MS * 120 + 50);
    expect(action).toHaveBeenCalledTimes(120);
    expect(action.mock.calls.filter(([parts]) => parts.includes("paymentReady"))).toHaveLength(60);
    stops.forEach((stop) => stop());
    await vi.advanceTimersByTimeAsync(CRM_POLL_MS * 3);
    expect(action).toHaveBeenCalledTimes(120);
  });
});
