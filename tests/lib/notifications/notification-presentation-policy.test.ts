import { describe, expect, it } from "vitest";
import {
  canDismissNotification,
  shouldPresentActionPopup,
  getWorkspaceToastPresentation,
} from "@/lib/notifications/presentation-policy";

describe("N3 notification presentation and dismissal policy", () => {
  it("presents only newly unread high/critical actionable work", () => {
    const row = { status: "unread" as const, requires_action: true, priority: "high" as const };
    expect(shouldPresentActionPopup(row)).toBe(true);
    expect(shouldPresentActionPopup({ ...row, priority: "critical" })).toBe(true);
    expect(shouldPresentActionPopup({ ...row, priority: "normal" })).toBe(false);
    expect(shouldPresentActionPopup({ ...row, requires_action: false })).toBe(false);
    expect(shouldPresentActionPopup({ ...row, status: "read" })).toBe(false);
    expect(shouldPresentActionPopup({ ...row, status: "resolved" })).toBe(false);
    expect(shouldPresentActionPopup({ ...row, status: "dismissed" })).toBe(false);
  });

  it("never lets an individual dismiss a shared unresolved action", () => {
    expect(canDismissNotification({ requires_action: true, status: "unread" })).toBe(false);
    expect(canDismissNotification({ requires_action: true, status: "read" })).toBe(false);
    expect(canDismissNotification({ requires_action: false, status: "unread" })).toBe(true);
    expect(canDismissNotification({ requires_action: false, status: "read" })).toBe(true);
    expect(canDismissNotification({ requires_action: false, status: "resolved" })).toBe(false);
  });
});

describe("Unified operational toast presentation", () => {
  const roomReady = {
    status: "unread",
    requires_action: false,
    priority: "normal",
    type: "booking_status_changed",
    entity_type: "branch_resource",
    target_workspace: "crm",
    dedupe_key: "utility-room-ready:room-1",
  } as const;

  it("presents completed room turnover as green", () => {
    expect(getWorkspaceToastPresentation(roomReady)).toEqual({
      tone: "success",
      duration: 5000,
    });
  });

  it.each([
    "booking_assigned",
    "home_service_assigned",
    "booking_rescheduled",
    "booking_cancelled",
    "booking_reassigned",
  ])("presents %s as a blue operational update", (type) => {
    expect(getWorkspaceToastPresentation({
      ...roomReady,
      target_workspace: "staff",
      type,
      entity_type: "booking",
      dedupe_key: null,
    })).toEqual({
      tone: "info",
      duration: 7000,
    });
  });

  it("presents high-priority actionable work as amber", () => {
    expect(getWorkspaceToastPresentation({
      ...roomReady,
      requires_action: true,
      priority: "high",
    })).toEqual({
      tone: "warning",
      duration: 12000,
    });
  });

  it("presents critical actionable work as red", () => {
    expect(getWorkspaceToastPresentation({
      ...roomReady,
      requires_action: true,
      priority: "critical",
    })).toEqual({
      tone: "error",
      duration: 15000,
    });
  });

  it.each(["read", "resolved", "dismissed"] as const)(
    "does not replay %s notifications",
    (status) => {
      expect(getWorkspaceToastPresentation({
        ...roomReady,
        status,
      })).toBeNull();
    }
  );

  it("does not treat generic booking updates as foreground feedback", () => {
    expect(getWorkspaceToastPresentation({
      ...roomReady,
      entity_type: "booking",
      dedupe_key: null,
    })).toBeNull();
  });

  it("keeps routine booking updates out of Owner toasts", () => {
    expect(getWorkspaceToastPresentation({
      ...roomReady,
      target_workspace: "owner",
      type: "booking_rescheduled",
    })).toBeNull();
  });

  it("keeps ordinary action requests in their authorized inbox", () => {
    expect(getWorkspaceToastPresentation({
      ...roomReady,
      requires_action: true,
      priority: "normal",
    })).toBeNull();
  });
});

describe("Driver operational feedback", () => {
  it("presents a routine committed arrival as blue", () => {
    expect(getWorkspaceToastPresentation({
      status: "unread",
      requires_action: false,
      priority: "normal",
      type: "booking_status_changed",
      entity_type: "booking",
      target_workspace: "crm",
      dedupe_key: "driver_arrival:branch:booking:customer_arrival",
    })).toEqual({ tone: "info", duration: 7000 });
  });

  it("preserves actionable collection-ready feedback", () => {
    expect(getWorkspaceToastPresentation({
      status: "unread",
      requires_action: true,
      priority: "high",
      type: "booking_status_changed",
      entity_type: "booking",
      target_workspace: "crm",
      dedupe_key: "driver_arrival:branch:booking:collection_ready",
    })).toEqual({ tone: "warning", duration: 12000 });
  });
});