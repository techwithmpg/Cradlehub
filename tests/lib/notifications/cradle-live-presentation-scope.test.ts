import { describe, expect, it } from "vitest";
import {
  isCradleLivePath,
  canPresentWorkspaceNotification,
} from "@/lib/cradle-live/presentation-scope";

describe("Cradle Live presentation isolation", () => {
  it.each([
    "/crm/live-operations",
    "/crm/live-operations/",
    "/manager/live-operations",
    "/crm/live-operations/display",
  ])("excludes standard workspace feedback on %s", (path) => {
    expect(isCradleLivePath(path)).toBe(true);
    expect(canPresentWorkspaceNotification(path)).toBe(false);
  });

  it.each([
    "/crm/today",
    "/crm/bookings",
    "/crm/attendance",
    "/crm/dispatch",
    "/crm/cash-flow",
    "/crm/schedule",
    "/owner",
    "/manager",
    "/staff",
    "/crm/live-operations-other",
  ])("preserves normal presentation on %s", (path) => {
    expect(isCradleLivePath(path)).toBe(false);
    expect(canPresentWorkspaceNotification(path)).toBe(true);
  });

  it("preserves the default outside a resolved route", () => {
    expect(isCradleLivePath(null)).toBe(false);
  });
});