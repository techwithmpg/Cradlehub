"use client";

/**
 * CrmBookingsView
 *
 * Client shell that wraps BookingsWorkspace with generation-aware SWR.
 * Follows the retained workspace operational contract established in PERF-1A/PERF-2.
 */

import { bookingDeltaNeedsRefetch } from "@/lib/workspace/booking-delta-refetch";
import { useCallback, useState } from "react";
import { useSearchParams } from "next/navigation";
import { BookingsWorkspace, type BookingWorkspaceTab } from "./bookings-workspace";
import { resolveBookingQuickFilter } from "@/lib/bookings/bookings-workspace-filters";
import { resolveBookingReferenceSource } from "@/lib/bookings/booking-source";
import { useSheetNativeReferences } from "@/components/features/crm/master-sheet/use-sheet-native-references";
import { useGenerationAwareWorkspaceSWR } from "@/components/features/dashboard/use-workspace-generation";
import { refreshCrmBookingsOperationalDataAction } from "@/app/(dashboard)/crm/bookings/actions";
import { notifyBookingsChanged } from "@/lib/bookings/bookings-client-events";
import { useWorkspaceEntityDelta } from "@/lib/workspace/entity-delta-bus";
import type { CrmBookingsOperationalData } from "@/lib/queries/crm-bookings-operational";
import type { TieredCrmOperationsSummary } from "@/lib/optimization/crm-operations-assistant";

type ActionFn = (input: unknown) => Promise<{ success: boolean; error?: string }>;

type BookingsApiPayload = CrmBookingsOperationalData;

type CrmBookingsViewProps = {
  initialData: BookingsApiPayload;
  initialOptimizationSummary?: TieredCrmOperationsSummary | null;
  paymentAction?: ActionFn;
  confirmPaymentAction?: ActionFn;
  refreshAction?: (params?: {
    date?: string;
    upcoming?: boolean;
    dateScope?: "past";
    bookingId?: string;
  }) => Promise<CrmBookingsOperationalData>;
};

function parseTab(raw: string | null): BookingWorkspaceTab | undefined {
  switch (raw) {
    case "needs-action":
    case "upcoming":
    case "active":
    case "completed":
      return raw;
    default:
      return undefined;
  }
}

function tabFromStatus(status: string | undefined): BookingWorkspaceTab | undefined {
  switch (status) {
    case "pending":
    case "pending_payment":
    case "pending_crm_confirmation":
      return "needs-action";
    case "confirmed":
      return "upcoming";
    case "in_progress":
      return "active";
    case "completed":
      return "completed";
    default:
      return undefined;
  }
}

