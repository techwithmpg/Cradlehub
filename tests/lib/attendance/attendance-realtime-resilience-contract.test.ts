import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const realtime = readFileSync(
  "src/components/features/attendance/use-attendance-scan-realtime.ts",
  "utf8"
);
const card = readFileSync(
  "src/components/features/attendance/attendance-scan-feed-card.tsx",
  "utf8"
);
const dashboard = readFileSync(
  "src/components/features/crm/today/cradle-flow-dashboard.tsx",
  "utf8"
);

describe("Attendance realtime resilience contract", () => {
  it("tracks actual channel status and reconciles degraded connections", () => {
    expect(realtime).toContain('nextStatus === "SUBSCRIBED"');
    expect(realtime).toContain('nextStatus === "CHANNEL_ERROR"');
    expect(realtime).toContain('nextStatus === "TIMED_OUT"');
    expect(realtime).toContain('window.addEventListener("online"');
    expect(realtime).toContain('document.addEventListener("visibilitychange"');
    expect(realtime).toContain("DEGRADED_RECONCILE_INTERVAL_MS");
  });

  it("does not hard-code a Live badge", () => {
    expect(card).toContain('label: "Live"');
    expect(card).toContain('label: "Delayed"');
    expect(card).toContain('label: "Offline"');
    expect(card).toContain("realtimeStatus");
  });

  it("keeps the Intake workspace free of a permanent attendance feed", () => {
    expect(dashboard).not.toContain("<CradleFlowSideRail");
    expect(dashboard).not.toContain("useAttendanceScanFeed(");
    expect(dashboard).toContain("<CradleFlowWorkflow");
  });

  it("preserves the reusable attendance feed", () => {
    expect(card).toContain("useAttendanceScanFeed");
  });

  it("keeps operational attendance feedback at CRM layout level", () => {
    const layout = readFileSync("src/app/(dashboard)/crm/layout.tsx", "utf8");

    const bridge = readFileSync(
      "src/components/features/bookings/crm-bookings-realtime-bridge.tsx",
      "utf8"
    );

    expect(layout).toContain("<CrmBookingsRealtimeBridge");
    expect(layout).toContain("<CrmOperationalAlertBar");
    expect(bridge).toContain('table: "qr_scan_events"');
    expect(bridge).toContain('table: "staff_shift_checkins"');
    expect(bridge).toContain("getAttendanceFailureFeedback");
    expect(bridge).toContain("getAttendanceOperationalFeedback");
  });
});
