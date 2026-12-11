// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerRefresh: vi.fn(),
  toastCustom: vi.fn(),
  toastSuccess: vi.fn(),
  toastDismiss: vi.fn(),
  realtimeCallbacks: [] as Array<(payload: Record<string, unknown>) => void>,
  removedChannels: [] as unknown[],
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: hoisted.routerPush,
    refresh: hoisted.routerRefresh,
  }),
  usePathname: () => "/staff/progress",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    custom: hoisted.toastCustom,
    success: hoisted.toastSuccess,
    error: vi.fn(),
    warning: vi.fn(),
    dismiss: hoisted.toastDismiss,
  }),
}));

vi.mock("@/hooks/use-network-status", () => ({
  useNetworkStatus: () => ({ isOffline: false, wasOffline: false, isOnline: true }),
}));

vi.mock("@/components/features/notifications/notification-settings-dialog", () => ({
  NotificationSettingsPanel: ({ role, compact }: { role: string; compact?: boolean }) => (
    <div
      data-testid="inline-notification-settings"
      data-role={role}
      data-compact={String(Boolean(compact))}
    >
      Inline notification settings
    </div>
  ),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const channelObj = {
      on: vi.fn(
        (_event: string, _opts: unknown, cb: (payload: Record<string, unknown>) => void) => {
          hoisted.realtimeCallbacks.push(cb);
          return channelObj;
        }
      ),
      subscribe: vi.fn(() => channelObj),
    };
    return {
      channel: vi.fn(() => channelObj),
      removeChannel: vi.fn(async (ch: unknown) => {
        hoisted.removedChannels.push(ch);
      }),
    };
  },
}));

import {
  classifyStaffToastNotification,
  MAX_SIMULTANEOUS_STAFF_TOASTS,
  StaffNotificationToastController,
} from "@/lib/staff-pwa/toast-notifications";
import {
  isOperationalFeedbackToast,
  shouldPresentActionPopup,
} from "@/lib/notifications/presentation-policy";
import { computeAnchoredPopoverPosition } from "@/lib/staff-pwa/popover-position";
import { StaffNoticesBellLink } from "@/components/features/staff-portal/staff-notices-bell-link";
import { StaffNotificationsProvider } from "@/components/features/staff-pwa/staff-notifications-provider";