export function patchCrmBookingsDataFromDelta(
  current: CrmBookingsOperationalData,
  b: {
    id: string;
    bookingDate?: string;
    startTime?: string;
    endTime?: string;
    status?: string;
    bookingProgressStatus?: string | null;
    paymentStatus?: string | null;
    amountPaid?: number | null;
    staffId?: string | null;
    staffName?: string | null;
    driverId?: string | null;
    driverName?: string | null;
    resourceId?: string | null;
    resourceName?: string | null;
    checkedInAt?: string | null;
    sessionStartedAt?: string | null;
    sessionDueAt?: string | null;
    sessionCompletedAt?: string | null;
    notArrivedMarkedAt?: string | null;
    metadata?: Record<string, unknown> | null;
  }
): CrmBookingsOperationalData {
  const existing = current.bookings.find((row) => row.id === b.id);
  if (!existing) return current;
  if (b.bookingDate !== undefined && b.bookingDate !== existing.booking_date) {
    return current;
  }
  const incompleteTimeChange =
    (b.startTime !== undefined && b.startTime !== existing.start_time && b.endTime === undefined) ||
    (b.endTime !== undefined && b.endTime !== existing.end_time && b.startTime === undefined);
  if (incompleteTimeChange) {
    return current;
  }
  const staffChangedMissingName =
    b.staffId !== undefined &&
    b.staffId !== null &&
    b.staffId !== existing.staff_id &&
    !b.staffName;
  const driverChangedMissingName =
    b.driverId !== undefined &&
    b.driverId !== null &&
    b.driverId !== existing.driver_id &&
    !b.driverName;
  const roomChangedMissingName =
    b.resourceId !== undefined &&
    b.resourceId !== null &&
    b.resourceId !== existing.resource_id &&
    !b.resourceName;
  if (staffChangedMissingName || driverChangedMissingName || roomChangedMissingName) {
    return current;
  }
  return {
    ...current,
    bookings: current.bookings.map((row) => {
      if (row.id !== b.id) return row;
      const existingStaff = Array.isArray(row.staff) ? row.staff[0] : row.staff;
      const existingDriver = Array.isArray(row.driver) ? row.driver[0] : row.driver;
      const existingRes = Array.isArray(row.branch_resources)
        ? row.branch_resources[0]
        : row.branch_resources;
      const nextStaffPatch =
        b.staffId === undefined
          ? {}
          : b.staffId === null
            ? { staff_id: null, staff: null }
            : {
                staff_id: b.staffId,
                staff: b.staffName
                  ? existingStaff?.id === b.staffId
                    ? { ...existingStaff, id: b.staffId, full_name: b.staffName }
                    : { id: b.staffId, full_name: b.staffName }
                  : row.staff,
              };
      const nextDriverPatch =
        b.driverId === undefined
          ? {}
          : b.driverId === null
            ? { driver_id: null, driver: null }
            : {
                driver_id: b.driverId,
                driver: b.driverName
                  ? existingDriver?.id === b.driverId
                    ? { ...existingDriver, id: b.driverId, full_name: b.driverName }
                    : { id: b.driverId, full_name: b.driverName }
                  : row.driver,
              };
      const nextResourcePatch =
        b.resourceId === undefined
          ? {}
          : b.resourceId === null
            ? { resource_id: null, branch_resources: null }
            : {
                resource_id: b.resourceId,
                branch_resources: b.resourceName
                  ? existingRes?.id === b.resourceId
                    ? { ...existingRes, id: b.resourceId, name: b.resourceName }
                    : { id: b.resourceId, name: b.resourceName }
                  : row.branch_resources,
              };
      const nextMetadata =
        b.metadata !== undefined
          ? (b.metadata ?? row.metadata)
          : b.notArrivedMarkedAt !== undefined
            ? {
                ...(row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
                  ? row.metadata
                  : {}),
                crm_followup: b.notArrivedMarkedAt
                  ? { result: "not_arrived", updated_at: b.notArrivedMarkedAt }
                  : { result: "arrived", updated_at: new Date().toISOString() },
              }
            : row.metadata;
      return {
        ...row,
        ...(b.bookingDate !== undefined ? { booking_date: b.bookingDate } : {}),
        ...(b.startTime !== undefined ? { start_time: b.startTime } : {}),
        ...(b.endTime !== undefined ? { end_time: b.endTime } : {}),
        ...(b.status !== undefined ? { status: b.status } : {}),
        ...(b.bookingProgressStatus !== undefined
          ? { booking_progress_status: b.bookingProgressStatus ?? undefined }
          : {}),
        ...(b.paymentStatus !== undefined && b.paymentStatus !== null
          ? { payment_status: b.paymentStatus }
          : {}),
        ...(b.amountPaid !== undefined && b.amountPaid !== null
          ? { amount_paid: b.amountPaid }
          : {}),
        ...(b.checkedInAt !== undefined ? { checked_in_at: b.checkedInAt } : {}),
        ...(b.sessionStartedAt !== undefined ? { session_started_at: b.sessionStartedAt } : {}),
        ...(b.sessionDueAt !== undefined ? { session_due_at: b.sessionDueAt } : {}),
        ...(b.sessionCompletedAt !== undefined ? { session_completed_at: b.sessionCompletedAt } : {}),
        ...(nextMetadata !== row.metadata ? { metadata: nextMetadata } : {}),
        ...nextStaffPatch,
        ...nextDriverPatch,
        ...nextResourcePatch,
      };
    }),
  };
}

