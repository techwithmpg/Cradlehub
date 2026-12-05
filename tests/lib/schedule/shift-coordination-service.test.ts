import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const {
  createOrUpdateNotificationMock,
  fromMock,
  mockState,
  rpcMock,
  upsertMock,
  deleteMock,
  updateMock,
} = vi.hoisted(() => {
  const mockState = {
    staffRows: [] as Array<Record<string, unknown>>,
    scheduleRows: [] as Array<Record<string, unknown>>,
    overrideRows: [] as Array<Record<string, unknown>>,
    bookingRows: [] as Array<Record<string, unknown>>,
    notificationRows: [] as Array<Record<string, unknown>>,
    singleNotification: null as Record<string, unknown> | null,
    claimReturnsNull: false,
    upsertError: null as { message: string } | null,
  };

  const upsertMock = vi.fn(async () => ({ error: mockState.upsertError }));
  const rpcMock = vi.fn<(...args: unknown[]) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>>();
  const deleteMock = vi.fn(() => {
    throw new Error("schedule_overrides.delete() must NOT be called");
  });
  const updateMock = vi.fn();

  function makeQuery(table: string) {
    const filters: Array<{ op: string; col: string; val: unknown }> = [];
    let mode: "select" | "update" = "select";
    let updatePayload: Record<string, unknown> | null = null;

    const resolveRows = () => {
      let base: Array<Record<string, unknown>> = [];
      if (table === "staff") base = mockState.staffRows;
      if (table === "staff_schedules") base = mockState.scheduleRows;
      if (table === "schedule_overrides") base = mockState.overrideRows;
      if (table === "bookings") base = mockState.bookingRows;
      if (table === "workspace_notifications") base = mockState.notificationRows;

      return base.filter((row) =>
        filters.every((f) => {
          if (f.op === "eq") return row[f.col] === f.val;
          if (f.op === "neq") return row[f.col] !== f.val;
          if (f.op === "in") return (f.val as unknown[]).includes(row[f.col]);
          if (f.op === "is") return row[f.col] === f.val;
          if (f.op === "gte") return String(row[f.col]) >= String(f.val);
          if (f.op === "lte") return String(row[f.col]) <= String(f.val);
          return true;
        })
      );
    };

    const builder: Record<string, unknown> = {
      select() {
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push({ op: "eq", col, val });
        return builder;
      },
      neq(col: string, val: unknown) {
        filters.push({ op: "neq", col, val });
        return builder;
      },
      in(col: string, val: unknown[]) {
        filters.push({ op: "in", col, val });
        return builder;
      },
      is(col: string, val: unknown) {
        filters.push({ op: "is", col, val });
        return builder;
      },
      gte(col: string, val: unknown) {
        filters.push({ op: "gte", col, val });
        return builder;
      },
      lte(col: string, val: unknown) {
        filters.push({ op: "lte", col, val });
        return builder;
      },
      order() {
        return builder;
      },
      or() {
        return builder;
      },
      limit() {
        return builder;
      },
      update(payload: Record<string, unknown>) {
        mode = "update";
        updatePayload = payload;
        updateMock(table, payload);
        return builder;
      },
      upsert: upsertMock,
      delete: deleteMock,
      async maybeSingle() {
        if (table === "workspace_notifications" && mode === "update") {
          if (mockState.claimReturnsNull) {
            return { data: null, error: null };
          }
          const matched = mockState.singleNotification ?? resolveRows()[0] ?? null;
          return { data: matched ? { id: matched.id } : null, error: null };
        }
        const matched = mockState.singleNotification ?? resolveRows()[0] ?? null;
        return { data: matched, error: null };
      },
      then(resolve: (res: { data: unknown; error: null }) => void) {
        if (mode === "update") {
          resolve({ data: updatePayload ? [updatePayload] : [], error: null });
          return;
        }
        resolve({ data: resolveRows(), error: null });
      },
    };

    return builder;
  }

  const fromMock = vi.fn((table: string) => makeQuery(table));
  const createOrUpdateNotificationMock = vi.fn<
    (input: Record<string, unknown>) => Promise<boolean>
  >(async () => true);

  return {
    createOrUpdateNotificationMock,
    fromMock,
    mockState,
    rpcMock,
    upsertMock,
    deleteMock,
    updateMock,
  };
});

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: fromMock,
    rpc: (...args: unknown[]) => rpcMock(...args),
  }),
}));
vi.mock("@/lib/notifications/workflow-notifications-store", () => ({
  createOrUpdateNotification: createOrUpdateNotificationMock,
  dispatchPushForNotificationIds: vi.fn(async () => undefined),
}));
vi.mock("@/lib/optimization/auto-reevaluate", () => ({
  scheduleBranchOptimizationReevaluation: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));

import {
  cancelShiftRequestAsCrm,
  createSingleShiftCoordinationRequest,
  getPortalDataForStaff,
  respondToShiftCoordinationRequest,
  submitGroupedShiftRequestsForStaff,
} from "@/lib/schedule/shift-coordination-service";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BRANCH_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ALICE_ID = "11111111-1111-4111-8111-111111111111";
const BEA_ID = "22222222-2222-4222-8222-222222222222";
const DRIVER_A_ID = "33333333-3333-4333-8333-333333333333";
const DRIVER_B_ID = "44444444-4444-4444-8444-444444444444";

describe("shift-coordination-service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rpcMock.mockReset();
    rpcMock.mockResolvedValue({
      data: null,
      error: { message: "Could not find the function public.rpc in the schema cache", code: "PGRST202" },
    });
    mockState.claimReturnsNull = false;
    mockState.upsertError = null;
    mockState.singleNotification = null;
    mockState.bookingRows = [];
    mockState.overrideRows = [];
    mockState.notificationRows = [];
    mockState.staffRows = [
      {
        id: ALICE_ID,
        full_name: "Alice Reyes",
        nickname: "Alice",
        branch_id: BRANCH_ID,
        system_role: "staff",
        staff_type: "therapist",
        is_active: true,
        archived_at: null,
        merged_into_staff_id: null,
      },
      {
        id: BEA_ID,
        full_name: "Bea Santos",
        nickname: "Bea",
        branch_id: BRANCH_ID,
        system_role: "staff",
        staff_type: "therapist",
        is_active: true,
        archived_at: null,
        merged_into_staff_id: null,
      },
      {
        id: DRIVER_A_ID,
        full_name: "Carlos Driver",
        nickname: null,
        branch_id: BRANCH_ID,
        system_role: "driver",
        staff_type: "driver",
        is_active: true,
        archived_at: null,
        merged_into_staff_id: null,
      },
      {
        id: DRIVER_B_ID,
        full_name: "Dante Driver",
        nickname: null,
        branch_id: BRANCH_ID,
        system_role: "driver",
        staff_type: "driver",
        is_active: true,
        archived_at: null,
        merged_into_staff_id: null,
      },
    ];
    // Future date 2099-01-15 -> Thursday (day_of_week = 4)
    mockState.scheduleRows = [
      {
        id: "sched-a",
        staff_id: ALICE_ID,
        day_of_week: 4,
        start_time: "10:00",
        end_time: "19:00",
        shift_type: "single",
        is_active: true,
        window_order: 1,
        ends_next_day: false,
      },
      {
        id: "sched-b",
        staff_id: BEA_ID,
        day_of_week: 4,
        start_time: "13:00",
        end_time: "22:00",
        shift_type: "single",
        is_active: true,
        window_order: 1,
        ends_next_day: false,
      },
      {
        id: "sched-da",
        staff_id: DRIVER_A_ID,
        day_of_week: 4,
        start_time: "09:00",
        end_time: "18:00",
        shift_type: "single",
        is_active: true,
        window_order: 1,
        ends_next_day: false,
      },
    ];
  });

  it("passes a real UUID as entityId and targets driver workspace for driver recipients", async () => {
    // Use tomorrow dynamically in Manila date via 2026-12-24? No: ensure within 60 days from today!
    const future = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
    const dow = new Date(`${future}T12:00:00+08:00`).getUTCDay();
    mockState.scheduleRows = mockState.scheduleRows.map((row) => ({ ...row, day_of_week: dow }));

    const result = await createSingleShiftCoordinationRequest({
      branchId: BRANCH_ID,
      requesterStaffId: DRIVER_A_ID,
      colleagueStaffId: DRIVER_B_ID,
      targetDate: future,
      requestKind: "coverage",
      note: "Need coverage for doctor visit",
      initiatorMode: "crm_assisted",
      actorStaffId: ALICE_ID,
      crmCoordinatorName: "Front Desk Mei",
    });

    expect(result.ok).toBe(true);
    expect(result.requestId).toMatch(UUID_RE);
    expect(createOrUpdateNotificationMock).toHaveBeenCalledTimes(1);

    const payload = createOrUpdateNotificationMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload.targetWorkspace).toBe("driver");
    expect(payload.actionHref).toBe("/driver");
    expect(String(payload.entityId)).toMatch(UUID_RE);
    expect(String(payload.entityId)).not.toContain(":");
    expect((payload.metadata as Record<string, unknown>).initiatorMode).toBe("crm_assisted");
    expect((payload.metadata as Record<string, unknown>).requestKind).toBe("coverage");
  });

  it("handles multi-date submission with partial failures cleanly without duplicating successful dates", async () => {
    const day1 = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
    const day2 = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
    const dow1 = new Date(`${day1}T12:00:00+08:00`).getUTCDay();
    const dow2 = new Date(`${day2}T12:00:00+08:00`).getUTCDay();
    mockState.scheduleRows = [
      { id: "a1", staff_id: ALICE_ID, day_of_week: dow1, start_time: "10:00", end_time: "19:00", shift_type: "single", is_active: true, window_order: 1, ends_next_day: false },
      { id: "b1", staff_id: BEA_ID, day_of_week: dow1, start_time: "13:00", end_time: "22:00", shift_type: "single", is_active: true, window_order: 1, ends_next_day: false },
      { id: "a2", staff_id: ALICE_ID, day_of_week: dow2, start_time: "10:00", end_time: "19:00", shift_type: "single", is_active: true, window_order: 1, ends_next_day: false },
      { id: "b2", staff_id: BEA_ID, day_of_week: dow2, start_time: "13:00", end_time: "22:00", shift_type: "single", is_active: true, window_order: 1, ends_next_day: false },
    ];

    createOrUpdateNotificationMock
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    const res = await submitGroupedShiftRequestsForStaff(
      mockState.staffRows[0] as never,
      {
        dates: [day1, day2],
        colleagueStaffId: BEA_ID,
        requestKind: "swap",
        reason: "Rotating",
      }
    );

    expect(res.ok).toBe(false);
    expect(res.submittedCount).toBe(1);
    expect(res.failedCount).toBe(1);
    expect(res.results[0]).toMatchObject({ date: day1, ok: true });
    expect(res.results[1]).toMatchObject({ date: day2, ok: false });
  });

  it("uses atomic batch upsert without delete-before-insert and rolls back claimed notification on DB failure", async () => {
    const targetDate = new Date(Date.now() + 4 * 86400_000).toISOString().slice(0, 10);
    const dow = new Date(`${targetDate}T12:00:00+08:00`).getUTCDay();
    mockState.scheduleRows = mockState.scheduleRows.map((row) => ({ ...row, day_of_week: dow }));

    const requestId = "99999999-9999-4999-8999-999999999999";
    mockState.singleNotification = {
      id: "notif-1",
      type: "shift_swap_request",
      status: "unread",
      entity_id: requestId,
      actor_staff_id: ALICE_ID,
      recipient_staff_id: BEA_ID,
      metadata: {
        requestId,
        requestKind: "swap",
        targetDate,
        requesterStaffId: ALICE_ID,
        requesterName: "Alice",
        colleagueStaffId: BEA_ID,
        colleagueName: "Bea",
        requesterShiftSummary: "10:00 AM – 7:00 PM",
        colleagueShiftSummary: "1:00 PM – 10:00 PM",
      },
    };
    mockState.notificationRows = [mockState.singleNotification];
    mockState.upsertError = { message: "simulated DB error" };

    const res = await respondToShiftCoordinationRequest({
      actor: mockState.staffRows[1] as never,
      notificationId: "notif-1",
      decision: "accept",
    });

    expect(res.ok).toBe(false);
    expect(deleteMock).not.toHaveBeenCalled();
    expect(upsertMock).toHaveBeenCalledTimes(1);
    // Claim + compensation rollback update calls on workspace_notifications
    const notifUpdates = updateMock.mock.calls.filter((c) => c[0] === "workspace_notifications");
    expect(notifUpdates.length).toBeGreaterThanOrEqual(2);
    expect(notifUpdates[1]![1]).toMatchObject({ status: "unread", resolved_at: null, requires_action: true });
  });

  it("rejects concurrent double-acceptance safely when atomic claim fails", async () => {
    const targetDate = new Date(Date.now() + 4 * 86400_000).toISOString().slice(0, 10);
    const dow = new Date(`${targetDate}T12:00:00+08:00`).getUTCDay();
    mockState.scheduleRows = mockState.scheduleRows.map((row) => ({ ...row, day_of_week: dow }));

    mockState.singleNotification = {
      id: "notif-race",
      type: "shift_swap_request",
      status: "unread",
      entity_id: "99999999-9999-4999-8999-999999999998",
      actor_staff_id: ALICE_ID,
      recipient_staff_id: BEA_ID,
      metadata: {
        requestKind: "swap",
        targetDate,
        requesterStaffId: ALICE_ID,
        colleagueStaffId: BEA_ID,
        requesterShiftSummary: "10:00 AM – 7:00 PM",
        colleagueShiftSummary: "1:00 PM – 10:00 PM",
      },
    };
    mockState.claimReturnsNull = true;

    const res = await respondToShiftCoordinationRequest({
      actor: mockState.staffRows[1] as never,
      notificationId: "notif-race",
      decision: "accept",
    });

    expect(res.ok).toBe(false);
    expect(res.message).toContain("already handled");
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("notifies both requester and colleague when CRM cancels an awaiting shift request", async () => {
    const targetDate = new Date(Date.now() + 4 * 86400_000).toISOString().slice(0, 10);
    const reqId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    mockState.singleNotification = {
      id: "notif-crm-cancel",
      type: "shift_swap_request",
      status: "unread",
      entity_id: reqId,
      actor_staff_id: ALICE_ID,
      recipient_staff_id: BEA_ID,
      metadata: {
        requestId: reqId,
        requestKind: "coverage",
        targetDate,
        requesterStaffId: ALICE_ID,
        colleagueStaffId: BEA_ID,
      },
    };

    const res = await cancelShiftRequestAsCrm({
      branchId: BRANCH_ID,
      actorStaffId: ALICE_ID,
      actorName: "Front Desk Mei",
      notificationId: "notif-crm-cancel",
      reason: "Shift no longer needed",
    });

    expect(res.ok).toBe(true);
    expect(createOrUpdateNotificationMock).toHaveBeenCalledTimes(2);
    for (const call of createOrUpdateNotificationMock.mock.calls) {
      expect(String((call[0] as Record<string, unknown>).entityId)).toMatch(UUID_RE);
    }
  });

  it("isolates CRM coordinator personal portal view from CRM-assisted requests for other staff", async () => {
    const CRM_STAFF_ID = "55555555-5555-4555-8555-555555555555";
    const crmMember = {
      id: CRM_STAFF_ID,
      full_name: "Mei Coordinator",
      nickname: "Mei",
      branch_id: BRANCH_ID,
      system_role: "csr",
      staff_type: "csr",
      is_active: true,
      archived_at: null,
      merged_into_staff_id: null,
    };
    const futureDate = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
    mockState.notificationRows = [
      {
        id: "crm-assisted-notif",
        branch_id: BRANCH_ID,
        type: "shift_swap_request",
        title: "Shift Swap Request from Alice",
        body: "Mei coordinated a shift swap",
        entity_id: "77777777-7777-4777-8777-777777777777",
        actor_staff_id: CRM_STAFF_ID,
        recipient_staff_id: BEA_ID,
        status: "unread",
        created_at: new Date().toISOString(),
        resolved_at: null,
        metadata: {
          initiatorMode: "crm_assisted",
          crmCoordinatorName: "Mei",
          targetDate: futureDate,
          requesterStaffId: ALICE_ID,
          requesterName: "Alice",
          colleagueStaffId: BEA_ID,
          colleagueName: "Bea",
        },
      },
    ];

    const portal = await getPortalDataForStaff(crmMember);
    expect(portal.ok).toBe(true);
    if (portal.ok) {
      expect(portal.outgoingSwaps).toHaveLength(0);
      expect(portal.incomingSwaps).toHaveLength(0);
      expect(portal.days.every((d) => !d.hasPendingOutgoing)).toBe(true);
    }
  });

  it("uses transactional accept_shift_coordination_request RPC when available and blocks race conflicts without falling back", async () => {
    const now = new Date();
    const diffDays = ((4 - now.getUTCDay() + 7) % 7) || 7;
    const targetDate = new Date(now.getTime() + diffDays * 86400_000).toISOString().slice(0, 10);
    const reqId = "99999999-9999-4999-8999-999999999999";
    mockState.singleNotification = {
      id: "notif-rpc-accept",
      type: "shift_swap_request",
      status: "unread",
      entity_id: reqId,
      actor_staff_id: ALICE_ID,
      recipient_staff_id: BEA_ID,
      metadata: {
        requestId: reqId,
        requestKind: "swap",
        targetDate,
        requesterStaffId: ALICE_ID,
        requesterName: "Alice",
        colleagueStaffId: BEA_ID,
        colleagueName: "Bea",
      },
    };

    rpcMock.mockResolvedValueOnce({
      data: { ok: false, code: "ALREADY_HANDLED", message: "This shift request was already handled or superseded." },
      error: null,
    });

    const beaMember = mockState.staffRows[1] as {
      id: string;
      full_name: string;
      nickname: string | null;
      branch_id: string | null;
      system_role: string;
      staff_type: string | null;
      is_active: boolean;
    };

    const rejected = await respondToShiftCoordinationRequest({
      actor: beaMember,
      notificationId: "notif-rpc-accept",
      decision: "accept",
    });

    expect(rejected.ok).toBe(false);
    expect(rejected.message).toContain("already handled");
    expect(upsertMock).not.toHaveBeenCalled();

    rpcMock.mockResolvedValueOnce({
      data: { ok: true, request_id: reqId, superseded_count: 1 },
      error: null,
    });

    const accepted = await respondToShiftCoordinationRequest({
      actor: beaMember,
      notificationId: "notif-rpc-accept",
      decision: "accept",
    });

    expect(accepted.ok).toBe(true);
    expect(rpcMock).toHaveBeenCalledWith(
      "accept_shift_coordination_request",
      expect.objectContaining({
        p_actor_staff_id: BEA_ID,
        p_request_id: reqId,
        p_notification_id: "notif-rpc-accept",
      })
    );
    expect(upsertMock).not.toHaveBeenCalled();
  });
});
