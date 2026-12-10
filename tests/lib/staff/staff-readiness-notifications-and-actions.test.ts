import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const {
  mockGetUser,
  mockStaffSelectMaybeSingle,
  mockCreateAdminClient,
  mockCreateClient,
  mockCreateStaffNotification,
  mockCreateOrUpdateNotification,
  mockLoadReadinessMap,
  mockResolvedUpdateInIds,
} = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockStaffSelectMaybeSingle: vi.fn(),
  mockCreateAdminClient: vi.fn(),
  mockCreateClient: vi.fn(),
  mockCreateStaffNotification: vi.fn(),
  mockCreateOrUpdateNotification: vi.fn(),
  mockLoadReadinessMap: vi.fn(),
  mockResolvedUpdateInIds: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("@/lib/cache/cache-tags", () => ({
  invalidateCrmWorkspace: vi.fn(),
  invalidateManagerWorkspace: vi.fn(),
}));

vi.mock("@/lib/dev-bypass", () => ({
  isDevAuthBypassEnabled: () => false,
  getDevBypassLayoutStaff: () => ({ system_role: "owner", branch_id: "branch-1" }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mockCreateClient,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mockCreateAdminClient,
}));

vi.mock("@/lib/notifications/create", () => ({
  createStaffNotification: mockCreateStaffNotification,
}));

vi.mock("@/lib/notifications/workflow-notifications-store", () => ({
  createOrUpdateNotification: mockCreateOrUpdateNotification,
}));

vi.mock("@/lib/notifications/push/config", () => ({
  isWebPushConfigured: () => true,
}));

vi.mock("@/lib/staff/staff-readiness-server", () => ({
  loadStaffReadinessMapForAuthorizedScope: mockLoadReadinessMap,
}));

import { sendTargetedStaffReadinessReminderAction } from "@/lib/actions/staff-readiness-actions";
import { syncStaffReadinessNotificationsForStaff } from "@/lib/staff/profile-readiness-notifications";
import { evaluateStaffOperationalProfileReadiness } from "@/lib/staff/profile-completeness";

describe("targeted setup reminders and per-requirement notification resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("blocks cross-branch CRM users from sending reminders to another branch", async () => {
    const staffId = "11111111-1111-4111-8111-111111111111";

    mockCreateClient.mockResolvedValue({
      auth: { getUser: mockGetUser.mockResolvedValue({ data: { user: { id: "u-crm" } } }) },
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: vi.fn().mockResolvedValue({
                data: { id: "crm-1", system_role: "crm", branch_id: "branch-A" },
                error: null,
              }),
            }),
            maybeSingle: mockStaffSelectMaybeSingle.mockResolvedValue({
              data: {
                id: staffId,
                full_name: "Other Branch Therapist",
                system_role: "staff",
                staff_type: "therapist",
                branch_id: "branch-B",
                is_active: true,
                archived_at: null,
                merged_into_staff_id: null,
              },
              error: null,
            }),
          }),
        }),
      }),
    });

    const res = await sendTargetedStaffReadinessReminderAction({
      staffId,
      requirementId: "avatar_url",
    });

    expect(res.ok).toBe(false);
    expect(res.message).toContain("assigned branch");
    expect(mockCreateStaffNotification).not.toHaveBeenCalled();
  });

  it("sends deduplicated targeted reminder for verified missing staff requirement", async () => {
    const staffId = "22222222-2222-4222-8222-222222222222";
    const targetStaff = {
      id: staffId,
      full_name: "Jane Therapist",
      nickname: null,
      avatar_url: null,
      phone: "09171234567",
      system_role: "staff",
      staff_type: "therapist",
      branch_id: "branch-A",
      is_active: true,
      archived_at: null,
      merged_into_staff_id: null,
      tier: "mid",
      metadata: null,
    };

    mockCreateClient.mockResolvedValue({
      auth: { getUser: mockGetUser.mockResolvedValue({ data: { user: { id: "u-crm" } } }) },
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: vi.fn().mockResolvedValue({
                data: { id: "crm-1", system_role: "crm", branch_id: "branch-A" },
                error: null,
              }),
            }),
            maybeSingle: mockStaffSelectMaybeSingle.mockResolvedValue({
              data: targetStaff,
              error: null,
            }),
          }),
        }),
      }),
    });

    const evalResult = evaluateStaffOperationalProfileReadiness({
      staffId,
      surface: "staff_pwa",
      fullName: targetStaff.full_name,
      avatarUrl: null,
      phone: targetStaff.phone,
      systemRole: targetStaff.system_role,
      staffType: targetStaff.staff_type,
      branchId: targetStaff.branch_id,
      isActive: true,
      tier: targetStaff.tier,
      serviceCount: 1,
      scheduleExists: true,
      hasRegisteredDevice: true,
    });

    mockLoadReadinessMap.mockResolvedValue({
      [staffId]: {
        staffId,
        surface: "staff_pwa",
        evaluation: evalResult,
      },
    });

    const res = await sendTargetedStaffReadinessReminderAction({
      staffId,
      requirementId: "avatar_url",
    });

    expect(res.ok).toBe(true);
    expect(mockCreateStaffNotification).toHaveBeenCalledTimes(1);
    expect(mockCreateStaffNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        branchId: "branch-A",
        recipientStaffId: staffId,
        type: "staff_profile_incomplete",
        entityType: "staff",
        entityId: staffId,
        dedupeKey: `staff-setup-reminder:${staffId}:avatar_url`,
        actionHref: "/staff/profile",
      })
    );
  });

  it("resolves only notifications for fixed requirements while keeping other open items intact", async () => {
    const staffId = "33333333-3333-4333-8333-333333333333";

    mockResolvedUpdateInIds.mockImplementation(() => ({
      in: vi.fn().mockResolvedValue({ error: null }),
    }));

    mockCreateAdminClient.mockReturnValue({
      from: (table: string) => {
        if (table === "staff") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: {
                    id: staffId,
                    full_name: "Maria Santos",
                    nickname: null,
                    avatar_url: "https://cdn.example.com/maria.jpg",
                    phone: "09171234567",
                    system_role: "staff",
                    staff_type: "therapist",
                    branch_id: "branch-1",
                    is_active: true,
                    archived_at: null,
                    merged_into_staff_id: null,
                    tier: "senior",
                    metadata: null,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }

        if (table === "branch_services") {
          return {
            select: () => ({
              eq: () => ({
                eq: vi.fn().mockResolvedValue({
                  data: [
                    {
                      service_id: "svc-1",
                      is_active: true,
                      services: { id: "svc-1", is_active: true },
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }

        if (table === "staff_services") {
          return {
            select: () => ({
              eq: vi.fn().mockResolvedValue({ data: [{ service_id: "svc-1" }], error: null }),
            }),
          };
        }

        if (table === "staff_schedules") {
          return {
            select: () => ({
              eq: vi.fn().mockResolvedValue({ data: [], error: null }), // Still missing schedule!
            }),
          };
        }

        if (table === "schedule_overrides") {
          return {
            select: () => ({
              eq: () => ({
                gte: () => ({
                  lte: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            }),
          };
        }

        if (table === "staff_devices") {
          return {
            select: () => ({
              eq: vi.fn().mockResolvedValue({ data: [], error: null }), // Still missing device!
            }),
          };
        }

        if (table === "web_push_subscriptions") {
          return {
            select: () => ({
              eq: vi.fn().mockResolvedValue({
                data: [{ id: "sub-1", staff_id: staffId, is_active: true }],
                error: null,
              }),
            }),
          };
        }

        if (table === "workspace_notifications") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    in: vi.fn().mockResolvedValue({
                      data: [
                        {
                          id: "notif-avatar",
                          dedupe_key: `staff-setup-reminder:${staffId}:avatar_url`,
                          metadata: { requirementId: "avatar_url" },
                        },
                        {
                          id: "notif-phone",
                          dedupe_key: `staff-setup-reminder:${staffId}:attendance_phone`,
                          metadata: { requirementId: "attendance_phone" },
                        },
                        {
                          id: "notif-schedule",
                          dedupe_key: `staff-readiness-warning:branch-1:${staffId}:working_schedule`,
                          metadata: { requirementId: "working_schedule" },
                        },
                      ],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
            update: () => ({
              in: mockResolvedUpdateInIds,
            }),
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      },
    });

    await syncStaffReadinessNotificationsForStaff(staffId);

    // Only notif-avatar should be resolved; notif-phone and notif-schedule stay open!
    expect(mockResolvedUpdateInIds).toHaveBeenCalledTimes(1);
    expect(mockResolvedUpdateInIds).toHaveBeenCalledWith("id", ["notif-avatar"]);

    // Deduplicated CRM warnings remain upserted for missing working_schedule & attendance_phone only.
    const warningKeys = mockCreateOrUpdateNotification.mock.calls.map(
      (call) => (call[0] as { dedupeKey?: string }).dedupeKey
    );
    expect(warningKeys).toContain(`staff-readiness-warning:branch-1:${staffId}:working_schedule`);
    expect(warningKeys).toContain(`staff-readiness-warning:branch-1:${staffId}:attendance_phone`);
    expect(warningKeys).not.toContain(`staff-readiness-warning:branch-1:${staffId}:avatar_url`);
  });
});
