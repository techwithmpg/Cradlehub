/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

import {
  clearPinnedIdempotencyKey,
  resolvePinnedIdempotencyKey,
  type PinnedAttemptState,
} from "@/lib/idempotency/pinned-attempt";
import { clearSharedStationClientState } from "@/lib/station/client-storage";
import { validDriverMutation } from "@/lib/driver/http";
import {
  candidatePushWorkspaces,
  deliverWorkspaceNotificationPush,
  subscriptionMatchesNotification,
} from "@/lib/notifications/push/delivery";
import { evaluateLiveHandoverSignal } from "@/lib/queries/front-desk-duty-contract";
import { GET as followUpGet } from "@/app/api/agent/follow-up/route";
import { GET as closingGet } from "@/app/api/attendance/closing-interventions/route";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

let memoryLocalStorage: Storage;
let memorySessionStorage: Storage;

beforeEach(() => {
  memoryLocalStorage = createMemoryStorage();
  memorySessionStorage = createMemoryStorage();
  Object.defineProperty(window, "localStorage", {
    value: memoryLocalStorage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(window, "sessionStorage", {
    value: memorySessionStorage,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  memoryLocalStorage.clear();
  memorySessionStorage.clear();
});

describe("Operational sync stabilization regressions", () => {
  it("reuses pinned idempotency keys for identical retry payloads and rotates on change", () => {
    const ref: { current: PinnedAttemptState | null } = { current: null };
    const first = resolvePinnedIdempotencyKey(ref, "boutique_sale", { sku: "oil-1", qty: 1 });
    const retry = resolvePinnedIdempotencyKey(ref, "boutique_sale", { sku: "oil-1", qty: 1 });
    const modified = resolvePinnedIdempotencyKey(ref, "boutique_sale", { sku: "oil-1", qty: 2 });

    expect(retry).toBe(first);
    expect(modified).not.toBe(first);

    clearPinnedIdempotencyKey(ref);
    expect(ref.current).toBeNull();
  });

  it("clears shared-PC operator station storage and soft lock on sign-out or switch", () => {
    window.localStorage.setItem("cradlehub:last_active_ts", "1700000000");
    window.localStorage.setItem("cradlehub:pc_station_role", "cashier");
    window.localStorage.setItem("cradlehub:branch_station_assignments", "{}");
    window.localStorage.setItem("cradlehub:branch_station_assignments:branch-1", "{}");
    window.sessionStorage.setItem("cradlehub:workspace_soft_locked", "1");

    clearSharedStationClientState();

    expect(window.localStorage.getItem("cradlehub:last_active_ts")).toBeNull();
    expect(window.localStorage.getItem("cradlehub:pc_station_role")).toBeNull();
    expect(window.localStorage.getItem("cradlehub:branch_station_assignments")).toBeNull();
    expect(window.localStorage.getItem("cradlehub:branch_station_assignments:branch-1")).toBeNull();
    expect(window.sessionStorage.getItem("cradlehub:workspace_soft_locked")).toBeNull();
  });

  it("accepts native Bearer-authenticated driver mutations without browser Origin and blocks cross-site", () => {
    const sameOriginBrowser = new Request("https://cradle.test/api/staff/driver/journeys", {
      method: "POST",
      headers: {
        origin: "https://cradle.test",
        "content-type": "application/json",
      },
    });
    const nativeBearer = new Request("https://cradle.test/api/staff/driver/journeys", {
      method: "POST",
      headers: {
        authorization: "Bearer native-jwt-token",
        "content-type": "application/json",
      },
    });
    const crossSiteAttempt = new Request("https://cradle.test/api/staff/driver/journeys", {
      method: "POST",
      headers: {
        authorization: "Bearer native-jwt-token",
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
    });
    const unauthenticatedNoOrigin = new Request("https://cradle.test/api/staff/driver/journeys", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
    });

    expect(validDriverMutation(sameOriginBrowser)).toBe(true);
    expect(validDriverMutation(nativeBearer)).toBe(true);
    expect(validDriverMutation(crossSiteAttempt)).toBe(false);
    expect(validDriverMutation(unauthenticatedNoOrigin)).toBe(false);
  });

  it("routes Web Push notifications to manager, assistant_manager, and store_manager roles", () => {
    expect(candidatePushWorkspaces({ target_workspace: "manager", metadata: {} })).toEqual([
      "manager",
    ]);

    const notice = {
      id: "n-1",
      branch_id: "branch-main",
      target_workspace: "manager",
      target_role: null,
      recipient_staff_id: null,
      actor_staff_id: null,
      type: "booking_created",
      title: "Manager attention",
      body: "Branch update",
      entity_type: "booking",
      entity_id: "b-1",
      action_href: "/manager/bookings",
      priority: "high",
      status: "unread",
      requires_action: true,
      metadata: {},
      created_at: new Date().toISOString(),
      read_at: null,
      resolved_at: null,
      dedupe_key: "mgr:1",
    } as const;

    const sub = {
      id: "sub-1",
      auth_user_id: "u-mgr",
      staff_id: "s-mgr",
      branch_id: "branch-main",
      workspace: "manager",
      endpoint: "https://push.example.test/mgr",
      p256dh: "p".repeat(80),
      auth_secret: "a".repeat(22),
      user_agent: null,
      device_label: null,
      is_active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      last_success_at: null,
      last_failure_at: null,
      failure_count: 0,
    } as never;

    for (const system_role of ["manager", "assistant_manager", "store_manager"]) {
      expect(
        subscriptionMatchesNotification(
          sub,
          notice as never,
          {
            id: "s-mgr",
            auth_user_id: "u-mgr",
            branch_id: "branch-main",
            system_role,
            is_active: true,
          } as never,
          "all"
        )
      ).toBe(true);
    }
  });

  it("enforces CRON_SECRET on cron endpoints even outside NODE_ENV=production", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("CRON_SECRET", "top-secret");

    const followUpUnauthorized = await followUpGet(
      new NextRequest("http://localhost/api/agent/follow-up")
    );
    const closingUnauthorized = await closingGet(
      new NextRequest("http://localhost/api/attendance/closing-interventions")
    );

    expect(followUpUnauthorized.status).toBe(401);
    expect(closingUnauthorized.status).toBe(401);
  });

  it("wires scheduled push crons in vercel.json and preserves transactional SQL safeguards", () => {
    const vercel = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as {
      crons: Array<{ path: string; schedule: string }>;
    };
    expect(vercel.crons).toContainEqual({
      path: "/api/service-transition-push",
      schedule: "*/5 * * * *",
    });
    expect(vercel.crons).toContainEqual({
      path: "/api/driver-native-push",
      schedule: "*/5 * * * *",
    });

    const syncSql = readFileSync(
      join(process.cwd(), "supabase/migrations/20261205120000_operational_sync_stabilization.sql"),
      "utf8"
    );
    expect(syncSql).toContain("complete_due_service_sessions");
    expect(syncSql).toContain("pg_catalog, public, pg_temp");
    expect(syncSql).toContain("room_turnover_needed");
    expect(syncSql).toContain("commit_ops_session_extension_atomic");
    expect(syncSql).toContain("claim_crm_pending_booking_push");
    expect(syncSql).toContain("process_due_attendance_v2");
    expect(syncSql).toContain("commit_attendance_portal_clock_out");
    expect(syncSql).toContain("web_push_subscriptions_workspace_check");

    const transitionPushSql = readFileSync(
      join(process.cwd(), "supabase/migrations/20261205160000_service_transition_push_outbox.sql"),
      "utf8"
    );
    expect(transitionPushSql).toContain("service_transition_push_outbox");
    expect(transitionPushSql).toContain("claim_service_transition_push_jobs");
    expect(transitionPushSql).toContain("finish_service_transition_push_job");
    expect(transitionPushSql).toContain("service_transition_push_outbox_health");
    expect(transitionPushSql).not.toContain("PRICED_SERVICE_CONTINUATION_REQUIRED");

    const driverO4Sql = readFileSync(
      join(process.cwd(), "supabase/operations/driver-o4-journeys.sql"),
      "utf8"
    );
    expect(driverO4Sql).toContain("'booking_changed'");
    expect(typeof deliverWorkspaceNotificationPush).toBe("function");

    const boutiqueSql = readFileSync(
      join(process.cwd(), "supabase/migrations/20261204120000_boutique_operational_integration.sql"),
      "utf8"
    ).toLowerCase();
    expect(boutiqueSql).toContain("boutique_voucher_redemptions");
    expect(boutiqueSql).toContain("for share");
    expect(boutiqueSql).toContain("discount_receipt");
  });

  it("evaluates live CRM handover triggers for late/absent incoming staff & ended outgoing drawer custody without auto-transfer", () => {
    const baseSchedule = (shiftType: "opening" | "closing", startTime: string, endTime: string) => ({
      source: "individual" as const,
      status: "resolved" as const,
      state: "VALID_SCHEDULE" as const,
      isWorking: true,
      isDayOff: false,
      windows: [{ shiftType, startTime, endTime }],
    });

    const absentAndEnded = evaluateLiveHandoverSignal({
      nowMinute: 14 * 60 + 35, // 2:35 PM (closing started 2:00 PM -> 35m late/absent; opening ended 2:00 PM)
      currentStaffId: "crm-out",
      viewedBranchId: "branch-1",
      activeCashSession: {
        id: "sess-1",
        branchId: "branch-1",
        custodianId: "crm-out",
        custodianName: "Opening CRM",
      },
      crmOperators: [
        {
          staffId: "crm-out",
          fullName: "Opening CRM",
          systemRole: "crm",
          isCheckedIn: true,
          checkedInAt: "2026-12-05T01:00:00Z",
          schedule: baseSchedule("opening", "09:00", "14:00"),
        },
        {
          staffId: "crm-in",
          fullName: "Closing CRM",
          systemRole: "crm",
          isCheckedIn: false,
          hasOverride: true,
          schedule: baseSchedule("closing", "14:00", "22:00"),
        },
      ],
    });

    expect(absentAndEnded.outgoingShiftEndedWithDrawer).toBe(true);
    expect(absentAndEnded.scheduledIncomingCandidate?.isLate).toBe(true);
    expect(absentAndEnded.scheduledIncomingCandidate?.isAbsent).toBe(true);
    expect(absentAndEnded.scheduledIncomingCandidate?.hasOverride).toBe(true);
    expect(absentAndEnded.recommendedAlert?.kind).toBe("incoming_late");
    expect(absentAndEnded.recommendedAlert?.severity).toBe("warning");
    expect(absentAndEnded.recommendedAlert?.requiresManualHandover).toBe(true);
    expect(absentAndEnded.recommendedAlert?.message).toContain("absent");
    expect(absentAndEnded.recommendedAlert?.message).toContain("cash drawer remains open");
  });
});
