import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [
      {
        name: "sb-database-auth-token",
        value:
          "base64-" +
          Buffer.from(
            JSON.stringify({
              access_token: "a.b.c",
              refresh_token: "r",
              token_type: "bearer",
              expires_at: 4102444800,
              expires_in: 3600,
              user: { id: "u1" },
            })
          ).toString("base64url"),
      },
    ],
    get: () => undefined,
    set: () => {},
  }),
  headers: async () =>
    new Headers({
      "x-cradle-verified-user-id": "u0",
      "x-cradle-verified-staff-json": encodeURIComponent(
        JSON.stringify({
          id: "s0",
          full_name: "M0",
          nickname: null,
          system_role: "crm",
          staff_type: "csr",
          branch_id: "b1",
          avatar_url: null,
          branches: { name: "Main" },
        })
      ),
    }),
}));
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const plus = (n: number) =>
  new Date(Date.now() + 8 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const staff = Array.from({ length: 45 }, (_, i) => ({
  id: `s${i}`,
  branch_id: "b1",
  system_role: i === 0 ? "crm" : i > 41 ? "driver" : "staff",
  staff_type: i === 0 ? "csr" : i > 41 ? "driver" : "therapist",
  full_name: `M${i}`,
  nickname: null,
  tier: "mid",
  is_active: true,
  is_head: false,
  phone: null,
  auth_user_id: `u${i}`,
  archived_at: null,
  merged_into_staff_id: null,
  metadata: {},
  branches: { id: "b1", name: "Main" },
  created_at: null,
  identity_verified_at: null,
}));
const booking = (i: number, date: string, home = false) => ({
  id: `k${date}${i}`,
  order_id: `o${date}${i >> 1}`,
  attendee_id: `a${i}`,
  branch_id: "b1",
  staff_id: `s${i + 1}`,
  driver_id: home ? "s43" : null,
  requested_staff_id: null,
  therapist_selection_source: null,
  booking_date: date,
  start_time: "14:00:00",
  end_time: "15:00:00",
  status: "confirmed",
  type: home ? "home_service" : "walkin",
  delivery_type: home ? "home_service" : "in_spa",
  resource_id: home ? null : `r${i % 8}`,
  service_id: "v1",
  payment_status: "unpaid",
  payment_method: "cash",
  amount_paid: 0,
  metadata: { price_paid: 400 },
  booking_progress_status: "not_started",
  customers: { full_name: "C", phone: null },
  services: { name: "Massage", duration_minutes: 60, metadata: {} },
  staff: { id: `s${i + 1}`, full_name: "T" },
  therapist: { id: `s${i + 1}`, full_name: "T" },
  branches: { name: "Main", latitude: 10.6, longitude: 122.9 },
  created_at: new Date().toISOString(),
});
const todays = [
  ...Array.from({ length: 20 }, (_, i) => booking(i, today)),
  ...[21, 22, 23].map((i) => booking(i, today, true)),
];
const future = Array.from({ length: 10 }, (_, i) => booking(i, plus(2)));
/** Cloudflare's free plan stops a request at 50 calls. Sign-in checks use up to two more. */
const MAX_CALLS = 46;
const calls: string[] = [];
function setup() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://database.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "k");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "k");
  vi.stubEnv("CRADLEHUB_DRIVER_JOURNEYS_ENABLED", "true");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input instanceof Request ? input.url : input));
      const q = decodeURIComponent(u.search);
      calls.push(`${init?.method ?? "GET"} ${u.pathname} ${q}`);
      if (u.pathname.includes("/auth/v1/user"))
        return Response.json({
          id: "u0",
          email: "a@b.c",
          aud: "authenticated",
          role: "authenticated",
          app_metadata: {},
          user_metadata: {},
        });
      const t = u.pathname.split("/rest/v1/")[1] ?? "";
      const p = u.searchParams;
      let rows: Record<string, unknown>[] = [];
      if (t === "staff") {
        rows = staff;
        if (p.get("auth_user_id")) rows = [staff[0]!];
        const inId = p
          .get("id")
          ?.match(/^in\.\((.*)\)/)?.[1]
          ?.split(",");
        if (inId) rows = rows.filter((r) => inId.includes(String(r.id)));
      }
      if (t === "branches")
        rows = [{ id: "b1", name: "Main", is_active: true, latitude: 10.6, longitude: 122.9 }];
      if (t === "bookings") {
        const bd = p.getAll("booking_date").join();
        rows = bd.includes("gt.") || q.includes("order_id=in.") ? future : todays;
        if (q.includes("home_service")) rows = rows.filter((r) => r.type === "home_service");
        if (q.includes("status=in.(pending") && !q.includes("confirmed")) rows = [];
      }
      if (t === "branch_resources")
        rows = Array.from({ length: 8 }, (_, i) => ({
          id: `r${i}`,
          name: `Room ${i}`,
          capacity: 2,
          is_active: true,
        }));
      if (t === "staff_schedules")
        rows = staff.map((s) => ({
          id: s.id,
          staff_id: s.id,
          day_of_week: new Date().getDay(),
          shift_type: "single",
          start_time: "10:00:00",
          end_time: "23:00:00",
          is_active: true,
          window_order: 1,
          ends_next_day: false,
        }));
      if (t === "branch_services")
        rows = [
          {
            id: "bs1",
            branch_id: "b1",
            service_id: "v1",
            is_active: true,
            available_in_spa: true,
            available_home_service: true,
            visibility: "public",
            booking_visibility: "public",
            services: {
              id: "v1",
              name: "Massage",
              is_active: true,
              duration_minutes: 60,
              service_categories: { name: "Massage" },
            },
          },
        ];
      if (t === "staff_services") rows = staff.map((s) => ({ staff_id: s.id, service_id: "v1" }));
      if (t === "v_booking_order_financial_summaries")
        rows = [
          {
            order_id: todays[0]!.order_id,
            total_payable: 800,
            net_allocated: 0,
            payment_state: "unpaid",
          },
        ];
      if (t === "staff_shift_checkins")
        rows = staff.map((s, i) => ({
          id: `c${i}`,
          staff_id: s.id,
          status: "checked_in",
          checked_in_at: new Date().toISOString(),
          checked_out_at: null,
          shift_date: today,
          attendance_business_date: today,
        }));
      const head = init?.method === "HEAD";
      const single = new Headers(init?.headers).get("accept")?.includes("vnd.pgrst.object");
      return new Response(head ? null : JSON.stringify(single ? (rows[0] ?? null) : rows), {
        headers: {
          "content-type": "application/json",
          "content-range": rows.length ? `0-${rows.length - 1}/${rows.length}` : "*/0",
        },
      });
    })
  );
}
beforeEach(() => {
  calls.length = 0;
  setup();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function expectWithinLimit() {
  expect(calls.length).toBeGreaterThan(10);
  expect(calls.length).toBeLessThanOrEqual(MAX_CALLS);
  expect(calls.filter((call, index) => calls.indexOf(call) !== index)).toEqual([]);
}

describe("database calls made by front desk screens on a busy day", () => {
  it("loads the whole live board", async () => {
    const { getCradleLiveData } = await import("@/lib/cradle-live/query");
    const board = await getCradleLiveData();
    expect(board.errors).toEqual([]);
    expect(board.bookings).toHaveLength(todays.length);
    expect(board.staff).toHaveLength(41);
    expect(board.rooms).toHaveLength(8);
    expect(board.events?.length).toBeGreaterThan(0);
    expectWithinLimit();
  });

  it("loads Intake", async () => {
    const { default: Page } = await import("@/app/(dashboard)/crm/today/page");
    await Page({ searchParams: Promise.resolve({}) });
    expectWithinLimit();
  });

  it("loads Schedule", async () => {
    const { default: Page } = await import("@/app/(dashboard)/crm/schedule/page");
    await Page({ searchParams: Promise.resolve({}) });
    expectWithinLimit();
  });
});
