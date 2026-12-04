import { describe, expect, it } from "vitest";
import {
  formatStaffNoticeTimestamp,
  sanitizeStaffNoticeText,
} from "@/lib/staff-pwa/notice-formatting";
import { staffNoticeHref } from "@/lib/staff-pwa/notice-policy";
import { shouldExposeRemoteClockOut } from "@/lib/staff-pwa/remote-clock-out-ui";

describe("Staff PWA UX refinement contracts", () => {
  it("formats raw ISO notification timestamps in Asia/Manila time", () => {
    expect(formatStaffNoticeTimestamp("2026-11-22T01:12:05.326+00:00")).toBe(
      "Nov 22, 2026 · 9:12 AM"
    );
  });

  it("strips raw ISO intervals from attendance reminders and flags expired historical dates", () => {
    const clean = sanitizeStaffNoticeText({
      type: "attendance_clock_in_reminder",
      title: "Reminder: Scan QR to Clock In",
      body: "You are scheduled at Bacolod Branch today (2026-11-22T01:00:00+00:00–2026-11-22T10:00:00+00:00), and we haven't received your attendance scan yet. Tap here to open the QR scanner.",
      createdAt: "2026-11-22T01:12:05.326+00:00",
      metadata: { businessDate: "2026-11-22" },
      now: new Date("2026-12-04T04:00:00Z"),
    });

    expect(clean.body).toContain("(9:00 AM – 6:00 PM)");
    expect(clean.body).not.toContain("2026-11-22T");
    expect(clean.body).not.toMatch(/\btoday\b/i);
    expect(clean.isExpiredHistorical).toBe(true);
    expect(clean.title).toContain("Nov 22, 2026");
  });

  it("routes shift swap notifications to /staff/shift-requests", () => {
    expect(
      staffNoticeHref(
        { type: "shift_swap_request", entity_type: "schedule", entity_id: "1", action_href: null },
        "staff"
      )
    ).toBe("/staff/shift-requests");
  });

  it("exposes Remote Clock-out in More only for clocked-in remote/qualifying contexts", () => {
    expect(
      shouldExposeRemoteClockOut({
        clockState: "not_clocked_in",
        portalClockOut: {
          enabled: false,
          code: "no_open_attendance",
          label: "No open shift",
          message: "Clock in first.",
          expectedClockOutAt: null,
          nextAssignmentAt: null,
        },
      })
    ).toBe(false);

    expect(
      shouldExposeRemoteClockOut({
        clockState: "clocked_in",
        portalClockOut: {
          enabled: false,
          code: "use_branch_qr",
          label: "Use branch QR",
          message: "Branch QR remains the normal clock-out method for this shift.",
          expectedClockOutAt: null,
          nextAssignmentAt: null,
        },
      })
    ).toBe(false);

    expect(
      shouldExposeRemoteClockOut({
        clockState: "clocked_in",
        portalClockOut: {
          enabled: false,
          code: "active_assignment",
          label: "Complete assignment first",
          message: "Complete the active service before clocking out.",
          expectedClockOutAt: null,
          nextAssignmentAt: null,
        },
      })
    ).toBe(true);

    expect(
      shouldExposeRemoteClockOut({
        clockState: "clocked_in",
        portalClockOut: {
          enabled: true,
          code: "final_home_service_complete",
          label: "Clock out",
          message: "Your final home-service assignment is complete.",
          expectedClockOutAt: null,
          nextAssignmentAt: null,
        },
      })
    ).toBe(true);
  });
});
