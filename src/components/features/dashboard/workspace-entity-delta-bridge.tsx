"use client";

import { useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import { emitWorkspaceEntityDelta } from "@/lib/workspace/entity-delta-bus";
import { emitWorkspaceDomainEvent } from "./workspace-domain-events";
import { getWorkspaceBusinessDate } from "./workspace-swr-cache";
import { writeTemporalSyncState } from "@/lib/workspace/crm-temporal-db";
import { setCrmLiveConnection } from "@/lib/realtime/crm-live-connection";

/**
 * Single multiplexed Supabase Realtime listener per branch.
 * Listens to row-level INSERT/UPDATE events on `bookings` and `financial_transactions`
 * and broadcasts surgical in-memory deltas (`emitWorkspaceEntityDelta`) across all
 * retained modules (Today, Bookings, Cash Flow) so they self-update without full reloads.
 */
export function WorkspaceEntityDeltaBridge({
  branchId,
  scopeKey,
}: {
  branchId: string;
  scopeKey?: string;
}) {
  useEffect(() => {
    if (!branchId) return;
    let supabase: ReturnType<typeof createClient>;
    try {
      supabase = createClient();
    } catch {
      return;
    }

    const touchTemporalCursor = () => {
      if (!scopeKey) return;
      const nowIso = new Date().toISOString();
      void writeTemporalSyncState({
        scopeKey,
        branchId,
        businessDate: getWorkspaceBusinessDate(),
        cursorIso: nowIso,
        lastDeltaSyncAtMs: Date.now(),
      });
    };

    const channel = supabase
      .channel(`cradlehub-entity-delta:${branchId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "crm_booking_requests",
          filter: `branch_id=eq.${branchId}`,
        },
        (payload) => {
          const row = (payload.new ?? null) as Record<string, unknown> | null;
          if (row && typeof row.id === "string")
            emitWorkspaceDomainEvent({
              name: "booking.request_changed",
              branchId,
              payload: { requestId: row.id },
            });
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "bookings",
          filter: `branch_id=eq.${branchId}`,
        },
        (payload) => {
          const row = (payload.new ?? null) as Record<string, unknown> | null;
          if (!row || typeof row.id !== "string") return;
          touchTemporalCursor();

          emitWorkspaceEntityDelta({
            kind: payload.eventType === "INSERT" ? "booking.upserted" : "booking.status_patched",
            branchId,
            timestamp: Date.now(),
            booking: {
              id: row.id,
              branchId,
              bookingDate: typeof row.booking_date === "string" ? row.booking_date : undefined,
              orderId: typeof row.order_id === "string" ? row.order_id : null,
              status: typeof row.status === "string" ? row.status : undefined,
              bookingProgressStatus:
                typeof row.booking_progress_status === "string"
                  ? row.booking_progress_status
                  : null,
              paymentStatus: typeof row.payment_status === "string" ? row.payment_status : null,
              paymentMethod: typeof row.payment_method === "string" ? row.payment_method : null,
              amountPaid:
                typeof row.amount_paid === "number"
                  ? row.amount_paid
                  : typeof row.amount_paid === "string"
                    ? Number(row.amount_paid)
                    : null,
              staffId: typeof row.staff_id === "string" ? row.staff_id : null,
              driverId: typeof row.driver_id === "string" ? row.driver_id : null,
              resourceId: typeof row.resource_id === "string" ? row.resource_id : null,
              startTime: typeof row.start_time === "string" ? row.start_time : undefined,
              endTime: typeof row.end_time === "string" ? row.end_time : undefined,
              checkedInAt:
                row.checked_in_at === null || typeof row.checked_in_at === "string"
                  ? row.checked_in_at
                  : undefined,
              sessionStartedAt:
                row.session_started_at === null || typeof row.session_started_at === "string"
                  ? row.session_started_at
                  : undefined,
              sessionDueAt:
                row.session_due_at === null || typeof row.session_due_at === "string"
                  ? row.session_due_at
                  : undefined,
              sessionCompletedAt:
                row.session_completed_at === null || typeof row.session_completed_at === "string"
                  ? row.session_completed_at
                  : undefined,
              metadata:
                row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
                  ? (row.metadata as Record<string, unknown>)
                  : undefined,
              deliveryType: typeof row.delivery_type === "string" ? row.delivery_type : null,
            },
          });
        }
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "financial_transactions",
          filter: `branch_id=eq.${branchId}`,
        },
        (payload) => {
          const row = (payload.new ?? null) as Record<string, unknown> | null;
          if (!row || typeof row.id !== "string") return;
          if (row.status !== "posted") return;

          const sourceType = typeof row.source_type === "string" ? row.source_type : "";
          const sourceId = typeof row.source_id === "string" ? row.source_id : null;

          emitWorkspaceDomainEvent({
            name: "booking.payment_changed",
            branchId,
            payload:
              sourceType === "booking_order"
                ? { orderId: sourceId ?? undefined }
                : { bookingId: sourceId ?? undefined },
          });

          emitWorkspaceEntityDelta({
            kind: "financial.payment_recorded",
            branchId,
            timestamp: Date.now(),
            payment: {
              branchId,
              businessDate:
                typeof row.business_date === "string"
                  ? row.business_date
                  : new Date().toISOString().slice(0, 10),
              transactionId: row.id,
              orderId: sourceType === "booking_order" ? sourceId : null,
              bookingId: sourceType === "booking" ? sourceId : null,
              amount: 0,
              paymentMethod: "cash",
              occurredAt:
                typeof row.created_at === "string" ? row.created_at : new Date().toISOString(),
            },
          });
        }
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "booking_orders",
          filter: `branch_id=eq.${branchId}`,
        },
        (payload) => {
          const row = (payload.new ?? null) as Record<string, unknown> | null;
          if (!row || typeof row.id !== "string") return;
          emitWorkspaceDomainEvent({
            name: "booking.payment_changed",
            branchId,
            payload: { orderId: row.id },
          });
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "workflow_tasks",
          filter: `branch_id=eq.${branchId}`,
        },
        (payload) => {
          const row = (payload.new ?? payload.old ?? null) as Record<string, unknown> | null;
          if (!row || typeof row.id !== "string") return;

          if (row.task_type === "room_turnover") {
            emitWorkspaceDomainEvent({
              name: "room.changed",
              branchId,
              payload: typeof row.entity_id === "string" ? { resourceId: row.entity_id } : {},
            });
          }

          emitWorkspaceEntityDelta({
            kind: "workflow.task_changed",
            branchId,
            taskId: row.id,
            timestamp: Date.now(),
          });
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "staff_shift_checkins",
          filter: `branch_id=eq.${branchId}`,
        },
        (payload) => {
          const row = (payload.new ?? payload.old ?? null) as Record<string, unknown> | null;
          if (!row) return;
          emitWorkspaceDomainEvent({
            name: "attendance.changed",
            branchId,
            payload: typeof row.staff_id === "string" ? { staffId: row.staff_id } : {},
          });
        }
      )
      .subscribe((status) => {
        setCrmLiveConnection(status === "SUBSCRIBED");
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          emitWorkspaceDomainEvent({
            name: "booking.status_changed",
            branchId,
            payload: {},
          });
        }
      });

    return () => {
      setCrmLiveConnection(false);
      void supabase.removeChannel(channel);
    };
  }, [branchId, scopeKey]);

  return null;
}
