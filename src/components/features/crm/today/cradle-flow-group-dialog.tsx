"use client";

import { formatTime12h } from "@/lib/utils/time-format";

import {
  AdminDialog,
  AdminOverlayBody,
  AdminOverlayFooter,
  AdminOverlayHeader,
} from "@/components/shared/overlays";
import {
  formatCradleFlowMoney,
  getCradleFlowServiceRecipientName,
  type CradleFlowBooking,
} from "@/lib/crm/cradle-flow";
import { resolveBookingPartyIdentity } from "@/lib/bookings/booking-party-identity";
import { TherapistProvenanceBadge } from "@/components/features/bookings/therapist-provenance-badge";
import type { CradleFlowGroup } from "./cradle-flow-display";

export function CradleFlowGroupDialog({
  group,
  open,
  onOpenChange,
  onOpenLine,
  onAssignDriver,
}: {
  group: CradleFlowGroup | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenLine: (line: CradleFlowBooking) => void;
  onAssignDriver?: (line: CradleFlowBooking) => void;
}) {
  if (!group) return null;
  const hsLines = group.lines.filter(
    (line) => line.delivery_type === "home_service" || line.type === "home_service"
  );
  const allHsLocked = hsLines.length > 0 && hsLines.every((line) => Boolean(line.journey_locked));
  const anyUnassignedHs = hsLines.some((line) => !line.driver_id);
  const primaryHsLine = hsLines[0] ?? group.lines[0]!;

  return (
    <AdminDialog
      open={open}
      onOpenChange={onOpenChange}
      placement="center"
      size="lg"
      ariaLabel="Booking order details"
      className="max-h-[88dvh]"
    >
      <AdminOverlayHeader
        title={`Booked by ${group.organizerName}`}
        description={`Order ${group.orderNumber ?? group.orderId?.slice(0, 8)} · ${group.guestCount} guest${group.guestCount === 1 ? "" : "s"} · ${group.serviceCount} services`}
      />
      <AdminOverlayBody className="grid gap-3">
        <div className="rounded-lg border border-[var(--cs-border-soft)] bg-[var(--cs-surface-warm)] p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="capitalize">{group.stage.replaceAll("_", " ")}</strong>
            {hsLines.length > 0 && onAssignDriver && group.stage !== "completed" && !allHsLocked ? (
              <button
                type="button"
                onClick={() => onAssignDriver(primaryHsLine)}
                className="inline-flex h-8 items-center rounded-lg border border-[#DCD4CA] bg-white px-2.5 text-xs font-bold text-[#1F4E33] hover:border-[#1F4E33]"
              >
                {anyUnassignedHs ? "Assign Group Driver" : "Change Group Driver"}
              </button>
            ) : null}
          </div>
          <div className="mt-1 text-xs">
            {group.payment.total === null
              ? "Total unavailable"
              : `${formatCradleFlowMoney(group.payment.total)} total`}{" "}
            ·{" "}
            {group.payment.paid === null
              ? "Paid unavailable"
              : `${formatCradleFlowMoney(group.payment.paid)} paid`}{" "}
            ·{" "}
            {group.payment.due === null
              ? "Due unavailable"
              : `${formatCradleFlowMoney(group.payment.due)} due`}
          </div>
          {group.attentionSummary.length > 0 ? (
            <div className="mt-1 text-xs text-amber-800">{group.attentionSummary.join(" · ")}</div>
          ) : null}
        </div>
        <div className="grid gap-2">
          {group.lines.map((line) => {
            const lineIsHomeService =
              line.delivery_type === "home_service" || line.type === "home_service";
            return (
              <button
                key={line.id}
                type="button"
                onClick={() => onOpenLine(line)}
                className="rounded-lg border border-[var(--cs-border-soft)] p-3 text-left hover:bg-[var(--cs-surface-warm)]"
              >
                <div className="flex items-center justify-between gap-2 text-sm">
                  <strong>Service for: {getCradleFlowServiceRecipientName(line)}</strong>
                  <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                    {
                      resolveBookingPartyIdentity({
                        bookedBy: line.customer_name,
                        serviceRecipient: getCradleFlowServiceRecipientName(line),
                      }).roleLabel
                    }
                  </span>
                  <span className="capitalize text-xs">
                    {line.booking_progress_status?.replaceAll("_", " ") ??
                      line.status.replaceAll("_", " ")}
                  </span>
                </div>
                <div className="mt-1 text-xs">
                  {line.service_name ?? "Service"} · {formatTime12h(line.start_time)}–
                  {formatTime12h(line.end_time)}
                </div>
                <div className="mt-1 text-xs text-[var(--cs-text-muted)]">
                  Therapist: {line.staff_name ?? "Not assigned"}
                  <TherapistProvenanceBadge booking={line} /> ·{" "}
                  {lineIsHomeService
                    ? `Driver: ${line.driver_name ?? "Not assigned"}`
                    : `Room: ${line.resource_name ?? "Not assigned"}`}
                </div>
                <div className="mt-1 text-xs font-semibold text-emerald-800">
                  Open service actions
                </div>
              </button>
            );
          })}
        </div>
      </AdminOverlayBody>
      <AdminOverlayFooter>
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          className="rounded-lg border border-[var(--cs-border)] px-4 py-2 text-sm font-semibold"
        >
          Close
        </button>
      </AdminOverlayFooter>
    </AdminDialog>
  );
}

