/** @vitest-environment jsdom */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CrmBookingsRealtimeBridge } from "@/components/features/bookings/crm-bookings-realtime-bridge";
import { BOOKINGS_CHANGED_EVENT } from "@/lib/bookings/bookings-client-events";
import { WORKSPACE_DOMAIN_EVENT } from "@/components/features/dashboard/workspace-domain-events";

const realtime = vi.hoisted(() => ({
  handlers: [] as Array<{
    channel: string;
    topic: string;
    event: string;
    filter?: string;
    table?: string;
    handler: (payload?: unknown) => void;
  }>,
  subscribeCallbacks: new Map<string, (status: string) => void>(),
  removeChannel: vi.fn(),
  channelNames: [] as string[],
  optimizationChanged: vi.fn(),
}));

vi.mock("@/lib/optimization/client-events", () => ({
  notifyOptimizationChanged: realtime.optimizationChanged,
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    channel: (name: string) => {
      realtime.channelNames.push(name);

      const channel = {
        name,
        on: (
          topic: string,
          config: {
            event: string;
            filter?: string;
            table?: string;
          },
          handler: (payload?: unknown) => void
        ) => {
          realtime.handlers.push({
            channel: name,
            topic,
            ...config,
            handler,
          });
          return channel;
        },
        subscribe: (callback?: (status: string) => void) => {
          if (callback) {
            realtime.subscribeCallbacks.set(name, callback);
          }
          return channel;
        },
      };

      return channel;
    },
    removeChannel: realtime.removeChannel,
  }),
}));

