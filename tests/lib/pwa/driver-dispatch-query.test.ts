import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/home-service/distance-service", () => ({ getHomeServiceBranchRouteOrigin: async () => null }));
type MockBooking = {
  [key: string]: unknown;
  metadata: {
    dispatch: Record<string, unknown>;
    home_service_address?: Record<string, unknown>;
    driver_collection?: Record<string, unknown>;
  };
  payment_status: string | null;
  booking_progress_status: string;
  status: string;
  type?: string;
};
const state = vi.hoisted(() => ({ calls: [] as Array<{ table: string; filters: unknown[][]; limit: number }>, rows: [] as MockBooking[], errors: {} as Record<string, unknown> }));
const db = {
  from(table: string) {
    const call = { table, filters: [] as unknown[][], limit: 0 }; state.calls.push(call);
    const query: Record<string, unknown> = {};
    for (const method of ["select", "order", "eq", "in", "gte", "lte", "or", "range"]) {
      query[method] = (...args: unknown[]) => { call.filters.push([method, ...args]); return query; };
    }
    query.limit = (value: number) => { call.limit = value; return query; };
    query.then = (resolve: (value: { data: MockBooking[]; error: unknown }) => unknown) => Promise.resolve({ data: table === "bookings" ? state.rows : [], error: state.errors[table] ?? null }).then(resolve);
    return query;
  },
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
import { getDispatchData } from "@/lib/queries/dispatch-queries";
import { buildDriverRoutePageViewModel } from "@/components/features/staff-portal/driver/map/driver-route-view-model";
const args = { branchId: "branch", staffId: "driver", date: "2026-09-13", role: "driver", throwOnError: true };
beforeEach(() => {
  state.calls = []; state.errors = {};
  state.rows = [{ id: "booking", booking_date: args.date, start_time: "10:00", end_time: "11:00", status: "confirmed", booking_progress_status: "not_started", driver_id: "driver", staff_id: "provider", payment_status: "paid", metadata: { dispatch: { eta_minutes: 7 }, home_service_address: { lat: 999, lng: 121, full_address: "Test destination" } }, customers: { full_name: "Test customer" }, services: { name: "Test service" } }];
});
describe("Assigned Driver dispatch query", () => {
  it("scopes by driver, branch and operational delivery, never sales type", async () => {
    await getDispatchData(args);
    const booking = state.calls.find(row => row.table === "bookings");
    expect(booking!.filters).toEqual(expect.arrayContaining([["eq", "branch_id", "branch"], ["eq", "driver_id", "driver"], ["eq", "delivery_type", "home_service"], ["eq", "booking_date", args.date]]));
    expect(booking!.filters.some((row) => row[0] === "or")).toBe(false);
    expect(booking!.limit).toBe(100);
  });
  it("batches and bounds snapshots with staff/branch filters", async () => {
    state.rows.push({ ...state.rows[0]!, id: "booking-2" });
    await getDispatchData(args);
    const snapshots = state.calls.filter(row => row.table === "staff_location_snapshots");
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]!.filters).toEqual(expect.arrayContaining([["eq", "staff_id", "driver"], ["eq", "branch_id", "branch"]]));
    expect(snapshots[0]!.limit).toBe(500);
  });
  it("fails closed when assignment scope is missing", async () => {
    await expect(getDispatchData({ ...args, staffId: undefined })).rejects.toThrow("Staff assignment");
    expect(state.calls).toHaveLength(0);
  });
  it.each(["bookings", "staff", "staff_location_snapshots"])("keeps %s database errors truthful", async table => {
    state.errors[table] = new Error("Database unavailable");
    await expect(getDispatchData(args)).rejects.toThrow("Database unavailable");
  });
  it("preserves a legitimate empty queue", async () => {
    state.rows = [];
    expect(await getDispatchData(args)).toMatchObject({ items: [], stats: { totalToday: 0 } });
  });
  it.each(["scheduled", "released_to_driver"])("uses booking progress instead of legacy %s metadata", async legacyStatus => {
    state.rows[0]!.metadata.dispatch.status = legacyStatus;
    state.rows[0]!.payment_status = "unpaid";
    const { items } = await getDispatchData(args);
    expect(items).toMatchObject([{ id: "booking", dispatchStatus: "ready", paymentStatus: "unpaid" }]);
  });
  it.each(["online", "walkin"])("shows assigned %s Home Service bookings without preparation", async source => {
    state.rows[0]!.type = source;
    state.rows[0]!.metadata.dispatch = { eta_minutes: 7 };
    const { items } = await getDispatchData(args);
    expect(items).toMatchObject([{ id: "booking", dispatchStatus: "ready" }]);
  });
  it.each([
    ["travel_started", "in_route"],
    ["arrived", "arrived_at_customer"],
    ["session_started", "service_started"],
    ["completed", "completed"],
  ])("shows %s as %s", async (progress, status) => {
    state.rows[0]!.booking_progress_status = progress;
    const { items } = await getDispatchData(args);
    expect(items[0]?.dispatchStatus).toBe(status);
  });
  it.each(["cancelled", "no_show"])("keeps %s bookings out of the ready state", async status => {
    state.rows[0]!.status = status;
    const { items } = await getDispatchData(args);
    expect(items[0]?.dispatchStatus).toBe("cancelled");
  });
  it("does not fabricate coordinates, payment or ETA", async () => {
    state.rows[0]!.payment_status = null;
    const { items } = await getDispatchData(args);
    expect(items[0]).toMatchObject({ lat: null, etaMinutes: null, paymentStatus: "unknown" });
    const model = buildDriverRoutePageViewModel(items, { detailsBasePath: "/staff/driver/trips" });
    expect(model.etaLabel).toBe("ETA unavailable");
    expect(model.distanceLabel).toBe("Road distance unavailable");
    expect(model.liveLocationLabel).toBe("Location unavailable");
    expect(model.nextStop?.detailsHref).toBe("/staff/driver/trips/booking");
  });
  it("supports explicit server-authorized bookingIds and parses metadata.driver_collection", async () => {
    state.rows[0] = {
      ...state.rows[0]!,
      id: "booking-collection",
      driver_id: "delivery-driver",
      metadata: {
        ...state.rows[0]!.metadata,
        driver_collection: {
          decision: "required",
          collection_driver_id: "driver",
          driver_ready_to_collect_at: "2026-09-13T10:30:00Z",
        },
      },
    };
    const { items } = await getDispatchData({
      ...args,
      bookingIds: ["booking-collection"],
    });
    const bookingQuery = state.calls.find((row) => row.table === "bookings");
    expect(bookingQuery!.filters).toEqual(
      expect.arrayContaining([
        ["eq", "branch_id", "branch"],
        ["or", "driver_id.eq.driver,id.in.(booking-collection)"],
      ])
    );
    expect(items[0]?.collectionRequirement).toMatchObject({
      decision: "required",
      collectionDriverId: "driver",
    });
  });
});
