// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  openBookingModal: vi.fn(),
  rescheduleBookingAction: vi.fn(),
  assignBookingTherapistAction: vi.fn(),
  assignBookingRoomAction: vi.fn(),
  getRoomAssignmentOptionsAction: vi.fn(),
  getTherapistRecommendationsAction: vi.fn(),
  crmStartServiceAction: vi.fn(),
  markBookingArrivedAction: vi.fn(),
  crmCompleteServiceAction: vi.fn(),
  recordBookingFollowupAction: vi.fn(),
  createInhouseBookingMultiAction: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  routerRefresh: vi.fn(),
  routerPush: vi.fn(),
  fetch: vi.fn(),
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
    success: mocks.toastSuccess,
    error: mocks.toastError,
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
      {
        id: "svc-2",
        name: "Hot Stone Therapy",
        durationMinutes: 90,
        price: 1800,
        availableInSpa: true,
        availableHomeService: true,
      },
    ],
    staff: [
      { id: "staff-1", name: "Therapist Ana", nickname: "Ana" },
      { id: "staff-2", name: "Therapist Bea", nickname: "Bea" },
    ],
    resources: [
      { id: "room-1", name: "Suite 1", type: "room" },
      { id: "room-2", name: "Suite 2", type: "room" },
    ],
    optionsReady: true,
    optionsError: null,
  }),
  OpenAdministrativeBookingButton: ({ label = "New Booking" }: { label?: string }) => (
    <button type="button">{label}</button>
  ),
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
  getTherapistRecommendationsAction: mocks.getTherapistRecommendationsAction,
}));

vi.mock("@/lib/actions/inhouse-booking", () => ({
  createInhouseBookingMultiAction: mocks.createInhouseBookingMultiAction,
}));

vi.mock("@/lib/actions/administrative-booking", () => ({
  getAdministrativeBookingCustomerPrefillAction: vi.fn(),
}));

vi.mock("@/lib/actions/attendance-queue", () => ({
  getAttendanceQueueSuggestionAction: async () => ({ success: true, suggestion: null }),
}));

import { BookingsDesktopWorkspace } from "@/components/features/bookings/bookings-desktop-workspace";
import { CrmBookingWorkspace as QuickBookingForm } from "@/components/features/bookings/booking-modal/crm-booking-workspace";
import type { WorkspaceBookingRow } from "@/components/features/bookings/booking-workspace-types";

function makeBooking(overrides: Partial<WorkspaceBookingRow> = {}): WorkspaceBookingRow {
  const isPaid = overrides.payment_status ? overrides.payment_status === "paid" : true;
  const isPartial = overrides.payment_status === "partial";
  return {
    id: "booking-101",
    order_id: "ORD-2026-101",
    branch_id: "branch-1",
    customer_id: "cust-1",
    service_id: "svc-1",
    staff_id: "staff-1",
    resource_id: "room-1",
    booking_date: "2026-10-29",
    start_time: "14:00:00",
    end_time: "15:00:00",
    status: "confirmed",
    booking_progress_status: "confirmed",
    type: "walkin",
    delivery_type: "in_spa",
    price: 1200,
    pricing_status: "locked",
    order_total_amount: 1200,
    order_amount_paid: isPaid ? 1200 : isPartial ? 600 : 0,
    order_payment_status: isPaid ? "paid" : (overrides.payment_status ?? "unpaid"),
    payment_status: overrides.payment_status ?? overrides.order_payment_status ?? "paid",
    payment_method: "gcash",
    payment_intent_status: "succeeded",
    metadata: {
      customer_notes: "Prefers warm oil and quiet room",
      duration_minutes: 60,
    },
    customers: {
      id: "cust-1",
      full_name: "Elena Navarro",
      phone: "09171112233",
      email: "elena@example.com",
    },
    services: {
      id: "svc-1",
      name: "Signature Deep Tissue",
      duration_minutes: 60,
      price: 1200,
      category: "Massage",
    },
    staff: {
      id: "staff-1",
      full_name: "Therapist Ana",
      nickname: "Ana",
      role: "therapist",
    },
    branch_resources: {
      id: "room-1",
      name: "Suite 1",
      type: "room",
    },
    ...overrides,
  } as WorkspaceBookingRow;
}

