// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaceSelectResult } from "@/components/public/places-autocomplete";
import type { CradleFlowBooking } from "@/lib/crm/cradle-flow";
import { WORKSPACE_DOMAIN_EVENT } from "@/components/features/dashboard/workspace-domain-events";

vi.mock("server-only", () => ({}));

const uiMocks = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerRefresh: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  createBooking: vi.fn(),
  prospectiveDrivers: vi.fn(),
  assignDriverAction: vi.fn(),
  prefillCustomer: vi.fn(),
  attendanceQueue: vi.fn(),
  notifyBookingsChanged: vi.fn(),
  domainEvent: vi.fn(),
}));

const onWorkspaceDomainEvent = (event: Event) => {
  uiMocks.domainEvent((event as CustomEvent).detail);
};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: uiMocks.routerPush, refresh: uiMocks.routerRefresh }),
}));
vi.mock("sonner", () => ({
  toast: {
    success: uiMocks.toastSuccess,
    error: uiMocks.toastError,
    warning: uiMocks.toastWarning,
  },
}));
vi.mock("@/lib/actions/inhouse-booking", () => ({
  createInhouseBookingMultiAction: uiMocks.createBooking,
}));
vi.mock("@/lib/actions/pending-booking-requests", () => ({
  savePendingBookingRequestAction: vi.fn(async (input: { requestId: string; expectedRevision: number }) => ({
    ok: true,
    id: input.requestId,
    revision: Math.max(1, input.expectedRevision),
    updatedAt: "2026-12-14T00:00:00Z",
  })),
}));
vi.mock("@/lib/actions/assignment-recommendations", () => ({
  getProspectiveDriverRecommendationsAction: uiMocks.prospectiveDrivers,
  getAssignmentRecommendationsAction: vi.fn(),
  getDriverRecommendationsAction: vi.fn(),
}));
vi.mock("@/lib/actions/driver-actions", () => ({
  assignBookingDriverAction: uiMocks.assignDriverAction,
}));
vi.mock("@/lib/actions/administrative-booking", () => ({
  getAdministrativeBookingCustomerPrefillAction: uiMocks.prefillCustomer,
}));
vi.mock("@/lib/actions/attendance-queue", () => ({
  getAttendanceQueueSuggestionAction: uiMocks.attendanceQueue,
}));
vi.mock("@/lib/bookings/bookings-client-events", () => ({
  notifyBookingsChanged: uiMocks.notifyBookingsChanged,
}));
vi.mock("@/components/public/places-autocomplete", () => ({
  PlacesAutocomplete: ({
    value,
    onChange,
    onPlaceSelect,
  }: {
    value: string;
    onChange: (val: string) => void;
    onPlaceSelect: (place: PlaceSelectResult | null) => void;
  }) => (
    <div>
      <input
        aria-label="Home service address"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        onClick={() =>
          onPlaceSelect({
            formattedAddress: "123 Bonifacio High Street, Taguig",
            lat: 14.5502,
            lng: 121.0504,
            placeId: "place_bgc_1",
            addressComponents: [{ long_name: "Taguig", short_name: "Taguig", types: ["locality"] }],
            mapUrl: "https://maps.google.com/?q=14.5502,121.0504",
            source: "google_places",
          })
        }
      >
        Pick Mock Address
      </button>
    </div>
  ),
}));

import { CrmBookingWorkspace as QuickBookingForm } from "@/components/features/bookings/booking-modal/crm-booking-workspace";
import { CradleFlowTicket } from "@/components/features/crm/today/cradle-flow-ticket";
import { CradleFlowBookingDialog } from "@/components/features/crm/today/cradle-flow-booking-dialog";
import { patchCrmTodayDataFromDelta } from "@/components/features/crm/today/crm-today-shell";
import { patchCrmBookingsDataFromDelta } from "@/components/features/bookings/crm-bookings-view";

const BRANCH_ID = "c1000000-0000-0000-0000-000000000001";
const SERVICE_ID = "11111111-1111-4111-8111-111111111111";
const THERAPIST_ID = "33333333-3333-4333-8333-333333333333";
const DRIVER_MV = "35614315-6688-4599-b234-60071945333e";
const DRIVER_ALT = "44444444-4444-4444-8444-444444444404";

const bookingRules = {
  inSpaStartTime: "09:00:00",
  inSpaEndTime: "23:00:00",
  homeServiceEnabled: true,
  homeServiceStartTime: "09:00:00",
  homeServiceEndTime: "23:00:00",
  maxAdvanceBookingDays: 60,
};

