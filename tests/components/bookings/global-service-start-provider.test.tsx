// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  start: vi.fn(),
  arrived: vi.fn(),
  followup: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  bookingsChanged: vi.fn(),
}));

vi.mock("@/app/(dashboard)/crm/service-start-actions", () => ({
  getCrmServiceStartSnapshotAction: mocks.snapshot,
}));
vi.mock("@/app/(dashboard)/crm/bookings/actions", () => ({
  crmStartServiceAction: mocks.start,
  markBookingArrivedAction: mocks.arrived,
  recordBookingFollowupAction: mocks.followup,
}));
vi.mock("@/lib/bookings/bookings-client-events", () => ({
  BOOKINGS_CHANGED_EVENT: "cradlehub:bookings-changed",
  notifyBookingsChanged: mocks.bookingsChanged,
}));
vi.mock("sonner", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));

import { GlobalServiceStartProvider } from "@/components/features/bookings/global-service-start-provider";
import { WORKSPACE_ENTITY_DELTA_EVENT } from "@/lib/workspace/entity-delta-bus";

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.clearAllMocks();
});

describe("global CRM service start queue", () => {
  it("retains the selected service after an attendance block and emits no success or refresh", async () => {
    const now = Date.now();
    mocks.snapshot.mockResolvedValue({
      ok: true,
      serverNow: new Date(now).toISOString(),
      actions: [
        {
          bookingId: "blocked-booking",
          recipientName: "Blocked Guest",
          serviceName: "Massage",
          durationMinutes: 60,
          scheduledStart: "14:00:00",
          scheduledAtIso: new Date(now + 60_000).toISOString(),
          therapistName: "Therapist",
          roomName: "Room 1",
          groupReference: null,
        },
      ],
    });
    mocks.start.mockResolvedValue({
      success: false,
      error: "The assigned therapist must clock in at this branch.",
    });
    render(
      <GlobalServiceStartProvider branchId="branch-blocked">
        <div>Today</div>
      </GlobalServiceStartProvider>
    );
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Start Service Now" }));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining("clock in"))
    );
    expect(screen.getByRole("dialog").textContent).toContain("Blocked Guest");
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.bookingsChanged).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Review Attendance" }).getAttribute("href")).toBe(
      "/crm/attendance"
    );
  });
  it("shows the dialog outside Bookings and retains a dismissed action across module changes", async () => {
    const now = Date.now();
    mocks.snapshot.mockResolvedValue({
      ok: true,
      serverNow: new Date(now).toISOString(),
      actions: [
        {
          bookingId: "booking-1",
          recipientName: "Guest A",
          serviceName: "Massage",
          durationMinutes: 60,
          scheduledStart: "14:00:00",
          scheduledAtIso: new Date(now + 60_000).toISOString(),
          therapistName: "Therapist A",
          roomName: "Room 1",
          groupReference: "GROUP-1",
        },
      ],
    });
    const view = render(
      <GlobalServiceStartProvider branchId="branch-1">
        <div>Cash Flow</div>
      </GlobalServiceStartProvider>
    );
    expect(screen.getByText("Cash Flow")).toBeTruthy();
    const dialog = await screen.findByRole("dialog");
    expect(screen.getByRole("heading", { name: "Start service" })).toBeTruthy();
    expect(dialog.textContent).toContain("Guest A");
    fireEvent.click(screen.getByRole("button", { name: /Close/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: /Service Actions · 1 due/ })).toBeTruthy();

    view.rerender(
      <GlobalServiceStartProvider branchId="branch-1">
        <div>Attendance</div>
      </GlobalServiceStartProvider>
    );
    expect(screen.getByText("Attendance")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Service Actions · 1 due/ }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("marks client as not arrived, avoids re-popping, and allows resuming via Service Actions when they arrive", async () => {
    const now = Date.now();
    mocks.snapshot.mockResolvedValue({
      ok: true,
      serverNow: new Date(now).toISOString(),
      actions: [
        {
          bookingId: "ruth-booking",
          recipientName: "RUTH",
          serviceName: "Balinese Massage",
          durationMinutes: 60,
          scheduledStart: "11:00:00",
          scheduledAtIso: new Date(now - 23 * 60_000).toISOString(),
          therapistName: "Therapist A",
          roomName: "Room 1",
          groupReference: null,
          notArrivedMarkedAt: null,
        },
      ],
    });
    mocks.followup.mockResolvedValue({ success: true });
    mocks.start.mockResolvedValue({
      success: true,
      startedAt: new Date(now + 10_000).toISOString(),
      alreadyStarted: false,
    });

    render(
      <GlobalServiceStartProvider branchId="sm-branch">
        <div>Today</div>
      </GlobalServiceStartProvider>
    );

    await screen.findByRole("dialog");
    mocks.snapshot.mockResolvedValue({
      ok: true,
      serverNow: new Date(now).toISOString(),
      actions: [
        {
          bookingId: "ruth-booking",
          recipientName: "RUTH",
          serviceName: "Balinese Massage",
          durationMinutes: 60,
          scheduledStart: "11:00:00",
          scheduledAtIso: new Date(now - 23 * 60_000).toISOString(),
          therapistName: "Therapist A",
          roomName: "Room 1",
          groupReference: null,
          notArrivedMarkedAt: new Date(now).toISOString(),
        },
      ],
    });

    fireEvent.click(screen.getByRole("button", { name: "Client Has Not Arrived" }));
    await waitFor(() =>
      expect(mocks.followup).toHaveBeenCalledWith({
        bookingId: "ruth-booking",
        result: "not_arrived",
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const pill = await screen.findByRole("button", { name: /Service Actions · 1 awaiting/ });
    fireEvent.click(pill);

    expect(await screen.findByRole("heading", { name: "Resume service start" })).toBeTruthy();
    expect(screen.getByTestId("service-start-awaiting-arrival-banner")).toBeTruthy();

    const receivedDeltas: unknown[] = [];
    const onDelta = (event: Event) => {
      receivedDeltas.push((event as CustomEvent).detail);
    };
    window.addEventListener(WORKSPACE_ENTITY_DELTA_EVENT, onDelta);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Start Service Now" }));
      await waitFor(() =>
        expect(mocks.start).toHaveBeenCalledWith({ bookingId: "ruth-booking" })
      );
      await waitFor(() =>
        expect(receivedDeltas).toContainEqual(
          expect.objectContaining({
            kind: "booking.status_patched",
            branchId: "sm-branch",
            booking: expect.objectContaining({
              id: "ruth-booking",
              status: "in_progress",
              bookingProgressStatus: "session_started",
            }),
          })
        )
      );
      expect(mocks.bookingsChanged).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(WORKSPACE_ENTITY_DELTA_EVENT, onDelta);
    }
  });
});
