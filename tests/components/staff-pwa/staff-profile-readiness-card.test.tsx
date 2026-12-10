/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  StaffMoreProfileReadinessCard,
  StaffSystemReadinessCard,
} from "@/components/features/staff-pwa/staff-profile-readiness-card";
import type { StaffMoreReadinessData } from "@/lib/staff-pwa/profile-readiness-server";
import { evaluateStaffOperationalProfileReadiness } from "@/lib/staff/profile-completeness";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/components/features/notifications/notification-settings-dialog", () => ({
  NotificationSettingsPanel: () => <div data-testid="notification-settings-panel" />,
}));

const mockUseStaffNotifications = vi.fn();
vi.mock("@/components/features/staff-pwa/staff-notifications-provider", () => ({
  useStaffNotifications: () => mockUseStaffNotifications(),
}));

function makeReadiness(overrides: Partial<StaffMoreReadinessData> = {}): StaffMoreReadinessData {
  const base = {
    staffId: "stf-1",
    displayName: "Maria Santos",
    avatarUrl: null,
    systemRole: "staff",
    staffType: "therapist",
    tier: "senior",
    branchId: "branch-1",
    branchName: "Cradle Main",
    fullName: "Maria Santos",
    phone: "09170000001",
    isActive: true,
    serviceCount: 0,
    scheduleExists: true,
    hasRegisteredDevice: false,
    registeredDeviceLabel: null,
    registeredDeviceLastSeenAt: null,
    serverPushSubscribed: false,
    serverPushConfigured: true,
    ...overrides,
  };
  return {
    ...base,
    initialEvaluation: evaluateStaffOperationalProfileReadiness({
      fullName: base.fullName,
      avatarUrl: base.avatarUrl,
      phone: base.phone,
      systemRole: base.systemRole,
      staffType: base.staffType,
      branchId: base.branchId,
      isActive: base.isActive,
      tier: base.tier,
      serviceCount: base.serviceCount,
      scheduleExists: base.scheduleExists,
      hasRegisteredDevice: base.hasRegisteredDevice,
      notificationPermission: "unavailable",
      pushSubscribed: base.serverPushSubscribed,
      pushConfigured: base.serverPushConfigured,
    }),
  };
}

describe("StaffMoreProfileReadinessCard & StaffSystemReadinessCard", () => {
  beforeEach(() => {
    mockUseStaffNotifications.mockReturnValue({ realtimeStatus: "connected" });
    Object.defineProperty(globalThis, "Notification", {
      configurable: true,
      value: { permission: "granted" },
    });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue({
          active: {},
          pushManager: {
            getSubscription: vi.fn().mockResolvedValue(null),
          },
        }),
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders summary details, progress bar, checklist actions, and distinguishes management-only requirements", async () => {
    const readiness = makeReadiness();
    render(
      <StaffMoreProfileReadinessCard
        readiness={readiness}
        roleLabel="Therapist"
        profileHref="/staff/profile"
      />
    );

    expect(screen.getByText("Maria Santos")).toBeTruthy();
    expect(screen.getByText(/Therapist · Cradle Main/)).toBeTruthy();
    const progress = screen.getByRole("progressbar", { name: "Profile completion percentage" });
    expect(progress).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Checklist/i }));

    await waitFor(() => {
      expect(screen.getByText("Approved service capabilities")).toBeTruthy();
      expect(screen.getByText("Registered attendance phone")).toBeTruthy();
    });

    const phoneLink = screen.getByRole("link", { name: "Register attendance phone" });
    expect(phoneLink.getAttribute("href")).toBe("/staff/profile#attendance-phone");
    expect(screen.getAllByText("Management required").length).toBeGreaterThanOrEqual(1);
  });

  it("distinguishes browser permission vs push subscription and shows realtime disconnected & driver location state", async () => {
    mockUseStaffNotifications.mockReturnValue({ realtimeStatus: "disconnected" });
    Object.defineProperty(navigator, "permissions", {
      configurable: true,
      value: {
        query: vi.fn().mockResolvedValue({ state: "granted" }),
      },
    });

    render(
      <StaffSystemReadinessCard
        readiness={makeReadiness({
          systemRole: "driver",
          staffType: "driver",
          hasRegisteredDevice: true,
          registeredDeviceLabel: "Pixel 8",
        })}
        role="driver"
        isDriver
      />
    );

    await waitFor(() => {
      expect(screen.getAllByText("Granted").length).toBeGreaterThanOrEqual(2);
      expect(screen.getByText("No active browser subscription")).toBeTruthy();
      expect(screen.getByText("Disconnected · retrying")).toBeTruthy();
      expect(screen.getByText("Pixel 8")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Test alert delivery/i }));
    expect(screen.getByTestId("notification-settings-panel")).toBeTruthy();
  });
});
