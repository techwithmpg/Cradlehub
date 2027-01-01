/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SWRConfig } from "swr";

const state = vi.hoisted(() => ({ pathname: "/crm/today", saved: [] as unknown[] }));
const router = vi.hoisted(() => ({ prefetch: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => state.pathname, useRouter: () => router }));
vi.mock("@/lib/workspace/crm-temporal-db", () => ({
  pruneStaleTemporalData: vi.fn(async () => undefined),
  readAllTemporalSnapshotsForScope: vi.fn(async () => state.saved),
  writeTemporalSnapshot: vi.fn(async () => true),
  writeTemporalSyncState: vi.fn(async () => true),
}));

import { CrmWorkspaceWarmup } from "@/components/features/pwa/crm-workspace-warmup";
import { WorkspaceGenerationContext } from "@/components/features/dashboard/use-workspace-generation";
import { createWorkspaceGenerationStore } from "@/components/features/dashboard/workspace-generation";
import { setCrmLiveConnection } from "@/lib/realtime/crm-live-connection";

const START = Date.parse("2027-01-02T02:00:00Z");
const MODULES = ["bookings", "schedule", "cash-flow", "attendance", "dispatch", "customers"];
const fetchMock = vi.fn();
const since = (call: number) =>
  Date.parse(new URL(fetchMock.mock.calls[call]![0], "https://x.test").searchParams.get("since")!);

function mount() {
  const store = createWorkspaceGenerationStore();
  const tree = () => (
    <SWRConfig value={{ provider: () => new Map() }}>
      <WorkspaceGenerationContext.Provider value={store}>
        <CrmWorkspaceWarmup scopeKey="u:crm:b" branchId="b" />
      </WorkspaceGenerationContext.Provider>
    </SWRConfig>
  );
  const view = render(tree());
  return { store, navigate: () => view.rerender(tree()) };
}

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  state.pathname = "/crm/today";
  state.saved = MODULES.map((name, index) => ({
    moduleId: `crm-${name}`,
    requestKey: name,
    payload: {},
    // Bookings was saved an hour before the others.
    updatedAtMs: START - (index === 0 ? 3_600_000 : 60_000),
  }));
  fetchMock.mockReset().mockResolvedValue({
    ok: true,
    json: async () => ({
      ok: true,
      mode: "delta",
      serverTime: new Date(START).toISOString(),
      changes: { bookings: [], workflowTasks: [], shiftCheckins: [], financialTransactions: [], bookingOrders: [] },
      staleModules: ["crm-bookings"],
      truncated: false,
    }),
  });
  vi.stubGlobal("fetch", fetchMock);
  setCrmLiveConnection(true);
});
afterEach(() => {
  cleanup();
  setCrmLiveConnection(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("saved CRM data on this device", () => {
  it("asks once for everything since the oldest saved screen, then nothing for an hour", async () => {
    const { store } = mount();
    await act(async () => void (await vi.advanceTimersByTimeAsync(60 * 60_000)));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(since(0)).toBeLessThanOrEqual(START - 3_600_000);
    expect(store.getSnapshot("crm-bookings").isDirty).toBe(true);
  });

  it("asks nothing when switching pages", async () => {
    const { navigate } = mount();
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    for (const path of ["/crm/bookings", "/crm/schedule", "/crm/today"]) {
      state.pathname = path;
      navigate();
      await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("catches up after the connection drops or the computer sleeps", async () => {
    mount();
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    act(() => setCrmLiveConnection(false));
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    act(() => setCrmLiveConnection(true));
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.setSystemTime(Date.now() + 3 * 3_600_000);
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(since(2)).toBeLessThan(START + 10 * 60_000);
  });

  it("keeps asking until a failed catch-up succeeds", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false });
    mount();
    await act(async () => void (await vi.advanceTimersByTimeAsync(31_000)));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(since(1)).toBe(since(0));
  });
});
