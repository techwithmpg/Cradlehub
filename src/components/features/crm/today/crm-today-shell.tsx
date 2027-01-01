"use client";

import { bookingDeltaNeedsRefetch } from "@/lib/workspace/booking-delta-refetch";
import { useEffect, useMemo, useRef } from "react";
import type { CrmTodaySnapshot } from "@/lib/queries/crm-today";
import type { ReadinessIssue, ReadinessStatus } from "@/types/readiness";
import { CradleFlowDashboard } from "./cradle-flow-dashboard";
import type { AttendanceScanFeedData } from "@/lib/attendance/types";
import type { CradleFlowBooking } from "@/lib/crm/cradle-flow";
import type { FrontDeskDutyContext } from "@/lib/queries/front-desk-duty";
import type { CrmTodayOperationalData } from "@/lib/queries/crm-today-operational";
import {
  refreshCrmTodayCreatedBookingsAction,
  refreshCrmTodayOperationalDataAction,
} from "@/app/(dashboard)/crm/today/actions";
import { useGenerationAwareWorkspaceSWR } from "@/components/features/dashboard/use-workspace-generation";
import {
  WORKSPACE_DOMAIN_EVENT,
  type WorkspaceDomainEvent,
} from "@/components/features/dashboard/workspace-domain-events";
import { isCrmPendingBookingStatus } from "@/lib/bookings/crm-booking-status";
import {
  useWorkspaceEntityDelta,
  type WorkspaceEntityDelta,
} from "@/lib/workspace/entity-delta-bus";
import type { TieredCrmOperationsSummary } from "@/lib/optimization/crm-operations-assistant";

export function patchCrmTodayDataFromDelta(
  current: CrmTodayOperationalData,
  delta: WorkspaceEntityDelta
): CrmTodayOperationalData {
  if (delta.kind !== "booking.status_patched" && delta.kind !== "booking.upserted") {
    // Financial and workflow deltas affect server-computed snapshot KPIs, order totals,
    // and readiness summaries; leave crm-work-queue dirty for authoritative revalidation.
    return current;
  }

  const b = delta.booking;
  const existing = current.queueData.find((row) => row.id === b.id);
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

  const statusChanged =
    Boolean(current.snapshot?.bookingSummary) &&
    b.status !== undefined &&
    b.status !== existing.status &&
    existing.booking_date === current.snapshot?.date;

  const summaryKeys = new Set(["confirmed", "in_progress", "completed", "cancelled", "no_show"]);
  const nextBookingSummary =
    statusChanged && current.snapshot?.bookingSummary
      ? (() => {
          const nextSummary = { ...current.snapshot.bookingSummary };
          if (summaryKeys.has(existing.status)) {
            const prevKey = existing.status as "confirmed" | "in_progress" | "completed" | "cancelled" | "no_show";
            nextSummary[prevKey] = Math.max(0, nextSummary[prevKey] - 1);
          } else if (isCrmPendingBookingStatus(existing.status)) {
            nextSummary.pending = Math.max(0, nextSummary.pending - 1);
          }
          if (b.status && summaryKeys.has(b.status)) {
            const newKey = b.status as "confirmed" | "in_progress" | "completed" | "cancelled" | "no_show";
            nextSummary[newKey] += 1;
          }
          return nextSummary;
        })()
      : current.snapshot?.bookingSummary;

  return {
    ...current,
    snapshot:
      !current.snapshot || nextBookingSummary === current.snapshot.bookingSummary || !nextBookingSummary
        ? current.snapshot
        : { ...current.snapshot, bookingSummary: nextBookingSummary },
    queueData: current.queueData.map((row) =>
      row.id === b.id
        ? {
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
            ...(b.metadata !== undefined
              ? { metadata: b.metadata ?? row.metadata }
              : b.notArrivedMarkedAt !== undefined
                ? {
                    metadata: {
                      ...(row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
                        ? row.metadata
                        : {}),
                      crm_followup: b.notArrivedMarkedAt
                        ? { result: "not_arrived", updated_at: b.notArrivedMarkedAt }
                        : { result: "arrived", updated_at: new Date().toISOString() },
                    },
                  }
                : {}),
            ...(b.staffId !== undefined
              ? b.staffId === null
                ? { staff_id: null, staff_name: null }
                : {
                    staff_id: b.staffId,
                    ...(b.staffName !== undefined ? { staff_name: b.staffName } : {}),
                  }
              : {}),
            ...(b.driverId !== undefined
              ? b.driverId === null
                ? {
                    driver_id: null,
                    driver_name: null,
                    journey_stage: null,
                    journey_locked: false,
                  }
                : {
                    driver_id: b.driverId,
                    ...(b.driverName !== undefined ? { driver_name: b.driverName } : {}),
                  }
              : {}),
            ...(b.resourceId !== undefined
              ? b.resourceId === null
                ? { resource_id: null, resource_name: null }
                : {
                    resource_id: b.resourceId,
                    ...(b.resourceName !== undefined ? { resource_name: b.resourceName } : {}),
                  }
              : {}),
          }
        : row
    ),
  };
}

