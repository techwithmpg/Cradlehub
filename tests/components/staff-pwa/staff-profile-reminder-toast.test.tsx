/**
 * @vitest-environment jsdom
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffProfileReminderPayload } from "@/lib/staff-pwa/profile-readiness-server";
import { StaffNotificationsProvider } from "@/components/features/staff-pwa/staff-notifications-provider";

const pushMock = vi.fn();
let mockPathname = "/staff/more";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, refresh: vi.fn() }),
  usePathname: () => mockPathname,
}));

const customToastMock = vi.fn().mockReturnValue("toast-1");
vi.mock("sonner", () => ({
  toast: {
    custom: (...args: unknown[]) => customToastMock(...args),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const channel = {
      on: () => channel,
      subscribe: (cb?: (status: string) => void) => {
        cb?.("SUBSCRIBED");
        return channel;
      },
    };
    return {
      channel: () => channel,
      removeChannel: vi.fn().mockResolvedValue(undefined),
    };
  },
}));

describe("Staff PWA once-daily deduplicated profile reminder", () => {
  const storageMap = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storageMap.set(key, String(value));
    },
    removeItem: (key: string) => {
      storageMap.delete(key);
    },
    clear: () => {
      storageMap.clear();
    },
  };

  beforeEach(() => {
    vi.useFakeTimers();
    storageMap.clear();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: mockLocalStorage,
    });
    customToastMock.mockClear();
    mockPathname = "/staff/more";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ unreadCount: 0 }), { status: 200 })
    );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps the workspace visible while the profile reminder is pending", async () => {
    const { promise, resolve } = Promise.withResolvers<StaffProfileReminderPayload>();
    await act(async () => {
      render(
        <StaffNotificationsProvider staffId="stf-1" workspace="staff" profileReminder={promise}>
          <button type="button">Open schedule</button>
        </StaffNotificationsProvider>
      );
    });

    expect(screen.getByRole("button", { name: "Open schedule" })).toBeTruthy();
    expect(customToastMock).not.toHaveBeenCalled();

    await act(async () => {
      resolve({
        outstandingCount: 1,
        summaryText: "Missing setup: Profile picture.",
        primaryHref: "/staff/profile",
        signature: "avatar_url:incomplete",
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });

    expect(customToastMock).toHaveBeenCalledTimes(1);
  });

  it("triggers once within 24 hours for the same missing setup items and skips /staff/scan", async () => {
    mockPathname = "/staff/scan";
    const reminder = {
      outstandingCount: 2,
      summaryText: "Missing setup: Profile picture, Registered attendance phone.",
      primaryHref: "/staff/profile",
      signature: "avatar_url:incomplete|attendance_phone:incomplete",
    };

    const { rerender } = render(
      <StaffNotificationsProvider
        staffId="stf-1"
        branchId="branch-1"
        workspace="staff"
        profileReminder={reminder}
      >
        <div>child</div>
      </StaffNotificationsProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(customToastMock).not.toHaveBeenCalled();

    mockPathname = "/staff/more";
    rerender(
      <StaffNotificationsProvider
        staffId="stf-1"
        branchId="branch-1"
        workspace="staff"
        profileReminder={{ ...reminder }}
      >
        <div>child</div>
      </StaffNotificationsProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(customToastMock).toHaveBeenCalledTimes(1);

    // Re-mounting same day with identical signature must deduplicate within 24h
    rerender(
      <StaffNotificationsProvider
        staffId="stf-1"
        branchId="branch-1"
        workspace="staff"
        profileReminder={{ ...reminder }}
      >
        <div>child</div>
      </StaffNotificationsProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(customToastMock).toHaveBeenCalledTimes(1);

    // Resolving all items clears the cooldown and triggers no reminder
    rerender(
      <StaffNotificationsProvider
        staffId="stf-1"
        branchId="branch-1"
        workspace="staff"
        profileReminder={{
          outstandingCount: 0,
          summaryText: "Your setup is complete.",
          primaryHref: "/staff/profile",
          signature: "",
        }}
      >
        <div>child</div>
      </StaffNotificationsProvider>
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    expect(window.localStorage.getItem("cradlehub:profile-reminder:stf-1")).toBeNull();
  });
});
