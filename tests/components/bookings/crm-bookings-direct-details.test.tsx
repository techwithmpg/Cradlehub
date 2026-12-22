/**
 * @vitest-environment jsdom
 */

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openBookingModal: vi.fn(),
  rescheduleBookingAction: vi.fn(),
  assignBookingTherapistAction: vi.fn(),
  assignBookingRoomAction: vi.fn(),
  getRoomAssignmentOptionsAction: vi.fn(),
  crmStartServiceAction: vi.fn(),
  markBookingArrivedAction: vi.fn(),
  crmCompleteServiceAction: vi.fn(),
  recordBookingFollowupAction: vi.fn(),
  routerRefresh: vi.fn(),
  routerPush: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    refresh: mocks.routerRefresh,
    push: mocks.routerPush,
  }),
  usePathname: () => "/crm/bookings",
  useSearchParams: () => new URLSearchParams("date=2026-10-29"),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/components/features/bookings/booking-modal/booking-modal-provider", () => ({
  useAdministrativeBookingModal: () => ({
    openBookingModal: mocks.openBookingModal,
    closeBookingModal: vi.fn(),
    branchId: "branch-1",
    branchName: "BGC Branch",
    services: [
      {
        id: "svc-1",
        name: "Signature Deep Tissue",
        durationMinutes: 60,
        price: 1200,
        availableInSpa: true,
        availableHomeService: true,
      },
    ],
    staff: [{ id: "staff-1", name: "Therapist Ana", nickname: "Ana" }],
    resources: [{ id: "room-1", name: "Suite 1", type: "room" }],
    optionsReady: true,
    optionsError: null,
  }),
}));

vi.mock("@/app/(dashboard)/crm/bookings/actions", () => ({
  rescheduleBookingAction: mocks.rescheduleBookingAction,
  assignBookingTherapistAction: mocks.assignBookingTherapistAction,
  assignBookingRoomAction: mocks.assignBookingRoomAction,
  getRoomAssignmentOptionsAction: mocks.getRoomAssignmentOptionsAction,
  crmStartServiceAction: mocks.crmStartServiceAction,
  markBookingArrivedAction: mocks.markBookingArrivedAction,
  crmCompleteServiceAction: mocks.crmCompleteServiceAction,
  recordBookingFollowupAction: mocks.recordBookingFollowupAction,
}));

vi.mock("@/lib/actions/assignment-recommendations", () => ({
  getTherapistRecommendationsAction: vi.fn().mockResolvedValue({ success: true, data: [] }),
}));

vi.mock("@/components/features/bookings/global-service-start-provider", () => ({
  useGlobalServiceStartActions: () => null,
}));

import { CrmBookingsOperationsGrid } from "@/components/features/bookings/crm-bookings-operations-grid";
import type { WorkspaceBookingRow } from "@/components/features/bookings/booking-workspace-types";

