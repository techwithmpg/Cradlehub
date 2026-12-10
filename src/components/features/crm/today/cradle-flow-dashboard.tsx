"use client";

import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  crmStartServiceAction,
  markBookingArrivedAction,
} from "@/app/(dashboard)/crm/bookings/actions";
import { useAttendanceScanFeed } from "@/components/features/attendance/use-attendance-scan-feed";
import { RoomAssignmentModal } from "@/components/features/bookings/room-assignment-modal";
import {
  notifyBookingsChanged,
} from "@/lib/bookings/bookings-client-events";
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
import { CradleFlowBookingDialog } from "./cradle-flow-booking-dialog";
import { CradleFlowCheckoutDialog } from "./cradle-flow-checkout-dialog";
import { CradleFlowCompleteDialog } from "./cradle-flow-complete-dialog";
import { CradleFlowHeader } from "./cradle-flow-header";
import { FrontDeskDutyBanner } from "./front-desk-duty-banner";
import type { FrontDeskDutyContext } from "@/lib/queries/front-desk-duty";
import {
  CradleFlowFinancialEntry,
  type CradleFlowFinancialEntryRequest,
} from "./cradle-flow-financial-entry";
import { CradleFlowTherapistDialog } from "./cradle-flow-therapist-dialog";
import { CradleFlowDriverDialog } from "./cradle-flow-driver-dialog";
import {
  getCradleFlowDisplayCounts,
  groupCradleFlowBookings,
  type CradleFlowFilter,
  type CradleFlowGroup,
} from "./cradle-flow-display";
import { CradleFlowGroupDialog } from "./cradle-flow-group-dialog";
import { CradleFlowSideRail } from "./cradle-flow-side-rail";
import {
  CradleFlowAttendanceDialog,
  CradleFlowDayTotalsDialog,
  CradleFlowReadinessDialog,
} from "./cradle-flow-support-dialogs";
import { CradleFlowWorkflow } from "./cradle-flow-workflow";
import { collectBookingConflictsMap } from "@/components/features/optimization/crm-operations-assistant-bar";
import { FloatingOperationsAssistant } from "@/components/features/optimization/floating-operations-assistant";
import type { TieredCrmOperationsSummary } from "@/lib/optimization/crm-operations-assistant";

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
  const collected = props.snapshot.payment?.total_collected ?? 0;
  const [filter, setFilter] = useState<CradleFlowFilter>("all");
  const [financialRequest, setFinancialRequest] = useState<CradleFlowFinancialEntryRequest | null>(
    null
  );
  const [isActing, startAction] = useTransition();
  const activeBookingRef = useRef<string | null>(null);
  const [activeBookingId, setActiveBookingId] = useState<string | null>(null);
  const attendanceState = useAttendanceScanFeed({
    workspace: "crm",
    selectedDate: props.attendanceScanDate,
    branchId: props.attendanceScanFeed.branchId,
    initialFeed: props.attendanceScanFeed,
    maxItems: 6,
  });

  const counts = useMemo(
    () => getCradleFlowDisplayCounts(bookings, props.attendanceScanDate),
    [bookings, props.attendanceScanDate]
  );
  const todayBookings = useMemo(
    () => bookings.filter((booking) => booking.booking_date === props.attendanceScanDate),
    [bookings, props.attendanceScanDate]
  );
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
    activeBookingRef.current = booking.id;
    setActiveBookingId(booking.id);
    startAction(async () => {
      try {
        let result: { success: boolean; error?: string };
        if (["pending", "pending_payment", "pending_crm_confirmation"].includes(booking.status)) {
          result = props.statusAction
            ? await props.statusAction({ bookingId: booking.id, status: "confirmed" })
            : { success: false, error: "Confirmation action is unavailable." };
        } else if (booking.booking_progress_status === "checked_in") {
          result = await crmStartServiceAction({ bookingId: booking.id });
        } else {
          result = await markBookingArrivedAction({ bookingId: booking.id });
          if (result.success && !booking.resource_id) openRoomAssignment(booking);
        }
        if (!result.success) {
          toast.error(result.error ?? "Action could not be completed.");
          return;
        }
        setDialog(null);
        notifyBookingsChanged();
        toast.success("Booking updated");
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Action could not be completed.");
      } finally {
        activeBookingRef.current = null;
        setActiveBookingId(null);
      }
    });
  }

  return (
    <div className="mx-auto grid w-full min-w-0 max-w-[1640px] grid-cols-[minmax(0,1fr)] gap-3 p-3 sm:p-4 lg:p-5">
      <CradleFlowHeader
        branchName={props.branchName}
        fallbackDateLabel={props.dateLabel}
        warningCount={warnings}
        duty={props.duty}
        isRefreshing={props.isRefreshing}
        onRefresh={handleHeaderRefresh}
        onReviewWarnings={() => setReadinessOpen(true)}
      />
      {props.refreshError ? (
        <div
          role="alert"
          aria-live="polite"
          className="flex items-center justify-between rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <span>Could not refresh live operational data. Previous validated workspace retained.</span>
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
      <div className="flex min-w-0 flex-col gap-3 xl:flex-row xl:items-start">
        <main
          className={
            isActing
              ? "w-full min-w-0 opacity-80 xl:flex-1"
              : "w-full min-w-0 xl:flex-1"
          }
        >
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
        <div className="w-full min-w-0 shrink-0 xl:w-76 2xl:w-80">
          <CradleFlowSideRail
            assistanceEnabled={props.assistanceEnabled ?? false}
            branchName={props.branchName}
            attendanceDate={props.attendanceScanDate}
            attendanceFeed={attendanceState.feed}
            attendanceRealtimeStatus={attendanceState.realtimeStatus}
            attendanceRefreshing={attendanceState.isValidating}
            attendanceRefreshError={attendanceState.error}
            onAttendanceRefresh={attendanceState.refreshFeed}
            bookings={todayBookings}
            payment={props.snapshot.payment}
            collected={collected}
            readyToPayCount={counts.ready_to_pay}
            readinessIssues={props.readinessIssues}
            onAttendanceSelect={setAttendance}
            onReviewReadiness={() => setReadinessOpen(true)}
            onOpenBooking={openBooking}
            onOpenGroup={openGroup}
            onShowNeedsAction={() => setFilter("needs_action")}
            onShowReadyToPay={() => setFilter("ready_to_pay")}
            onViewTotals={() => setTotalsOpen(true)}
          />
        </div>
      </div>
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
      <CradleFlowGroupDialog
        group={activeGroup}
        open={Boolean(activeGroup)}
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
      <CradleFlowBookingDialog
        key={props.selected?.id ?? "booking-closed"}
        booking={props.selected}
        businessDate={props.businessDate}
        open={props.dialog === "details"}
        onOpenChange={(open) => props.setDialog(open ? "details" : null)}
        onPrimary={props.runPrimary}
        primaryPending={props.activeBookingId === props.selected?.id}
        onAssignRoom={props.onAssignRoom}
        onAssignTherapist={props.onAssignTherapist}
        onAssignDriver={props.onAssignDriver}
      />
      {props.assignment === "room" && props.selected ? (
        <RoomAssignmentModal
          key={props.selected.id}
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
          key={props.selected.id}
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
      <CradleFlowCompleteDialog
        booking={props.selected}
        open={props.dialog === "complete"}
        onOpenChange={(open) => props.setDialog(open ? "complete" : null)}
        onCompleted={() => {
          notifyBookingsChanged();
        }}
      />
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
      <CradleFlowReadinessDialog
        open={props.readinessOpen}
        onOpenChange={props.setReadinessOpen}
        issues={props.readinessIssues}
      />
      <CradleFlowDayTotalsDialog
        open={props.totalsOpen}
        onOpenChange={props.setTotalsOpen}
        payment={props.payment}
      />
      <CradleFlowAttendanceDialog
        scan={props.attendance}
        open={Boolean(props.attendance)}
        onOpenChange={(open) => {
          if (!open) props.setAttendance(null);
        }}
      />
    </>
  );
}


