/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { StaffManagementWorkspace } from "@/components/features/staff/staff-management-workspace";
import type { StaffMember } from "@/components/features/staff/staff-management-utils";
import { buildStaffMemberReadinessOverview } from "@/lib/staff/staff-readiness-summary";

const mockSendTargetedReminder = vi.fn();

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/actions/staff-readiness-actions", () => ({
  sendTargetedStaffReadinessReminderAction: (...args: unknown[]) =>
    mockSendTargetedReminder(...args),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

function makeStaffMember(overrides: Partial<StaffMember> = {}): StaffMember {
  return {
    id: "stf-1",
    auth_user_id: "usr-1",
    branch_id: "branch-1",
    branches: { id: "branch-1", name: "Cradle Main" },
    full_name: "Maria Santos",
    nickname: null,
    avatar_url: null,
    avatar_path: null,
    phone: "09170000001",
    tier: "senior",
    system_role: "staff",
    staff_type: "therapist",
    is_active: true,
    is_head: false,
    is_cross_branch: false,
    archived_at: null,
    merged_into_staff_id: null,
    metadata: {},
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
    email: "maria@example.com",
    job_title: null,
    ...overrides,
  } as StaffMember;
}

describe("CRM / Management Staff Profile Completion & Readiness UI", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("displays readiness percentages, filters incomplete gaps, and renders separated operational readiness with reminders", async () => {
    const therapist = makeStaffMember({ id: "stf-1", full_name: "Maria Santos", avatar_url: null });
    const driver = makeStaffMember({
      id: "stf-2",
      full_name: "Driver Two",
      avatar_url: "https://cdn.example.com/d2.jpg",
      system_role: "driver",
      staff_type: "driver",
      tier: "n/a",
    });

    const readinessMap = {
      "stf-1": buildStaffMemberReadinessOverview({
        member: therapist,
        surface: "crm",
        businessDate: "2026-12-10",
        authorizedServiceCount: 0,
        scheduleRows: [],
        overrideRows: [],
        deviceRows: [],
        pushRows: [
          {
            id: "sub-1",
            staff_id: "stf-1",
            is_active: true,
            last_success_at: "2026-12-10T08:00:00Z",
          },
        ],
        pushConfigured: true,
      }),
      "stf-2": buildStaffMemberReadinessOverview({
        member: driver,
        surface: "crm",
        businessDate: "2026-12-10",
        authorizedServiceCount: 0,
        scheduleRows: [
          {
            staff_id: "stf-2",
            day_of_week: 4,
            shift_type: "single",
            start_time: "09:00",
            end_time: "18:00",
            is_active: true,
          },
        ],
        overrideRows: [],
        deviceRows: [
          {
            id: "dev-1",
            staff_id: "stf-2",
            status: "active",
            security_state: "clear",
            device_label: "Galaxy A55",
            trusted_after: "2026-12-01T00:00:00Z",
            last_seen_at: "2026-12-10T07:30:00Z",
          },
        ],
        pushRows: [
          {
            id: "sub-2",
            staff_id: "stf-2",
            is_active: true,
            last_success_at: "2026-12-10T07:35:00Z",
          },
        ],
        pushConfigured: true,
        nowMs: Date.parse("2026-12-10T09:00:00Z"),
      }),
    };

    mockSendTargetedReminder.mockResolvedValue({
      ok: true,
      message: "Sent setup reminder (Profile picture) to Maria Santos.",
    });

    render(
      <StaffManagementWorkspace
        allStaff={[therapist, driver]}
        pendingStaff={[]}
        initialTab="active"
        workspaceContext="crm"
        readinessMap={readinessMap}
      />
    );

    expect(
      screen.getByText(`${readinessMap["stf-1"].evaluation.percentComplete}% profile`)
    ).toBeTruthy();
    expect(screen.getByText("100% profile")).toBeTruthy();

    // Filter to missing schedule -> hides Driver Two, keeps Maria Santos
    fireEvent.change(screen.getByLabelText("Filter by Profile Readiness"), {
      target: { value: "missing_schedule" },
    });
    expect(screen.queryByText("Driver Two")).toBeNull();
    expect(screen.getAllByText("Maria Santos").length).toBeGreaterThan(0);

    // Open Readiness tab inside StaffPreviewPanel
    fireEvent.click(
      screen.getByRole("button", {
        name: `Readiness (${readinessMap["stf-1"].evaluation.percentComplete}%)`,
      })
    );

    expect(screen.getByText("Operational & Device Readiness")).toBeTruthy();
    expect(screen.getByText("Unavailable remotely (device-only)")).toBeTruthy();
    expect(screen.getByText("Not verifiable remotely")).toBeTruthy();
    expect(screen.getByText("Management-Controlled Requirements")).toBeTruthy();
    expect(screen.getByText("Staff-Controlled Requirements")).toBeTruthy();

    // Trigger targeted setup reminder for missing avatar_url
    const remindButtons = screen.getAllByRole("button", { name: /Remind Staff/i });
    fireEvent.click(remindButtons[0]!);

    await waitFor(() => {
      expect(mockSendTargetedReminder).toHaveBeenCalledWith({
        staffId: "stf-1",
        requirementId: "avatar_url",
      });
    });
  });
});
