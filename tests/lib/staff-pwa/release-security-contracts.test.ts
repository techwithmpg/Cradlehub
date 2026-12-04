import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const hoisted = vi.hoisted(() => ({
  getStaffPwaContext: vi.fn(),
  getStaffNotices: vi.fn(),
  clockOutFromStaffPortalAction: vi.fn(),
  loadStaffNotices: vi.fn(),
  authGetUser: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: hoisted.revalidatePath,
}));

vi.mock("@/lib/staff-pwa/staff-context", () => ({
  getStaffPwaContext: hoisted.getStaffPwaContext,
}));

vi.mock("@/lib/staff-pwa/notices-runtime", () => ({
  getStaffNotices: hoisted.getStaffNotices,
  loadStaffNotices: hoisted.loadStaffNotices,
}));

vi.mock("@/app/(dashboard)/staff-portal/actions", () => ({
  clockOutFromStaffPortalAction: hoisted.clockOutFromStaffPortalAction,
}));

vi.mock("@/lib/notifications/queries", () => ({
  respondToAttendanceIssueAction: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: hoisted.authGetUser },
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({})),
}));

import { GET as getNoticesRoute, POST as postNoticesRoute } from "@/app/api/staff/notices/route";
import { POST as postClockOutRoute } from "@/app/api/staff/attendance/clock-out/route";
import { markAllStaffNoticesReadAction } from "@/lib/staff-pwa/notice-actions";
import {
  getShiftSwapContextAction,
  submitGroupedShiftRequestsAction,
} from "@/lib/schedule/shift-swap-actions";

