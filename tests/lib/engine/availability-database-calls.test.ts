import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/services/service-catalog", () => ({
  validateBranchServiceEligibility: vi.fn(async () => ({ ok: true })),
}));

import { getAvailableSlots, getAvailableSlotsForOrder } from "@/lib/engine/availability";

/** Cloudflare's free plan stops a request at 50 calls. Leave room for the route's own. */
const MAX_CALLS = 30;
const SERVER_ROW_LIMIT = 1_000;
const BRANCH = "b1";
const DATE = "2099-01-05";
const staff = Array.from({ length: 45 }, (_, i) => ({
  id: `staff-${String(i).padStart(2, "0")}`,
  branch_id: BRANCH,
  is_active: true,
  staff_type: "therapist",
  system_role: "staff",
  archived_at: null,
  merged_into_staff_id: null,
  metadata: {},
}));
const times = Array.from({ length: 26 }, (_, i) => {
  const minutes = 9 * 60 + i * 30;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:00`;
});
const slotRows = staff.flatMap((member) =>
  times.map((slot_time) => ({
    staff_id: member.id,
    staff_name: member.id,
    staff_tier: "mid",
    slot_time,
    available: true,
  }))
);

const calls: string[] = [];
function database(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const table = url.pathname.split("/rest/v1/")[1] ?? "";
  calls.push(`${init?.method ?? "GET"} ${table}`);
  const inList = (column: string) =>
    url.searchParams
      .get(column)
      ?.match(/^in\.\((.*)\)$/)?.[1]
      ?.replaceAll('"', "")
      .split(",");
  let rows: unknown[] = [];
  if (table === "staff") rows = staff;
  if (table === "services") {
    rows = (inList("id") ?? []).map((id) => ({
      id,
      name: "Massage",
      duration_minutes: 60,
      buffer_before: 0,
      buffer_after: 0,
      service_categories: { name: "Massage Services" },
    }));
  }
  if (table === "staff_services") {
    rows = (inList("service_id") ?? []).flatMap((service_id) =>
      staff.map((member) => ({ staff_id: member.id, service_id }))
    );
  }
  if (table === "staff_schedules") {
    rows = staff.map((member) => ({
      id: member.id,
      staff_id: member.id,
      shift_type: "single",
      start_time: "09:00:00",
      end_time: "23:00:00",
      is_active: true,
      window_order: 1,
      ends_next_day: false,
    }));
  }
  if (table === "rpc/get_available_slots") {
    const wanted = new Set(inList("staff_id"));
    const all = slotRows.filter((row) => wanted.has(row.staff_id));
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Math.min(Number(url.searchParams.get("limit") ?? all.length), SERVER_ROW_LIMIT);
    const page = all.slice(offset, offset + limit);
    return Promise.resolve(
      Response.json(page, {
        status: page.length < all.length ? 206 : 200,
        headers: { "content-range": `${offset}-${offset + page.length - 1}/${all.length}` },
      })
    );
  }
  const single = new Headers(init?.headers).get("accept")?.includes("vnd.pgrst.object");
  return Promise.resolve(Response.json(single ? (rows[0] ?? null) : rows));
}

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://database.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-key");
  vi.stubGlobal("fetch", vi.fn(database));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("database calls made by the booking time search", () => {
  it("finds every therapist's times past the row limit without one call per therapist", async () => {
    const slots = await getAvailableSlots({
      branchId: BRANCH,
      serviceId: "service-1",
      date: DATE,
      requireStaffServiceAssignment: true,
      selectedDurationMinutes: 60,
    });
    expect(new Set(slots.map((slot) => slot.staff_id)).size).toBe(45);
    expect(slotRows.length).toBeGreaterThan(SERVER_ROW_LIMIT);
    expect(calls.filter((call) => call.includes("get_available_slots"))).toHaveLength(2);
    expect(calls.length).toBeLessThan(MAX_CALLS);
  });

  it("stays within the limit for a group of six with different services", async () => {
    const slots = await getAvailableSlotsForOrder({
      branchId: BRANCH,
      date: DATE,
      requireStaffServiceAssignment: true,
      attendees: Array.from({ length: 6 }, (_, i) => ({
        id: `guest-${i}`,
        serviceIds: [`service-${i % 3}`],
        selectedDurationMinutes: [60],
      })),
    });
    expect(slots.some((slot) => slot.available)).toBe(true);
    expect(calls.length).toBeLessThan(MAX_CALLS);
  });

  it("reports a failed query instead of an empty day", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes("get_available_slots")
          ? Promise.resolve(Response.json({ message: "timeout" }, { status: 500 }))
          : database(input, init)
      )
    );
    await expect(
      getAvailableSlots({ branchId: BRANCH, serviceId: "service-1", date: DATE })
    ).rejects.toThrow("Availability query failed");
  });
});
