import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";

vi.mock("server-only", () => ({}));

type QueryResult = { data: Array<Record<string, unknown>>; error: Error | null };
type SnapshotRow = {
  booking_id: string;
  staff_id: string;
  lat: number;
  lng: number;
  recorded_at: string;
  accuracy_meters: number | null;
  source: string;
};

const mocks = vi.hoisted(() => ({
  origin: vi.fn(),
  journeys: vi.fn(),
  bookings: [] as Array<Record<string, unknown>>,
  snapshots: [] as SnapshotRow[],
  bookingResponse: null as Promise<QueryResult> | null,
  errors: {} as Record<string, Error | null>,
}));

vi.mock("@/lib/home-service/distance-service", () => ({
  getHomeServiceBranchRouteOrigin: mocks.origin,
}));
vi.mock("@/lib/driver/dispatch", () => ({ readDispatchJourneys: mocks.journeys }));

type QueryCall = { table: string; filters: unknown[][] };
const calls: QueryCall[] = [];

function resultFor(table: string): QueryResult | Promise<QueryResult> {
  if (table === "bookings") {
    return (
      mocks.bookingResponse ??
      Promise.resolve({ data: mocks.bookings, error: mocks.errors.bookings ?? null })
    );
  }
  if (table === "staff") {
    return Promise.resolve({
      data: [
        { id: "driver-a", full_name: "Driver A", nickname: null },
        { id: "driver-b", full_name: "Driver B", nickname: null },
      ],
      error: mocks.errors.staff ?? null,
    });
  }
  if (table === "staff_location_snapshots") {
    return Promise.resolve({
      data: mocks.snapshots as unknown as Array<Record<string, unknown>>,
      error: mocks.errors.staff_location_snapshots ?? null,
    });
  }
  return Promise.resolve({ data: [], error: null });
}

const client = {
  from(table: string) {
    const call: QueryCall = { table, filters: [] };
    calls.push(call);
    const query = {
      select: (...args: unknown[]) => {
        call.filters.push(["select", ...args]);
        return query;
      },
      eq: (...args: unknown[]) => {
        call.filters.push(["eq", ...args]);
        return query;
      },
      in: (...args: unknown[]) => {
        call.filters.push(["in", ...args]);
        return query;
      },
      order: (...args: unknown[]) => {
        call.filters.push(["order", ...args]);
        return query;
      },
      range: (...args: unknown[]) => {
        call.filters.push(["range", ...args]);
        return query;
      },
      then: (
        resolve: (value: QueryResult) => unknown,
        reject?: (reason: unknown) => unknown
      ) => Promise.resolve(resultFor(table)).then(resolve, reject),
    };
    return query;
  },
} as unknown as SupabaseClient<Database>;

import { getDispatchData } from "@/lib/queries/dispatch-queries";

function booking(id: string, driverId: string): Record<string, unknown> {
  return {
    id,
    branch_id: "branch-a",
    booking_date: "2026-12-18",
    start_time: "10:00",
    end_time: "11:00",
    status: "confirmed",
    booking_progress_status: "travel_started",
    driver_id: driverId,
    staff_id: "provider-a",
    payment_status: "paid",
    metadata: {
      home_service_address: { full_address: "Synthetic destination", lat: 10.6, lng: 122.9 },
    },
    services: { name: "Massage", duration_minutes: 60 },
    therapist: { id: "provider-a", full_name: "Provider A", nickname: null },
    customers: { full_name: "Synthetic Customer" },
    branches: { name: null, latitude: null, longitude: null, maps_embed_url: null },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

const originalJourneyFlag = process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED;

beforeEach(() => {
  calls.length = 0;
  mocks.bookings = [];
  mocks.snapshots = [];
  mocks.bookingResponse = null;
  mocks.errors = {};
  mocks.origin.mockReset().mockResolvedValue(null);
  mocks.journeys.mockReset().mockResolvedValue([]);
  process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED = "false";
});

afterEach(() => {
  if (originalJourneyFlag === undefined) delete process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED;
  else process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED = originalJourneyFlag;
});

const args = {
  branchId: "branch-a",
  date: "2026-12-18",
  role: "crm",
  throwOnError: true,
  supabase: client,
};

describe("CRM Dispatch query performance", () => {
  it("starts branch-origin and journey reads before the bookings response arrives", async () => {
    process.env.CRADLEHUB_DRIVER_JOURNEYS_ENABLED = "true";
    const firstPage = deferred<QueryResult>();
    mocks.bookingResponse = firstPage.promise;

    const pending = getDispatchData(args);
    expect(mocks.origin).toHaveBeenCalledWith("branch-a", {
      client,
      throwOnError: true,
    });
    expect(mocks.journeys).toHaveBeenCalledWith(client, "branch-a");

    firstPage.resolve({ data: [], error: null });
    await expect(pending).resolves.toMatchObject({ items: [], transportJourneys: [] });
  });

  it("uses one scoped location read and keeps the latest snapshot per booking", async () => {
    mocks.bookings = [booking("booking-a", "driver-a"), booking("booking-b", "driver-b")];
    mocks.snapshots = [
      {
        booking_id: "booking-a",
        staff_id: "driver-a",
        lat: 10.61,
        lng: 122.91,
        recorded_at: "2026-12-18T10:05:00Z",
        accuracy_meters: 4,
        source: "native",
      },
      {
        booking_id: "booking-b",
        staff_id: "driver-b",
        lat: 10.62,
        lng: 122.92,
        recorded_at: "2026-12-18T10:04:00Z",
        accuracy_meters: 5,
        source: "native",
      },
      {
        booking_id: "booking-a",
        staff_id: "driver-a",
        lat: 10.5,
        lng: 122.8,
        recorded_at: "2026-12-18T10:00:00Z",
        accuracy_meters: 8,
        source: "native",
      },
    ];
    mocks.origin.mockResolvedValue({
      branchId: "branch-a",
      branchName: "Main",
      lat: 10.6,
      lng: 122.9,
    });

    const result = await getDispatchData(args);
    const snapshotCalls = calls.filter((call) => call.table === "staff_location_snapshots");
    expect(snapshotCalls).toHaveLength(1);
    expect(snapshotCalls[0]?.filters).toEqual(
      expect.arrayContaining([
        ["eq", "branch_id", "branch-a"],
        ["in", "booking_id", ["booking-a", "booking-b"]],
        ["in", "staff_id", ["driver-a", "driver-b"]],
        ["order", "recorded_at", { ascending: false }],
      ])
    );
    expect(result.items).toMatchObject([
      { id: "booking-a", currentLocation: { lat: 10.61, lng: 122.91 }, branchLat: 10.6 },
      { id: "booking-b", currentLocation: { lat: 10.62, lng: 122.92 }, branchLat: 10.6 },
    ]);
  });

  it("keeps branch-origin failures truthful", async () => {
    mocks.origin.mockRejectedValue(new Error("Branch lookup unavailable"));
    await expect(getDispatchData(args)).rejects.toThrow("Branch lookup unavailable");
  });

  it("keeps batched location failures truthful", async () => {
    mocks.bookings = [booking("booking-a", "driver-a")];
    mocks.errors.staff_location_snapshots = new Error("Location lookup unavailable");
    await expect(getDispatchData(args)).rejects.toThrow("Location lookup unavailable");
  });
});
