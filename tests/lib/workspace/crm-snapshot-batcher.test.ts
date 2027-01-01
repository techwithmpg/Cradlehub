// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const action = vi.hoisted(() => vi.fn());
vi.mock("@/app/(dashboard)/crm/snapshot-actions", () => ({ getCrmSnapshotsAction: action }));

import { setCrmLiveConnection } from "@/lib/realtime/crm-live-connection";
import {
  CRM_OFFLINE_MS,
  CRM_SAFETY_MS,
  requestCrmSnapshot,
  watchCrmCheck,
  type CrmCheck,
} from "@/lib/workspace/crm-snapshot-batcher";
import { emitWorkspaceEntityDelta } from "@/lib/workspace/entity-delta-bus";

const HOUR = 60 * 60_000;
let checks: CrmCheck[] = [];
const watchAll = () => {
  checks = (["serviceStart", "paymentReady", "pendingBookings"] as const).map((part) =>
    watchCrmCheck(() => void requestCrmSnapshot(part))
  );
};
const bookingChanged = () =>
  emitWorkspaceEntityDelta({
    kind: "booking.status_patched",
    branchId: "b",
    timestamp: Date.now(),
    booking: { id: "1", branchId: "b" },
  });

beforeEach(() => {
  vi.useFakeTimers();
  action.mockResolvedValue({ serviceStart: {}, pendingBookings: {}, paymentReady: {} });
});
afterEach(async () => {
  checks.forEach((check) => check.stop());
  await vi.advanceTimersByTimeAsync(100); // Let a request that was being joined finish.
  setCrmLiveConnection(false);
  vi.useRealTimers();
  action.mockReset();
});

describe("CRM background checks", () => {
  it("joins checks that fall due together and fails only the missing part", async () => {
    action.mockResolvedValue({ serviceStart: { ok: true } });
    const good = requestCrmSnapshot("serviceStart");
    const bad = expect(requestCrmSnapshot("paymentReady")).rejects.toThrow("paymentReady");
    await vi.advanceTimersByTimeAsync(50);
    await expect(good).resolves.toEqual({ ok: true });
    await bad;
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith(["serviceStart", "paymentReady"]);
  });

  it("makes about 12 requests in a quiet hour while live", async () => {
    setCrmLiveConnection(true);
    watchAll();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(action.mock.calls.length).toBeGreaterThanOrEqual(HOUR / CRM_SAFETY_MS - 1);
    expect(action.mock.calls.length).toBeLessThanOrEqual(HOUR / CRM_SAFETY_MS);
  });

  it("checks every 30 seconds while the live connection is down", async () => {
    watchAll();
    await vi.advanceTimersByTimeAsync(CRM_OFFLINE_MS * 4 + 100);
    expect(action).toHaveBeenCalledTimes(4);
  });

  it("answers a burst of booking changes with one request within two seconds", async () => {
    setCrmLiveConnection(true);
    watchAll();
    bookingChanged();
    bookingChanged();
    bookingChanged();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(action).toHaveBeenCalledTimes(1);
    expect(action.mock.calls[0]![0]).toHaveLength(3);
  });

  it("wakes within five seconds of the moment a service falls due", async () => {
    setCrmLiveConnection(true);
    watchAll();
    checks[0]!.wakeIn(90_000);
    await vi.advanceTimersByTimeAsync(89_000);
    expect(action).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(6_100);
    expect(action).toHaveBeenCalledWith(["serviceStart"]);
  });

  it("catches up after the live connection returns, and stops when closed", async () => {
    watchAll();
    setCrmLiveConnection(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(action).toHaveBeenCalledTimes(1);
    checks.forEach((check) => check.stop());
    bookingChanged();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(action).toHaveBeenCalledTimes(1);
  });
});
