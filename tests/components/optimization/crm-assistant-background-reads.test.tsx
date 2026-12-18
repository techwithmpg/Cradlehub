// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCrmOptimizationAssistant } from "@/components/features/optimization/use-crm-optimization-assistant";
import type { OptimizationChangedDetail } from "@/lib/optimization/client-events";

const mocks = vi.hoisted(() => ({
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  router: { push: vi.fn(), refresh: vi.fn() },
}));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("sonner", () => ({ toast: { warning: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/actions/optimization-actions", () => ({
  applyRecommendedFixAction: vi.fn(),
  evaluateBranchOptimizationAction: vi.fn(),
}));
vi.mock("@/lib/optimization/client-events", () => ({
  notifyOptimizationChanged: vi.fn(),
  subscribeOptimizationSyncChannel: mocks.subscribe,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("CRM operations assistant background reads", () => {
  it("does not fetch or subscribe when hidden; cancels pending work when disabled", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    mocks.subscribe.mockReturnValue(mocks.unsubscribe);
    const { rerender } = renderHook(
      ({ enabled }) => useCrmOptimizationAssistant({ enabled, branchId: "branch-a", date: "2026-12-14" }),
      { initialProps: { enabled: false } }
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.subscribe).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const signal = fetchMock.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    rerender({ enabled: false });
    expect(signal?.aborted).toBe(true);
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("serializes a burst of invalidations and runs one trailing read", async () => {
    vi.useFakeTimers();
    let receive!: (detail: OptimizationChangedDetail) => void;
    let finish!: (response: Response) => void;
    mocks.subscribe.mockImplementation((callback: (detail: OptimizationChangedDetail) => void) => {
      receive = callback;
      return mocks.unsubscribe;
    });
    const fetchMock = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }))
      .mockImplementation(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    renderHook(() => useCrmOptimizationAssistant({ branchId: "branch-a", date: "2026-12-14" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      for (let i = 0; i < 20; i++) receive({ branchId: "branch-a", date: "2026-12-14" });
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