export function patchCrmTodayDataFromCreatedBookings(
  current: CrmTodayOperationalData,
  createdBookings: CradleFlowBooking[]
): CrmTodayOperationalData {
  if (createdBookings.length === 0) return current;

  const existingIds = new Set(current.queueData.map((booking) => booking.id));
  const byId = new Map(current.queueData.map((booking) => [booking.id, booking]));
  for (const booking of createdBookings) byId.set(booking.id, booking);
  const nextQueue = Array.from(byId.values()).sort((a, b) => {
    const dateOrder = a.booking_date.localeCompare(b.booking_date);
    if (dateOrder !== 0) return dateOrder;
    const timeOrder = a.start_time.localeCompare(b.start_time);
    return timeOrder !== 0 ? timeOrder : a.id.localeCompare(b.id);
  });

  const newTodayBookings = createdBookings.filter(
    (booking) => !existingIds.has(booking.id) && booking.booking_date === current.snapshot.date
  );
  if (newTodayBookings.length === 0) return { ...current, queueData: nextQueue };

  const bookingSummary = { ...current.snapshot.bookingSummary };
  for (const booking of newTodayBookings) {
    bookingSummary.total += 1;
    if (isCrmPendingBookingStatus(booking.status)) bookingSummary.pending += 1;
    if (
      booking.status === "confirmed" ||
      booking.status === "in_progress" ||
      booking.status === "completed" ||
      booking.status === "cancelled" ||
      booking.status === "no_show"
    ) {
      bookingSummary[booking.status] += 1;
    }
    if (booking.status === "confirmed" && !booking.staff_id) bookingSummary.unassigned += 1;
  }

  return {
    ...current,
    queueData: nextQueue,
    snapshot: { ...current.snapshot, bookingSummary },
  };
}

type CrmTodayMutationAction = (input: unknown) => Promise<{ success: boolean; error?: string }>;

export type CrmTodayShellProps = {
  duty: FrontDeskDutyContext | null;
  handoverConfirmed: boolean;
  branchName: string;
  dateLabel: string;
  roleLabel: string;
  initialData?: CrmTodayOperationalData;
  queueData: CradleFlowBooking[];
  snapshot: CrmTodaySnapshot;
  actionNotifications: { id: string; title: string; message?: string }[];
  attendanceScanFeed: AttendanceScanFeedData;
  attendanceScanDate: string;
  readinessIssues: ReadinessIssue[];
  readinessStatus: ReadinessStatus;
  paymentAction?: CrmTodayMutationAction;
  statusAction?: CrmTodayMutationAction;
  assistanceEnabled?: boolean;
  initialOptimizationSummary?: TieredCrmOperationsSummary | null;
  refreshAction?: () => Promise<CrmTodayOperationalData>;
  createdBookingsAction?: (bookingIds: string[]) => Promise<CradleFlowBooking[]>;
};

