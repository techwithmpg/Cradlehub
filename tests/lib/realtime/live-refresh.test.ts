// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startLiveRefresh, type LiveRefresh } from "@/lib/realtime/live-refresh";

let live: LiveRefresh;
const refresh = vi.fn();
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockReset();
  live = startLiveRefresh({ refresh });
});
afterEach(() => {
  live.stop();
  setHidden(false);
  vi.useRealTimers();
});

describe("live refresh", () => {
  it("joins a burst of changes into one refresh", async () => {
    for (let i = 0; i < 5; i += 1) live.changed();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not wait forever while changes keep coming", async () => {
    for (let i = 0; i < 10; i += 1) {
      live.changed();
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(refresh.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it("runs on events alone while connected and checks by itself only while not", async () => {
    await vi.advanceTimersByTimeAsync(120_000);
    expect(refresh).toHaveBeenCalledTimes(4);
    refresh.mockReset();
    live.setConnected(true);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(refresh).not.toHaveBeenCalled();
    live.changed();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("catches up after a dropped connection", async () => {
    live.setConnected(true);
    live.setConnected(false);
    live.setConnected(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does nothing while hidden and catches up when shown", async () => {
    setHidden(true);
    live.changed();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(refresh).not.toHaveBeenCalled();
    setHidden(false);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
