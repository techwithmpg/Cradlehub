import { describe, expect, it } from "vitest";
import {
  buildAuthorizedShiftExtensionEvent,
  buildPastDayBookingsEvent,
  buildRouteDelayEvent,
  deduplicateAndPrioritizeEvents,
  getOverlayDurationMs,
  presentOperationalEventForSurface,
  type OperationalEvent,
} from "@/lib/notifications/operational-event-contract";

describe("OperationalEvent contract and 3-surface presentation", () => {
  it("maps severity dwell durations consistently with Section 21", () => {
    expect(getOverlayDurationMs("success")).toBe(7_000);
    expect(getOverlayDurationMs("info")).toBe(7_000);
    expect(getOverlayDurationMs("warning")).toBe(16_000);
    expect(getOverlayDurationMs("critical")).toBeNull();
  });

  it("renders authorized shift extension consistently for staff, crm, and privacy-safe cradle_live", () => {
    const event = buildAuthorizedShiftExtensionEvent({
      branchId: "branch-1",
      checkinId: "chk-1",
      staffId: "stf-1",
      staffName: "Maria Santos",
      bookingId: "bkg-99",
      serviceName: "Hot Stone Signature",
      scheduledEndLabel: "7:00 PM",
      extensionMinutes: 25,
      occurredAt: "2026-12-10T11:25:00.000Z",
    });

    const crm = presentOperationalEventForSurface(event, "crm");
    const staff = presentOperationalEventForSurface(event, "staff");
    const live = presentOperationalEventForSurface(event, "cradle_live");

    expect(crm.actionHref).toBe("/crm/bookings?bookingId=bkg-99");
    expect(staff.actionHref).toBe("/crm/bookings?bookingId=bkg-99");
    expect(live.actionHref).toBeNull();
    expect(live.actionLabel).toBeNull();
    expect(live.body).toContain("25 min extension");
    expect(live.interventionRequired).toBe(false);
  });

  it("distinguishes verified traffic delays from plain ETA increases", () => {
    const traffic = buildRouteDelayEvent({
      branchId: "branch-1",
      driverId: "drv-2",
      driverLabel: "Driver 02",
      bookingId: "bkg-77",
      verifiedTraffic: true,
      baselineMinutes: 18,
      updatedMinutes: 30,
      occurredAt: "2026-12-10T10:00:00.000Z",
    });
    const etaOnly = buildRouteDelayEvent({
      branchId: "branch-1",
      driverId: "drv-3",
      driverLabel: "Driver 03",
      verifiedTraffic: false,
      baselineMinutes: 15,
      updatedMinutes: 23,
      occurredAt: "2026-12-10T10:02:00.000Z",
    });

    expect(traffic.title).toBe("Traffic Delay Detected");
    expect(traffic.explanation).toContain("+12 min");
    expect(etaOnly.title).toBe("Route ETA Increased");
    expect(etaOnly.explanation).not.toContain("traffic congestion");
  });

  it("deduplicates by dedupeKey, prioritizes critical > warning > info > success, and caps visible alerts at 3", () => {
    const base = buildPastDayBookingsEvent({
      branchId: "branch-1",
      count: 5,
      oldestDate: "2026-12-05",
      newestDate: "2026-12-09",
      occurredAt: "2026-12-10T01:00:00.000Z",
    });
    const updatedBase: OperationalEvent = {
      ...base,
      occurredAt: "2026-12-10T02:00:00.000Z",
      explanation: "6 bookings unresolved",
    };
    const infoEvent: OperationalEvent = {
      ...base,
      id: "info-1",
      dedupeKey: "info-1",
      severity: "info",
      occurredAt: "2026-12-10T03:00:00.000Z",
    };
    const criticalEvent: OperationalEvent = {
      ...base,
      id: "crit-1",
      dedupeKey: "crit-1",
      severity: "critical",
      occurredAt: "2026-12-10T00:30:00.000Z",
    };
    const warn2: OperationalEvent = {
      ...base,
      id: "warn-2",
      dedupeKey: "warn-2",
      severity: "warning",
      occurredAt: "2026-12-10T02:30:00.000Z",
    };
    const resolvedCritical: OperationalEvent = {
      ...criticalEvent,
      id: "crit-resolved",
      dedupeKey: "crit-resolved",
      status: "resolved",
    };

    const result = deduplicateAndPrioritizeEvents(
      [infoEvent, base, updatedBase, criticalEvent, warn2, resolvedCritical],
      3
    );

    expect(result.allDeduplicated).toHaveLength(4);
    expect(result.visible).toHaveLength(3);
    expect(result.queuedCount).toBe(1);
    expect(result.visible.map((e) => e.dedupeKey)).toEqual([
      "crit-1",
      "warn-2",
      "past-day-unresolved-bookings:branch-1",
    ]);
    expect(result.visible[2]!.explanation).toBe("6 bookings unresolved");
  });
});
