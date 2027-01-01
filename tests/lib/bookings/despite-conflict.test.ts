import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));

import { saveDespiteConflict } from "@/lib/bookings/despite-conflict";

const conflict = { data: null, error: { message: "BOOKING_STAFF_TIME_CONFLICT", code: "P0001" } };
const names = () => rpc.mock.calls.map(([name]) => name);

describe("saving a booking that contradicts a rule", () => {
  beforeEach(() => void rpc.mockReset());

  it("uses only the normal function when nothing conflicts", async () => {
    rpc.mockResolvedValueOnce({ data: { id: "1" }, error: null });
    expect(await saveDespiteConflict("revise_crm_booking_atomic", {})).toMatchObject({
      data: { id: "1" },
      overrodeConflict: false,
    });
    expect(names()).toEqual(["revise_crm_booking_atomic"]);
  });

  it("repeats a conflicting save through the twin with the same arguments", async () => {
    rpc.mockResolvedValueOnce(conflict).mockResolvedValueOnce({ data: { id: "1" }, error: null });
    const args = { p_booking_id: "1" };
    expect(await saveDespiteConflict("create_inhouse_order_with_payment_atomic", args)).toMatchObject({
      error: null,
      overrodeConflict: true,
    });
    expect(names()[1]).toBe("create_inhouse_order_with_payment_despite_conflict");
    expect(rpc.mock.calls[1]![1]).toBe(args);
  });

  it("never repeats a save refused for another reason", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "CASH_DRAWER_SESSION_REQUIRED" } });
    expect((await saveDespiteConflict("revise_crm_booking_atomic", {})).error?.message).toBe(
      "CASH_DRAWER_SESSION_REQUIRED"
    );
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("reports the real conflict while the database update is missing", async () => {
    rpc
      .mockResolvedValueOnce(conflict)
      .mockResolvedValueOnce({ data: null, error: { message: "not found", code: "PGRST202" } });
    expect(await saveDespiteConflict("revise_crm_booking_atomic", {})).toMatchObject({
      error: conflict.error,
      overrodeConflict: false,
    });
  });
});
