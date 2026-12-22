"use client";

import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  crmStartServiceAction,
} from "@/app/(dashboard)/crm/bookings/actions";
import { notifyBookingsChanged } from "@/lib/bookings/bookings-client-events";
import { emitWorkspaceEntityDelta } from "@/lib/workspace/entity-delta-bus";
import type { FinancialEntryMode } from "@/components/features/cash-flow/record-financial-entry-modal";
import {
  futureCradleFlowHref,
  getCradleFlowStage,
  type CradleFlowBooking,
} from "@/lib/crm/cradle-flow";
import type { AttendanceScanFeedData, RecentAttendanceScan } from "@/lib/attendance/types";
import type { CrmTodaySnapshot } from "@/lib/queries/crm-today";
import type { ReadinessIssue, ReadinessStatus } from "@/types/readiness";
import { CradleFlowActions } from "./cradle-flow-actions";
import { CradleFlowHeader } from "./cradle-flow-header";
import { FrontDeskDutyBanner } from "./front-desk-duty-banner";
import type { FrontDeskDutyContext } from "@/lib/queries/front-desk-duty";
import {
  CradleFlowFinancialEntry,
  type CradleFlowFinancialEntryRequest,
} from "./cradle-flow-financial-entry";
import {
  groupCradleFlowBookings,
  type CradleFlowFilter,
  type CradleFlowGroup,
} from "./cradle-flow-display";
import { CradleFlowWorkflow } from "./cradle-flow-workflow";
import { collectBookingConflictsMap } from "@/components/features/optimization/crm-operations-assistant-bar";
import { FloatingOperationsAssistant } from "@/components/features/optimization/floating-operations-assistant";
import type { TieredCrmOperationsSummary } from "@/lib/optimization/crm-operations-assistant";

const RoomAssignmentModal = dynamic(() =>
  import("@/components/features/bookings/room-assignment-modal").then(
    (mod) => mod.RoomAssignmentModal
  )
);
const CradleFlowBookingDialog = dynamic(() =>
  import("./cradle-flow-booking-dialog").then((mod) => mod.CradleFlowBookingDialog)
);
const CradleFlowCheckoutDialog = dynamic(() =>
  import("./cradle-flow-checkout-dialog").then((mod) => mod.CradleFlowCheckoutDialog)
);
const CradleFlowCompleteDialog = dynamic(() =>
  import("./cradle-flow-complete-dialog").then((mod) => mod.CradleFlowCompleteDialog)
);
const CradleFlowTherapistDialog = dynamic(() =>
  import("./cradle-flow-therapist-dialog").then((mod) => mod.CradleFlowTherapistDialog)
);
const CradleFlowDriverDialog = dynamic(() =>
  import("./cradle-flow-driver-dialog").then((mod) => mod.CradleFlowDriverDialog)
);
const CradleFlowGroupDialog = dynamic(() =>
  import("./cradle-flow-group-dialog").then((mod) => mod.CradleFlowGroupDialog)
);
const CradleFlowAttendanceDialog = dynamic(() =>
  import("./cradle-flow-support-dialogs").then((mod) => mod.CradleFlowAttendanceDialog)
);
const CradleFlowDayTotalsDialog = dynamic(() =>
  import("./cradle-flow-support-dialogs").then((mod) => mod.CradleFlowDayTotalsDialog)
);
const CradleFlowReadinessDialog = dynamic(() =>
  import("./cradle-flow-support-dialogs").then((mod) => mod.CradleFlowReadinessDialog)
);

type MutationAction = (input: unknown) => Promise<{ success: boolean; error?: string }>;
type ActiveDialog = "details" | "complete" | "checkout" | null;

type CradleFlowDashboardProps = {
  duty: FrontDeskDutyContext | null;
  handoverConfirmed: boolean;
  branchName: string;
  dateLabel: string;
  queueData: CradleFlowBooking[];
  snapshot: CrmTodaySnapshot;
  actionNotifications: { id: string; title: string; message?: string }[];
  attendanceScanFeed: AttendanceScanFeedData;
  attendanceScanDate: string;
  readinessIssues: ReadinessIssue[];
  readinessStatus: ReadinessStatus;
  paymentAction?: MutationAction;
  statusAction?: MutationAction;
  assistanceEnabled?: boolean;
  initialOptimizationSummary?: TieredCrmOperationsSummary | null;
  onRefresh?: () => Promise<unknown> | unknown;
  isRefreshing?: boolean;
  refreshError?: unknown;
};