const services = [
  {
    id: SERVICE_ID,
    name: "Ventosa Signature",
    price: 1500,
    durationMinutes: 60,
    durationPolicy: "fixed" as const,
    availableInSpa: true,
    availableHomeService: true,
  },
];

const staff = [
  { id: THERAPIST_ID, name: "Ana Therapist", serviceIds: [SERVICE_ID] },
  { id: DRIVER_MV, name: "malcom patem", nickname: "mv", serviceIds: [] },
  { id: DRIVER_ALT, name: "Alternate Driver", serviceIds: [] },
];

function makeCradleBooking(overrides: Partial<CradleFlowBooking> = {}): CradleFlowBooking {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    branch_id: BRANCH_ID,
    booking_date: "2026-12-12",
    start_time: "14:00:00",
    end_time: "15:00:00",
    status: "confirmed",
    type: "home_service",
    delivery_type: "home_service",
    travel_buffer_mins: 30,
    customer_name: "Maria Clara",
    customer_phone: "09171234567",
    service_name: "Ventosa Signature",
    service_duration: 60,
    staff_id: THERAPIST_ID,
    staff_name: "Ana Therapist",
    resource_id: null,
    resource_name: null,
    driver_id: null,
    driver_name: null,
    no_driver_warning: true,
    hs_address: "123 Bonifacio High Street",
    payment_status: "unpaid",
    price_paid: 150000,
    ...overrides,
  };
}

