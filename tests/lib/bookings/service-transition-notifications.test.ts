import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ from: vi.fn(), createNotificationOnce: vi.fn(), drainOutbox: vi.fn(), logError: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: mocks.from }) }));
vi.mock("@/lib/notifications/create", () => ({ createNotificationOnce: mocks.createNotificationOnce }));
vi.mock("@/lib/notifications/push/service-transition-outbox", () => ({ drainServiceTransitionPushOutbox: mocks.drainOutbox }));
vi.mock("@/lib/logger", () => ({ logError: mocks.logError }));

import { publishServiceTransition } from "@/lib/bookings/service-transition-notifications";

const bookingId = "book-1";
const branchId = "branch-1";
const staffId = "staff-1";
const startedAt = "2026-11-03T06:01:00Z";
const completedAt = "2026-11-03T07:03:00Z";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: bookingId, branch_id: branchId, staff_id: staffId,
    session_started_at: startedAt, session_completed_at: completedAt,
    session_completion_source: "auto_due",
    customers: { full_name: "Payer" },
    booking_attendees: { display_name: "Actual Guest" },
    services: { name: "Head & Foot Massage" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createNotificationOnce.mockResolvedValue(undefined);
  mocks.drainOutbox.mockResolvedValue({ claimed: 0, completed: 0, pending: 0 });
});

function setup(data: Record<string, unknown> | null) {
  const query = {
    select: vi.fn(), eq: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error: null }),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  mocks.from.mockReturnValue(query);
  return query;
}

describe("service transition notifications", () => {
  it("publishes a branch-scoped start event for CRM and only the assigned therapist", async () => {
    const query = setup(row());
    await publishServiceTransition({ bookingId, branchId, actorStaffId: "csr-1", transition: "started" });
    expect(query.eq).toHaveBeenCalledWith("branch_id", branchId);
    expect(mocks.createNotificationOnce).toHaveBeenCalledTimes(3);
    expect(mocks.createNotificationOnce).toHaveBeenCalledWith(expect.objectContaining({
      targetWorkspace: "crm", title: "Service Started",
      body: expect.stringContaining("Actual Guest — Head & Foot Massage"),
      dedupeKey: `service_started:${bookingId}:2026-11-03T06:01:00.000Z:crm:${branchId}`,
    }));
    expect(mocks.createNotificationOnce).toHaveBeenCalledWith(expect.objectContaining({
      targetWorkspace: "staff", recipientStaffId: staffId,
      dedupeKey: `service_started:${bookingId}:2026-11-03T06:01:00.000Z:staff:${staffId}`,
    }));
    expect(mocks.drainOutbox).toHaveBeenCalledWith({
      eventId: `service_started:${bookingId}:2026-11-03T06:01:00.000Z`, limit: 3,
    });
  });

  it("labels authoritative automatic completion and uses its persisted timestamp", async () => {
    setup(row());
    await publishServiceTransition({ bookingId, branchId, actorStaffId: null, transition: "completed" });
    expect(mocks.createNotificationOnce).toHaveBeenCalledWith(expect.objectContaining({
      title: "Service Completed Automatically",
      dedupeKey: `service_completed:${bookingId}:2026-11-03T07:03:00.000Z:crm:${branchId}`,
    }));
  });

  it("does not publish without a committed transition timestamp", async () => {
    setup(row({ session_started_at: null }));
    await publishServiceTransition({ bookingId, branchId, actorStaffId: "csr-1", transition: "started" });
    expect(mocks.createNotificationOnce).not.toHaveBeenCalled();
  });
});

describe("Utility service-start communication", () => {
  it("notifies only active authenticated Utility staff in the correct branch", async () => {
    const bookingQuery = setup(row({
      resource_id: "room-1",
      type: "in_spa",
      delivery_type: "in_spa",
      booking_progress_status: "in_service",
      session_completed_at: null,
    }));

    const roomQuery = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: {
          id: "room-1",
          name: "Room 1",
          branch_id: branchId,
          is_active: true,
        },
        error: null,
      }),
    };
    roomQuery.select.mockReturnValue(roomQuery);
    roomQuery.eq.mockReturnValue(roomQuery);

    const cleaner = {
      id: "utility-1",
      auth_user_id: "auth-1",
      branch_id: branchId,
      system_role: "utility",
      staff_type: "utility",
      is_active: true,
      archived_at: null,
      merged_into_staff_id: null,
    };

    const staffQuery = {
      select: vi.fn(),
      eq: vi.fn(),
    };
    staffQuery.select.mockReturnValue(staffQuery);
    staffQuery.eq
      .mockReturnValueOnce(staffQuery)
      .mockResolvedValueOnce({
        data: [
          cleaner,
          { ...cleaner, id: "wrong-branch", branch_id: "other" },
          { ...cleaner, id: "inactive", is_active: false },
          { ...cleaner, id: "no-auth", auth_user_id: null },
          { ...cleaner, id: "archived", archived_at: startedAt },
          { ...cleaner, id: "merged", merged_into_staff_id: "utility-1" },
          { ...cleaner, id: "manager", system_role: "manager" },
        ],
        error: null,
      });

    mocks.from.mockImplementation((table: string) => {
      if (table === "branch_resources") return roomQuery;
      if (table === "staff") return staffQuery;
      return bookingQuery;
    });

    await publishServiceTransition({
      bookingId, branchId,
      actorStaffId: "csr-1",
      transition: "started",
    });

    const utilityNotices = mocks.createNotificationOnce.mock.calls
      .map(([notice]) => notice)
      .filter((notice) => notice.targetWorkspace === "utility");

    expect(utilityNotices).toHaveLength(1);
    expect(utilityNotices[0]).toMatchObject({
      recipientStaffId: "utility-1",
      branchId,
      requiresAction: false,
      entityId: bookingId,
    });
    expect(utilityNotices[0].title).toContain("Room 1");
    expect(utilityNotices[0].body).not.toContain("Actual Guest");
  });

  it("does not notify Utility about home-service occupancy", async () => {
    setup(row({
      resource_id: "room-1",
      type: "home_service",
      booking_progress_status: "in_service",
      session_completed_at: null,
    }));

    await publishServiceTransition({
      bookingId, branchId,
      actorStaffId: "csr-1",
      transition: "started",
    });

    expect(mocks.createNotificationOnce.mock.calls
      .map(([notice]) => notice)
      .filter((notice) => notice.targetWorkspace === "utility"))
      .toHaveLength(0);
  });
});