import { describe, expect, it } from "vitest";
import {
  buildStaffMemberReadinessOverview,
  evaluateAuthoritativeScheduleReadiness,
  isStaffScheduleExempt,
  matchesStaffReadinessFilter,
  summarizePushTelemetry,
  summarizeStaffDevicesTelemetry,
} from "@/lib/staff/staff-readiness-summary";

describe("authoritative schedule & telemetry readiness helpers", () => {
  it("recognizes role and metadata scheduling exemptions", () => {
    expect(
      isStaffScheduleExempt({
        id: "stf-owner",
        system_role: "owner",
        staff_type: "managerial",
      })
    ).toBe(true);

    expect(
      isStaffScheduleExempt({
        id: "stf-meta",
        system_role: "staff",
        staff_type: "therapist",
        metadata: { schedule_exempt: true },
      })
    ).toBe(true);

    expect(
      isStaffScheduleExempt({
        id: "stf-therapist",
        system_role: "staff",
        staff_type: "therapist",
      })
    ).toBe(false);
  });

  it("recognizes approved day off and overnight schedule via resolveScheduleForStaffDay", () => {
    // 2026-12-10 is Thursday (day_of_week = 4)
    const result = evaluateAuthoritativeScheduleReadiness({
      member: {
        id: "stf-1",
        system_role: "driver",
        staff_type: "driver",
      },
      businessDate: "2026-12-10",
      individualRows: [
        {
          staff_id: "stf-1",
          day_of_week: 5, // Friday overnight shift
          shift_type: "single",
          start_time: "22:00",
          end_time: "06:00",
          is_active: true,
          window_order: 1,
          ends_next_day: true,
        },
      ],
      overrideRows: [
        {
          staff_id: "stf-1",
          override_date: "2026-12-10",
          is_day_off: true,
          shift_type: null,
          start_time: null,
          end_time: null,
        },
      ],
    });

    expect(result.scheduleExists).toBe(true);
    expect(result.todayStatus).toBe("day_off");
    expect(result.detail).toContain("Approved day off today");
  });

  it("detects conflicting overlapping windows as incomplete needing management action", () => {
    const result = evaluateAuthoritativeScheduleReadiness({
      member: {
        id: "stf-2",
        system_role: "crm",
        staff_type: "csr",
      },
      businessDate: "2026-12-10",
      individualRows: [
        {
          staff_id: "stf-2",
          day_of_week: 4,
          shift_type: "opening",
          start_time: "09:00",
          end_time: "15:00",
          is_active: true,
          window_order: 1,
        },
        {
          staff_id: "stf-2",
          day_of_week: 4,
          shift_type: "closing",
          start_time: "13:00",
          end_time: "20:00",
          is_active: true,
          window_order: 2,
        },
      ],
      overrideRows: [],
    });

    expect(result.scheduleExists).toBe(false);
    expect(result.todayStatus).toBe("conflict");
    expect(result.conflictReason).toBeTruthy();
  });

  it("distinguishes trusted, pending-trust, security-blocked, and revoked devices", () => {
    const nowMs = Date.parse("2026-12-10T10:00:00Z");

    expect(
      summarizeStaffDevicesTelemetry(
        [
          {
            id: "dev-1",
            staff_id: "stf-1",
            status: "active",
            security_state: "clear",
            device_label: "Pixel 8",
            trusted_after: "2026-12-09T10:00:00Z",
            last_seen_at: "2026-12-10T09:00:00Z",
            last_attendance_scan_at: "2026-12-10T09:05:00Z",
          },
        ],
        { nowMs, isExempt: false }
      )
    ).toMatchObject({
      hasRegisteredDevice: true,
      deviceStatus: "trusted",
      trustedDeviceCount: 1,
      lastScanAt: "2026-12-10T09:05:00Z",
    });

    expect(
      summarizeStaffDevicesTelemetry(
        [
          {
            id: "dev-2",
            staff_id: "stf-1",
            status: "active",
            security_state: "clear",
            trusted_after: "2026-12-11T10:00:00Z",
          },
        ],
        { nowMs, isExempt: false }
      ).deviceStatus
    ).toBe("pending_trust");

    expect(
      summarizeStaffDevicesTelemetry(
        [
          {
            id: "dev-3",
            staff_id: "stf-1",
            status: "active",
            security_state: "lost",
          },
        ],
        { nowMs, isExempt: false }
      ).deviceStatus
    ).toBe("security_blocked");

    expect(
      summarizeStaffDevicesTelemetry(
        [
          {
            id: "dev-4",
            staff_id: "stf-1",
            status: "revoked",
            revoked_at: "2026-12-08T10:00:00Z",
          },
        ],
        { nowMs, isExempt: false }
      ).deviceStatus
    ).toBe("revoked");
  });

  it("summarizes push telemetry and filters staff readiness accurately", () => {
    const push = summarizePushTelemetry([
      {
        id: "sub-1",
        is_active: true,
        last_success_at: "2026-12-09T08:00:00Z",
        last_failure_at: "2026-12-10T08:00:00Z",
        updated_at: "2026-12-09T07:00:00Z",
      },
    ]);
    expect(push.pushSubscribed).toBe(true);
    expect(push.lastFailureAt).toBe("2026-12-10T08:00:00Z");

    const overview = buildStaffMemberReadinessOverview({
      member: {
        id: "stf-9",
        full_name: "Ana Santos",
        avatar_url: "https://cdn.example.com/a.jpg",
        phone: "09171234567",
        system_role: "staff",
        staff_type: "therapist",
        branch_id: "b-1",
        is_active: true,
        tier: "senior",
      },
      surface: "crm",
      businessDate: "2026-12-10",
      authorizedServiceCount: 0,
      scheduleRows: [],
      overrideRows: [],
      deviceRows: [],
      pushRows: [
        {
          id: "sub-1",
          is_active: true,
          last_success_at: "2026-12-09T08:00:00Z",
          last_failure_at: "2026-12-10T08:00:00Z",
        },
      ],
      pushConfigured: true,
    });

    expect(overview.evaluation.operationalReadiness.pushSubscriptionStatus).toBe("failing");
    expect(matchesStaffReadinessFilter(overview, "incomplete")).toBe(true);
    expect(matchesStaffReadinessFilter(overview, "missing_schedule")).toBe(true);
    expect(matchesStaffReadinessFilter(overview, "missing_services")).toBe(true);
    expect(matchesStaffReadinessFilter(overview, "unregistered_device")).toBe(true);
    expect(matchesStaffReadinessFilter(overview, "notification_issues")).toBe(true);
  });
});