describe("Home-service driver UI in QuickBookingForm & Cradle Intake", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.addEventListener(WORKSPACE_DOMAIN_EVENT, onWorkspaceDomainEvent);
    uiMocks.attendanceQueue.mockResolvedValue({ suggestion: null });
    uiMocks.prefillCustomer.mockResolvedValue({ ok: false });
    uiMocks.prospectiveDrivers.mockResolvedValue({
      success: true,
      data: {
        therapists: [],
        drivers: [
          {
            staffId: DRIVER_MV,
            displayName: "malcom patem",
            roleLabel: "Driver",
            tier: null,
            recommendationType: "driver",
            score: 80,
            status: "recommended",
            reasons: [],
            warnings: [],
            eligibilityStatusLabel: "Available for selected time",
            eligibilityCode: "OK",
          },
          {
            staffId: DRIVER_ALT,
            displayName: "Alternate Driver",
            roleLabel: "Driver",
            tier: null,
            recommendationType: "driver",
            score: -20,
            status: "unavailable",
            reasons: [],
            warnings: ["Overlapping transport commitment (14:00–15:00 plus travel buffer)."],
            eligibilityStatusLabel: "Transport conflict",
            eligibilityCode: "TRANSPORT_CONFLICT",
          },
        ],
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("distance")) {
          return {
            ok: true,
            json: async () => ({
              distanceKm: 3.5,
              distanceSource: "google_driving",
              freeKm: 5,
              extraKm: 0,
              feePerExtraKm: 50,
              travelFee: 0,
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            available: true,
            availableStaffIds: [THERAPIST_ID],
            providers: [
              {
                staffId: THERAPIST_ID,
                fullName: "Ana Therapist",
                nickname: "Ana",
                checkedIn: true,
                checkedOut: false,
                scheduledForDay: true,
                scheduledAtTime: true,
                availableAtTime: true,
                selectable: true,
                recommended: true,
                scheduleStartTime: "09:00:00",
                scheduleEndTime: "21:00:00",
                nextAvailableAt: null,
                reasonCode: "OK",
                statusLabel: "Available",
                warning: null,
              },
            ],
            slots: [{ staff_id: THERAPIST_ID, slot_time: "14:00", available: true }],
          }),
        };
      })
    );
  });

  afterEach(() => {
    cleanup();
    window.removeEventListener(WORKSPACE_DOMAIN_EVENT, onWorkspaceDomainEvent);
    vi.unstubAllGlobals();
  });

  it("hides Driver field on walk-in/phone and displays prospective recommendations + conflict gating on home-service", async () => {
    render(
      <QuickBookingForm
        branchId={BRANCH_ID}
        branchName="Main Spa"
        bookingRules={bookingRules}
        initialMode="walkin"
        services={services}
        staff={staff}
        resources={[]}
        initialDate="2026-12-12"
        initialTime="14:00"
      />
    );

    expect(screen.queryByTestId("quick-booking-driver-section")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Home Service/i }));

    await waitFor(() => {
      expect(screen.getByTestId("quick-booking-driver-section")).toBeTruthy();
      expect(uiMocks.prospectiveDrivers).toHaveBeenCalled();
    });

    const select = screen.getByLabelText("Home-service driver") as HTMLSelectElement;
    expect(select.value).toBe("__automatic__");

    await waitFor(() => {
      expect(screen.getByText(/malcom patem · Available for selected time/i)).toBeTruthy();
    });

    const conflictOption = screen.getByText(
      /Alternate Driver · Transport conflict/i
    ) as HTMLOptionElement;
    expect(conflictOption.disabled).toBe(true);

    fireEvent.change(select, { target: { value: DRIVER_MV } });
    expect(select.value).toBe(DRIVER_MV);

    fireEvent.click(screen.getByLabelText("Clear driver selection"));
    expect(select.value).toBe("");
  });

  it("retains booking and retries driver assignment only when creation returns attention_required", async () => {
    uiMocks.createBooking.mockResolvedValue({
      ok: true,
      bookingId: "99999999-1111-4111-8111-999999999999",
      orderId: "88888888-1111-4111-8111-888888888888",
      serviceLineIds: ["99999999-1111-4111-8111-999999999999"],
      driverId: null,
      driverAssignmentStatus: "attention_required",
      driverAssignmentError: "Driver was assigned to another trip simultaneously.",
    });
    uiMocks.assignDriverAction.mockResolvedValue({ success: true });
    const onSuccess = vi.fn();

    render(
      <QuickBookingForm
        branchId={BRANCH_ID}
        branchName="Main Spa"
        bookingRules={bookingRules}
        initialMode="home_service"
        initialServiceId={SERVICE_ID}
        initialName="Jane Doe"
        initialPhone="09171234567"
        initialDate="2026-12-12"
        initialTime="14:00"
        services={services}
        staff={staff}
        resources={[]}
        onSuccess={onSuccess}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Pick Mock Address" }));
    await waitFor(() => {
      expect(screen.getByText(/malcom patem · Available for selected time/i)).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText("Home-service driver"), {
      target: { value: DRIVER_MV },
    });

    fireEvent.click(screen.getByRole("button", { name: /^(Confirm booking|Confirm \d+ guest\(s\)|Save Booking)$/i }));

    await waitFor(() => {
      expect(screen.getByTestId("driver-assignment-attention-card")).toBeTruthy();
      expect(
        screen.getByText("Booking created. Driver assignment requires attention.")
      ).toBeTruthy();
    });

    expect(uiMocks.createBooking).toHaveBeenCalledTimes(1);
    expect(uiMocks.notifyBookingsChanged).not.toHaveBeenCalled();
    expect(uiMocks.domainEvent).toHaveBeenCalledWith({
      name: "booking.created",
      branchId: BRANCH_ID,
      payload: {
        bookingId: "99999999-1111-4111-8111-999999999999",
        bookingIds: ["99999999-1111-4111-8111-999999999999"],
        orderId: "88888888-1111-4111-8111-888888888888",
        deliveryType: "home_service",
      },
    });
    expect(
      (screen.getByRole("button", { name: /^(Confirm booking|Confirm \d+ guest\(s\)|Save Booking)$/i }) as HTMLButtonElement).disabled
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /Retry Driver Assignment/i }));

    await waitFor(() => {
      expect(uiMocks.assignDriverAction).toHaveBeenCalledWith(
        expect.objectContaining({
          bookingId: "99999999-1111-4111-8111-999999999999",
          bookingIds: ["99999999-1111-4111-8111-999999999999"],
          driverId: DRIVER_MV,
          applyToGroupOrder: true,
          expectedDriverId: null,
          requestId: expect.any(String),
        })
      );
    });

    expect(uiMocks.createBooking).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenLastCalledWith(
      expect.objectContaining({
        bookingId: "99999999-1111-4111-8111-999999999999",
        driverId: DRIVER_MV,
        driverAssignmentStatus: "assigned",
      })
    );
  });

  it("renders direct Assign Driver / Change Driver actions in Cradle Intake cards & hides when locked", () => {
    const onAssignDriver = vi.fn();
    const unassignedHs = makeCradleBooking({ driver_id: null, driver_name: null });
    const assignedHs = makeCradleBooking({
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      driver_id: DRIVER_MV,
      driver_name: "malcom patem",
      journey_stage: "pickup_pending",
    });
    const lockedHs = makeCradleBooking({
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
      driver_id: DRIVER_MV,
      driver_name: "malcom patem",
      journey_stage: "delivery_enroute",
      journey_locked: true,
      journey_lock_reason: "Customer delivery is already underway.",
    });

    const { rerender } = render(
      <CradleFlowTicket
        booking={unassignedHs}
        businessDate="2026-12-12"
        onOpen={vi.fn()}
        onPrimary={vi.fn()}
        onAssignRoom={vi.fn()}
        onAssignTherapist={vi.fn()}
        onAssignDriver={onAssignDriver}
      />
    );

    const assignBtn = screen.getByRole("button", { name: /Assign Driver/i });
    fireEvent.click(assignBtn);
    expect(onAssignDriver).toHaveBeenCalledWith(unassignedHs);

    rerender(
      <CradleFlowTicket
        booking={assignedHs}
        businessDate="2026-12-12"
        onOpen={vi.fn()}
        onPrimary={vi.fn()}
        onAssignRoom={vi.fn()}
        onAssignTherapist={vi.fn()}
        onAssignDriver={onAssignDriver}
      />
    );
    expect(screen.getByText("malcom patem")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Change Driver/i })).toBeTruthy();

    rerender(
      <CradleFlowTicket
        booking={lockedHs}
        businessDate="2026-12-12"
        onOpen={vi.fn()}
        onPrimary={vi.fn()}
        onAssignRoom={vi.fn()}
        onAssignTherapist={vi.fn()}
        onAssignDriver={onAssignDriver}
      />
    );
    expect(screen.queryByRole("button", { name: /Assign Driver|Change Driver/i })).toBeNull();

    render(
      <CradleFlowBookingDialog
        booking={lockedHs}
        businessDate="2026-12-12"
        open
        onOpenChange={vi.fn()}
        onPrimary={vi.fn()}
        onAssignRoom={vi.fn()}
        onAssignTherapist={vi.fn()}
        onAssignDriver={onAssignDriver}
      />
    );
    expect(screen.getByText("Customer delivery is already underway.")).toBeTruthy();
    expect(screen.queryByTestId("cradle-intake-assign-driver-btn")).toBeNull();
  });

  it("patches driver_id/driver_name across CRM Today and Bookings entity deltas and defers when name is absent", () => {
    const todayBase = {
      queueData: [
        {
          id: "hs-delta-1",
          branch_id: BRANCH_ID,
          booking_date: "2026-12-12",
          start_time: "14:00:00",
          end_time: "15:00:00",
          status: "confirmed",
          booking_progress_status: "not_started",
          driver_id: null,
          driver_name: null,
          journey_stage: null,
          journey_locked: false,
        },
      ],
    } as never;

    const assigned = patchCrmTodayDataFromDelta(todayBase, {
      kind: "booking.upserted",
      branchId: BRANCH_ID,
      timestamp: 1,
      booking: {
        id: "hs-delta-1",
        branchId: BRANCH_ID,
        driverId: DRIVER_MV,
        driverName: "mv",
      },
    }) as { queueData: Array<{ driver_id: string | null; driver_name: string | null }> };
    expect(assigned.queueData[0]?.driver_id).toBe(DRIVER_MV);
    expect(assigned.queueData[0]?.driver_name).toBe("mv");

    const unassigned = patchCrmTodayDataFromDelta(assigned as never, {
      kind: "booking.status_patched",
      branchId: BRANCH_ID,
      timestamp: 2,
      booking: {
        id: "hs-delta-1",
        branchId: BRANCH_ID,
        driverId: null,
      },
    }) as { queueData: Array<{ driver_id: string | null; driver_name: string | null }> };
    expect(unassigned.queueData[0]?.driver_id).toBeNull();
    expect(unassigned.queueData[0]?.driver_name).toBeNull();

    // Missing driverName triggers safe reference preservation (so caller revalidates authoritatively)
    const missingName = patchCrmTodayDataFromDelta(todayBase, {
      kind: "booking.upserted",
      branchId: BRANCH_ID,
      timestamp: 3,
      booking: {
        id: "hs-delta-1",
        branchId: BRANCH_ID,
        driverId: DRIVER_MV,
      },
    });
    expect(missingName).toBe(todayBase);

    const bookingsBase = {
      bookings: [
        {
          id: "hs-delta-1",
          booking_date: "2026-12-12",
          start_time: "14:00:00",
          end_time: "15:00:00",
          driver_id: null,
          driver: null,
        },
      ],
    } as never;
    const bookingsAssigned = patchCrmBookingsDataFromDelta(bookingsBase, {
      id: "hs-delta-1",
      driverId: DRIVER_MV,
      driverName: "malcom patem",
    }) as { bookings: Array<{ driver_id: string | null; driver: { full_name: string } | null }> };
    expect(bookingsAssigned.bookings[0]?.driver_id).toBe(DRIVER_MV);
    expect(bookingsAssigned.bookings[0]?.driver?.full_name).toBe("malcom patem");
  });
});
