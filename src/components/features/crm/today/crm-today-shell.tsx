"use client";

import { useEffect, useMemo } from "react";
import type { CrmTodaySnapshot } from "@/lib/queries/crm-today";
import type { ReadinessIssue, ReadinessStatus } from "@/types/readiness";
import { CradleFlowDashboard } from "./cradle-flow-dashboard";
import type { AttendanceScanFeedData } from "@/lib/attendance/types";
import type { CradleFlowBooking } from "@/lib/crm/cradle-flow";
import type { FrontDeskDutyContext } from "@/lib/queries/front-desk-duty";
import type { CrmTodayOperationalData } from "@/lib/queries/crm-today-operational";
import { refreshCrmTodayOperationalDataAction } from "@/app/(dashboard)/crm/today/actions";
import { useGenerationAwareWorkspaceSWR } from "@/components/features/dashboard/use-workspace-generation";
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

  return {
    ...current,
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
        if (next === current && delta.booking.driverId && !delta.booking.driverName) {
          const existing = current.queueData.find((row) => row.id === delta.booking.id);
          if (existing && delta.booking.driverId !== existing.driver_id) {
            needsRevalidate = true;
          }
        }
        return next;
      });
      if (needsRevalidate) {
        void revalidate().catch(() => {});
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
