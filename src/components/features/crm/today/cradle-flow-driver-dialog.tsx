"use client";

import { formatTime12h } from "@/lib/utils/time-format";


import { useRef, useState } from "react";
import { AlertTriangle, Truck } from "lucide-react";
import { toast } from "sonner";
import {
  AdminDialog,
  AdminOverlayBody,
  AdminOverlayFooter,
  AdminOverlayHeader,
} from "@/components/shared/overlays";
import { AssignmentRecommendationPanel } from "@/components/features/assignments/assignment-recommendation-panel";
import { assignBookingDriverAction } from "@/lib/actions/driver-actions";
import { getDriverRecommendationsAction } from "@/lib/actions/assignment-recommendations";
import type { CradleFlowBooking } from "@/lib/crm/cradle-flow";

export function CradleFlowDriverDialog({
  booking,
  open,
  onOpenChange,
  onAssigned,
}: {
  booking: CradleFlowBooking | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAssigned: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [applyToGroupOrder, setApplyToGroupOrder] = useState(true);
  const [error, setError] = useState<string | null>(null);

  if (!booking) return null;

  const isLocked = Boolean(booking.journey_locked);
  const hasGroupOrder = Boolean(booking.order_id);

  async function submitDriverAssignment(driverId: string | null) {
    if (!booking || savingRef.current || isLocked) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const result = await assignBookingDriverAction({
        bookingId: booking.id,
        driverId,
        expectedDriverId: booking.driver_id ?? null,
        requestId: crypto.randomUUID(),
        ...(hasGroupOrder ? { applyToGroupOrder } : {}),
      });
      if (!result.success) {
        setError(result.error ?? "Could not update driver assignment.");
        return;
      }
      toast.success(
        driverId
          ? booking.driver_id
            ? "Driver changed."
            : "Driver assigned."
          : "Driver unassigned."
      );
      onAssigned();
      onOpenChange(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not update driver assignment.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <AdminDialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
      placement="center"
      size="lg"
      ariaLabel="Driver assignment"
    >
      <AdminOverlayHeader
        title={booking.driver_id ? "Change Driver" : "Assign Driver"}
        description={`${booking.customer_name ?? "Customer"} · ${booking.service_name ?? "Home Service"} · ${formatTime12h(booking.start_time)}`}
      />
      <AdminOverlayBody className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--cs-border-soft)] bg-[#FAF8F5] px-3 py-2 text-xs">
          <div className="flex items-center gap-2">
            <Truck className="size-4 text-[#1F4E33]" />
            <span className="font-semibold text-[#1E1916]">
              Current driver: {booking.driver_name ?? "Not assigned"}
            </span>
          </div>
          {booking.journey_stage ? (
            <span className="rounded-md bg-[#F0ECE5] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#493F37]">
              Stage: {booking.journey_stage.replaceAll("_", " ")}
            </span>
          ) : null}
        </div>

        {isLocked ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-700" />
            <div>
              <p className="font-bold">Driver reassignment locked</p>
              <p className="mt-0.5 leading-snug">
                {booking.journey_lock_reason ??
                  "This home-service journey leg is already active or completed and cannot be reassigned."}
              </p>
            </div>
          </div>
        ) : null}

        {hasGroupOrder && !isLocked ? (
          <label className="flex items-center gap-2 rounded-lg border border-[var(--cs-border-soft)] bg-white px-3 py-2 text-xs text-[#1E1916]">
            <input
              type="checkbox"
              checked={applyToGroupOrder}
              onChange={(event) => setApplyToGroupOrder(event.target.checked)}
              disabled={saving}
              className="size-3.5 rounded accent-[#1F4E33]"
            />
            <span>
              Apply driver assignment to compatible home-service lines in this group order
            </span>
          </label>
        ) : null}

        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900"
          >
            {error}
          </p>
        ) : null}

        {saving ? (
          <p role="status" className="text-sm font-semibold text-[var(--cs-text-secondary)]">
            Updating driver assignment…
          </p>
        ) : null}

        {!isLocked ? (
          <div className={saving ? "pointer-events-none opacity-60" : ""} aria-busy={saving}>
            <AssignmentRecommendationPanel
              bookingId={booking.id}
              fetchRecommendations={getDriverRecommendationsAction}
              onAssignDriver={(driverId) => {
                void submitDriverAssignment(driverId);
              }}
              currentDriverId={booking.driver_id ?? null}
              showTherapists={false}
              showDrivers
            />
          </div>
        ) : null}
      </AdminOverlayBody>
      <AdminOverlayFooter className="flex items-center justify-between gap-2">
        <div>
          {booking.driver_id && !isLocked ? (
            <button
              type="button"
              onClick={() => void submitDriverAssignment(null)}
              disabled={saving}
              className="cs-btn cs-btn-secondary h-10 rounded-lg px-4 text-xs text-rose-800 hover:border-rose-300 hover:bg-rose-50"
            >
              Unassign Driver
            </button>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          disabled={saving}
          className="cs-btn cs-btn-secondary h-10 rounded-lg px-4"
        >
          Close
        </button>
      </AdminOverlayFooter>
    </AdminDialog>
  );
}