export function CradleFlowDashboard(props: CradleFlowDashboardProps) {
  const router = useRouter();
  const bookings = props.queueData;
  const [liveOptSummary, setLiveOptSummary] = useState<TieredCrmOperationsSummary | null>(
    props.initialOptimizationSummary ?? null
  );
  const bookingConflictsById = useMemo(
    () => collectBookingConflictsMap(liveOptSummary),
    [liveOptSummary]
  );
  const [selected, setSelected] = useState<CradleFlowBooking | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<CradleFlowGroup | null>(null);

  const selectedBooking = useMemo(() => {
    if (!selected) return null;
    return bookings.find((booking) => booking.id === selected.id) ?? null;
  }, [bookings, selected]);

  const activeGroup = useMemo(() => {
    if (!selectedGroup) return null;
    const groups = groupCradleFlowBookings(bookings);
    return groups.find((g) => g.displayId === selectedGroup.displayId) ?? null;
  }, [bookings, selectedGroup]);

  const [dialog, setDialog] = useState<ActiveDialog>(null);
  const [assignment, setAssignment] = useState<"room" | "therapist" | "driver" | null>(null);
  const effectiveDialog = selectedBooking ? dialog : null;
  const effectiveAssignment = selectedBooking ? assignment : null;

  const [attendance, setAttendance] = useState<RecentAttendanceScan | null>(null);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [totalsOpen, setTotalsOpen] = useState(false);
  const [filter, setFilter] = useState<CradleFlowFilter>("all");
  const [financialRequest, setFinancialRequest] = useState<CradleFlowFinancialEntryRequest | null>(
    null
  );
  const [isActing, startAction] = useTransition();
  const activeBookingRef = useRef<string | null>(null);
  const [activeBookingId, setActiveBookingId] = useState<string | null>(null);
  const pendingBooking =
    bookings.find((booking) => ["pending", "pending_crm_confirmation"].includes(booking.status)) ??
    null;
  const warnings = props.readinessIssues.filter((issue) => issue.severity !== "info").length;

  const { onRefresh } = props;
  const handleHeaderRefresh = useCallback(() => {
    if (onRefresh) {
      void Promise.resolve(onRefresh()).catch((err) => {
        toast.error(err instanceof Error ? err.message : "Refresh failed");
      });
    } else {
      notifyBookingsChanged();
    }
  }, [onRefresh]);

  const openFinancialEntry = useCallback((mode: FinancialEntryMode) => {
    setFinancialRequest({ mode });
  }, []);

  function openBooking(booking: CradleFlowBooking) {
    setSelected(booking);
    setDialog("details");
  }

  function openGroup(group: CradleFlowGroup) {
    setSelectedGroup(group);
  }

  function openRoomAssignment(booking: CradleFlowBooking) {
    setSelected(booking);
    setAssignment("room");
  }

  function openTherapistAssignment(booking: CradleFlowBooking) {
    setSelected(booking);
    setAssignment("therapist");
  }

  function openDriverAssignment(booking: CradleFlowBooking) {
    setSelected(booking);
    setAssignment("driver");
  }

  function runPrimary(booking: CradleFlowBooking) {
    if (activeBookingRef.current) return;
    if (booking.booking_date > props.attendanceScanDate) {
      router.push(futureCradleFlowHref(booking));
      return;
    }
    const stage = getCradleFlowStage(booking);
    setSelected(booking);
    if (stage === "in_service") return setDialog("complete");
    if (stage === "ready_to_pay") {
      setDialog(null);
      setFinancialRequest({
        mode: "customer_payment",
        orderId: booking.order_id ?? booking.id,
        allowLegacyCheckout: !booking.order_id,
      });
      return;
    }
    if (stage === "completed") {
      router.push(`/crm/bookings?bookingId=${booking.id}`);
      return;
    }
    if (
      booking.status === "confirmed" &&
      (booking.type === "home_service" || booking.delivery_type === "home_service")
    ) {
      router.push(`/crm/dispatch?bookingId=${encodeURIComponent(booking.id)}`);
      return;
    }
    if (booking.status === "confirmed" && !booking.resource_id) {
      openRoomAssignment(booking);
      return;
    }

    activeBookingRef.current = booking.id;
    setActiveBookingId(booking.id);
    const operation = ["pending", "pending_payment", "pending_crm_confirmation"].includes(
      booking.status
    )
      ? {
          success: "Booking confirmed successfully",
          failure: "Booking confirmation unsuccessful",
          description:
            "Booking confirmation recorded. Review the assigned staff and room before proceeding.",
        }
      : {
          success: "Service started successfully",
          failure: "Service start unsuccessful",
          description: "Service started. The countdown is running.",
        };

    startAction(async () => {
      try {
        const isPendingConfirmation = ["pending", "pending_payment", "pending_crm_confirmation"].includes(
          booking.status
        );
        const result = isPendingConfirmation
          ? props.statusAction
            ? await props.statusAction({ bookingId: booking.id, status: "confirmed" })
            : { success: false, error: "Confirmation action is unavailable." }
          : await crmStartServiceAction({ bookingId: booking.id });
        if (!result.success) {
          toast.error(operation.failure, {
            description:
              result.error ??
              "The system did not return a specific reason. Review the current booking status before retrying.",
            duration: 12000,
          });
          return;
        }
        setDialog(null);
        if (booking.branch_id) {
          const startedAt =
            "startedAt" in result && typeof result.startedAt === "string"
              ? result.startedAt
              : undefined;
          const dueAt =
            "dueAt" in result && typeof result.dueAt === "string"
              ? result.dueAt
              : undefined;
          emitWorkspaceEntityDelta({
            kind: "booking.status_patched",
            branchId: booking.branch_id,
            timestamp: Date.now(),
            booking: isPendingConfirmation
              ? {
                  id: booking.id,
                  branchId: booking.branch_id,
                  status: "confirmed",
                  bookingProgressStatus: "confirmed",
                }
              : {
                  id: booking.id,
                  branchId: booking.branch_id,
                  status: "in_progress",
                  bookingProgressStatus: "session_started",
                  ...(startedAt ? { sessionStartedAt: startedAt } : {}),
                  ...(dueAt ? { sessionDueAt: dueAt } : {}),
                },
          });
        } else {
          notifyBookingsChanged();
        }
        toast.success(operation.success, {
          description: operation.description,
          duration: 5000,
        });
      } catch {
        notifyBookingsChanged();

        toast.warning("Booking operation outcome not confirmed", {
          description:
            operation.failure +
            ". The request was interrupted or its result could not be confirmed. Review the current booking record before retrying.",
          duration: 12000,
        });
      } finally {
        activeBookingRef.current = null;
        setActiveBookingId(null);
      }
    });
  }

  return (
    <div className="mx-auto grid w-full min-w-0 max-w-none grid-cols-[minmax(0,1fr)] gap-3 p-3 sm:p-4 lg:p-5">
      <CradleFlowHeader
        branchName={props.branchName}
        fallbackDateLabel={props.dateLabel}
        warningCount={warnings}
        duty={props.duty}
        isRefreshing={props.isRefreshing}
        onRefresh={handleHeaderRefresh}
        onReviewWarnings={() => setReadinessOpen(true)}
        onViewTotals={() => setTotalsOpen(true)}
      />
      {props.refreshError ? (
        <div
          role="alert"
          aria-live="polite"
          className="flex items-center justify-between rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <span>
            Could not refresh live operational data. Previous validated workspace retained.
          </span>
          <button
            type="button"
            onClick={handleHeaderRefresh}
            className="font-bold underline hover:no-underline"
          >
            Retry
          </button>
        </div>
      ) : null}
      <FrontDeskDutyBanner
        duty={props.duty}
        handoverConfirmed={props.handoverConfirmed}
        branchName={props.branchName}
      />
      <CradleFlowActions
        pendingBooking={pendingBooking}
        onResumePending={openBooking}
        onOpenFinancialEntry={openFinancialEntry}
      />
      <FloatingOperationsAssistant
        initialSummary={props.initialOptimizationSummary ?? null}
        branchId={props.attendanceScanFeed.branchId ?? bookings[0]?.branch_id ?? undefined}
        date={props.attendanceScanDate}
        context="intake"
        onSummaryChange={setLiveOptSummary}
        onSelectBooking={(bookingId) => {
          const found = bookings.find((b) => b.id === bookingId);
          if (found) {
            openBooking(found);
          } else {
            router.push(`/crm/bookings?bookingId=${encodeURIComponent(bookingId)}`);
          }
        }}
        onAfterMutation={handleHeaderRefresh}
      />
      <main className={isActing ? "w-full min-w-0 opacity-80" : "w-full min-w-0"}>
        <CradleFlowWorkflow
          bookings={bookings}
          businessDate={props.attendanceScanDate}
          staffAvailable={props.snapshot.staffReadiness.physicallyPresentNow}
          pendingFollowUps={props.actionNotifications.length}
          pendingBooking={pendingBooking}
          onOpen={openBooking}
          onOpenGroup={openGroup}
          onPrimary={runPrimary}
          onAssignRoom={openRoomAssignment}
          onAssignTherapist={openTherapistAssignment}
          onAssignDriver={openDriverAssignment}
          activeBookingId={activeBookingId}
          bookingConflictsById={bookingConflictsById}
          filter={filter}
          onFilterChange={setFilter}
        />
      </main>
      <CradleFlowDialogs
        selected={selectedBooking}
        businessDate={props.attendanceScanDate}
        dialog={effectiveDialog}
        setDialog={setDialog}
        paymentAction={props.paymentAction}
        attendance={attendance}
        setAttendance={setAttendance}
        readinessOpen={readinessOpen}
        setReadinessOpen={setReadinessOpen}
        totalsOpen={totalsOpen}
        setTotalsOpen={setTotalsOpen}
        readinessIssues={props.readinessIssues}
        payment={props.snapshot.payment}
        runPrimary={runPrimary}
        activeBookingId={activeBookingId}
        assignment={effectiveAssignment}
        setAssignment={setAssignment}
        onAssignRoom={openRoomAssignment}
        onAssignTherapist={openTherapistAssignment}
        onAssignDriver={openDriverAssignment}
      />
      {activeGroup ? (
        <CradleFlowGroupDialog
          group={activeGroup}
          open
          onOpenChange={(open) => {
            if (!open) setSelectedGroup(null);
          }}
          onOpenLine={(line) => {
            setSelectedGroup(null);
            openBooking(line);
          }}
          onAssignDriver={(line) => {
            setSelectedGroup(null);
            openDriverAssignment(line);
          }}
        />
      ) : null}
      {financialRequest ? (
        <CradleFlowFinancialEntry
          request={financialRequest}
          onClose={() => setFinancialRequest(null)}
          onLegacyCheckout={() => {
            setFinancialRequest(null);
            setDialog("checkout");
          }}
          onSuccess={() => {
            if (financialRequest.mode === "customer_payment") {
              notifyBookingsChanged();
            } else if (props.onRefresh) {
              void Promise.resolve(props.onRefresh()).catch(() => {});
            } else {
              notifyBookingsChanged();
            }
          }}
        />
      ) : null}
    </div>
  );
}

