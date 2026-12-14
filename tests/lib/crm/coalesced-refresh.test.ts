import { afterEach, describe, expect, it, vi } from "vitest";
import { createCoalescedRefresh } from "@/lib/crm/coalesced-refresh";

afterEach(() => {
  vi.useRealTimers();
});

describe("coalesced CRM background refresh", () => {
  it("collapses bursts and runs at most one read at a time with a trailing refresh", async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const task = vi.fn<() => Promise<void>>()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }))
      .mockResolvedValue(undefined);
    const queue = createCoalescedRefresh(task);
    queue.request();
    queue.request();
    await vi.advanceTimersByTimeAsync(250);
    expect(task).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) queue.request();
    await vi.advanceTimersByTimeAsync(2000);
    expect(task).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(250);
    expect(task).toHaveBeenCalledTimes(2);
    queue.dispose();
  });

  it("allows the next event to recover after a failed read", async () => {
    vi.useFakeTimers();
    const task = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("upstream unavailable"))
      .mockResolvedValue(undefined);
    const queue = createCoalescedRefresh(task);
    queue.request(true);
    await vi.advanceTimersByTimeAsync(1);
    queue.request();
    await vi.advanceTimersByTimeAsync(250);
    expect(task).toHaveBeenCalledTimes(2);
    queue.dispose();
  });

  it("does not issue trailing or new reads after disposal", async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const task = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const queue = createCoalescedRefresh(task);
    queue.request(true);
    await vi.advanceTimersByTimeAsync(1);
    queue.request();
    queue.dispose();
    finish();
    queue.request();
    await vi.advanceTimersByTimeAsync(1000);
    expect(task).toHaveBeenCalledTimes(1);
  });
});
