/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CradleLiveToastOverlay } from "@/components/features/cradle-live/cradle-live-toast-overlay";
import type { OperationalEvent } from "@/lib/notifications/operational-event-contract";

afterEach(() => cleanup());

function makeEvent(
  id: string,
  severity: OperationalEvent["severity"],
  occurredAt = "2026-12-10T10:00:00.000Z"
): OperationalEvent {
  return {
    id,
    category: "attendance",
    sourceModule: "attendance",
    branchId: "branch-1",
    occurredAt,
    severity,
    title: `Title ${id}`,
    explanation: `Body ${id}`,
    systemResponse: "Monitoring",
    interventionRequired: severity === "critical",
    resolutionOwner: severity === "critical" ? "crm" : "automatic",
    audience: ["cradle_live"],
    entityType: "checkin",
    entityId: id,
    actionHref: "/crm/attendance",
    status: "active",
    dedupeKey: `key:${id}`,
    resolutionCondition: "Resolved",
  };
}

describe("CradleLiveToastOverlay (WP-08)", () => {
  it("renders at most 3 simultaneous notifications sorted by severity and shows queue count", () => {
    render(
      <CradleLiveToastOverlay
        nowMs={Date.parse("2026-12-10T10:05:00.000Z")}
        events={[
          makeEvent("info-a", "info"),
          makeEvent("warn-a", "warning"),
          makeEvent("crit-a", "critical"),
          makeEvent("warn-b", "warning"),
        ]}
      />
    );

    expect(screen.getByText("Title crit-a")).toBeTruthy();
    expect(screen.getByText("Title warn-a")).toBeTruthy();
    expect(screen.getByText("Title warn-b")).toBeTruthy();
    expect(screen.queryByText("Title info-a")).toBeNull();
    expect(screen.getByText("+1 additional operational event queued")).toBeTruthy();
  });

  it("keeps acknowledged critical incidents accessible via a compact unresolved pill", () => {
    render(
      <CradleLiveToastOverlay
        nowMs={Date.parse("2026-12-10T10:05:00.000Z")}
        events={[makeEvent("crit-1", "critical")]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Acknowledge Title crit-1" }));
    expect(screen.queryByText("Title crit-1")).toBeNull();
    expect(screen.getByText("1 unresolved critical alert")).toBeTruthy();

    fireEvent.click(screen.getByText("1 unresolved critical alert"));
    expect(screen.getByText("Title crit-1")).toBeTruthy();
  });
});