describe("Toast-first Staff PWA notification system", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.realtimeCallbacks = [];
    window.sessionStorage.clear();
    let seq = 0;
    hoisted.toastCustom.mockImplementation(() => `toast-${++seq}`);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("classifies categories, durations, sanitization, and internal action hrefs", () => {
    const driverToast = classifyStaffToastNotification({
      id: "n-1",
      type: "home_service_assigned",
      title: "New Home Service",
      body: "Pickup at 2026-12-05T02:00:00+00:00",
      entityType: "booking",
      entityId: "b-1",
      workspace: "driver",
      priority: "high",
    });
    expect(driverToast.category).toBe("driver_assignment");
    expect(driverToast.importance).toBe("actionable");
    expect(driverToast.duration).toBe(9000);
    expect(driverToast.actionHref).toBe("/staff/driver/map?bookingId=b-1");
    expect(driverToast.body).not.toContain("2026-12-05T");

    const approvalToast = classifyStaffToastNotification({
      id: "n-2",
      type: "shift_swap_accepted",
      title: "Shift swap accepted",
      workspace: "staff",
    });
    expect(approvalToast.category).toBe("shift_approval");
    expect(approvalToast.importance).toBe("info");
    expect(approvalToast.duration).toBe(4500);

    const criticalToast = classifyStaffToastNotification({
      id: "n-3",
      type: "attendance_closing_escalation",
      priority: "critical",
      title: "Closing intervention required",
      actionHref: "/staff-portal/attendance",
      workspace: "staff",
    });
    expect(criticalToast.category).toBe("error");
    expect(criticalToast.importance).toBe("critical");
    expect(criticalToast.duration).toBe(Infinity);
    expect(criticalToast.actionHref).toBe("/staff/attendance");

    const legacyRedirectToast = classifyStaffToastNotification({
      id: "n-4",
      type: "booking_assigned",
      entityType: "booking",
      entityId: "b-2",
      actionHref: "/staff-portal/service-progress?bookingId=b-2",
      title: "New booking",
      workspace: "staff",
    });
    expect(legacyRedirectToast.actionHref).toBe("/staff/progress");
  });

  it("enforces max 2 simultaneous banners, consolidates overflow, deduplicates, and persists across refresh", () => {
    const shown: Array<{
      title: string;
      duration: number;
      onDismiss: () => void;
      consolidatedCount?: number;
    }> = [];
    const controller = new StaffNotificationToastController({
      staffId: "staff-1",
      adapter: {
        show: (item, { onDismiss, consolidatedCount }) => {
          shown.push({
            title: item.title,
            duration: item.duration,
            onDismiss,
            consolidatedCount,
          });
          return shown.length;
        },
      },
    });

    expect(controller.enqueue({ id: "a", title: "First update" })).toBe("shown");
    expect(controller.enqueue({ id: "a", title: "First update" })).toBe("deduplicated");
    expect(controller.enqueue({ id: "b", title: "Second update" })).toBe("shown");
    expect(controller.getActiveCount()).toBe(MAX_SIMULTANEOUS_STAFF_TOASTS);

    expect(controller.enqueue({ id: "c", title: "Third update" })).toBe("queued");
    expect(
      controller.enqueue({
        id: "d",
        title: "Urgent intervention",
        priority: "critical",
      })
    ).toBe("consolidated");
    expect(shown).toHaveLength(2);

    // Dismissing slot 1 promotes consolidated summary without altering read state
    shown[0]!.onDismiss();
    expect(shown).toHaveLength(3);
    expect(shown[2]?.title).toBe("2 new notifications");
    expect(shown[2]?.consolidatedCount).toBe(2);
    expect(shown[2]?.duration).toBe(Infinity);

    // Simulated page refresh with a fresh controller still suppresses previously shown IDs
    const reloaded = new StaffNotificationToastController({
      staffId: "staff-1",
      adapter: {
        show: (item) => item.title,
      },
    });
    expect(reloaded.enqueue({ id: "a", title: "First update" })).toBe("deduplicated");
    expect(reloaded.enqueue({ id: "d", title: "Fourth update" })).toBe("deduplicated");
    expect(reloaded.enqueue({ id: "e", title: "Fresh after reload" })).toBe("shown");
  });

  it("clamps anchored popover inside narrow smartphone viewports with safe margins", () => {
    const pos = computeAnchoredPopoverPosition(
      { top: 14, left: 260, right: 304, bottom: 54, width: 44, height: 40 },
      { width: 320, height: 640, safeTop: 12, safeBottom: 20 }
    );
    expect(pos.width).toBe(296);
    expect(pos.left).toBe(12);
    expect(pos.top).toBe(62);
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(640 - 20);
  });

  it("renders anchored portal popover without backdrop dim, supports inline settings and toggle/outside close", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        items: [
          {
            id: "notice-1",
            title: "New session assigned",
            body: "Guest One at 3:00 PM",
            status: "unread",
            createdAt: "2026-12-05T01:00:00.000Z",
            href: "/staff/progress",
            responseRequired: false,
          },
        ],
        error: null,
        unreadCount: 1,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <StaffNotificationsProvider staffId="staff-1" branchId="branch-1" workspace="staff">
        <div>Underlying workspace content</div>
        <StaffNoticesBellLink
          staffId="staff-1"
          branchId="branch-1"
          workspace="staff"
          href="/staff/notices"
        />
      </StaffNotificationsProvider>
    );

    const bell = await screen.findByRole("button", { name: "Notifications (1 unread)" });
    // Initial hydration syncs unread count without firing historical unread notices as toasts
    expect(hoisted.toastCustom).not.toHaveBeenCalled();

    fireEvent.click(bell);

    const dialog = await screen.findByRole("dialog", { name: "Notifications" });
    expect(dialog.getAttribute("aria-modal")).toBe("false");
    expect(await screen.findByText("New session assigned")).toBeTruthy();

    // Switch inline inside the same popover to Notification Settings (no nested modal)
    fireEvent.click(screen.getByRole("button", { name: "Notification settings" }));
    const inlineSettings = await screen.findByTestId("inline-notification-settings");
    expect(inlineSettings.getAttribute("data-compact")).toBe("true");

    // Outside tap closes popover
    await act(async () => {
      fireEvent(document, new Event("pointerdown", { bubbles: true }));
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("presents CRM room-ready events as operational feedback", () => {
    const event = {
      status: "unread",
      type: "booking_status_changed",
      dedupe_key: "utility-room-ready:task-1",
      entity_type: "branch_resource",
      target_workspace: "crm",
      requires_action: false,
      priority: "normal",
    } as const;

    expect(shouldPresentActionPopup(event)).toBe(false);
    expect(isOperationalFeedbackToast(event)).toBe(true);

    expect(
      isOperationalFeedbackToast({
        ...event,
        status: "resolved",
      })
    ).toBe(false);

    expect(
      isOperationalFeedbackToast({
        ...event,
        dedupe_key: "unrelated-message",
      })
    ).toBe(false);

    expect(
      isOperationalFeedbackToast({
        ...event,
        target_workspace: "utility",
      })
    ).toBe(false);
  });

  it("receives scoped Utility events and rejects unrelated staff notices", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          items: [],
          unreadCount: 0,
          error: null,
        }),
      })
    );

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });

    render(
      <StaffNotificationsProvider staffId="utility-a" branchId="branch-1" workspace="utility">
        <div>Utility workspace</div>
      </StaffNotificationsProvider>
    );

    await waitFor(() => {
      expect(hoisted.realtimeCallbacks).toHaveLength(2);
    });

    const event = {
      id: "turnover-1",
      dedupe_key: "utility-turnover-alert:booking-1:room-1",
      type: "booking_status_changed",
      target_workspace: "utility",
      branch_id: "branch-1",
      recipient_staff_id: null,
      entity_type: "branch_resource",
      entity_id: "room-1",
      title: "Room Turnover Needed",
      body: "Treatment Room 1 requires cleaning.",
    };

    act(() => {
      hoisted.realtimeCallbacks[1]!({
        eventType: "INSERT",
        new: event,
      });
    });

    expect(hoisted.toastCustom).toHaveBeenCalledTimes(1);

    act(() => {
      hoisted.realtimeCallbacks[1]!({
        eventType: "INSERT",
        new: event,
      });
    });

    expect(hoisted.toastCustom).toHaveBeenCalledTimes(1);

    act(() => {
      hoisted.realtimeCallbacks[1]!({
        eventType: "INSERT",
        new: {
          ...event,
          id: "other-branch",
          dedupe_key: "utility-turnover-alert:other-branch:room-2",
          branch_id: "branch-2",
        },
      });

      hoisted.realtimeCallbacks[1]!({
        eventType: "INSERT",
        new: {
          ...event,
          id: "private-notice",
          dedupe_key: "utility-turnover-alert:private-notice:room-1",
          recipient_staff_id: "utility-b",
        },
      });
    });

    expect(hoisted.toastCustom).toHaveBeenCalledTimes(1);

    act(() => {
      hoisted.realtimeCallbacks[0]!({
        eventType: "INSERT",
        new: {
          ...event,
          id: "direct-notice",
          dedupe_key: "direct-utility-notice",
          recipient_staff_id: "utility-a",
        },
      });
    });

    expect(hoisted.toastCustom).toHaveBeenCalledTimes(2);
  });

  it("deduplicates live Realtime INSERT and SW CRADLEHUB_PUSH_RECONCILE without duplicate toasts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ items: [], error: null, unreadCount: 0 }),
      })
    );

    const swListeners: Array<(ev: MessageEvent) => void> = [];
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        addEventListener: (_type: string, fn: (ev: MessageEvent) => void) => swListeners.push(fn),
        removeEventListener: vi.fn(),
      },
    });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });

    render(
      <StaffNotificationsProvider staffId="staff-1" branchId="branch-1" workspace="staff">
        <div>Screen</div>
      </StaffNotificationsProvider>
    );

    await waitFor(() => {
      expect(hoisted.realtimeCallbacks.length).toBeGreaterThan(0);
    });

    act(() => {
      hoisted.realtimeCallbacks[0]!({
        eventType: "INSERT",
        new: {
          id: "live-1",
          type: "booking_assigned",
          target_workspace: "staff",
          recipient_staff_id: "staff-1",
          title: "New booking — Ana",
          body: "90m Signature Massage",
        },
      });
    });

    expect(hoisted.toastCustom).toHaveBeenCalledTimes(1);

    // Same notificationId arriving via SW push reconcile is deduplicated
    act(() => {
      swListeners.forEach((fn) =>
        fn({
          data: {
            type: "CRADLEHUB_PUSH_RECONCILE",
            notificationId: "live-1",
            title: "New booking — Ana",
            body: "90m Signature Massage",
            actionHref: "/staff/progress",
          },
        } as MessageEvent)
      );
    });

    expect(hoisted.toastCustom).toHaveBeenCalledTimes(1);
  });
});