type DialogProps = {
  selected: CradleFlowBooking | null;
  businessDate: string;
  dialog: ActiveDialog;
  setDialog: (dialog: ActiveDialog) => void;
  paymentAction?: MutationAction;
  attendance: RecentAttendanceScan | null;
  setAttendance: (scan: RecentAttendanceScan | null) => void;
  readinessOpen: boolean;
  setReadinessOpen: (open: boolean) => void;
  totalsOpen: boolean;
  setTotalsOpen: (open: boolean) => void;
  readinessIssues: ReadinessIssue[];
  payment: CrmTodaySnapshot["payment"];
  runPrimary: (booking: CradleFlowBooking) => void;
  activeBookingId: string | null;
  assignment: "room" | "therapist" | "driver" | null;
  setAssignment: (assignment: "room" | "therapist" | "driver" | null) => void;
  onAssignRoom: (booking: CradleFlowBooking) => void;
  onAssignTherapist: (booking: CradleFlowBooking) => void;
  onAssignDriver: (booking: CradleFlowBooking) => void;
};

function CradleFlowDialogs(props: DialogProps) {
  return (
    <>
      {props.dialog === "details" && props.selected ? (
        <CradleFlowBookingDialog
          key={`booking-details-${props.selected.id}`}
          booking={props.selected}
          businessDate={props.businessDate}
          open
          onOpenChange={(open) => props.setDialog(open ? "details" : null)}
          onPrimary={props.runPrimary}
          primaryPending={props.activeBookingId === props.selected.id}
          onAssignRoom={props.onAssignRoom}
          onAssignTherapist={props.onAssignTherapist}
          onAssignDriver={props.onAssignDriver}
        />
      ) : null}
      {props.assignment === "room" && props.selected ? (
        <RoomAssignmentModal
          key={`room-assignment-${props.selected.id}`}
          open
          booking={{
            id: props.selected.id,
            resource_id: props.selected.resource_id ?? null,
            booking_date: props.selected.booking_date,
            start_time: props.selected.start_time,
            end_time: props.selected.end_time ?? null,
          }}
          onOpenChange={(open) => {
            if (!open) props.setAssignment(null);
          }}
          onAssigned={notifyBookingsChanged}
        />
      ) : null}
      {props.assignment === "therapist" && props.selected ? (
        <CradleFlowTherapistDialog
          key={`therapist-assignment-${props.selected.id}`}
          booking={props.selected}
          open
          onOpenChange={(open) => {
            if (!open) props.setAssignment(null);
          }}
          onAssigned={notifyBookingsChanged}
        />
      ) : null}
      {props.assignment === "driver" && props.selected ? (
        <CradleFlowDriverDialog
          key={`driver-${props.selected.id}`}
          booking={props.selected}
          open
          onOpenChange={(open) => {
            if (!open) props.setAssignment(null);
          }}
          onAssigned={notifyBookingsChanged}
        />
      ) : null}
      {props.dialog === "complete" && props.selected ? (
        <CradleFlowCompleteDialog
          booking={props.selected}
          open
          onOpenChange={(open) => props.setDialog(open ? "complete" : null)}
          onCompleted={(completedBooking, completedAt) => {
            if (completedBooking.branch_id) {
              emitWorkspaceEntityDelta({
                kind: "booking.status_patched",
                branchId: completedBooking.branch_id,
                timestamp: Date.now(),
                booking: {
                  id: completedBooking.id,
                  branchId: completedBooking.branch_id,
                  status: "completed",
                  bookingProgressStatus: "completed",
                  sessionCompletedAt: completedAt,
                },
              });
            } else {
              notifyBookingsChanged();
            }
          }}
        />
      ) : null}
      {props.dialog === "checkout" ? (
        <CradleFlowCheckoutDialog
          booking={props.selected}
          open
          onOpenChange={(open) => props.setDialog(open ? "checkout" : null)}
          paymentAction={props.paymentAction}
          onPaid={() => {
            notifyBookingsChanged();
          }}
        />
      ) : null}
      {props.readinessOpen ? (
        <CradleFlowReadinessDialog
          open
          onOpenChange={props.setReadinessOpen}
          issues={props.readinessIssues}
        />
      ) : null}
      {props.totalsOpen ? (
        <CradleFlowDayTotalsDialog
          open
          onOpenChange={props.setTotalsOpen}
          payment={props.payment}
        />
      ) : null}
      {props.attendance ? (
        <CradleFlowAttendanceDialog
          scan={props.attendance}
          open
          onOpenChange={(open) => {
            if (!open) props.setAttendance(null);
          }}
        />
      ) : null}
    </>
  );
}