describe("Staff PWA P1 release security and contract fixes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401/403 and private no-store headers on /api/staff/notices GET", async () => {
    hoisted.getStaffPwaContext.mockRejectedValueOnce(new Error("Unauthorized"));
    const res401 = await getNoticesRoute();
    expect(res401.status).toBe(401);
    expect(res401.headers.get("cache-control")).toBe("private, no-store");
    await expect(res401.json()).resolves.toMatchObject({ items: [], unreadCount: 0 });

    hoisted.getStaffPwaContext.mockRejectedValueOnce(new Error("Staff workspace unavailable."));
    const res403 = await getNoticesRoute();
    expect(res403.status).toBe(403);
    expect(res403.headers.get("cache-control")).toBe("private, no-store");
  });

  it("enforces same-origin, auth status codes, and 400 malformed JSON on /api/staff/notices POST", async () => {
    const crossOriginReq = new NextRequest("https://www.cradlewellnessliving.com/api/staff/notices", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ action: "mark_all_read" }),
    });
    const resOrigin = await postNoticesRoute(crossOriginReq);
    expect(resOrigin.status).toBe(403);
    expect(resOrigin.headers.get("cache-control")).toBe("private, no-store");

    hoisted.getStaffPwaContext.mockRejectedValueOnce(new Error("Unauthorized"));
    const unauthReq = new NextRequest("https://www.cradlewellnessliving.com/api/staff/notices", {
      method: "POST",
      headers: { origin: "https://www.cradlewellnessliving.com", "content-type": "application/json" },
      body: JSON.stringify({ action: "mark_all_read" }),
    });
    const res401 = await postNoticesRoute(unauthReq);
    expect(res401.status).toBe(401);

    hoisted.getStaffPwaContext.mockResolvedValueOnce({ staff: { id: "s1" } });
    const badJsonReq = new NextRequest("https://www.cradlewellnessliving.com/api/staff/notices", {
      method: "POST",
      headers: { origin: "https://www.cradlewellnessliving.com", "content-type": "application/json" },
      body: "{bad-json",
    });
    const res400 = await postNoticesRoute(badJsonReq);
    expect(res400.status).toBe(400);
    await expect(res400.json()).resolves.toMatchObject({ ok: false, error: "Invalid JSON payload." });
  });

  it("enforces same-origin and 401 unauthorized mapping on /api/staff/attendance/clock-out POST", async () => {
    const crossSiteReq = new NextRequest(
      "https://www.cradlewellnessliving.com/api/staff/attendance/clock-out",
      {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site" },
      }
    );
    const res403 = await postClockOutRoute(crossSiteReq);
    expect(res403.status).toBe(403);
    expect(res403.headers.get("cache-control")).toBe("private, no-store");

    hoisted.clockOutFromStaffPortalAction.mockResolvedValueOnce({
      ok: false,
      code: "unauthorized",
      title: "Sign in required",
      message: "Sign in again before clocking out.",
    });
    const sameOriginReq = new NextRequest(
      "https://www.cradlewellnessliving.com/api/staff/attendance/clock-out",
      {
        method: "POST",
        headers: { origin: "https://www.cradlewellnessliving.com" },
      }
    );
    const res401 = await postClockOutRoute(sameOriginReq);
    expect(res401.status).toBe(401);
    expect(res401.headers.get("cache-control")).toBe("private, no-store");
  });

  it("marks unread Stage C cross-branch notices as read using their authorized branch_ids", async () => {
    const calls: Array<{ op: string; args: unknown[] }> = [];
    const chain: Record<string, unknown> = {};
    chain.update = vi.fn((...args: unknown[]) => {
      calls.push({ op: "update", args });
      return chain;
    });
    chain.in = vi.fn((...args: unknown[]) => {
      calls.push({ op: "in", args });
      return chain;
    });
    chain.eq = vi.fn((...args: unknown[]) => {
      calls.push({ op: "eq", args });
      return chain;
    });
    chain.is = vi.fn((...args: unknown[]) => {
      calls.push({ op: "is", args });
      return chain;
    });
    chain.select = vi.fn(async () => ({
      data: [{ id: "n-home" }, { id: "n-stage-c" }],
      error: null,
    }));

    hoisted.loadStaffNotices.mockResolvedValueOnce({
      db: { from: () => chain },
      staff: { id: "staff-1", branch_id: "branch-home" },
      current: [
        {
          id: "n-home",
          branch_id: "branch-home",
          status: "unread",
          recipient_staff_id: "staff-1",
          target_workspace: "staff",
        },
        {
          id: "n-stage-c",
          branch_id: "branch-receiving",
          status: "unread",
          recipient_staff_id: "staff-1",
          target_workspace: "staff",
        },
      ],
    });

    const result = await markAllStaffNoticesReadAction();
    expect(result).toEqual({ ok: true, updatedCount: 2 });
    const branchInCall = calls.find((c) => c.op === "in" && c.args[0] === "branch_id");
    expect(branchInCall?.args[1]).toEqual(["branch-home", "branch-receiving"]);
  });

  it("validates ISO calendar dates, max selection count, and horizon in shift request actions", async () => {
    const badContext = await getShiftSwapContextAction("not-a-date");
    expect(badContext).toEqual({
      ok: false,
      error: "Invalid date format. Expected YYYY-MM-DD.",
    });

    const invalidCalendar = await getShiftSwapContextAction("2026-02-30");
    expect(invalidCalendar).toEqual({
      ok: false,
      error: "Invalid date format. Expected YYYY-MM-DD.",
    });

    const tooMany = await submitGroupedShiftRequestsAction({
      dates: Array.from({ length: 15 }, (_, idx) => `2026-12-${String(idx + 10).padStart(2, "0")}`),
      colleagueStaffId: "peer-1",
      requestKind: "swap",
    });
    expect(tooMany.ok).toBe(false);
    expect(tooMany.failedCount).toBe(15);

    const invalidBatch = await submitGroupedShiftRequestsAction({
      dates: ["not-a-date", "2026-02-30", "2099-01-01"],
      colleagueStaffId: "peer-1",
      requestKind: "swap",
    });
    expect(invalidBatch.ok).toBe(false);
    expect(invalidBatch.submittedCount).toBe(0);
    expect(invalidBatch.failedCount).toBe(3);
  });
});