describe("Horizontal Bookings Workspace & Quick Edit Integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getTherapistRecommendationsAction.mockResolvedValue({
      success: true,
      data: {
        therapists: [
          {
            staffId: "staff-1",
            displayName: "Therapist Ana",
            status: "recommended",
          },
          {
            staffId: "staff-2",
            displayName: "Therapist Bea",
            status: "unavailable",
          },
        ],
      },
    });
    mocks.getRoomAssignmentOptionsAction.mockResolvedValue({
      success: true,
      notApplicable: false,
      resources: [
        { id: "room-1", name: "Suite 1", isAvailable: true, isCurrent: true, isRecommended: false },
        {
          id: "room-2",
          name: "Suite 2",
          isAvailable: false,
          isCurrent: false,
          isRecommended: false,
          reason: "Occupied",
        },
      ],
    });
    mocks.rescheduleBookingAction.mockResolvedValue({ success: true });
    mocks.assignBookingTherapistAction.mockResolvedValue({ success: true });
    mocks.assignBookingRoomAction.mockResolvedValue({ success: true });
    mocks.recordBookingFollowupAction.mockResolvedValue({ success: true });
    mocks.createInhouseBookingMultiAction.mockResolvedValue({
      ok: true,
      bookingId: "new-booking-should-not-happen",
    });
    mocks.fetch.mockImplementation(async () => ({
      ok: true,
      json: async () => ({
        available: true,
        providers: [],
        availableStaffIds: ["staff-1", "staff-2"],
      }),
    }));
    vi.stubGlobal("fetch", mocks.fetch);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-29T04:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders the CRM operations grid, action panel, compact preview and management modal", async () => {
    const scheduled = makeBooking({ payment_status: "unpaid" });
    const waiting = makeBooking({
      id: "booking-waiting",
      order_id: "ORD-WAITING",
      booking_progress_status: "checked_in",
      checked_in_at: "2026-10-29T04:00:00Z",
      start_time: "15:00:00",
      customers: { id: "cust-waiting", full_name: "Waiting Guest" },
    });
    render(
      <BookingsDesktopWorkspace
        workspaceContext="crm"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[scheduled, waiting]}
      />
    );

    expect(screen.getByRole("tab", { name: "Today", selected: true })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "In Service" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Therapist" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Room" })).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Service Actions" })).toBeTruthy();
    expect(screen.getByText("Arrived — Waiting")).toBeTruthy();

    expect(screen.queryByRole("region", { name: "Service summary for Elena Navarro" })).toBeNull();

    const row = screen.getAllByRole("button", { name: "Elena Navarro" })[0]!.closest("tr")!;
    fireEvent.click(row);

    expect(screen.queryByRole("region", { name: "Service summary for Elena Navarro" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Booking Details" })).toBeTruthy();
    expect(screen.getByLabelText("Booking date")).toBeTruthy();
    expect(screen.getByLabelText("Booking time")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start Service" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Customer Profile" })).toBeTruthy();
    expect(mocks.crmStartServiceAction).not.toHaveBeenCalled();

    fireEvent.keyDown(document.activeElement || row, { key: "Escape" });
    fireEvent.click(screen.getAllByRole("button", { name: "View details for Elena Navarro" })[0]!);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Booking Details" })).toBeTruthy();
  });

  it("filters CRM grid rows without changing booking records", () => {
    render(
      <BookingsDesktopWorkspace
        workspaceContext="crm"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[
          makeBooking(),
          makeBooking({
            id: "booking-102",
            order_id: "ORD-102",
            customers: { id: "cust-2", full_name: "Second Guest" },
          }),
        ]}
      />
    );
    fireEvent.change(screen.getByRole("searchbox", { name: "Search bookings" }), {
      target: { value: "Second Guest" },
    });
    expect(screen.getByRole("status").textContent).toContain("1 session");
    expect(screen.queryByRole("button", { name: "Elena Navarro" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Second Guest" }).length).toBeGreaterThan(0);
    expect(mocks.rescheduleBookingAction).not.toHaveBeenCalled();
  });

  it("shows one payment action for a completed group order", () => {
    const first = makeBooking({
      booking_progress_status: "completed",
      status: "completed",
      payment_status: "unpaid",
      order_payment_status: "unpaid",
      order_amount_paid: 0,
    });
    const second = makeBooking({
      id: "booking-102",
      booking_progress_status: "completed",
      status: "completed",
      payment_status: "unpaid",
      order_payment_status: "unpaid",
      order_amount_paid: 0,
      customers: { id: "cust-2", full_name: "Second Guest" },
    });
    render(
      <BookingsDesktopWorkspace
        workspaceContext="crm"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[first, second]}
      />
    );
    const panel = screen.getByRole("complementary", { name: "Service Actions" });
    expect(within(panel).getByRole("heading", { name: /Payment Due/ })).toBeTruthy();
    expect(within(panel).getAllByRole("button")).toHaveLength(1);
  });

  it("opens the three-choice Service Start dialog and records absence without starting service", async () => {
    const booking = makeBooking({ start_time: "11:59:00", payment_status: "unpaid" });
    mocks.recordBookingFollowupAction.mockResolvedValueOnce({ success: true });
    render(
      <BookingsDesktopWorkspace
        workspaceContext="crm"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );
    const panel = screen.getByRole("complementary", { name: "Service Actions" });
    fireEvent.click(within(panel).getByRole("button", { name: /Elena Navarro/ }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Action Required" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: /Start Service Now/ })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: /Customer Arrived — Waiting/ })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: /Customer Not Arrived/ }));
    await waitFor(() =>
      expect(mocks.recordBookingFollowupAction).toHaveBeenCalledWith({
        bookingId: booking.id,
        result: "not_arrived",
        note: "Customer not yet arrived for scheduled service.",
      })
    );
    expect(mocks.crmStartServiceAction).not.toHaveBeenCalled();
    expect(mocks.markBookingArrivedAction).not.toHaveBeenCalled();
  });

  it("finds a grouped booking by another guest's name", () => {
    const first = makeBooking();
    const second = makeBooking({
      id: "booking-102",
      customers: { id: "cust-2", full_name: "Second Guest" },
    });
    render(
      <BookingsDesktopWorkspace
        workspaceContext="crm"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[first, second]}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Grouped" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search bookings" }), {
      target: { value: "Second Guest" },
    });
    expect(screen.getByRole("status").textContent).toContain("1 booking");
    expect(screen.getAllByRole("button", { name: "Elena Navarro" }).length).toBeGreaterThan(0);
  });

  it("renders horizontal booking rows with payment status, therapist, room, and expands only one Quick Edit at a time", async () => {
    const booking1 = makeBooking();
    const booking2 = makeBooking({
      id: "booking-102",
      order_id: "ORD-2026-102",
      order_total_amount: 1800,
      order_amount_paid: 900,
      order_payment_status: "partial",
      start_time: "16:00:00",
      end_time: "17:30:00",
      payment_status: "partial",
      metadata: {
        customer_notes: "Second booking note",
        duration_minutes: 90,
      },
      customers: {
        id: "cust-2",
        full_name: "Marco Reyes",
        phone: "09189998877",
        email: "marco@example.com",
      },
      services: {
        id: "svc-2",
        name: "Hot Stone Therapy",
        duration_minutes: 90,
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking1, booking2]}
      />
    );

    expect(screen.getByText("Elena Navarro")).toBeTruthy();
    expect(screen.getByText("Marco Reyes")).toBeTruthy();
    expect(screen.getByText("Paid")).toBeTruthy();
    expect(screen.getByText("Partial")).toBeTruthy();

    const expandButtons = screen.getAllByRole("button", { name: /Expand quick edit/i });
    expect(expandButtons).toHaveLength(2);

    // Expand first booking Quick Edit and verify preloaded booking fields
    fireEvent.click(expandButtons[0]!);
    fireEvent.click(screen.getByRole("button", { name: /Booking Details/i, expanded: false }));
    {
      const staffSelect = screen.queryAllByRole("combobox", { name: /Therapist/i }).at(-1);
      if (staffSelect) fireEvent.focus(staffSelect);
    }
    expect(await screen.findByDisplayValue("Prefers warm oil and quiet room")).toBeTruthy();
    expect((screen.getByLabelText("Booking date") as HTMLInputElement).value).toBe("2026-10-29");
    expect((screen.getByLabelText("Booking time") as HTMLInputElement).value).toBe("14:00");

    // Expanding second booking collapses the first booking's Quick Edit
    const nextExpandButton = screen.getByRole("button", { name: /Expand quick edit/i });
    fireEvent.click(nextExpandButton);
    fireEvent.click(screen.getByRole("button", { name: /Booking Details/i, expanded: false }));
    {
      const staffSelect = screen.queryAllByRole("combobox", { name: /Therapist/i }).at(-1);
      if (staffSelect) fireEvent.focus(staffSelect);
    }
    expect(await screen.findByDisplayValue("Second booking note")).toBeTruthy();
    expect(screen.queryByDisplayValue("Prefers warm oil and quiet room")).toBeNull();

    // Cancel Edit collapses Quick Edit without mutating
    fireEvent.click(screen.getByRole("button", { name: /Cancel Edit/i }));
    expect(screen.queryByDisplayValue("Second booking note")).toBeNull();
    expect(mocks.rescheduleBookingAction).not.toHaveBeenCalled();
  });

  it("labels busy therapists and rooms but lets CRM choose them, and keeps service-change financial protections in Quick Edit", async () => {
    const booking = makeBooking();

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Expand quick edit/i }));
    fireEvent.click(screen.getByRole("button", { name: /Booking Details/i, expanded: false }));
    {
      const staffSelect = screen.queryAllByRole("combobox", { name: /Therapist/i }).at(-1);
      if (staffSelect) fireEvent.focus(staffSelect);
    }

    await waitFor(() => {
      expect(mocks.getTherapistRecommendationsAction).toHaveBeenCalled();
      expect(mocks.getRoomAssignmentOptionsAction).toHaveBeenCalled();
    });

    // Occupied room (room-2) and unavailable therapist (staff-2) are labelled, not blocked
    const occupiedRoomOption = (await screen.findByRole("option", {
      name: /Suite 2 \(Occupied\)/i,
    })) as HTMLOptionElement;
    expect(occupiedRoomOption.disabled).toBe(false);

    const unavailableTherapistOption = (await screen.findByRole("option", {
      name: /Therapist Bea \(Not free at this time\)/i,
    })) as HTMLOptionElement;
    expect(unavailableTherapistOption.disabled).toBe(false);

    // Selecting a different service triggers Commercial Protection warning and disables Save Changes
    const serviceSelect = screen.getAllByRole("combobox", { name: /Service/i }).at(-1)!;
    fireEvent.change(serviceSelect, { target: { value: "svc-2" } });

    expect(await screen.findByText(/Commercial Protection:/i)).toBeTruthy();
    const saveButton = screen.getByRole("button", { name: /Save Changes/i }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
  });

  it("opens Reschedule modal with preloaded booking values and preserves original booking/order identity", async () => {
    const homeBooking = makeBooking({
      id: "booking-home-1",
      order_id: "ORD-HOME-1",
      type: "home_service",
      delivery_type: "home_service",
      resource_id: null,
      branch_resources: null,
      metadata: {
        customer_notes: "Gate code 1234",
        home_service_address: {
          full_address: "88 McKinley Pkwy, Taguig",
          access_note: "Lobby concierge",
        },
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="crm"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[homeBooking]}
      />
    );

    fireEvent.click(screen.getAllByRole("button", { name: "Elena Navarro" })[0]!);
    fireEvent.click((await screen.findAllByRole("button", { name: /Reschedule/i })).at(-1)!);

    expect(mocks.openBookingModal).toHaveBeenCalledWith({
      mode: "home_service",
      rescheduleBookingId: "booking-home-1",
      rescheduleOrderId: "ORD-HOME-1",
      customerId: "cust-1",
      name: "Elena Navarro",
      phone: "09171112233",
      serviceId: "svc-1",
      staffId: "staff-1",
      resourceId: undefined,
      date: "2026-10-29",
      time: "14:00",
      notes: "Gate code 1234",
      homeServiceAddress: "88 McKinley Pkwy, Taguig",
      homeServiceAccessNote: "Lobby concierge",
    });
  });

  it("rejects atomic schedule and room failure in Quick Edit without reporting full success and retries safely", async () => {
    mocks.getRoomAssignmentOptionsAction.mockResolvedValue({
      success: true,
      notApplicable: false,
      resources: [
        { id: "room-1", name: "Suite 1", isAvailable: true, isCurrent: true, isRecommended: false },
        { id: "room-2", name: "Suite 2", isAvailable: true, isCurrent: false, isRecommended: true },
      ],
    });

    // The server owns schedule and room changes in one atomic operation.
    mocks.rescheduleBookingAction.mockResolvedValueOnce({
      success: false,
      error: "Room Suite 2 was just taken by another session.",
    });

    const onBookingsChanged = vi.fn();
    const booking = makeBooking();

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
        onBookingsChanged={onBookingsChanged}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Expand quick edit/i }));
    fireEvent.click(screen.getByRole("button", { name: /Booking Details/i, expanded: false }));
    {
      const staffSelect = screen.queryAllByRole("combobox", { name: /Therapist/i }).at(-1);
      if (staffSelect) fireEvent.focus(staffSelect);
    }

    const timeInput = await screen.findByLabelText("Booking time");
    fireEvent.change(timeInput, { target: { value: "15:30" } });

    const roomSelect = screen.getAllByRole("combobox", { name: /Room/i }).at(-1)!;
    fireEvent.change(roomSelect, { target: { value: "room-2" } });

    fireEvent.click(screen.getByRole("button", { name: /Save Changes/i }));

    await waitFor(() => {
      expect(mocks.rescheduleBookingAction).toHaveBeenCalledTimes(1);
      expect(mocks.assignBookingRoomAction).not.toHaveBeenCalled();
    });

    // Must NOT report full success or close Quick Edit
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.createInhouseBookingMultiAction).not.toHaveBeenCalled();
    expect(await screen.findByText(/Room Suite 2 was just taken/i)).toBeTruthy();
    expect(onBookingsChanged).not.toHaveBeenCalled();

    // Retry the atomic operation after failure.
    mocks.rescheduleBookingAction.mockResolvedValueOnce({ success: true });
    fireEvent.click(screen.getByRole("button", { name: /Save Changes/i }));

    await waitFor(() => {
      expect(mocks.assignBookingRoomAction).not.toHaveBeenCalled();
      expect(mocks.rescheduleBookingAction).toHaveBeenCalledTimes(2);
    });
    expect(mocks.rescheduleBookingAction).toHaveBeenCalledTimes(2);
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "Booking updated",
      expect.objectContaining({ description: "Changes have been saved successfully." })
    );
  });

  it("rejects atomic schedule and room failure in QuickBookingForm reschedule mode without closing modal or creating a duplicate booking", async () => {
    mocks.rescheduleBookingAction.mockResolvedValueOnce({
      success: false,
      error: "Selected room is unavailable for that slot.",
    });

    const onSuccess = vi.fn();
    const onCancel = vi.fn();

    render(
      <QuickBookingForm
        branchId="branch-1"
        branchName="BGC Branch"
        bookingRules={{
          inSpaStartTime: "00:00",
          inSpaEndTime: "23:59",
          homeServiceEnabled: true,
          homeServiceStartTime: "00:00",
          homeServiceEndTime: "23:59",
          maxAdvanceBookingDays: 30,
        }}
        initialMode="phone"
        initialName="Elena Navarro"
        initialPhone="09171112233"
        initialServiceId="svc-1"
        initialStaffId="staff-1"
        initialResourceId="room-1"
        initialDate="2026-10-29"
        initialTime="14:00"
        initialNotes="Prefers warm oil"
        rescheduleBookingId="booking-101"
        rescheduleOrderId="ORD-2026-101"
        services={[
          {
            id: "svc-1",
            name: "Signature Deep Tissue",
            price: 1200,
            durationMinutes: 60,
            availableInSpa: true,
            availableHomeService: true,
          },
        ]}
        staff={[
          { id: "staff-1", name: "Therapist Ana", nickname: "Ana", serviceIds: ["svc-1"] },
          { id: "staff-2", name: "Therapist Bea", nickname: "Bea", serviceIds: ["svc-1"] },
        ]}
        resources={[
          { id: "room-1", name: "Suite 1", type: "room" },
          { id: "room-2", name: "Suite 2", type: "room" },
        ]}
        successBehavior="stay"
        onSuccess={onSuccess}
        onCancel={onCancel}
      />
    );

    // Verify original order identity and payment status preservation in summary
    expect(screen.getByText("ORD-2026-101")).toBeTruthy();
    expect(screen.getByText("Preserved from original order")).toBeTruthy();

    // Change date and change room
    const dateInput = screen.getByLabelText("Guest 1 shared date") as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: "2026-10-30" } });

    const roomOption = screen.getByRole("option", { name: "Suite 2" });
    const roomSelect = roomOption.parentElement as HTMLSelectElement;
    fireEvent.change(roomSelect, { target: { value: "room-2" } });

    fireEvent.click(screen.getByRole("button", { name: /Save Changes/i }));

    await waitFor(() => {
      expect(mocks.rescheduleBookingAction).toHaveBeenCalledTimes(1);
      expect(mocks.assignBookingRoomAction).not.toHaveBeenCalled();
    });

    // Must not report full success, close modal, or create a new booking
    expect(mocks.createInhouseBookingMultiAction).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith("Reschedule failed", {
        description: "Selected room is unavailable for that slot.",
      })
    );

    // Retry the atomic operation after failure.
    mocks.rescheduleBookingAction.mockResolvedValueOnce({ success: true });
    fireEvent.click(screen.getByRole("button", { name: /Save Changes/i }));

    await waitFor(() => {
      expect(mocks.assignBookingRoomAction).not.toHaveBeenCalled();
      expect(mocks.rescheduleBookingAction).toHaveBeenCalledTimes(2);
      expect(onSuccess).toHaveBeenCalledWith(
        expect.objectContaining({
          bookingId: "booking-101",
          date: "2026-10-30",
        })
      );
    });
    expect(mocks.rescheduleBookingAction).toHaveBeenCalledTimes(2);
    expect(mocks.createInhouseBookingMultiAction).not.toHaveBeenCalled();
  });

  it("links customer name to Customer Profile (/crm/[customerId])", async () => {
    const booking = makeBooking({
      customers: {
        id: "cust-99",
        full_name: "Teresa Mendoza",
        phone: "09170001111",
        email: "teresa@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    const customerLink = screen.getByRole("link", { name: "Teresa Mendoza" });
    expect(customerLink).toBeTruthy();
    expect(customerLink.getAttribute("href")).toBe("/crm/cust-99");
  });

  it("presents Cancel Booking | Cancel Edit | Reschedule | Save Changes in Quick Edit and cancels booking", async () => {
    const booking = makeBooking({
      id: "booking-to-cancel",
      customers: {
        id: "cust-cancel",
        full_name: "Eduardo Cruz",
        phone: "09172223333",
        email: "eduardo@example.com",
      },
    });

    const onBookingsChanged = vi.fn();

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
        onBookingsChanged={onBookingsChanged}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Expand quick edit/i }));
    fireEvent.click(screen.getByRole("button", { name: /Booking Details/i, expanded: false }));
    {
      const staffSelect = screen.queryAllByRole("combobox", { name: /Therapist/i }).at(-1);
      if (staffSelect) fireEvent.focus(staffSelect);
    }

    // Verify all four buttons in approved order
    expect(screen.getByRole("button", { name: "Cancel Booking" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel Edit" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Reschedule" }).at(-1)!).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save Changes" })).toBeTruthy();

    // Click Cancel Booking -> opens CancelBookingDialog
    fireEvent.click(screen.getByRole("button", { name: "Cancel Booking" }));
    expect(await screen.findByRole("heading", { name: "Cancel booking?" })).toBeTruthy();

    // Select cancellation reason and confirm
    const reasonSelect = screen.getByRole("combobox", { name: /Reason/i });
    fireEvent.change(reasonSelect, { target: { value: "customer_requested" } });

    const confirmCancelBtn = screen.getByRole("button", { name: "Cancel Only" });
    fireEvent.click(confirmCancelBtn);

    await waitFor(() => {
      expect(mocks.recordBookingFollowupAction).toHaveBeenCalledWith({
        bookingId: "booking-to-cancel",
        result: "cancel",
        cancellationReason: "customer_requested",
        note: undefined,
      });
      expect(mocks.toastSuccess).toHaveBeenCalledWith("Booking cancelled.");
      expect(onBookingsChanged).toHaveBeenCalled();
    });
  });

  it("displays Payment Due and Completed pill for completed service with unpaid balance, not Waiting", () => {
    const booking = makeBooking({
      id: "booking-unpaid-done",
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_started_at: "2026-10-29T10:05:00Z",
      session_completed_at: "2026-10-29T11:05:00Z",
      payment_status: "unpaid",
      metadata: { price: 1200 },
      customers: {
        id: "cust-unpaid",
        full_name: "Unpaid Completed Customer",
        phone: "09179998888",
        email: "unpaid@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    // Assert "Payment Due" appears in time substatus
    expect(screen.getByText("Payment Due")).toBeTruthy();

    // Assert "Completed" appears in status pill and button
    const completedElements = screen.getAllByText("Completed");
    expect(completedElements.length).toBeGreaterThanOrEqual(1);

    // Assert "Waiting" does NOT appear
    expect(screen.queryByText("Waiting")).toBeNull();
  });

  it("does not display Waiting or Start Service for completed service with historical check-in timestamp", () => {
    const booking = makeBooking({
      id: "booking-hist-checkin",
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T09:00:00Z",
      arrived_at: "2026-10-29T09:00:00Z",
      session_started_at: "2026-10-29T09:05:00Z",
      session_completed_at: "2026-10-29T10:05:00Z",
      payment_status: "paid",
      customers: {
        id: "cust-hist",
        full_name: "Historical Checkin Customer",
        phone: "09171234567",
        email: "hist@example.com",
      },
    });

    // In a non-filtered or workspace context="owner" where completed+paid is rendered
    render(
      <BookingsDesktopWorkspace
        workspaceContext="owner"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    // Assert row shows Completed
    const completedElements = screen.getAllByText("Completed");
    expect(completedElements.length).toBeGreaterThanOrEqual(1);

    // Assert "Waiting" and "Start Service" do NOT appear
    expect(screen.queryByText("Waiting")).toBeNull();
    expect(screen.queryByText("Start Service")).toBeNull();
  });

  it("handles multi-guest order where guest 1 is completed and guest 2 is waiting by keeping group actionable and targeting unfinished line", async () => {
    const line1 = makeBooking({
      id: "booking-multi-1",
      order_id: "ORD-MULTI-99",
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_started_at: "2026-10-29T10:05:00Z",
      session_completed_at: "2026-10-29T11:00:00Z",
      payment_status: "unpaid",
      customers: {
        id: "cust-1",
        full_name: "Elena Navarro",
        phone: "09171112233",
        email: "elena@example.com",
      },
    });

    const line2 = makeBooking({
      id: "booking-multi-2",
      order_id: "ORD-MULTI-99",
      status: "confirmed",
      booking_progress_status: "checked_in",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_started_at: null,
      session_completed_at: null,
      payment_status: "unpaid",
      customers: {
        id: "cust-2",
        full_name: "Marco Navarro",
        phone: "09174445566",
        email: "marco@example.com",
      },
    });

    mocks.crmStartServiceAction.mockResolvedValueOnce({ success: true });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="crm"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[line1, line2]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Grouped" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Elena Navarro" })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Marco Navarro" }));
    expect(screen.getByRole("heading", { name: "Group Booking Details" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start Service" })).toBeTruthy();

    // Clicking Start Service should target line2 (the unfinished waiting line), NOT line1
    fireEvent.click(screen.getByRole("button", { name: "Start Service" }));

    await waitFor(() => {
      expect(mocks.crmStartServiceAction).toHaveBeenCalledWith({
        bookingId: "booking-multi-2",
      });
    });
  });

  it("unpaid completed service with missing price metadata renders Unpaid badge and Payment Due time substatus, NOT Paid", () => {
    const booking = makeBooking({
      id: "booking-unpaid-missing-price",
      order_id: null,
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_started_at: "2026-10-29T10:05:00Z",
      session_completed_at: "2026-10-29T11:05:00Z",
      payment_status: "unpaid",
      metadata: {},
      customers: {
        id: "cust-unpaid-missing",
        full_name: "Unpaid Missing Customer",
        phone: "09170001111",
        email: "unpaid-missing@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    expect(screen.getByText("Unpaid")).toBeTruthy();
    expect(screen.getByText("Payment Due")).toBeTruthy();
    expect(screen.queryByText("Paid")).toBeNull();
  });

  it("completed zero-price service with unpaid status renders Unpaid badge and Payment Due substatus, NOT Paid", () => {
    const booking = makeBooking({
      id: "booking-zero-price-unpaid",
      order_id: null,
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_started_at: "2026-10-29T10:05:00Z",
      session_completed_at: "2026-10-29T11:05:00Z",
      payment_status: "unpaid",
      metadata: { price_paid: 0 },
      customers: {
        id: "cust-zero-unpaid",
        full_name: "Zero Price Unpaid Customer",
        phone: "09170002222",
        email: "zero-unpaid@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    expect(screen.getByText("Unpaid")).toBeTruthy();
    expect(screen.getByText("Payment Due")).toBeTruthy();
    expect(screen.queryByText("Paid")).toBeNull();
  });

  it("closed no-show booking with historical check-in timestamp renders No-Show pill and disabled No-Show action button, NOT Waiting or Start Service", () => {
    const booking = makeBooking({
      id: "booking-no-show-hist",
      order_id: null,
      status: "no_show",
      booking_progress_status: "no_show",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_started_at: "2026-10-29T10:05:00Z",
      customers: {
        id: "cust-noshow",
        full_name: "No Show Customer",
        phone: "09170003333",
        email: "noshow@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="owner"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    expect(screen.getAllByText("No-Show").length).toBe(3);
    const actionBtn = screen.getByRole("button", { name: "No-Show" });
    expect(actionBtn).toBeTruthy();
    expect(actionBtn.hasAttribute("disabled")).toBe(true);

    // Verify misleading No-Show and Expired options are NOT in the workspace status dropdown
    expect(screen.queryByRole("option", { name: "No-Show" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Expired" })).toBeNull();

    expect(screen.queryByText("Waiting")).toBeNull();
    expect(screen.queryByText("Start Service")).toBeNull();
    expect(screen.queryByText("In service")).toBeNull();
  });

  it("closed expired booking with historical check-in timestamp renders Expired pill and disabled Expired action button", () => {
    const booking = makeBooking({
      id: "booking-expired-hist",
      order_id: null,
      status: "expired",
      checked_in_at: "2026-10-29T10:00:00Z",
      customers: {
        id: "cust-expired",
        full_name: "Expired Customer",
        phone: "09170004444",
        email: "expired@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="owner"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    expect(screen.getAllByText("Expired").length).toBe(3);
    const actionBtn = screen.getByRole("button", { name: "Expired" });
    expect(actionBtn).toBeTruthy();
    expect(actionBtn.hasAttribute("disabled")).toBe(true);

    // Verify misleading No-Show and Expired options are NOT in the workspace status dropdown
    expect(screen.queryByRole("option", { name: "No-Show" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Expired" })).toBeNull();

    expect(screen.queryByText("Waiting")).toBeNull();
    expect(screen.queryByText("Start Service")).toBeNull();
  });

  it("multi-guest order where guest 1 is closed no-show with old check-in timestamp and guest 2 is waiting targets guest 2 for Start Service, NOT guest 1", async () => {
    const line1 = makeBooking({
      id: "booking-multi-noshow-1",
      order_id: "ORD-MULTI-NOSHOW",
      status: "no_show",
      booking_progress_status: "no_show",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_started_at: "2026-10-29T10:05:00Z",
      customers: {
        id: "cust-1",
        full_name: "Guest One",
        phone: "09171110000",
        email: "g1@example.com",
      },
    });

    const line2 = makeBooking({
      id: "booking-multi-waiting-2",
      order_id: "ORD-MULTI-NOSHOW",
      status: "confirmed",
      booking_progress_status: "checked_in",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_started_at: null,
      session_completed_at: null,
      customers: {
        id: "cust-2",
        full_name: "Guest Two",
        phone: "09172220000",
        email: "g2@example.com",
      },
    });

    mocks.crmStartServiceAction.mockResolvedValueOnce({ success: true });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="crm"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[line1, line2]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Grouped" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Guest One" })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Guest Two" }));
    const startBtn = screen.getByRole("button", { name: "Start Service" });
    expect(startBtn).toBeTruthy();

    // Verify this action belongs to the waiting recipient
    expect(screen.getByRole("button", { name: "Guest Two", pressed: true })).toBeTruthy();

    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(mocks.crmStartServiceAction).toHaveBeenCalledWith({
        bookingId: "booking-multi-waiting-2",
      });
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "Service Started",
        expect.objectContaining({
          description: expect.stringContaining("Guest Two"),
        })
      );
    });
  });

  it("multi-guest booking verifies displayed action target, action booking ID and confirmation name all agree when target line differs from primary line", async () => {
    const line1 = makeBooking({
      id: "booking-mg-1",
      order_id: "ORD-MG-TARGET",
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_started_at: "2026-10-29T10:05:00Z",
      session_completed_at: "2026-10-29T11:05:00Z",
      services: {
        id: "svc-1",
        name: "Swedish Massage",
        duration_minutes: 60,
      },
      customers: {
        id: "cust-mg-1",
        full_name: "Primary Organizer",
        phone: "09171112222",
        email: "organizer@example.com",
      },
    });

    const line2 = makeBooking({
      id: "booking-mg-2",
      start_time: "16:00",
      order_id: "ORD-MG-TARGET",
      status: "confirmed",
      booking_progress_status: "checked_in",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_started_at: null,
      session_completed_at: null,
      services: {
        id: "svc-foot",
        name: "Foot Reflexology",
        duration_minutes: 45,
      },
      customers: {
        id: "cust-mg-2",
        full_name: "Guest Two",
        phone: "09173334444",
        email: "guest2@example.com",
      },
    });

    mocks.crmStartServiceAction.mockResolvedValueOnce({ success: true });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="crm"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[line1, line2]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Grouped" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Primary Organizer" })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Guest Two" }));
    expect(screen.getByRole("heading", { name: "Group Booking Details" })).toBeTruthy();
    expect(screen.getByText("Foot Reflexology")).toBeTruthy();
    expect(screen.getAllByText("4:00 PM").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Primary Organizer").length).toBeGreaterThan(0);
    // 2. Click Start Service button
    const startBtn = screen.getByRole("button", { name: "Start Service" });
    fireEvent.click(startBtn);

    // 3. Verify action booking ID and confirmation name all agree
    await waitFor(() => {
      // Dispatches with line2's booking ID
      expect(mocks.crmStartServiceAction).toHaveBeenCalledWith({
        bookingId: "booking-mg-2",
      });
      // Toast confirmation explicitly uses Guest Two's name
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "Service Started",
        expect.objectContaining({
          description: expect.stringContaining("Guest Two"),
        })
      );
    });
  });

  it("order with missing financial summary renders Payment Review badge and Payment Review time substatus, NOT Unpaid or Paid", () => {
    const booking = makeBooking({
      id: "booking-order-missing-fin",
      order_id: "ORD-MISSING-FIN",
      order_total_amount: null,
      order_amount_paid: null,
      order_payment_status: null,
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_started_at: "2026-10-29T10:05:00Z",
      session_completed_at: "2026-10-29T11:05:00Z",
      payment_status: "paid", // legacy line status conflicting
      amount_paid: 1200,
      customers: {
        id: "cust-order-missing",
        full_name: "Order Missing Fin Customer",
        phone: "09170005555",
        email: "ordermissing@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    // Because order_id exists and authoritative order financial evidence is absent, it must NOT show Paid or Unpaid
    expect(screen.getAllByText("Payment Review").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Unpaid")).toBeNull();
    expect(screen.queryByText("Paid")).toBeNull();
    expect(screen.queryByText("Payment Due")).toBeNull();
  });

  it("order with conflicting legacy Paid status renders Payment Review when order_payment_status is unpaid, NOT Unpaid or Paid", () => {
    const booking = makeBooking({
      id: "booking-order-conflict",
      order_id: "ORD-CONFLICT",
      order_total_amount: 1200,
      order_amount_paid: 0,
      order_payment_status: "unpaid",
      payment_status: "paid", // legacy line status conflicting
      amount_paid: 1200,
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_completed_at: "2026-10-29T11:05:00Z",
      customers: {
        id: "cust-order-conflict",
        full_name: "Order Conflict Customer",
        phone: "09170006666",
        email: "orderconflict@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    // Conflicting evidence: line says paid, order says unpaid.
    // Must display Payment Review so staff cannot mistake it for an instruction to collect another payment.
    expect(screen.getAllByText("Payment Review").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Unpaid")).toBeNull();
    expect(screen.queryByText("Paid")).toBeNull();
    expect(screen.queryByText("Payment Due")).toBeNull();
  });

  it("normal unpaid order renders Unpaid badge and Payment Due time substatus when completed", () => {
    const booking = makeBooking({
      id: "booking-order-normal-unpaid",
      order_id: "ORD-NORMAL-UNPAID",
      order_total_amount: 1500,
      order_amount_paid: 0,
      order_payment_status: "unpaid",
      payment_status: "unpaid",
      amount_paid: 0,
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_completed_at: "2026-10-29T11:05:00Z",
      customers: {
        id: "cust-order-unpaid",
        full_name: "Order Normal Unpaid Customer",
        phone: "09170009999",
        email: "orderunpaid@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    expect(screen.getByText("Unpaid")).toBeTruthy();
    expect(screen.getByText("Payment Due")).toBeTruthy();
    expect(screen.queryByText("Paid")).toBeNull();
    expect(screen.queryByText("Payment Review")).toBeNull();
  });

  it("order with incomplete order amount renders Partial badge and Payment Due", () => {
    const booking = makeBooking({
      id: "booking-order-partial",
      order_id: "ORD-PARTIAL",
      order_total_amount: 1500,
      order_amount_paid: 800,
      order_payment_status: "partial",
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_completed_at: "2026-10-29T11:05:00Z",
      customers: {
        id: "cust-order-partial",
        full_name: "Order Partial Customer",
        phone: "09170007777",
        email: "orderpartial@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    expect(screen.getByText("Partial")).toBeTruthy();
    expect(screen.getByText("Payment Due")).toBeTruthy();
    expect(screen.queryByText("Paid")).toBeNull();
  });

  it("normal paid order renders Paid badge and Completed substatus when completed", () => {
    const booking = makeBooking({
      id: "booking-order-paid",
      order_id: "ORD-PAID",
      order_total_amount: 1500,
      order_amount_paid: 1500,
      order_payment_status: "paid",
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_completed_at: "2026-10-29T11:05:00Z",
      customers: {
        id: "cust-order-paid",
        full_name: "Order Paid Customer",
        phone: "09170008888",
        email: "orderpaid@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="owner"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
      />
    );

    expect(screen.getByText("Paid")).toBeTruthy();
    expect(screen.getAllByText("Completed").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Payment Due")).toBeNull();
  });

  it("actual production unpaid order with positive metadata.price_paid snapshot renders Unpaid and Manage action", () => {
    const mockPaymentAction = vi.fn().mockResolvedValue({ success: true });
    const booking = makeBooking({
      id: "booking-prod-unpaid-shape",
      order_id: "ORD-PROD-UNPAID-1",
      order_total_amount: 1200,
      order_amount_paid: 0,
      order_payment_status: "unpaid",
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_completed_at: "2026-10-29T11:05:00Z",
      metadata: {
        price_paid: 1200, // positive price snapshot locked in at booking time
        duration_minutes: 60,
      },
      customers: {
        id: "cust-prod-unpaid",
        full_name: "Prod Unpaid Customer",
        phone: "09170001111",
        email: "produnpaid@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
        paymentAction={mockPaymentAction}
      />
    );

    // Assert badges: normal Unpaid and Payment Due, NOT Payment Review
    expect(screen.getByText("Unpaid")).toBeTruthy();
    expect(screen.getByText("Payment Due")).toBeTruthy();
    expect(screen.queryByTestId("payment-review-badge")).toBeNull();
    expect(screen.queryByText("Payment Review")).toBeNull();

    // Select row by clicking customer name
    fireEvent.click(screen.getByText("Prod Unpaid Customer"));

    // When selected, Manage ▾ action button is visible, NOT Review ▾
    expect(screen.getByRole("button", { name: "Payment ▾" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review payment ▾" })).toBeNull();
  });

  it("order requiring payment review renders Payment Review badge and shows reconciliation warning in menu", () => {
    const mockPaymentAction = vi.fn().mockResolvedValue({ success: true });
    const booking = makeBooking({
      id: "booking-review-shape",
      order_id: "ORD-INCOMPLETE",
      order_total_amount: null,
      order_amount_paid: null,
      order_payment_status: null,
      status: "completed",
      booking_progress_status: "completed",
      checked_in_at: "2026-10-29T10:00:00Z",
      session_completed_at: "2026-10-29T11:05:00Z",
      customers: {
        id: "cust-review",
        full_name: "Review Required Customer",
        phone: "09170002222",
        email: "review@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
        paymentAction={mockPaymentAction}
      />
    );

    // Assert Payment Review badge is present
    expect(screen.getByTestId("payment-review-badge")).toBeTruthy();
    expect(screen.getAllByText("Payment Review").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Unpaid")).toBeNull();

    // Select row by clicking customer name
    fireEvent.click(screen.getByText("Review Required Customer"));

    // When selected, Review ▾ action button is visible, NOT Manage ▾
    const reviewBtn = screen.getByRole("button", { name: "Review payment ▾" });
    expect(reviewBtn).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Payment ▾" })).toBeNull();

    // Open the dropdown menu
    fireEvent.click(reviewBtn);

    // Verify reconciliation warning banner is displayed
    const warningBanner = screen.getByTestId("payment-review-warning");
    expect(warningBanner).toBeTruthy();
    expect(warningBanner.textContent).toContain(
      "Order evidence requires review. Reconcile details before collecting."
    );

    // Verify read-only details are displayed
    const details = screen.getByTestId("payment-review-details");
    expect(details).toBeTruthy();
    expect(details.textContent).toContain("Price:");
    expect(details.textContent).toContain("Recorded Paid:");
    expect(details.textContent).toContain("Status:");

    // Verify authorized reconciliation workflow links are displayed
    const recLink = screen.getByTestId("link-reconciliation");
    expect(recLink).toBeTruthy();
    expect(recLink.getAttribute("href")).toBe("/crm/reconciliation");
    expect(recLink.textContent).toBe("Open Reconciliation");

    const cashFlowLink = screen.getByTestId("link-cash-flow");
    expect(cashFlowLink).toBeTruthy();
    expect(cashFlowLink.getAttribute("href")).toBe("/crm/cash-flow");
    expect(cashFlowLink.textContent).toBe("View Cash Flow Ledger");

    // Verify that NO payment mutation controls are exposed while unverified
    expect(screen.queryByText("Quick Mark Paid")).toBeNull();
    expect(screen.queryByText("Reconcile / Mark Paid")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cash" })).toBeNull();
    expect(screen.queryByRole("button", { name: "GCash" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Maya" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Card" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mark Unpaid" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Details…" })).toBeNull();

    // Verify payment action was NEVER invoked
    expect(mockPaymentAction).not.toHaveBeenCalled();
  });

  it("ordinary verified unpaid booking exposes full payment actions and invokes mutation", () => {
    const mockPaymentAction = vi.fn().mockResolvedValue({ success: true });
    const booking = makeBooking({
      id: "booking-verified-unpaid-actions",
      order_id: null,
      metadata: { price_paid: 1200 },
      order_total_amount: 1200,
      order_amount_paid: 0,
      order_payment_status: "unpaid",
      status: "confirmed",
      booking_progress_status: "confirmed",
      customers: {
        id: "cust-unpaid-act",
        full_name: "Unpaid Action Customer",
        phone: "09170003333",
        email: "unpaidact@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
        paymentAction={mockPaymentAction}
      />
    );

    // Select row
    fireEvent.click(screen.getByText("Unpaid Action Customer"));

    // Manage ▾ is shown
    const manageBtn = screen.getByRole("button", { name: "Payment ▾" });
    expect(manageBtn).toBeTruthy();

    // Open dropdown
    fireEvent.click(manageBtn);

    // Verified unpaid shows standard Quick Mark Paid controls
    expect(screen.getByText("Quick Mark Paid")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cash" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "GCash" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Maya" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Card" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit Details…" })).toBeTruthy();

    // Warning and review links are NOT shown
    expect(screen.queryByTestId("payment-review-warning")).toBeNull();
    expect(screen.queryByTestId("link-reconciliation")).toBeNull();

    // Click Cash to invoke mutation
    fireEvent.click(screen.getByRole("button", { name: "Cash" }));
    expect(mockPaymentAction).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: "booking-verified-unpaid-actions",
        paymentMethod: "cash",
        paymentStatus: "paid",
      })
    );
  });

  it("restores standard payment actions once authoritative evidence establishes verified paid state", () => {
    const mockPaymentAction = vi.fn().mockResolvedValue({ success: true });
    const booking = makeBooking({
      id: "booking-refreshed-paid",
      order_id: null,
      amount_paid: 1200,
      metadata: { price_paid: 1200 },
      order_total_amount: 1200,
      order_amount_paid: 1200,
      order_payment_status: "paid",
      status: "confirmed",
      booking_progress_status: "confirmed",
      customers: {
        id: "cust-refreshed-paid",
        full_name: "Refreshed Paid Customer",
        phone: "09170004444",
        email: "refreshed@example.com",
      },
    });

    render(
      <BookingsDesktopWorkspace
        workspaceContext="manager"
        viewerRole="admin"
        date="2026-10-29"
        initialQuickFilter="all"
        bookings={[booking]}
        paymentAction={mockPaymentAction}
      />
    );

    // Select row
    fireEvent.click(screen.getByText("Refreshed Paid Customer"));

    // Manage ▾ is shown
    const manageBtn = screen.getByRole("button", { name: "Payment ▾" });
    expect(manageBtn).toBeTruthy();

    // Open dropdown
    fireEvent.click(manageBtn);

    // Verified paid shows standard Quick Mark Paid, Mark Unpaid, and Edit Details
    expect(screen.getByText("Quick Mark Paid")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mark Unpaid" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit Details…" })).toBeTruthy();
    expect(screen.queryByTestId("payment-review-warning")).toBeNull();
  });
});
