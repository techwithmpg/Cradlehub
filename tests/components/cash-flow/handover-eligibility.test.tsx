// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  handover: vi.fn(),
  changed: vi.fn(),
  listeners: [] as Array<() => void>,
}));
vi.mock("@supabase/ssr", () => ({
  createBrowserClient: () => ({
    rpc: mocks.rpc,
    channel: () => {
      const channel = {
        on: (_: unknown, __: unknown, cb: () => void) => {
          mocks.listeners.push(cb);
          return channel;
        },
        subscribe: vi.fn(),
      };
      return channel;
    },
    removeChannel: vi.fn(),
  }),
}));
vi.mock("@/lib/cash-flow/cash-flow-actions", () => ({ handoverCashSessionAction: mocks.handover }));
vi.mock("@/lib/bookings/bookings-client-events", () => ({
  BOOKINGS_CHANGED_EVENT: "bookings-changed",
  notifyBookingsChanged: mocks.changed,
}));
import { HandoverDrawerModal } from "@/components/features/cash-flow/handover-drawer-modal";

const session = {
  id: "session-a",
  branchId: "branch-a",
  businessDate: "2026-12-13",
  cashDrawerAccountId: "drawer",
  cashDrawerName: "Drawer",
  status: "open" as const,
  openingFloat: 100,
  openedBy: "outgoing",
  openedByName: "Outgoing",
  openedAt: "2026-12-13",
  currentCustodianId: "outgoing",
  currentCustodianName: "Outgoing",
  expectedCash: 100,
};
const rows = [
  { id: "outgoing", name: "Outgoing" },
  { id: "incoming", name: "Incoming" },
];
const props = { open: true, session, staffOptions: [], onOpenChange: vi.fn(), onSuccess: vi.fn() };
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.listeners.length = 0;
  mocks.rpc.mockReset().mockResolvedValue({ data: rows, error: null });
});
afterEach(cleanup);
const confirm = () => screen.getByRole("button", { name: "Confirm Handover" }) as HTMLButtonElement;
async function fill() {
  await screen.findByRole("option", { name: "Incoming" });
  fireEvent.change(screen.getByLabelText(/Next CSR/), { target: { value: "incoming" } });
  fireEvent.change(screen.getByLabelText(/Physical count/), { target: { value: "95" } });
  fireEvent.change(screen.getByLabelText(/Handover note/), {
    target: { value: "Verified together" },
  });
}
describe("cash handover eligibility and retries", () => {
  it("distinguishes loading from verified empty and disables confirmation", async () => {
    const pending = deferred<{ data: never[]; error: null }>();
    mocks.rpc.mockReturnValue(pending.promise);
    render(<HandoverDrawerModal {...props} />);
    expect(screen.getByText(/Checking current shift/)).toBeTruthy();
    expect(confirm().disabled).toBe(true);
    await act(async () => pending.resolve({ data: [], error: null }));
    expect(screen.getByText(/No eligible incoming cashier/)).toBeTruthy();
    expect(confirm().disabled).toBe(true);
  });
  it.each([
    [{ code: "42501", message: "private SQL" }, /not authorized/],
    [{ code: "55P03", message: "private SQL" }, /being processed/],
    [{ message: "private SQL" }, /could not be verified/],
  ])("shows a retrieval failure without claiming an empty list", async (error, wording) => {
    mocks.rpc.mockResolvedValue({ data: null, error });
    render(<HandoverDrawerModal {...props} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(wording);
    expect(screen.queryByText(/No eligible incoming cashier/)).toBeNull();
    expect(confirm().disabled).toBe(true);
    mocks.rpc.mockResolvedValue({ data: rows, error: null });
    fireEvent.click(screen.getByText("Refresh eligibility"));
    await fill();
    expect(confirm().disabled).toBe(false);
    expect(screen.queryByRole("option", { name: "Outgoing" })).toBeNull();
  });
  it("ignores an old branch response", async () => {
    const old = deferred<{ data: typeof rows; error: null }>();
    mocks.rpc.mockReturnValueOnce(old.promise);
    const view = render(<HandoverDrawerModal {...props} />);
    view.rerender(
      <HandoverDrawerModal
        {...props}
        session={{ ...session, branchId: "branch-b", id: "session-b" }}
      />
    );
    await screen.findByRole("option", { name: "Incoming" });
    await act(async () => old.resolve({ data: [{ id: "old", name: "Old Branch" }], error: null }));
    expect(screen.queryByRole("option", { name: "Old Branch" })).toBeNull();
  });
  it("invalidates on attendance changes and ignores an older refresh", async () => {
    render(<HandoverDrawerModal {...props} />);
    await fill();
    const old = deferred<{ data: typeof rows; error: null }>();
    mocks.rpc.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: [], error: null });
    act(() => mocks.listeners[0]!());
    expect(confirm().disabled).toBe(true);
    act(() => mocks.listeners[0]!());
    await screen.findByText(/No eligible incoming cashier/);
    await act(async () => old.resolve({ data: rows, error: null }));
    expect(screen.queryByRole("option", { name: "Incoming" })).toBeNull();
    expect(confirm().disabled).toBe(true);
  });
  it("preserves inputs and idempotency after uncertain failure; prevents duplicate writes", async () => {
    const pending = deferred<{ ok: boolean; error: string }>();
    mocks.handover.mockReturnValueOnce(pending.promise);
    render(<HandoverDrawerModal {...props} />);
    await fill();
    const button = confirm();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mocks.handover).toHaveBeenCalledTimes(1);
    await act(async () =>
      pending.resolve({ ok: false, error: "Another attendance operation is being processed." })
    );
    await screen.findByRole("option", { name: "Incoming" });
    expect((screen.getByLabelText(/Physical count/) as HTMLInputElement).value).toBe("95");
    expect((screen.getByLabelText(/Handover note/) as HTMLInputElement).value).toBe(
      "Verified together"
    );
    expect(props.onSuccess).not.toHaveBeenCalled();
    expect(mocks.changed).not.toHaveBeenCalled();
    mocks.handover.mockResolvedValue({ ok: true, handover: { id: "h-1" } });
    fireEvent.click(confirm());
    await waitFor(() => expect(props.onSuccess).toHaveBeenCalledWith("h-1"));
    expect(mocks.handover.mock.calls[0]![0].idempotencyKey).toBe(
      mocks.handover.mock.calls[1]![0].idempotencyKey
    );
    expect(mocks.changed).toHaveBeenCalledOnce();
  });
});
