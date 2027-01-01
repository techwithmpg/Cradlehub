/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SWRConfig } from "swr";

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toastInfo: vi.fn(),
  notifyBookingsChanged: vi.fn(),
  updateWorkQueueStatus: vi.fn(),
  markBookingArrived: vi.fn(),
  crmCompleteService: vi.fn(),
  crmStartService: vi.fn(),
  rescheduleBooking: vi.fn(),
  assignTherapist: vi.fn(),
  assignRoom: vi.fn(),
  getRoomOptions: vi.fn(),
  updateBookingNotes: vi.fn(),
  getTherapistRecs: vi.fn(),
  createInhouseBooking: vi.fn(),
  loadFinancialContext: vi.fn(),
  getStartSnapshot: vi.fn(),
  getCompletionSnapshot: vi.fn(),
  fetch: vi.fn(),
  routerPush: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.routerPush, refresh: vi.fn() }),
  usePathname: () => "/crm/bookings",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    warning: mocks.toastWarning,
    info: mocks.toastInfo,
  },
}));
vi.mock("@/lib/bookings/bookings-client-events", () => ({
  notifyBookingsChanged: mocks.notifyBookingsChanged,
  BOOKINGS_CHANGED_EVENT: "cradlehub:bookings-changed",
}));
vi.mock("@/app/(dashboard)/manager/bookings/actions", () => ({
  updateBookingStatusAction: mocks.updateWorkQueueStatus,
  updateWorkQueueBookingStatusAction: mocks.updateWorkQueueStatus,
  updateBookingPaymentAction: vi.fn(),
  editBookingAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/crm/bookings/actions", () => ({
  markBookingArrivedAction: mocks.markBookingArrived,
  crmCompleteServiceAction: mocks.crmCompleteService,
  crmStartServiceAction: mocks.crmStartService,
  rescheduleBookingAction: mocks.rescheduleBooking,
  assignBookingTherapistAction: mocks.assignTherapist,
  assignBookingRoomAction: mocks.assignRoom,
  getRoomAssignmentOptionsAction: mocks.getRoomOptions,
  updateBookingNotesAction: mocks.updateBookingNotes,
  recordBookingFollowupAction: vi.fn(),
  refreshCrmBookingsOperationalDataAction: vi.fn(),
  resolveStaffScheduleExceptionAction: vi.fn(),
}));
vi.mock("@/lib/actions/assignment-recommendations", () => ({
  getTherapistRecommendationsAction: mocks.getTherapistRecs,
  getAssignmentRecommendationsAction: mocks.getTherapistRecs,
}));
vi.mock("@/lib/actions/inhouse-booking", () => ({
  createInhouseBookingMultiAction: mocks.createInhouseBooking,
}));
vi.mock("@/lib/actions/administrative-booking", () => ({
  getAdministrativeBookingOptionsAction: vi.fn(() => new Promise(() => {})),
  getAdministrativeBookingCustomerPrefillAction: vi.fn(),
}));
vi.mock("@/lib/actions/attendance-queue", () => ({
  getAttendanceQueueSuggestionAction: vi
    .fn()
    .mockResolvedValue({ success: true, suggestion: null }),
}));
vi.mock("@/lib/cash-flow/financial-entry-context", () => ({
  loadFinancialEntryContextAction: mocks.loadFinancialContext,
}));
vi.mock("@/components/features/crm/today/cradle-flow-financial-entry", () => ({
  CradleFlowFinancialEntry: ({
    request,
    onClose,
    onSuccess,
  }: {
    request: { mode: string; orderId?: string };
    onClose: () => void;
    onSuccess: () => void;
  }) => (
    <div data-testid="financial-entry-mock" data-order-id={request.orderId ?? ""}>
      <button type="button" onClick={onSuccess}>
        Confirm Mock Order Payment
      </button>
      <button type="button" onClick={onClose}>
        Close Mock Financial Entry
      </button>
    </div>
  ),
}));
vi.mock("@/app/(dashboard)/crm/service-start-actions", () => ({
  getCrmServiceStartSnapshotAction: mocks.getStartSnapshot,
}));
vi.mock("@/app/(dashboard)/crm/service-completion-actions", () => ({
  getCrmPaymentReadySnapshotAction: mocks.getCompletionSnapshot,
}));
vi.mock("@/components/features/bookings/cancel-booking-dialog", () => ({
  CancelBookingDialog: () => null,
}));
vi.mock("@/components/shared/overlays", () => ({
  AdminDialog: ({ children, open }: { children: React.ReactNode; open: boolean }) =>
    open ? <div role="dialog">{children}</div> : null,
  AdminOverlayHeader: ({ title }: { title: string }) => <h2>{title}</h2>,
  AdminOverlayBody: ({
    children,
    className,
  }: {
    children: React.ReactNode;
    className?: string;
  }) => (
    <div data-testid="overlay-body" className={className}>
      {children}
    </div>
  ),
  AdminOverlayFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ConfirmUnsavedChangesDialog: () => null,
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children, open }: { children: React.ReactNode; open: boolean }) =>
    open ? <div role="dialog">{children}</div> : null,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock("@/components/public/places-autocomplete", () => ({
  PlacesAutocomplete: ({ value }: { value: string }) => (
    <input aria-label="Address" value={value} readOnly />
  ),
}));

import {
  useGenerationAwareWorkspaceSWR,
  WorkspaceGenerationContext,
} from "@/components/features/dashboard/use-workspace-generation";
import { WorkspaceSWRScopeContext } from "@/components/features/dashboard/workspace-swr-cache";
import { createWorkspaceGenerationStore } from "@/components/features/dashboard/workspace-generation";
import { CradleFlowCheckoutDialog } from "@/components/features/crm/today/cradle-flow-checkout-dialog";
import { BookingDetailsModal } from "@/components/features/bookings/booking-details-modal";
import { CradleFlowBookingDialog } from "@/components/features/crm/today/cradle-flow-booking-dialog";
import { CradleFlowCompleteDialog } from "@/components/features/crm/today/cradle-flow-complete-dialog";
import { AssignmentRecommendationCard } from "@/components/features/assignments/assignment-recommendation-card";
import {
  BookingsModalStack,
  type BookingModalState,
} from "@/components/features/bookings/bookings-modal-stack";
import { HorizontalBookingQuickEdit } from "@/components/features/bookings/horizontal-booking-quick-edit";
import { RescheduleBookingModal } from "@/components/features/bookings/reschedule-booking-modal";
import { GlobalServiceStartProvider } from "@/components/features/bookings/global-service-start-provider";
import {
  AdministrativeBookingModalProvider,
  useAdministrativeBookingModal,
} from "@/components/features/bookings/booking-modal/booking-modal-provider";
import { CrmBookingWorkspace as QuickBookingForm } from "@/components/features/bookings/booking-modal/crm-booking-workspace";
import { RoomAssignmentModal } from "@/components/features/bookings/room-assignment-modal";
import { patchCrmBookingsDataFromDelta } from "@/components/features/bookings/crm-bookings-view";
import { BookingsTable } from "@/components/features/bookings/bookings-table";
import { PaymentActionMenu } from "@/components/features/dashboard/payment-action-menu";
import { ScheduleDetailsPanel } from "@/components/features/schedule/schedule-details-panel";
import { ControlBookingCard } from "@/components/features/control-console/control-booking-card";
import { GroupedBookingCard } from "@/components/features/bookings/grouped-booking-card";
import { HorizontalBookingRow } from "@/components/features/bookings/horizontal-booking-row";
import { SelectedBookingPaymentRow } from "@/components/features/bookings/selected-booking-payment-row";
import { patchCrmTodayDataFromDelta } from "@/components/features/crm/today/crm-today-shell";
import { patchCrmCashFlowDataFromDelta } from "@/components/features/cash-flow/use-live-crm-cash-flow-data";
import type { CrmBookingsOperationalData } from "@/lib/queries/crm-bookings-operational";
import type { CrmTodayOperationalData } from "@/lib/queries/crm-today-operational";
import type { CrmCashFlowWorkspacePayload } from "@/components/features/cash-flow/crm-cash-flow-workspace-data";
import type { CrmBookingGroup } from "@/lib/bookings/crm-booking-groups";
import type { WorkspaceBookingRow } from "@/components/features/bookings/booking-workspace-types";
import type { CradleFlowBooking } from "@/lib/crm/cradle-flow";

const BOOKING_ID = "550e8400-e29b-41d4-a716-446655440030";
const BRANCH_ID = "550e8400-e29b-41d4-a716-446655440011";
const SERVICE_ID = "550e8400-e29b-41d4-a716-446655440020";
const STAFF_ID = "550e8400-e29b-41d4-a716-446655440050";
const STAFF_2_ID = "550e8400-e29b-41d4-a716-446655440051";
const ROOM_ID = "550e8400-e29b-41d4-a716-446655440080";
const ORDER_ID = "550e8400-e29b-41d4-a716-446655440040";

function makeWorkspaceRow(overrides: Partial<WorkspaceBookingRow> = {}): WorkspaceBookingRow {
  return {
    id: BOOKING_ID,
    order_id: null,
    branch_id: BRANCH_ID,
    booking_date: "2026-12-20",
    start_time: "14:00:00",
    end_time: "15:00:00",
    status: "confirmed",
    type: "walkin",
    delivery_type: "in_spa",
    payment_method: "pay_on_site",
    payment_status: "unpaid",
    amount_paid: 0,
    booking_progress_status: "pending",
    staff_id: STAFF_ID,
    resource_id: null,
    metadata: { price_paid: 1000, customer_notes: "Initial note" },
    customers: { id: "cust-1", full_name: "Organizer Name", phone: "09171234567" },
    services: { id: SERVICE_ID, name: "Massage", duration_minutes: 60 },
    staff: { id: STAFF_ID, full_name: "Ana Therapist", nickname: null },
    branch_resources: null,
    booking_attendees: {
      id: "att-1",
      sequence: 1,
      display_name: "Actual Attendee",
      customer_id: null,
    },
    ...overrides,
  } as unknown as WorkspaceBookingRow;
}

function makeGroup(lineOverrides: Partial<WorkspaceBookingRow> = {}): CrmBookingGroup {
  const row = makeWorkspaceRow(lineOverrides);
  return {
    displayId: row.order_id ?? row.id,
    primaryBookingId: row.id,
    orderId: row.order_id ?? null,
    orderNumber: row.order_id ? "ORD-100" : null,
    organizerName: "Organizer Name",
    organizerPhone: "09171234567",
    lines: [row],
    payment: {
      total: row.order_id ? (row.order_total_amount ?? 1000) : 1000,
      paid: row.order_id ? (row.order_amount_paid ?? 0) : row.amount_paid,
      due: row.order_id ? 1000 : 1000 - row.amount_paid,
      status: row.order_id ? (row.order_payment_status ?? "unpaid") : row.payment_status,
    },
  } as unknown as CrmBookingGroup;
}

describe("OPS01 Pass 1 Modal, Sync & Settlement Regression Suite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        available: true,
        availableStaffIds: [STAFF_ID],
        providers: [
          {
            staffId: STAFF_ID,
            fullName: "Ana Therapist",
            nickname: null,
            selectable: true,
            statusLabel: "Available",
            recommended: true,
          },
        ],
        slots: [],
      }),
    });
    vi.stubGlobal("fetch", mocks.fetch);
  });

  afterEach(cleanup);

  it("OPS01-D03: patchData never cancels a refresh that another change still needs", () => {
    const store = createWorkspaceGenerationStore();
    store.setActive("crm-bookings");

    function Probe() {
      const { patchData } = useGenerationAwareWorkspaceSWR<{ items: string[] }>(
        "crm-bookings",
        "key-1",
        async () => ({ items: [] }),
        { items: [] }
      );
      return (
        <>
          <button type="button" onClick={() => patchData((cur) => cur)}>
            No-op Patch
          </button>
          <button
            type="button"
            onClick={() => patchData((cur) => ({ items: [...cur.items, "x"] }))}
          >
            Mutating Patch
          </button>
        </>
      );
    }

    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <WorkspaceGenerationContext.Provider value={store}>
          <WorkspaceSWRScopeContext.Provider value="user-1:crm:branch-1">
            <Probe />
          </WorkspaceSWRScopeContext.Provider>
        </WorkspaceGenerationContext.Provider>
      </SWRConfig>
    );

    store.invalidate("crm-bookings");
    const markCleanSpy = vi.spyOn(store, "markClean");

    fireEvent.click(screen.getByRole("button", { name: "No-op Patch" }));
    expect(markCleanSpy).not.toHaveBeenCalled();
    expect(store.getSnapshot("crm-bookings").isDirty).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Mutating Patch" }));
    expect(markCleanSpy).not.toHaveBeenCalled();
  });

  it("OPS01-D04: order-backed bookings in CradleFlowCheckoutDialog and BookingDetailsModal route to Cash Flow financial entry without calling paymentAction", async () => {
    const paymentAction = vi.fn().mockResolvedValue({ success: true });
    const orderBooking = {
      id: BOOKING_ID,
      order_id: ORDER_ID,
      booking_date: "2026-12-20",
      start_time: "14:00:00",
      end_time: "15:00:00",
      status: "completed",
      booking_progress_status: "completed",
      type: "walkin",
      payment_status: "unpaid",
      amount_paid: 0,
      price_paid: 1000,
      order_total_amount: 1000,
      order_amount_paid: 0,
      customer_name: "Order Customer",
      service_name: "Massage",
    } as CradleFlowBooking;

    render(
      <CradleFlowCheckoutDialog
        booking={orderBooking}
        open
        onOpenChange={vi.fn()}
        paymentAction={paymentAction}
        onPaid={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId("financial-entry-mock")).toBeTruthy();
    });
    expect(screen.getByTestId("financial-entry-mock").getAttribute("data-order-id")).toBe(ORDER_ID);
    expect(paymentAction).not.toHaveBeenCalled();

    cleanup();

    const orderGroup = makeGroup({
      order_id: ORDER_ID,
      order_payment_status: "unpaid",
      order_total_amount: 1000,
      order_amount_paid: 0,
    });
    render(
      <BookingDetailsModal
        open
        group={orderGroup}
        onOpenChange={vi.fn()}
        onReschedule={vi.fn()}
        onArrive={vi.fn()}
        onAssignRoom={vi.fn()}
        paymentAction={paymentAction}
      />
    );

    expect(screen.queryByRole("button", { name: /^Payment/i })).toBeNull();
    const collectBtn = screen.getByRole("button", { name: "Collect Order Payment" });
    fireEvent.click(collectBtn);
    await waitFor(() => {
      expect(screen.getByTestId("financial-entry-mock")).toBeTruthy();
    });
    expect(paymentAction).not.toHaveBeenCalled();

    cleanup();
    expect(screen.queryByTestId("rebook-cancelled-booking-button")).toBeNull();

    const cancelledGroup = makeGroup({
      status: "cancelled",
      service_id: SERVICE_ID,
      services: { id: SERVICE_ID, name: "Massage" },
    });
    const onRebook = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <BookingDetailsModal
        open
        group={cancelledGroup}
        onOpenChange={onOpenChange}
        onReschedule={vi.fn()}
        onArrive={vi.fn()}
        onRebook={onRebook}
      />
    );
    const rebookBtn = screen.getByTestId("rebook-cancelled-booking-button");
    fireEvent.click(rebookBtn);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onRebook).toHaveBeenCalledWith(expect.objectContaining({ id: cancelledGroup.lines[0]!.id, status: "cancelled" }));
  });

  it("OPS01-D07: CradleFlowBookingDialog sends notes (not stripped cancellationReason) and AssignmentRecommendationCard guards rapid double-click", async () => {
    mocks.updateWorkQueueStatus.mockResolvedValue({ success: true });
    render(
      <CradleFlowBookingDialog
        booking={
          {
            id: BOOKING_ID,
            booking_date: "2026-12-20",
            start_time: "14:00:00",
            end_time: "15:00:00",
            status: "confirmed",
            type: "walkin",
            delivery_type: "in_spa",
            payment_status: "unpaid",
            amount_paid: 0,
            price_paid: 1000,
            customer_name: "Guest A",
            service_name: "Massage",
          } as CradleFlowBooking
        }
        open
        onOpenChange={vi.fn()}
        onPrimary={vi.fn()}
        onAssignRoom={vi.fn()}
        onAssignTherapist={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel Booking" }));
    const reasonInput = screen.getByPlaceholderText(/Required: enter cancellation reason/i);
    fireEvent.change(reasonInput, { target: { value: "Guest rescheduled via phone" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm Cancellation" }));

    await waitFor(() => {
      expect(mocks.updateWorkQueueStatus).toHaveBeenCalledWith({
        bookingId: BOOKING_ID,
        status: "cancelled",
        notes: "Guest rescheduled via phone",
      });
    });

    cleanup();

    let resolveAssign!: () => void;
    const onAssign = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveAssign = res;
        })
    );
    render(
      <AssignmentRecommendationCard
        candidate={{
          staffId: STAFF_ID,
          displayName: "Ana Therapist",
          roleLabel: "Therapist",
          tier: "senior",
          recommendationType: "therapist",
          score: 95,
          status: "recommended",
          reasons: [],
          warnings: [],
        }}
        onAssign={onAssign}
      />
    );

    const assignBtn = screen.getByRole("button", { name: "Assign" });
    fireEvent.click(assignBtn);
    fireEvent.click(assignBtn);
    expect(onAssign).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveAssign();
    });
  });

  it("OPS01-D08: CustomerArrivedModal toasts, closes, and BookingsModalStack chains into RoomAssignmentModal for in-spa missing room", async () => {
    mocks.markBookingArrived.mockResolvedValue({ success: true });
    mocks.getRoomOptions.mockResolvedValue({
      success: true,
      notApplicable: false,
      currentResourceId: null,
      recommendedResourceId: ROOM_ID,
      booking: {
        customerName: "Organizer Name",
        serviceName: "Massage",
        bookingDate: "2026-12-20",
        startTime: "14:00:00",
        deliveryType: "in_spa",
      },
      resources: [
        {
          id: ROOM_ID,
          name: "Suite 1",
          type: "room",
          capacity: 1,
          isAvailable: true,
          isCurrent: false,
          isRecommended: true,
          warnings: [],
        },
      ],
    });

    function Harness() {
      const [state, setState] = React.useState<BookingModalState>({
        type: "arrival",
        booking: makeWorkspaceRow({ resource_id: null }),
      });
      return (
        <SWRConfig value={{ provider: () => new Map() }}>
          <WorkspaceSWRScopeContext.Provider value="user-1:crm:branch-1">
            <BookingsModalStack state={state} onStateChange={setState} onArrived={vi.fn()} />
          </WorkspaceSWRScopeContext.Provider>
        </SWRConfig>
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Mark Arrived" }));

    await waitFor(() => {
      expect(mocks.toastSuccess).toHaveBeenCalledWith("Customer marked as arrived.");
    });
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Assign Room & Bed" })).toBeTruthy();
    });
  });

  it("OPS01-D10: HorizontalBookingQuickEdit loads smart options on interaction, names guest tabs using display_name, and saves notes during in_progress", async () => {
    mocks.getTherapistRecs.mockResolvedValue({
      success: true,
      data: { therapists: [], drivers: [] },
    });
    mocks.getRoomOptions.mockResolvedValue({
      success: true,
      notApplicable: false,
      booking: {
        customerName: "Organizer Name",
        serviceName: "Massage",
        bookingDate: "2026-12-20",
        startTime: "14:00:00",
        deliveryType: "in_spa",
      },
      resources: [],
    });
    mocks.updateBookingNotes.mockResolvedValue({ success: true });

    const group: CrmBookingGroup = {
      ...makeGroup({ status: "in_progress", booking_progress_status: "session_started" }),
      lines: [
        makeWorkspaceRow({
          id: BOOKING_ID,
          status: "in_progress",
          booking_progress_status: "session_started",
          booking_attendees: {
            id: "att-1",
            sequence: 1,
            display_name: "Guest Alpha",
            customer_id: null,
          },
        }),
        makeWorkspaceRow({
          id: "550e8400-e29b-41d4-a716-446655440031",
          status: "in_progress",
          booking_progress_status: "session_started",
          booking_attendees: {
            id: "att-2",
            sequence: 2,
            display_name: "Guest Beta",
            customer_id: null,
          },
        }),
      ],
    } as CrmBookingGroup;

    render(<HorizontalBookingQuickEdit group={group} onCancel={vi.fn()} onSaved={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Guest Alpha" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Guest Beta" })).toBeTruthy();

    fireEvent.focus(screen.getByLabelText("Room"));
    await waitFor(() => {
      expect(mocks.getTherapistRecs).toHaveBeenCalledWith({ bookingId: BOOKING_ID });
      expect(mocks.getRoomOptions).toHaveBeenCalledWith({ bookingId: BOOKING_ID });
    });

    const notesInput = screen.getByLabelText("Booking notes");
    fireEvent.change(notesInput, { target: { value: "Light pressure" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      expect(mocks.updateBookingNotes).toHaveBeenCalledWith({
        bookingId: BOOKING_ID,
        notes: "Light pressure",
      });
    });
    expect(mocks.rescheduleBooking).not.toHaveBeenCalled();
  });

  it("OPS01-D11: RescheduleBookingModal displays therapist displayName instead of UUID and saves atomically", async () => {
    mocks.getTherapistRecs.mockResolvedValue({
      success: true,
      data: {
        therapists: [
          {
            staffId: STAFF_2_ID,
            displayName: "Beatrice Therapist",
            roleLabel: "Senior Therapist",
            tier: "senior",
            recommendationType: "therapist",
            score: 98,
            status: "recommended",
            reasons: [],
            warnings: [],
          },
        ],
        drivers: [],
      },
    });
    mocks.rescheduleBooking.mockResolvedValue({ success: true });

    render(
      <RescheduleBookingModal
        open
        booking={makeWorkspaceRow()}
        onOpenChange={vi.fn()}
        onRescheduled={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("Beatrice Therapist")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Assign Therapist" }));
    expect(screen.getAllByText("Beatrice Therapist").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(STAFF_2_ID)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Save Booking Changes" }));
    await waitFor(() => {
      expect(mocks.rescheduleBooking).toHaveBeenCalledWith(
        expect.objectContaining({
          bookingId: BOOKING_ID,
          therapistId: STAFF_2_ID,
        })
      );
    });
    expect(mocks.assignTherapist).not.toHaveBeenCalled();
  });

  it("OPS01-D12: GlobalServiceStartProvider recognizes Base UI [data-open] dialogs", async () => {
    vi.useFakeTimers();
    mocks.getStartSnapshot.mockResolvedValue({
      ok: true,
      serverNow: "2026-12-20T06:00:00Z",
      actions: [
        {
          bookingId: BOOKING_ID,
          recipientName: "Guest A",
          serviceName: "Massage",
          scheduledAtIso: "2026-12-20T06:00:00Z",
        },
      ],
    });

    const openDialog = document.createElement("div");
    openDialog.setAttribute("role", "dialog");
    openDialog.setAttribute("data-open", "");
    document.body.appendChild(openDialog);

    render(
      <GlobalServiceStartProvider branchId={BRANCH_ID}>
        <div>Child</div>
      </GlobalServiceStartProvider>
    );

    await act(async () => {
      vi.advanceTimersByTime(10);
      await Promise.resolve();
    });

    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);

    document.body.removeChild(openDialog);
    vi.useRealTimers();
  });

  it("OPS01-D13: AdministrativeBookingModalProvider exposes Close while loading and allows scrolling", () => {
    function Trigger() {
      const { openBookingModal } = useAdministrativeBookingModal();
      return (
        <button type="button" onClick={() => openBookingModal({ mode: "walkin" })}>
          Open
        </button>
      );
    }

    render(
      <AdministrativeBookingModalProvider branchId={BRANCH_ID} branchName="Main">
        <Trigger />
      </AdministrativeBookingModalProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    const body = screen.getByTestId("overlay-body");
    expect(body.className).toContain("overflow-y-auto");
    expect(body.className).not.toContain("overflow-hidden");

    const closeBtn = screen.getByRole("button", { name: "Close" });
    fireEvent.click(closeBtn);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("OPS01-D14 & OPS01-D16c: QuickBookingForm locks non-reschedulable fields, passes excludeBookingId, saves atomically, and avoids duplicate onSuccess toasts", async () => {
    mocks.rescheduleBooking.mockResolvedValue({ success: true });
    const onSuccess = vi.fn();

    render(
      <QuickBookingForm
        branchId={BRANCH_ID}
        branchName="Main"
        bookingRules={{
          inSpaStartTime: "09:00",
          inSpaEndTime: "21:00",
          homeServiceStartTime: "09:00",
          homeServiceEndTime: "21:00",
          homeServiceEnabled: true,
          maxAdvanceBookingDays: 30,
        }}
        initialMode="phone"
        initialName="Organizer Name"
        initialPhone="09171234567"
        initialServiceId={SERVICE_ID}
        initialStaffId={STAFF_ID}
        initialDate="2099-12-20"
        initialTime="14:00"
        rescheduleBookingId={BOOKING_ID}
        services={[
          {
            id: SERVICE_ID,
            name: "Massage",
            price: 1000,
            durationMinutes: 60,
            availableInSpa: true,
            availableHomeService: true,
          },
        ]}
        staff={[{ id: STAFF_ID, name: "Ana Therapist", serviceIds: [SERVICE_ID] }]}
        resources={[]}
        onSuccess={onSuccess}
      />
    );

    expect((screen.getByRole("button", { name: /Add Guest/i }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect((screen.getByLabelText("Phone") as HTMLInputElement).disabled).toBe(true);

    const dateInput = screen.getByDisplayValue("2099-12-20") as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: "2099-12-21" } });

    // The background check leaves out the booking being moved.
    await waitFor(() =>
      expect(mocks.fetch.mock.calls.some(([, init]) =>
        String((init as RequestInit)?.body ?? "").includes(BOOKING_ID)
      )).toBe(true)
    );
    fireEvent.click(screen.getByRole("button", { name: /Save/i }));

    await waitFor(() => {
      expect(mocks.rescheduleBooking).toHaveBeenCalledWith(
        expect.objectContaining({
          bookingId: BOOKING_ID,
          date: "2099-12-21",
        })
      );
    });

    const availabilityCalls = mocks.fetch.mock.calls.filter(([url]) =>
      String(url).includes("/api/booking/crm-availability")
    );
    expect(
      availabilityCalls.some(([, init]) => {
        const body = JSON.parse(String((init as RequestInit)?.body ?? "{}"));
        return body.excludeBookingId === BOOKING_ID;
      })
    ).toBe(true);

    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.notifyBookingsChanged).toHaveBeenCalledTimes(1);
  });

  it("OPS01-D16b & OPS01-D16d: surfaces turnoverWarning on completion and re-keys RoomAssignmentModal when timeslot changes", async () => {
    mocks.crmCompleteService.mockResolvedValue({
      success: true,
      completedAt: "2026-12-20T07:00:00Z",
      turnoverSyncStatus: "failed",
      turnoverWarning: "Turnover sync failed for Suite 1.",
    });

    render(
      <CradleFlowCompleteDialog
        booking={
          {
            id: BOOKING_ID,
            customer_name: "Guest A",
            service_name: "Massage",
          } as CradleFlowBooking
        }
        open
        onOpenChange={vi.fn()}
        onCompleted={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Mark Service Complete" }));
    await waitFor(() => {
      expect(mocks.toastWarning).toHaveBeenCalledWith("Turnover sync failed for Suite 1.");
    });

    cleanup();

    mocks.getRoomOptions.mockResolvedValue({
      success: true,
      notApplicable: false,
      currentResourceId: null,
      recommendedResourceId: ROOM_ID,
      booking: {
        customerName: "Organizer Name",
        serviceName: "Massage",
        bookingDate: "2026-12-20",
        startTime: "14:00:00",
        deliveryType: "in_spa",
      },
      resources: [],
    });

    const { rerender } = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <WorkspaceSWRScopeContext.Provider value="user-1:crm:branch-1">
          <RoomAssignmentModal
            open
            booking={{
              id: BOOKING_ID,
              resource_id: null,
              booking_date: "2026-12-20",
              start_time: "14:00:00",
              end_time: "15:00:00",
            }}
            onOpenChange={vi.fn()}
            onAssigned={vi.fn()}
          />
        </WorkspaceSWRScopeContext.Provider>
      </SWRConfig>
    );

    await waitFor(() => expect(mocks.getRoomOptions).toHaveBeenCalledTimes(1));

    rerender(
      <SWRConfig value={{ provider: () => new Map() }}>
        <WorkspaceSWRScopeContext.Provider value="user-1:crm:branch-1">
          <RoomAssignmentModal
            open
            booking={{
              id: BOOKING_ID,
              resource_id: null,
              booking_date: "2026-12-21",
              start_time: "16:00:00",
              end_time: "17:00:00",
            }}
            onOpenChange={vi.fn()}
            onAssigned={vi.fn()}
          />
        </WorkspaceSWRScopeContext.Provider>
      </SWRConfig>
    );

    await waitFor(() => expect(mocks.getRoomOptions).toHaveBeenCalledTimes(2));
  });

  it("OPS01-D03: patchCrmBookingsDataFromDelta keeps data dirty on unnamed staff/room changes and updates nested staff/branch_resources relations", () => {
    const baseData = {
      branchId: BRANCH_ID,
      date: "2026-12-20",
      bookings: [makeWorkspaceRow()],
    } as unknown as CrmBookingsOperationalData;

    const unnamedStaff = patchCrmBookingsDataFromDelta(baseData, {
      id: BOOKING_ID,
      staffId: STAFF_2_ID,
    });
    expect(unnamedStaff).toBe(baseData);

    const unnamedRoom = patchCrmBookingsDataFromDelta(baseData, {
      id: BOOKING_ID,
      resourceId: ROOM_ID,
    });
    expect(unnamedRoom).toBe(baseData);

    const namedChange = patchCrmBookingsDataFromDelta(baseData, {
      id: BOOKING_ID,
      staffId: STAFF_2_ID,
      staffName: "Beatrice Therapist",
      resourceId: ROOM_ID,
      resourceName: "Suite 1",
    });
    expect(namedChange).not.toBe(baseData);
    expect(namedChange.bookings[0]).toMatchObject({
      staff_id: STAFF_2_ID,
      staff: { id: STAFF_2_ID, full_name: "Beatrice Therapist" },
      resource_id: ROOM_ID,
      branch_resources: { id: ROOM_ID, name: "Suite 1" },
    });

    const cleared = patchCrmBookingsDataFromDelta(namedChange, {
      id: BOOKING_ID,
      staffId: null,
      resourceId: null,
    });
    expect(cleared.bookings[0]).toMatchObject({
      staff_id: null,
      staff: null,
      resource_id: null,
      branch_resources: null,
    });
  });

  it("OPS01-D10: HorizontalBookingQuickEdit clears prior guest smart options on guest tab switch", async () => {
    const BOOKING_2_ID = "550e8400-e29b-41d4-a716-446655440031";
    mocks.getTherapistRecs.mockResolvedValue({
      success: true,
      data: {
        therapists: [
          {
            staffId: STAFF_2_ID,
            displayName: "Beatrice Therapist",
            roleLabel: "Senior",
            tier: "senior",
            recommendationType: "therapist",
            score: 98,
            status: "recommended",
            reasons: [],
            warnings: [],
          },
        ],
        drivers: [],
      },
    });
    mocks.getRoomOptions.mockResolvedValue({
      success: true,
      notApplicable: false,
      booking: {
        customerName: "Organizer Name",
        serviceName: "Massage",
        bookingDate: "2026-12-20",
        startTime: "14:00:00",
        deliveryType: "in_spa",
      },
      resources: [
        {
          id: ROOM_ID,
          name: "Suite Alpha",
          type: "room",
          capacity: 1,
          isAvailable: true,
          isCurrent: false,
          isRecommended: true,
          warnings: [],
        },
      ],
    });

    const group: CrmBookingGroup = {
      ...makeGroup(),
      lines: [
        makeWorkspaceRow({
          id: BOOKING_ID,
          booking_attendees: {
            id: "att-1",
            sequence: 1,
            display_name: "Guest Alpha",
            customer_id: null,
          },
        }),
        makeWorkspaceRow({
          id: BOOKING_2_ID,
          booking_attendees: {
            id: "att-2",
            sequence: 2,
            display_name: "Guest Beta",
            customer_id: null,
          },
        }),
      ],
    } as CrmBookingGroup;

    render(<HorizontalBookingQuickEdit group={group} onCancel={vi.fn()} onSaved={vi.fn()} />);

    fireEvent.focus(screen.getByLabelText("Room"));
    await waitFor(() => {
      expect(screen.getByRole("option", { name: /Suite Alpha/i })).toBeTruthy();
      expect(screen.getByRole("option", { name: /Beatrice Therapist/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Guest Beta" }));
    expect(screen.queryByRole("option", { name: /Suite Alpha/i })).toBeNull();
    expect(screen.queryByRole("option", { name: /Beatrice Therapist/i })).toBeNull();

    fireEvent.focus(screen.getByLabelText("Room"));
    await waitFor(() => {
      expect(mocks.getTherapistRecs).toHaveBeenLastCalledWith({ bookingId: BOOKING_2_ID });
      expect(mocks.getRoomOptions).toHaveBeenLastCalledWith({ bookingId: BOOKING_2_ID });
    });
  });

  it("OPS01-D14: QuickBookingForm submits schedule and notes atomically via rescheduleBookingAction", async () => {
    mocks.rescheduleBooking.mockResolvedValue({ success: true });

    render(
      <QuickBookingForm
        branchId={BRANCH_ID}
        branchName="Main"
        bookingRules={{
          inSpaStartTime: "09:00",
          inSpaEndTime: "21:00",
          homeServiceStartTime: "09:00",
          homeServiceEndTime: "21:00",
          homeServiceEnabled: true,
          maxAdvanceBookingDays: 30,
        }}
        initialMode="phone"
        initialName="Organizer Name"
        initialPhone="09171234567"
        initialServiceId={SERVICE_ID}
        initialStaffId={STAFF_ID}
        initialDate="2099-12-20"
        initialTime="14:00"
        initialNotes="Old note"
        rescheduleBookingId={BOOKING_ID}
        services={[
          {
            id: SERVICE_ID,
            name: "Massage",
            price: 1000,
            durationMinutes: 60,
            availableInSpa: true,
            availableHomeService: true,
          },
        ]}
        staff={[{ id: STAFF_ID, name: "Ana Therapist", serviceIds: [SERVICE_ID] }]}
        resources={[]}
      />
    );

    const dateInput = screen.getByDisplayValue("2099-12-20") as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: "2099-12-21" } });
    fireEvent.change(screen.getByPlaceholderText("Special requests or booking notes"), {
      target: { value: "Updated note" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save/i }));

    await waitFor(() => {
      expect(mocks.rescheduleBooking).toHaveBeenCalledWith(
        expect.objectContaining({
          bookingId: BOOKING_ID,
          date: "2099-12-21",
          customerNotes: "Updated note",
          expected: expect.objectContaining({
            date: "2099-12-20",
            notes: "Old note",
          }),
        })
      );
    });
    expect(mocks.updateBookingNotes).not.toHaveBeenCalled();
    expect(mocks.notifyBookingsChanged).toHaveBeenCalledTimes(1);
  });

  it("OPS01-D16b: BookingsTable surfaces turnoverWarning toast on service completion", async () => {
    mocks.crmCompleteService.mockResolvedValue({
      success: true,
      turnoverSyncStatus: "failed",
      turnoverWarning: "Turnover sync failed for Suite 1.",
    });

    const activeRow = makeWorkspaceRow({
      status: "in_progress",
      booking_progress_status: "session_started",
      session_started_at: "2026-12-20T06:00:00Z",
    });

    render(
      <BookingsTable
        bookings={[activeRow]}
        allBookings={[activeRow]}
        viewerRole="crm"
        dispatchHref="/crm/dispatch"
        search=""
        initialSelectedId={BOOKING_ID}
        onBookingsChanged={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Complete Service" }));
    await waitFor(() => {
      expect(mocks.toastWarning).toHaveBeenCalledWith(
        "Service completed, but room turnover sync needs attention.",
        { description: "Turnover sync failed for Suite 1." }
      );
    });
  });

  it("OPS01 Release Gate: PaymentActionMenu, BookingsTable, ScheduleDetailsPanel, and ControlBookingCard route order-backed bookings through Cash Flow without calling legacy paymentAction", async () => {
    const legacyPayFn = vi.fn().mockResolvedValue({ success: true });

    // 1. Direct PaymentActionMenu with orderId opens CradleFlowFinancialEntry and never calls legacyPayFn
    render(
      <PaymentActionMenu
        bookingId={BOOKING_ID}
        orderId={ORDER_ID}
        branchId={BRANCH_ID}
        paymentStatus="unpaid"
        paymentMethod="pay_on_site"
        amountPaid={0}
        pricePaid={1000}
        paymentAction={legacyPayFn}
        triggerLabel="Manage"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Manage/i }));
    await waitFor(() => {
      const entry = screen.getByTestId("financial-entry-mock");
      expect(entry.getAttribute("data-order-id")).toBe(ORDER_ID);
    });
    expect(legacyPayFn).not.toHaveBeenCalled();

    cleanup();

    // 1b. Direct PaymentActionMenu with orderId AND reviewRequired=true keeps read-only review gate intact
    render(
      <PaymentActionMenu
        bookingId={BOOKING_ID}
        orderId={ORDER_ID}
        branchId={BRANCH_ID}
        paymentStatus="unpaid"
        paymentMethod="pay_on_site"
        amountPaid={0}
        pricePaid={1000}
        paymentAction={legacyPayFn}
        triggerLabel="Review"
        reviewRequired={true}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Review/i }));
    expect(screen.getByTestId("payment-review-warning")).toBeTruthy();
    expect(screen.queryByTestId("financial-entry-mock")).toBeNull();
    expect(legacyPayFn).not.toHaveBeenCalled();

    cleanup();

    // 1c. GroupedBookingCard, HorizontalBookingRow, and SelectedBookingPaymentRow route order-backed bookings through Cash Flow
    const desktopGroup = {
      ...makeGroup({
        order_id: ORDER_ID,
        order_total_amount: 1000,
        order_amount_paid: 0,
        order_payment_status: "unpaid",
      }),
      startTime: "14:00:00",
    } as CrmBookingGroup;

    render(
      <GroupedBookingCard
        group={desktopGroup}
        matchingLines={desktopGroup.lines}
        expanded={false}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        onReschedule={vi.fn()}
        paymentAction={legacyPayFn}
        isSelected={true}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /^Payment/i }));
    await waitFor(() => {
      expect(screen.getByTestId("financial-entry-mock").getAttribute("data-order-id")).toBe(
        ORDER_ID
      );
    });
    expect(legacyPayFn).not.toHaveBeenCalled();

    cleanup();

    render(
      <HorizontalBookingRow
        group={desktopGroup}
        isExpanded={false}
        isSelected={true}
        onToggleExpand={vi.fn()}
        paymentAction={legacyPayFn}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /^Payment/i }));
    await waitFor(() => {
      expect(screen.getByTestId("financial-entry-mock").getAttribute("data-order-id")).toBe(
        ORDER_ID
      );
    });
    expect(legacyPayFn).not.toHaveBeenCalled();

    cleanup();

    render(
      <SelectedBookingPaymentRow
        booking={makeWorkspaceRow({
          order_id: ORDER_ID,
          order_total_amount: 1000,
          order_amount_paid: 0,
          order_payment_status: "unpaid",
        })}
        paymentAction={legacyPayFn}
        expanded={false}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /^Manage/i }));
    await waitFor(() => {
      expect(screen.getByTestId("financial-entry-mock").getAttribute("data-order-id")).toBe(
        ORDER_ID
      );
    });
    expect(legacyPayFn).not.toHaveBeenCalled();

    cleanup();

    // 2. PaymentActionMenu WITHOUT orderId preserves standalone legacy payment menu
    render(
      <PaymentActionMenu
        bookingId={BOOKING_ID}
        orderId={null}
        paymentStatus="unpaid"
        paymentMethod="pay_on_site"
        amountPaid={0}
        pricePaid={1000}
        paymentAction={legacyPayFn}
        triggerLabel="LegacyPay"
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /LegacyPay/i }));
    fireEvent.click(screen.getByRole("button", { name: "Cash" }));
    await waitFor(() => {
      expect(legacyPayFn).toHaveBeenCalledWith({
        bookingId: BOOKING_ID,
        paymentMethod: "cash",
        paymentStatus: "paid",
        amountPaid: 1000,
        paymentReference: undefined,
      });
    });

    cleanup();
    legacyPayFn.mockClear();

    // 3. BookingsTable (used in /manager/bookings, /owner/bookings, /crm/bookings) routes order-backed row through Cash Flow
    const orderRow = makeWorkspaceRow({
      order_id: ORDER_ID,
      status: "confirmed",
      booking_progress_status: "waiting",
      payment_status: "unpaid",
    });
    render(
      <BookingsTable
        bookings={[orderRow]}
        allBookings={[orderRow]}
        viewerRole="manager"
        dispatchHref="/crm/dispatch"
        search=""
        initialSelectedId={BOOKING_ID}
        paymentAction={legacyPayFn}
        onBookingsChanged={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Manage/i }));
    await waitFor(() => {
      expect(screen.getByTestId("financial-entry-mock").getAttribute("data-order-id")).toBe(
        ORDER_ID
      );
    });
    expect(legacyPayFn).not.toHaveBeenCalled();

    cleanup();

    // 4. ScheduleDetailsPanel (/manager/schedule, /owner/schedule) routes order-backed booking through Cash Flow
    render(
      <ScheduleDetailsPanel
        booking={{
          id: BOOKING_ID,
          order_id: ORDER_ID,
          start_time: "14:00:00",
          end_time: "15:00:00",
          service: "Massage",
          customer: "Guest One",
          status: "confirmed",
          type: "walkin",
          resource_id: null,
          resource_name: null,
          payment_method: "pay_on_site",
          payment_status: "unpaid",
          amount_paid: 0,
        }}
        branchId={BRANCH_ID}
        staffName="Ana Therapist"
        branchResources={[]}
        date="2026-12-20"
        viewerRole="owner"
        paymentAction={legacyPayFn}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Take Payment/i }));
    await waitFor(() => {
      expect(screen.getByTestId("financial-entry-mock").getAttribute("data-order-id")).toBe(
        ORDER_ID
      );
    });
    expect(legacyPayFn).not.toHaveBeenCalled();

    cleanup();

    // 5. ControlBookingCard (/manager/control) routes order-backed booking through Cash Flow
    render(
      <ControlBookingCard
        booking={{
          id: BOOKING_ID,
          order_id: ORDER_ID,
          start_time: "14:00:00",
          end_time: "15:00:00",
          status: "confirmed",
          type: "walkin",
          travel_buffer_mins: null,
          payment_status: "unpaid",
          payment_method: "pay_on_site",
          amount_paid: 0,
          price_paid: 1000,
          customer_name: "Guest One",
          service_name: "Massage",
          service_duration: 60,
          staff_name: "Ana Therapist",
          resource_name: "Suite 1",
        }}
        viewerRole="manager"
        paymentAction={legacyPayFn}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /^Pay\s*▾?$/i }));
    await waitFor(() => {
      expect(screen.getByTestId("financial-entry-mock").getAttribute("data-order-id")).toBe(
        ORDER_ID
      );
    });
    expect(legacyPayFn).not.toHaveBeenCalled();
  });

  it("OPS01 Release Gate: incomplete workspace deltas remain dirty across Today, Bookings, and Cash Flow", () => {
    const todayBase = {
      queueData: [
        {
          id: BOOKING_ID,
          order_id: ORDER_ID,
          booking_date: "2026-12-20",
          start_time: "14:00:00",
          end_time: "15:00:00",
          status: "confirmed",
          staff_id: STAFF_ID,
          staff_name: "Ana Therapist",
          resource_id: ROOM_ID,
          resource_name: "Suite 1",
          amount_paid: 0,
          order_amount_paid: 0,
          order_total_amount: 1000,
          order_payment_status: "unpaid",
          payment_status: "unpaid",
          payment_method: "pay_on_site",
        },
      ],
    } as unknown as CrmTodayOperationalData;

    const bookingsBase = {
      branchId: BRANCH_ID,
      date: "2026-12-20",
      bookings: [
        makeWorkspaceRow({
          resource_id: ROOM_ID,
          branch_resources: { id: ROOM_ID, name: "Suite 1" },
        }),
      ],
    } as unknown as CrmBookingsOperationalData;

    const cashFlowBase = {
      request: { date: "2026-12-20", page: 1 },
      data: {
        branchId: BRANCH_ID,
        payableOrders: [
          {
            id: ORDER_ID,
            readyForCheckout: false,
            amountPaid: 0,
            remainingBalance: 1000,
            payableItems: [
              {
                id: "pi-1",
                bookingId: BOOKING_ID,
                description: "Massage",
                amount: 500,
                itemType: "service",
              },
              {
                id: "pi-2",
                bookingId: "550e8400-e29b-41d4-a716-446655440039",
                description: "Guest 2",
                amount: 500,
                itemType: "service",
              },
            ],
          },
        ],
      },
    } as unknown as CrmCashFlowWorkspacePayload;

    // 1. Changed date keeps Today and Bookings dirty
    expect(
      patchCrmTodayDataFromDelta(todayBase, {
        kind: "booking.status_patched",
        branchId: BRANCH_ID,
        timestamp: 1,
        booking: { id: BOOKING_ID, branchId: BRANCH_ID, bookingDate: "2026-12-25" },
      })
    ).toBe(todayBase);
    expect(
      patchCrmBookingsDataFromDelta(bookingsBase, { id: BOOKING_ID, bookingDate: "2026-12-25" })
    ).toBe(bookingsBase);

    // 2. Incomplete time (startTime without endTime) keeps dirty
    expect(
      patchCrmTodayDataFromDelta(todayBase, {
        kind: "booking.status_patched",
        branchId: BRANCH_ID,
        timestamp: 1,
        booking: { id: BOOKING_ID, branchId: BRANCH_ID, startTime: "16:00:00" },
      })
    ).toBe(todayBase);
    expect(
      patchCrmBookingsDataFromDelta(bookingsBase, { id: BOOKING_ID, startTime: "16:00:00" })
    ).toBe(bookingsBase);

    // 3. Staff & room reassignment without joined names (undefined or null) keeps dirty
    expect(
      patchCrmTodayDataFromDelta(todayBase, {
        kind: "booking.status_patched",
        branchId: BRANCH_ID,
        timestamp: 1,
        booking: { id: BOOKING_ID, branchId: BRANCH_ID, staffId: STAFF_2_ID, staffName: null },
      })
    ).toBe(todayBase);
    expect(
      patchCrmTodayDataFromDelta(todayBase, {
        kind: "booking.status_patched",
        branchId: BRANCH_ID,
        timestamp: 1,
        booking: { id: BOOKING_ID, branchId: BRANCH_ID, resourceId: "room-new" },
      })
    ).toBe(todayBase);

    // 4. Newly inserted booking (!existing) keeps dirty
    expect(
      patchCrmTodayDataFromDelta(todayBase, {
        kind: "booking.upserted",
        branchId: BRANCH_ID,
        timestamp: 1,
        booking: { id: "new-booking-id", branchId: BRANCH_ID, status: "confirmed" },
      })
    ).toBe(todayBase);
    expect(
      patchCrmBookingsDataFromDelta(bookingsBase, { id: "new-booking-id", status: "confirmed" })
    ).toBe(bookingsBase);

    // 5. Financial payment delta keeps Today and Cash Flow dirty (never fabricates snapshot totals)
    expect(
      patchCrmTodayDataFromDelta(todayBase, {
        kind: "financial.payment_recorded",
        branchId: BRANCH_ID,
        timestamp: 1,
        payment: {
          branchId: BRANCH_ID,
          businessDate: "2026-12-20",
          transactionId: "txn-1",
          orderId: ORDER_ID,
          amount: 1000,
          paymentMethod: "cash",
          occurredAt: "2026-12-20T08:00:00Z",
        },
      })
    ).toBe(todayBase);
    expect(
      patchCrmCashFlowDataFromDelta(cashFlowBase, {
        kind: "financial.payment_recorded",
        branchId: BRANCH_ID,
        timestamp: 1,
        payment: {
          branchId: BRANCH_ID,
          businessDate: "2026-12-20",
          transactionId: "txn-1",
          orderId: ORDER_ID,
          amount: 1000,
          paymentMethod: "cash",
          occurredAt: "2026-12-20T08:00:00Z",
        },
      })
    ).toBe(cashFlowBase);

    // 6. Cancellation / completion: patches valid single-row state cleanly, keeps multi-child Cash Flow order dirty
    const cancelledToday = patchCrmTodayDataFromDelta(todayBase, {
      kind: "booking.status_patched",
      branchId: BRANCH_ID,
      timestamp: 1,
      booking: { id: BOOKING_ID, branchId: BRANCH_ID, status: "cancelled" },
    });
    expect(cancelledToday.queueData[0]?.status).toBe("cancelled");

    expect(
      patchCrmCashFlowDataFromDelta(cashFlowBase, {
        kind: "booking.status_patched",
        branchId: BRANCH_ID,
        timestamp: 1,
        booking: { id: BOOKING_ID, orderId: ORDER_ID, branchId: BRANCH_ID, status: "completed" },
      })
    ).toBe(cashFlowBase);
  });
});