export function CrmBookingsView({
  initialData,
  initialOptimizationSummary = null,
  paymentAction,
  confirmPaymentAction,
  refreshAction = refreshCrmBookingsOperationalDataAction,
}: CrmBookingsViewProps) {
  const searchParams = useSearchParams();
  const date = searchParams.get("date") ?? initialData.date;
  const requestedBookingId =
    searchParams.get("bookingId") ?? searchParams.get("highlight") ?? undefined;
  const rawTab = searchParams.get("tab");
  const tab = parseTab(rawTab);
  const resolvedQuickFilter = resolveBookingQuickFilter(rawTab);
  const isUpcoming = resolvedQuickFilter.quickFilter === "upcoming";
  const dateScope = searchParams.get("dateScope") === "past" ? ("past" as const) : undefined;
  const statusFilter = searchParams.get("status") ?? resolvedQuickFilter.legacyStatusFilter;
  const typeFilter = searchParams.get("type") ?? undefined;
  const deliveryFilter = searchParams.get("delivery") ?? undefined;
  const paymentFilter = searchParams.get("payment") ?? undefined;
  const assignmentFilter = searchParams.get("assignment") ?? undefined;
  const referenceSource = resolveBookingReferenceSource(searchParams.get("referenceSource"));
  const search = searchParams.get("search") ?? undefined;
  const page = Number(searchParams.get("page") ?? "1");

  // Track the authoritative dataset inclusion target.
  // A bookingId is an inclusion target ONLY when:
  // 1. It is not currently present in the loaded dataset (an unloaded deep-link or notification).
  // 2. OR the dataset was specifically loaded with an outside-window inclusion in upcoming mode.
  // Normal row selection of already-loaded bookings is local operational state and MUST NOT
  // alter the server request identity.
  const [inclusionTarget, setInclusionTarget] = useState<string | undefined>(() => {
    if (initialData.selectedOutsideWindow && isUpcoming) return requestedBookingId;
    if (requestedBookingId && !initialData.bookings.some((b) => b.id === requestedBookingId)) {
      return requestedBookingId;
    }
    return undefined;
  });

  const [prevScope, setPrevScope] = useState({ date, isUpcoming });
  const [prevInitialData, setPrevInitialData] = useState(initialData);

  // If initialData changes from the server, synchronize state
  if (prevInitialData !== initialData) {
    setPrevInitialData(initialData);
    if (initialData.selectedOutsideWindow && isUpcoming && requestedBookingId) {
      if (inclusionTarget !== requestedBookingId) {
        setInclusionTarget(requestedBookingId);
      }
    }
  }

  // If date or upcoming mode changes, adjust inclusionTarget
  if (prevScope.date !== date || prevScope.isUpcoming !== isUpcoming) {
    setPrevScope({ date, isUpcoming });
    const currentBookings = initialData.bookings;
    const needed =
      requestedBookingId && !currentBookings.some((b) => b.id === requestedBookingId)
        ? requestedBookingId
        : undefined;
    if (inclusionTarget !== needed) {
      setInclusionTarget(needed);
    }
  }

  // Server dataset request identity
  const requestKey = `${date}:${isUpcoming ? "upcoming" : dateScope === "past" ? "past" : "daily"}${
    inclusionTarget ? `:${inclusionTarget}` : ""
  }`;

  const fetcher = useCallback(() => {
    return refreshAction({
      date,
      upcoming: isUpcoming,
      dateScope,
      bookingId: inclusionTarget,
    });
  }, [refreshAction, date, isUpcoming, dateScope, inclusionTarget]);

  const { data, error, generation, revalidate, patchData } =
    useGenerationAwareWorkspaceSWR<CrmBookingsOperationalData>(
      "crm-bookings",
      requestKey,
      fetcher,
      initialData
    );

  useWorkspaceEntityDelta(initialData.branchId, (delta) => {
    if (delta.kind === "booking.status_patched" || delta.kind === "booking.upserted") {
      let needsRevalidate = false;
      patchData((current) => {
        const next = patchCrmBookingsDataFromDelta(current, delta.booking);
        if (next === current && delta.kind === "booking.status_patched") {
          needsRevalidate = bookingDeltaNeedsRefetch(
            current.bookings.find((row) => row.id === delta.booking.id),
            delta.booking,
            date
          );
        }
        return next;
      });
      if (needsRevalidate) {
        generation.store?.invalidate("crm-bookings");
      }
    } else if (delta.kind === "financial.payment_recorded") {
      // CrmBookingsOperationalData rows use parent order_payment_status/order_total_amount,
      // so leave financial payment deltas dirty so retained tabs reconcile canonical order payables.
      return;
    }
  });

  // If user navigates via searchParams to an unloaded booking during lifecycle,
  // set inclusionTarget to trigger authoritative inclusion.
  const activeBookings = data?.bookings ?? initialData.bookings;
  if (requestedBookingId && !activeBookings.some((b) => b.id === requestedBookingId)) {
    if (inclusionTarget !== requestedBookingId) {
      setInclusionTarget(requestedBookingId);
    }
  }

  const payload = data ?? initialData;

  const {
    state: sheetState,
    isLoading: sheetLoading,
    isRefreshing: sheetRefreshing,
    refresh: refreshSheet,
  } = useSheetNativeReferences(payload.date, referenceSource === "master_sheet", true);

  const initialTab = tab ?? tabFromStatus(statusFilter);

  return (
    <>
      {payload.selectedOutsideWindow ? (
        <p
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
        >
          The selected booking is beyond the 14-day Upcoming window and is shown here for this link.
        </p>
      ) : null}
      {error ? (
        <div
          role="alert"
          className="mb-3 flex items-center justify-between rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"
        >
          <span>Bookings could not refresh. Showing the last loaded data.</span>
          <button
            type="button"
            onClick={() => void revalidate().catch(() => undefined)}
            className="ml-3 font-semibold underline hover:no-underline"
          >
            Retry
          </button>
        </div>
      ) : null}
      <BookingsWorkspace
        key={`${referenceSource}:${isUpcoming ? "upcoming" : "daily"}`}
        workspaceContext="crm"
        viewerRole={payload.role}
        branchId={payload.branchId}
        branchName={payload.branchName}
        initialOptimizationSummary={initialOptimizationSummary}
        date={payload.date}
        businessDate={payload.businessDate}
        statusFilter={statusFilter}
        typeFilter={typeFilter}
        referenceSource={referenceSource}
        deliveryFilter={deliveryFilter}
        paymentFilter={paymentFilter}
        assignmentFilter={assignmentFilter}
        search={search}
        initialTab={initialTab}
        initialQuickFilter={resolvedQuickFilter.quickFilter}
        initialPage={Number.isFinite(page) && page > 0 ? Math.floor(page) : 1}
        bookings={payload.bookings}
        sheetState={sheetState}
        sheetLoading={sheetLoading}
        sheetRefreshing={sheetRefreshing}
        onSheetRefresh={() => void refreshSheet()}
        waitlistRows={payload.waitlistRows ?? []}
        cashSummary={payload.cashSummary}
        paymentAction={paymentAction}
        initialSelectedId={requestedBookingId}
        confirmPaymentAction={confirmPaymentAction}
        isRefreshing={generation.isRefreshing}
        onRefresh={() => {
          void revalidate().catch(() => undefined);
        }}
        onBookingsChanged={() => {
          notifyBookingsChanged();
        }}
      />
    </>
  );
}
