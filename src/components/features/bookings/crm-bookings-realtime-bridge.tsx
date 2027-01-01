"use client";

/**
 * CRM booking reconciliation across front-desk computers.
 *
 * Server-authorized CRM reads remain the source of truth. Realtime events are
 * invalidation hints only: never merge untrusted event payloads into bookings.
 * Supabase Postgres Changes applies authenticated SELECT RLS to each event,
 * and the branch filter is derived from trusted server layout context.
 */
import { useEffect } from "react";
import { isCradleLivePath } from "@/lib/cradle-live/presentation-scope";
import { toast } from "sonner";
import {
  getAttendanceOperationalFeedback,
  getAttendanceFailureFeedback,
} from "@/lib/attendance/operational-feedback";
import { notifyBookingsChanged } from "@/lib/bookings/bookings-client-events";
import { emitWorkspaceDomainEvent } from "@/components/features/dashboard/workspace-domain-events";
import { notifyOptimizationChanged } from "@/lib/optimization/client-events";
import { createClient } from "@/lib/supabase/client";

const RECONCILE_DEBOUNCE_MS = 200;
const FOCUS_RECOVERY_COOLDOWN_MS = 30_000;

export function CrmBookingsRealtimeBridge({ branchId }: { branchId: string }) {
  useEffect(() => {
    if (!branchId) return;

    const supabase = createClient();
    const filter = `branch_id=eq.${branchId}`;
    let disposed = false;
    let reconcileTimer: ReturnType<typeof setTimeout> | null = null;
    let optimizationTimer: ReturnType<typeof setTimeout> | null = null;
    let hadDisconnect = false;
    const shownAttendanceEvents = new Map<string, number>();
    let lastRecoveryAt = Date.now();

    const triggerOptimizationSync = (reason: string, date?: string) => {
      if (disposed) return;
      if (optimizationTimer) clearTimeout(optimizationTimer);
      optimizationTimer = setTimeout(() => {
        optimizationTimer = null;
        if (!disposed) {
          notifyOptimizationChanged({ branchId, date, reason });
        }
      }, RECONCILE_DEBOUNCE_MS);
    };

    const reconcile = () => {
      if (disposed) return;
      if (reconcileTimer) clearTimeout(reconcileTimer);
      reconcileTimer = setTimeout(() => {
        reconcileTimer = null;
        if (!disposed) {
          lastRecoveryAt = Date.now();
          notifyBookingsChanged();
          notifyOptimizationChanged({ branchId, reason: "booking_or_resource_realtime" });
        }
      }, RECONCILE_DEBOUNCE_MS);
    };

    const reconcileCreatedBooking = (payload?: { new?: unknown }) => {
      if (disposed) return;
      const row = (payload?.new ?? null) as Record<string, unknown> | null;
      const bookingId = typeof row?.id === "string" ? row.id : null;
      if (!bookingId) {
        reconcile();
        return;
      }
      lastRecoveryAt = Date.now();
      emitWorkspaceDomainEvent({
        name: "booking.created",
        branchId,
        payload: {
          bookingId,
          bookingIds: [bookingId],
          orderId: typeof row?.order_id === "string" ? row.order_id : undefined,
          deliveryType:
            typeof row?.delivery_type === "string"
              ? row.delivery_type
              : typeof row?.type === "string"
                ? row.type
                : undefined,
        },
      });
      triggerOptimizationSync("booking_created_realtime");
    };

    // While the live connection holds, nothing was missed and nothing is reloaded.
    const reconcileWithCooldown = () => {
      if (!hadDisconnect) return;
      if (Date.now() - lastRecoveryAt < FOCUS_RECOVERY_COOLDOWN_MS) return;
      reconcile();
    };

    const presentAttendanceFeedback = (payload: { new: unknown }) => {
      if (disposed) return;

      const success = getAttendanceOperationalFeedback(payload.new, branchId);

      const failure = success ? null : getAttendanceFailureFeedback(payload.new, branchId);

      const feedback = success ?? failure;

      if (!feedback) return;

      // Only committed attendance success triggers this additional
      // reconciliation. Existing check-in reconciliation is retained.
      if (success) reconcile();

      if (document.visibilityState !== "visible") return;
      if (isCradleLivePath(window.location.pathname)) return;

      const now = Date.now();

      for (const [id, shownAt] of shownAttendanceEvents) {
        if (now - shownAt > 180_000) {
          shownAttendanceEvents.delete(id);
        }
      }

      if (shownAttendanceEvents.has(feedback.id)) return;

      shownAttendanceEvents.set(feedback.id, now);

      const options = {
        id: feedback.id,
        description: feedback.description,
        duration: success ? 5000 : 12000,
      };

      if (success) {
        toast.success(feedback.title, options);
      } else if (failure?.severity === "error") {
        toast.error(feedback.title, options);
      } else {
        toast.warning(feedback.title, options);
      }
    };

    const channel = supabase
      .channel(`crm-booking-reconciliation:${branchId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "bookings",
          filter,
        },
        reconcileCreatedBooking
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "bookings",
          filter,
        },
        (payload) => {
          const row = (payload?.new ?? null) as Record<string, unknown> | null;
          if (row && typeof row.id === "string") {
            // Surgical row-level updates are applied in memory by WorkspaceEntityDeltaBridge;
            // only nudge the optimization summary without forcing a full-table reload.
            lastRecoveryAt = Date.now();
            triggerOptimizationSync("booking_updated_realtime");
            return;
          }
          reconcile();
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "schedule_overrides",
        },
        () => triggerOptimizationSync("schedule_override_realtime")
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "blocked_times",
        },
        () => triggerOptimizationSync("blocked_time_realtime")
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "branch_resources",
          filter,
        },
        reconcile
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "staff_shift_checkins",
          filter,
        },
        reconcile
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "staff_shift_checkins",
          filter,
        },
        reconcile
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "qr_scan_events",
          filter,
        },
        presentAttendanceFeedback
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "qr_scan_events",
          filter,
        },
        presentAttendanceFeedback
      )
      .subscribe((status) => {
        // Only trigger a full reconciliation when recovering from a dropped socket,
        // NOT on initial mount 200ms after SSR already delivered fresh bookings.
        if (status === "SUBSCRIBED") {
          if (hadDisconnect) {
            hadDisconnect = false;
            reconcile();
          }
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          hadDisconnect = true;
        }
      });

    const opsChannel = supabase
      .channel(`crm-ops-sync:${branchId}`)
      .on("broadcast", { event: "ops_updated" }, (message) => {
        const payload = (message?.payload ?? {}) as {
          date?: string;
          reason?: string;
        };
        triggerOptimizationSync(
          typeof payload.reason === "string" ? payload.reason : "ops_broadcast",
          typeof payload.date === "string" ? payload.date : undefined
        );
      })
      .subscribe();

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") reconcileWithCooldown();
    };
    const onOnline = () => reconcile();
    const onFocus = () => reconcileWithCooldown();

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onFocus);

    return () => {
      disposed = true;
      shownAttendanceEvents.clear();
      if (reconcileTimer) clearTimeout(reconcileTimer);
      if (optimizationTimer) clearTimeout(optimizationTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onFocus);
      void supabase.removeChannel(channel);
      void supabase.removeChannel(opsChannel);
    };
  }, [branchId]);

  return null;
}
