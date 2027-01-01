import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ start: vi.fn(), ready: vi.fn(), pending: vi.fn() }));
vi.mock("@/app/(dashboard)/crm/service-start-actions", () => ({
  getCrmServiceStartSnapshotAction: mocks.start,
}));
vi.mock("@/app/(dashboard)/crm/service-completion-actions", () => ({
  getCrmPaymentReadySnapshotAction: mocks.ready,
}));
vi.mock("@/app/(dashboard)/crm/pending-booking-actions", () => ({
  getCrmPendingBookingSnapshotAction: mocks.pending,
}));

import { getCrmSnapshotsAction } from "@/app/(dashboard)/crm/snapshot-actions";

beforeEach(() => {
  mocks.start.mockReset().mockResolvedValue({ ok: true });
  mocks.ready.mockReset().mockResolvedValue({ ok: true });
  mocks.pending.mockReset().mockResolvedValue({ ok: true });
});

describe("combined CRM snapshot action", () => {
  it("runs only the requested checks", async () => {
    expect(await getCrmSnapshotsAction(["serviceStart"])).toEqual({ serviceStart: { ok: true } });
    expect(mocks.ready).not.toHaveBeenCalled();
    expect(mocks.pending).not.toHaveBeenCalled();
  });

  it("keeps the other checks when one fails", async () => {
    mocks.start.mockRejectedValue(new Error("down"));
    expect(await getCrmSnapshotsAction(["serviceStart", "paymentReady"])).toEqual({
      paymentReady: { ok: true },
    });
  });

  it("surfaces an authorization failure when nothing succeeds", async () => {
    mocks.start.mockRejectedValue(new Error("Unauthorized"));
    await expect(getCrmSnapshotsAction(["serviceStart"])).rejects.toThrow("Unauthorized");
  });
});