function makeRow(overrides: Partial<WorkspaceBookingRow> = {}): WorkspaceBookingRow {
  return {
    id: "booking-101",
    order_id: "ORD-2026-101",
    branch_id: "branch-1",
    service_id: "svc-1",
    staff_id: "staff-1",
    resource_id: "room-1",
    booking_date: "2026-10-29",
    start_time: "10:30:00",
    end_time: "11:30:00",
    status: "confirmed",
    booking_progress_status: "confirmed",
    type: "walkin",
    delivery_type: "in_spa",
    order_total_amount: 1200,
    order_amount_paid: 0,
    order_payment_status: "unpaid",
    payment_status: "unpaid",
    payment_method: "cash",
    amount_paid: 0,
    metadata: {
      duration_minutes: 60,
    },
    customers: {
      id: "cust-1",
      full_name: "Jennel Lacsina",
      phone: "09171112233",
      email: "jennel@example.com",
    },
    services: {
      id: "svc-1",
      name: "Signature Deep Tissue",
      duration_minutes: 60,
    },
    staff: {
      id: "staff-1",
      full_name: "Therapist Ana",
      nickname: "Ana",
    },
    branch_resources: {
      id: "room-1",
      name: "Suite 1",
    },
    booking_orders: {
      id: "ORD-2026-101",
      order_number: "CRD-2612-994E",
      organizer_customer_id: "cust-1",
      metadata: null,
    },
    booking_attendees: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("CrmBookingsOperationsGrid direct details modal", () => {
  it("opens Booking Details directly on row click without rendering an intermediate preview drop", () => {
    render(
      <CrmBookingsOperationsGrid
        bookings={[makeRow()]}
        date="2026-10-29"
        businessDate="2026-10-29"
        initialQuickFilter="all"
        services={[{ id: "svc-1", name: "Signature Deep Tissue" }]}
        staff={[{ id: "staff-1", name: "Therapist Ana" }]}
        rooms={[{ id: "room-1", name: "Suite 1" }]}
        onNewBooking={vi.fn()}
      />
    );

    expect(screen.queryByRole("button", { name: /Expand Jennel Lacsina preview/i })).toBeNull();
    expect(screen.queryByRole("region", { name: /Service summary for Jennel Lacsina/i })).toBeNull();

    const row = screen.getAllByRole("button", { name: "Jennel Lacsina" })[0]!.closest("tr")!;
    fireEvent.click(row);

    expect(screen.queryByRole("region", { name: /Service summary for Jennel Lacsina/i })).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Booking Details" })).toBeTruthy();
    expect(screen.getByLabelText("Booking date")).toBeTruthy();
    const timeInput = screen.getByLabelText("Booking time");
    expect(timeInput).toBeTruthy();
    expect(timeInput.closest(".w-32")).not.toBeNull();
    expect(screen.getByText("Service lifecycle")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start Service" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save Changes" })).toBeTruthy();
  });

  it("also opens Booking Details directly when clicking the row details icon button", () => {
    render(
      <CrmBookingsOperationsGrid
        bookings={[makeRow()]}
        date="2026-10-29"
        businessDate="2026-10-29"
        initialQuickFilter="all"
        services={[{ id: "svc-1", name: "Signature Deep Tissue" }]}
        staff={[{ id: "staff-1", name: "Therapist Ana" }]}
        rooms={[{ id: "room-1", name: "Suite 1" }]}
        onNewBooking={vi.fn()}
      />
    );

    fireEvent.click(screen.getAllByRole("button", { name: "View details for Jennel Lacsina" })[0]!);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Booking Details" })).toBeTruthy();
  });

  it("opens Service Start dialog for overdue bookings (>15m) from Service Actions and supports Client Has Not Arrived", async () => {
    mocks.recordBookingFollowupAction.mockResolvedValue({ success: true });
    const nowManila = new Date(Date.now() + 8 * 60 * 60_000);
    const todayDate = nowManila.toISOString().slice(0, 10);
    const overdueTime = new Date(nowManila.getTime() - 25 * 60_000).toISOString().slice(11, 19);
    const overdueEnd = new Date(nowManila.getTime() + 35 * 60_000).toISOString().slice(11, 19);
    const ruthRow = makeRow({
      id: "ruth-sm-booking",
      booking_date: todayDate,
      start_time: overdueTime,
      end_time: overdueEnd,
      booking_progress_status: "checked_in",
      customers: {
        id: "cust-ruth",
        full_name: "RUTH",
        phone: "09170001122",
        email: null,
      },
    });

    const { rerender } = render(
      <CrmBookingsOperationsGrid
        bookings={[ruthRow]}
        date={todayDate}
        businessDate={todayDate}
        initialQuickFilter="all"
        services={[{ id: "svc-1", name: "Signature Deep Tissue" }]}
        staff={[{ id: "staff-1", name: "Therapist Ana" }]}
        rooms={[{ id: "room-1", name: "Suite 1" }]}
        onNewBooking={vi.fn()}
      />
    );

    const summary = screen.getByText(/Service actions \(1\)/i);
    fireEvent.click(summary);
    const serviceActionsPanel = screen.getByRole("complementary", { name: "Service Actions" });
    const itemButton = within(serviceActionsPanel).getByRole("button", { name: /RUTH/i });
    fireEvent.click(itemButton);

    expect(screen.getByRole("heading", { name: "Start service" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Client Has Not Arrived" }));
    await waitFor(() =>
      expect(mocks.recordBookingFollowupAction).toHaveBeenCalledWith({
        bookingId: "ruth-sm-booking",
        result: "not_arrived",
      })
    );

    rerender(
      <CrmBookingsOperationsGrid
        bookings={[
          {
            ...ruthRow,
            booking_progress_status: "not_started",
            metadata: {
              duration_minutes: 60,
              crm_followup: { result: "not_arrived", updated_at: new Date().toISOString() },
            },
          },
        ]}
        date={todayDate}
        businessDate={todayDate}
        initialQuickFilter="all"
        services={[{ id: "svc-1", name: "Signature Deep Tissue" }]}
        staff={[{ id: "staff-1", name: "Therapist Ana" }]}
        rooms={[{ id: "room-1", name: "Suite 1" }]}
        onNewBooking={vi.fn()}
      />
    );

    expect(screen.getByText("Awaiting Arrival")).toBeTruthy();
    fireEvent.click(within(serviceActionsPanel).getByRole("button", { name: /RUTH/i }));
    expect(screen.getByRole("heading", { name: "Resume service start" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start Service Now" })).toBeTruthy();
  });
});
