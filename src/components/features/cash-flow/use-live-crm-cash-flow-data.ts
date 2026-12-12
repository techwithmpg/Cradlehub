"use client";

import { useCallback, useEffect, useRef } from "react";
import { useWorkspaceModuleLifecycle } from "@/components/features/dashboard/use-workspace-visibility";
import { refreshCrmCashFlowWorkspaceAction } from "@/lib/actions/crm-cash-flow-data-actions";
import { useGenerationAwareWorkspaceSWR } from "@/components/features/dashboard/use-workspace-generation";
import {
  useWorkspaceEntityDelta,
  type WorkspaceEntityDelta,
} from "@/lib/workspace/entity-delta-bus";
import {
  crmCashFlowRequestKey,
  type CrmCashFlowWorkspacePayload,
} from "./crm-cash-flow-workspace-data";

export function patchCrmCashFlowDataFromDelta(
  current: CrmCashFlowWorkspacePayload,
  delta: WorkspaceEntityDelta
): CrmCashFlowWorkspacePayload {
  if (delta.kind !== "booking.status_patched" && delta.kind !== "booking.upserted") {
    // Financial payment deltas change KPI totals, ledger rows, accounts, and cash drawers;
    // leave crm-cash-flow dirty so activation reconciles canonical server data.
    return current;
  }

  const b = delta.booking;
  const isCompleted = b.status === "completed" || b.bookingProgressStatus === "completed";
  if (!isCompleted) return current;

  const matchesOrder = (order: (typeof current.data.payableOrders)[number]) =>
    Boolean(
      (b.orderId && order.id === b.orderId) ||
      order.id === b.id ||
      order.payableItems?.some((item) => item.bookingId === b.id)
    );

  const matchingOrders = current.data.payableOrders.filter(matchesOrder);
  if (matchingOrders.length === 0) return current;

  // For group orders containing sibling bookings, one completed booking does not guarantee
  // all children are completed; keep dirty until authoritative Cash Flow refresh.
  const hasSiblingChildren = matchingOrders.some((order) =>
    order.payableItems?.some((item) => item.bookingId && item.bookingId !== b.id)
  );
  if (hasSiblingChildren) return current;

  return {
    ...current,
    data: {
      ...current.data,
      payableOrders: current.data.payableOrders.map((order) =>
        matchesOrder(order)
          ? {
              ...order,
              readyForCheckout: true,
            }
          : order
      ),
    },
  };
}

export function useLiveCrmCashFlowData(fallback: CrmCashFlowWorkspacePayload) {
  const request = fallback.request;
  const requestKey = crmCashFlowRequestKey(request);

  const fetcher = useCallback(() => refreshCrmCashFlowWorkspaceAction(request), [request]);

  const live = useGenerationAwareWorkspaceSWR<CrmCashFlowWorkspacePayload>(
    "crm-cash-flow",
    requestKey,
    fetcher,
    fallback
  );

  const { patchData } = live;
  const lifecycle = useWorkspaceModuleLifecycle();
  const staleActivation = useRef<number | null>(null);
  const store = live.generation.store;
  useEffect(() => {
    if (
      !store ||
      !lifecycle.isActive ||
      !lifecycle.isStale ||
      lifecycle.becameActiveAt === null ||
      staleActivation.current === lifecycle.becameActiveAt
    )
      return;
    staleActivation.current = lifecycle.becameActiveAt;
    if (!store.getSnapshot("crm-cash-flow").isDirty) store.invalidate("crm-cash-flow");
  }, [store, lifecycle.isActive, lifecycle.isStale, lifecycle.becameActiveAt]);

  useWorkspaceEntityDelta(fallback.data.branchId, (delta) => {
    if (delta.kind === "booking.status_patched" || delta.kind === "booking.upserted") {
      patchData((current) => patchCrmCashFlowDataFromDelta(current, delta));
    }
  });

  return live;
}
