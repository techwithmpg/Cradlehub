"use client";

import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AdminDialog,
  AdminOverlayBody,
  AdminOverlayFooter,
  AdminOverlayHeader,
} from "@/components/shared/overlays";
import { WorkspaceNotice } from "@/components/features/crm/shared/crm-workspace-primitives";
import { Button } from "@/components/ui/button";
import { markBookingArrivedAction } from "@/app/(dashboard)/crm/bookings/actions";
import type { WorkspaceBookingRow } from "./bookings-workspace";

type CustomerArrivedModalProps = {
  open: boolean;
  booking: WorkspaceBookingRow | null;
  onOpenChange: (open: boolean) => void;
  onMarkedArrived: () => void;
};

export function CustomerArrivedModal({
  open,
  booking,
  onOpenChange,
  onMarkedArrived,
}: CustomerArrivedModalProps) {
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const submittingRef = useRef(false);

  if (!booking) return null;
  const currentBooking = booking;

  function handleConfirm() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setFeedback(null);
    startTransition(async () => {
      try {
        const result = await markBookingArrivedAction({ bookingId: currentBooking.id });
        if (!result.success) {
          setFeedback(result.error ?? "Could not mark customer arrived.");
          return;
        }
        toast.success("Customer marked as arrived.");
        onOpenChange(false);
        onMarkedArrived();
      } catch (error) {
        setFeedback(error instanceof Error ? error.message : "Could not mark customer arrived.");
      } finally {
        submittingRef.current = false;
      }
    });
  }

  return (
    <AdminDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && isPending) return;
        onOpenChange(nextOpen);
      }}
      size="sm"
      placement="center"
      ariaLabel="Customer arrived"
    >
      <AdminOverlayHeader title="Customer Arrived" />
      <AdminOverlayBody className="bg-[var(--cs-surface-warm)]">
        <p className="text-sm leading-6 text-[var(--cs-text)]">
          Mark this customer as physically present and ready for room assignment?
        </p>
        {feedback ? (
          <WorkspaceNotice tone="error" className="mt-4">
            {feedback}
          </WorkspaceNotice>
        ) : null}
      </AdminOverlayBody>
      <AdminOverlayFooter className="flex justify-end gap-2 bg-[var(--cs-surface)]">
        <Button type="button" variant="outline" disabled={isPending} onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="button" disabled={isPending} onClick={handleConfirm}>
          {isPending ? "Marking..." : "Mark Arrived"}
        </Button>
      </AdminOverlayFooter>
    </AdminDialog>
  );
}