describe("CrmBookingsRealtimeBridge", () => {
  const onBookingChange = vi.fn();
  const onDomainChange = vi.fn();

  const bookingChannel = "crm-booking-reconciliation:branch-a";
  const opsChannel = "crm-ops-sync:branch-a";

  function getHandler(table: string, event: string) {
    const matches = realtime.handlers.filter(
      (item) => item.topic === "postgres_changes" && item.table === table && item.event === event
    );

    expect(matches).toHaveLength(1);
    return matches[0]!.handler;
  }

  function emitStatus(status: string) {
    const callback = realtime.subscribeCallbacks.get(bookingChannel);
    expect(callback).toBeDefined();
    callback!(status);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    realtime.handlers.length = 0;
    realtime.channelNames.length = 0;
    realtime.subscribeCallbacks.clear();

    window.addEventListener(BOOKINGS_CHANGED_EVENT, onBookingChange);
    window.addEventListener(WORKSPACE_DOMAIN_EVENT, onDomainChange);
  });

  afterEach(() => {
    cleanup();
    window.removeEventListener(BOOKINGS_CHANGED_EVENT, onBookingChange);
    window.removeEventListener(WORKSPACE_DOMAIN_EVENT, onDomainChange);
    vi.useRealTimers();
  });

  it("registers the complete operational subscription contract", () => {
    render(<CrmBookingsRealtimeBridge branchId="branch-a" />);

    expect(realtime.channelNames).toEqual([bookingChannel, opsChannel]);

    const postgres = realtime.handlers.filter((item) => item.topic === "postgres_changes");

    expect(postgres.map(({ table, event }) => `${table}:${event}`).sort()).toEqual(
      [
        "bookings:INSERT",
        "bookings:UPDATE",
        "schedule_overrides:*",
        "blocked_times:*",
        "branch_resources:*",
        "staff_shift_checkins:INSERT",
        "staff_shift_checkins:UPDATE",
        "qr_scan_events:INSERT",
        "qr_scan_events:UPDATE",
      ].sort()
    );

    for (const item of postgres) {
      expect(item.channel).toBe(bookingChannel);

      if (item.table === "schedule_overrides" || item.table === "blocked_times") {
        expect(item.filter).toBeUndefined();
      } else {
        expect(item.filter).toBe("branch_id=eq.branch-a");
      }
    }

    const broadcasts = realtime.handlers.filter((item) => item.topic === "broadcast");

    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({
      channel: opsChannel,
      event: "ops_updated",
    });
  });

  it("uses a targeted creation event for inserts and one legacy reconciliation for updates", () => {
    render(<CrmBookingsRealtimeBridge branchId="branch-a" />);

    act(() => {
      getHandler("bookings", "INSERT")({
        new: { id: "booking-new", order_id: "order-new", delivery_type: "home_service" },
      });
      getHandler("bookings", "UPDATE")();
      vi.advanceTimersByTime(200);
    });

    expect(onBookingChange).toHaveBeenCalledTimes(1);
    expect(onDomainChange).toHaveBeenCalledTimes(1);
    expect(onDomainChange.mock.calls[0]?.[0]).toMatchObject({
      detail: {
        name: "booking.created",
        branchId: "branch-a",
        payload: {
          bookingId: "booking-new",
          bookingIds: ["booking-new"],
          orderId: "order-new",
          deliveryType: "home_service",
        },
      },
    });
    expect(realtime.optimizationChanged).toHaveBeenCalledWith({
      branchId: "branch-a",
      reason: "booking_created_realtime",
    });
  });

  it("refreshes availability for staff and resource changes", () => {
    render(<CrmBookingsRealtimeBridge branchId="branch-a" />);

    act(() => {
      getHandler("staff_shift_checkins", "INSERT")();
      getHandler("staff_shift_checkins", "UPDATE")();
      getHandler("branch_resources", "*")();
      vi.advanceTimersByTime(200);
    });

    expect(onBookingChange).toHaveBeenCalledTimes(1);
    expect(realtime.optimizationChanged).toHaveBeenCalled();
  });

  it("avoids redundant initial reconciliation and recovers after reconnect", () => {
    render(<CrmBookingsRealtimeBridge branchId="branch-a" />);

    act(() => {
      emitStatus("SUBSCRIBED");
      vi.advanceTimersByTime(200);
    });

    expect(onBookingChange).not.toHaveBeenCalled();

    act(() => {
      emitStatus("TIMED_OUT");
      vi.advanceTimersByTime(200);
    });

    expect(onBookingChange).not.toHaveBeenCalled();

    act(() => {
      emitStatus("SUBSCRIBED");
      vi.advanceTimersByTime(200);
    });

    expect(onBookingChange).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new Event("online"));
      vi.advanceTimersByTime(200);
    });

    expect(onBookingChange).toHaveBeenCalledTimes(2);
  });

  it("reloads nothing on focus while connected, and still passes on realtime writes", () => {
    render(<CrmBookingsRealtimeBridge branchId="branch-a" />);

    act(() => {
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(200);
    });

    expect(onBookingChange).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(30_000);
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(200);
    });

    expect(onBookingChange).not.toHaveBeenCalled();

    act(() => {
      getHandler("bookings", "UPDATE")();
      vi.advanceTimersByTime(200);
    });

    expect(onBookingChange).toHaveBeenCalledTimes(1);
  });

  it("routes operational broadcasts to optimization reconciliation", () => {
    render(<CrmBookingsRealtimeBridge branchId="branch-a" />);

    const broadcast = realtime.handlers.find(
      (item) => item.channel === opsChannel && item.event === "ops_updated"
    );

    expect(broadcast).toBeDefined();

    act(() => {
      broadcast!.handler({
        payload: {
          date: "2026-12-11",
          reason: "room_assigned",
        },
      });

      vi.advanceTimersByTime(200);
    });

    expect(realtime.optimizationChanged).toHaveBeenCalledWith({
      branchId: "branch-a",
      date: "2026-12-11",
      reason: "room_assigned",
    });
  });

  it("ignores incomplete attendance events", () => {
    render(<CrmBookingsRealtimeBridge branchId="branch-a" />);

    act(() => {
      getHandler("qr_scan_events", "INSERT")({ new: {} });
      getHandler("qr_scan_events", "UPDATE")({ new: {} });
      vi.advanceTimersByTime(200);
    });

    expect(onBookingChange).not.toHaveBeenCalled();
  });

  it("removes both channels and prevents stale updates after unmount", () => {
    const view = render(<CrmBookingsRealtimeBridge branchId="branch-a" />);

    const insert = getHandler("bookings", "INSERT");

    act(() => insert());

    view.unmount();

    act(() => vi.advanceTimersByTime(300));

    expect(onBookingChange).not.toHaveBeenCalled();
    expect(realtime.removeChannel).toHaveBeenCalledTimes(2);

    expect(realtime.removeChannel.mock.calls.map(([channel]) => channel.name)).toEqual([
      bookingChannel,
      opsChannel,
    ]);

    act(() => {
      insert();
      vi.advanceTimersByTime(300);
    });

    expect(onBookingChange).not.toHaveBeenCalled();
    expect(realtime.optimizationChanged).not.toHaveBeenCalled();
  });
});