export function CrmTodayShell({
  duty,
  handoverConfirmed,
  branchName,
  dateLabel,
  initialData,
  queueData,
  snapshot,
  actionNotifications,
  attendanceScanFeed,
  attendanceScanDate,
  readinessIssues,
  readinessStatus,
  paymentAction,
  statusAction,
  assistanceEnabled = false,
  initialOptimizationSummary = null,
  refreshAction = refreshCrmTodayOperationalDataAction,
  createdBookingsAction = refreshCrmTodayCreatedBookingsAction,
}: CrmTodayShellProps) {
  const fallbackOperationalData: CrmTodayOperationalData = useMemo(
    () =>
      initialData ?? {
        queueData,
        snapshot,
        actionNotifications,
        readinessIssues,
        readinessStatus,
        readinessAvailable: false,
      },
    [initialData, queueData, snapshot, actionNotifications, readinessIssues, readinessStatus]
  );

  const { data, error, revalidate, generation, patchData } =
    useGenerationAwareWorkspaceSWR<CrmTodayOperationalData>(
      "crm-work-queue",
      "/crm/today",
      refreshAction,
      fallbackOperationalData
    );

  const activeData = data ?? fallbackOperationalData;
  const branchId = attendanceScanFeed.branchId ?? activeData.queueData[0]?.branch_id ?? null;
  const recentCreationIds = useRef(new Map<string, number>());

  useEffect(() => {
    if (!generation.isActive || !branchId) return;

    const onBookingCreated = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceDomainEvent>).detail;
      if (detail?.name !== "booking.created" || detail.branchId !== branchId) return;
      const bookingIds = [
        ...new Set(
          (detail.payload.bookingIds ?? [detail.payload.bookingId]).filter(
            (id): id is string => typeof id === "string" && id.length > 0
          )
        ),
      ];
      if (bookingIds.length === 0) return;

      const now = Date.now();
      for (const [id, handledAt] of recentCreationIds.current) {
        if (now - handledAt > 10_000) recentCreationIds.current.delete(id);
      }
      if (bookingIds.every((id) => recentCreationIds.current.has(id))) return;
      for (const id of bookingIds) recentCreationIds.current.set(id, now);

      const store = generation.store;
      const startingInvalidation =
        store?.getSnapshot("crm-work-queue").invalidationGeneration ?? 0;
      const reconcileFullIntake = () => {
        // Hidden Intake becomes dirty without making a request until it is reopened.
        store?.invalidate("crm-work-queue");
        void revalidate().catch(() => {});
      };

      void createdBookingsAction(bookingIds)
        .then((createdBookings) => {
          const current = store?.getSnapshot("crm-work-queue");
          if (
            current &&
            (current.isDirty ||
              current.isRefreshing ||
              current.invalidationGeneration !== startingInvalidation)
          ) {
            // Never let a narrow response cancel or overwrite an unrelated reconciliation.
            reconcileFullIntake();
            return;
          }
          patchData((currentData) =>
            patchCrmTodayDataFromCreatedBookings(currentData, createdBookings)
          );
        })
        .catch(() => {
          for (const id of bookingIds) recentCreationIds.current.delete(id);
          // Preserve last validated data and retry through the scoped lifecycle if the
          // narrow read fails.
          reconcileFullIntake();
        });
    };

    window.addEventListener(WORKSPACE_DOMAIN_EVENT, onBookingCreated);
    return () => window.removeEventListener(WORKSPACE_DOMAIN_EVENT, onBookingCreated);
  }, [branchId, createdBookingsAction, generation.isActive, generation.store, patchData, revalidate]);

  useEffect(() => {
    const onStationChanged = () => {
      void revalidate().catch(() => {});
    };
    window.addEventListener("cradlehub:station-assignment-changed", onStationChanged);
    return () => {
      window.removeEventListener("cradlehub:station-assignment-changed", onStationChanged);
    };
  }, [revalidate]);

  useWorkspaceEntityDelta(branchId, (delta) => {
    if (delta.kind === "booking.status_patched" || delta.kind === "booking.upserted") {
      let needsRevalidate = false;
      patchData((current) => {
        const next = patchCrmTodayDataFromDelta(current, delta);
        // A new booking is added by the booking.created handler above.
        if (next === current && delta.kind === "booking.status_patched") {
          needsRevalidate = bookingDeltaNeedsRefetch(
            current.queueData.find((row) => row.id === delta.booking.id),
            delta.booking,
            current.snapshot?.date
          );
        }
        return next;
      });
      if (needsRevalidate) {
        generation.store?.invalidate("crm-work-queue");
      }
    }
  });

  return (
    <div className="cs-module-reveal">
      <CradleFlowDashboard
        duty={duty}
        handoverConfirmed={handoverConfirmed}
        branchName={branchName}
        dateLabel={dateLabel}
        queueData={activeData.queueData}
        snapshot={activeData.snapshot}
        actionNotifications={activeData.actionNotifications}
        attendanceScanFeed={attendanceScanFeed}
        attendanceScanDate={attendanceScanDate}
        readinessIssues={activeData.readinessIssues}
        readinessStatus={activeData.readinessStatus}
        paymentAction={paymentAction}
        statusAction={statusAction}
        assistanceEnabled={assistanceEnabled}
        initialOptimizationSummary={initialOptimizationSummary}
        onRefresh={revalidate}
        isRefreshing={generation.isRefreshing}
        refreshError={error}
      />
    </div>
  );
}
