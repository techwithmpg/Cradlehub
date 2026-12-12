"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import useSWR from "swr";
import { toast } from "sonner";
import { BedSingle, CheckCircle2, Sparkles } from "lucide-react";
import { pickInitialBed, bedStatusLabel } from "@/lib/bookings/bed-assignment-contract";
import {
  AdminDialog,
  AdminOverlayBody,
  AdminOverlayFooter,
  AdminOverlayHeader,
} from "@/components/shared/overlays";
import { WorkspaceNotice } from "@/components/features/crm/shared/crm-workspace-primitives";
import { Button } from "@/components/ui/button";
import {
  assignBookingRoomAction,
  getRoomAssignmentOptionsAction,
  type RoomAssignmentOptionsResult,
  type RoomAssignmentResourceOption,
} from "@/app/(dashboard)/crm/bookings/actions";
import { formatTime } from "@/lib/utils";
import type { WorkspaceBookingRow } from "./bookings-workspace";
import {
  unwrapWorkspaceSWRKey,
  useWorkspaceSWRKey,
  type WorkspaceScopedSWRKey,
} from "@/components/features/dashboard/workspace-swr-cache";

type RoomAssignmentModalProps = {
  open: boolean;
  booking:
    | (Pick<WorkspaceBookingRow, "id" | "resource_id"> &
        Partial<Pick<WorkspaceBookingRow, "booking_date" | "start_time" | "end_time">>)
    | null;
  onOpenChange: (open: boolean) => void;
  onAssigned: () => void;
};

type RoomOptionsKey = readonly [string, string, string, string, string];

async function fetchOptions(
  scopedKey: WorkspaceScopedSWRKey<RoomOptionsKey>
): Promise<RoomAssignmentOptionsResult> {
  const [, bookingId] = unwrapWorkspaceSWRKey(scopedKey);
  return getRoomAssignmentOptionsAction({ bookingId });
}

function formatDate(date: string): string {
  return new Date(`${date}T00:00:00`).toLocaleDateString("en-PH", {
    weekday: "short",
    month: "long",
    day: "numeric",
  });
}

export function RoomAssignmentModal(props: RoomAssignmentModalProps) {
  if (!props.open || !props.booking) return null;

  const key = [
    props.booking.id,
    props.booking.booking_date,
    props.booking.start_time,
    props.booking.end_time,
  ].join(":");

  return <RoomAssignmentContent key={key} {...props} />;
}

function RoomAssignmentContent({
  open,
  booking,
  onOpenChange,
  onAssigned,
}: RoomAssignmentModalProps) {
  const [selectedBedId, setSelectedBedId] = useState("");
  const [availableOnly, setAvailableOnly] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const submittingRef = useRef(false);

  const bookingId = booking?.id ?? "";
  const slotKey = `${booking?.booking_date ?? ""}:${booking?.start_time ?? ""}:${booking?.end_time ?? ""}`;
  const roomOptionsKey = useWorkspaceSWRKey([
    "room-assignment-options",
    bookingId,
    booking?.booking_date ?? "",
    booking?.start_time ?? "",
    booking?.end_time ?? "",
  ] as const);
  const { data, isLoading, isValidating, error: loadError, mutate } = useSWR(
    open && bookingId && slotKey !== undefined ? roomOptionsKey : null,
    fetchOptions,
    { revalidateOnFocus: true, revalidateOnMount: true }
  );

  if (!booking) return null;
  const currentBooking = booking;

  const isChanging = Boolean(currentBooking.resource_id);
  const title = isChanging ? "Change Room & Bed" : "Assign Room & Bed";
  const options = data?.success && !data.notApplicable ? data : null;
  const notApplicable = data?.success && data.notApplicable ? data : null;
  const errorMessage = loadError
    ? "Room availability could not be refreshed."
    : data && !data.success ? data.error : null;
  const recommended =
    options?.resources.find(resource => resource.isRecommended) ?? null;

  const recommendedBed =
    recommended?.beds?.find(bed => bed.isCurrent && bed.available) ??
    recommended?.beds?.find(bed => bed.available) ??
    null;

  const allBeds =
    options?.resources.flatMap(room => room.beds ?? []) ?? [];

  const selectedBed = selectedBedId
    ? allBeds.find(bed => bed.bedId === selectedBedId) ?? null
    : pickInitialBed(
        options?.resources ?? [],
        options?.currentResourceId,
        options?.recommendedResourceId
      );

  const selectedOption =
    options?.resources.find(
      resource => resource.id === selectedBed?.resourceId
    ) ?? null;

  const hasAvailableRoom =
    allBeds.some(bed => bed.available);

  function handleAssign() {
    if (submittingRef.current) return;
    const selection = selectedBed;
    const version = options?.bookingVersion;

    if (
      isValidating ||
      loadError ||
      !selection?.available ||
      !selectedOption?.isAvailable ||
      !version
    ) {
      setFeedback("Choose a verified available bed before saving.");
      return;
    }

    submittingRef.current = true;
    setFeedback(null);
    startTransition(async () => {
      try {
        const result = await assignBookingRoomAction({
          bookingId: currentBooking.id,
          resourceId: selection.resourceId,
          resourceBedId: selection.bedId,
          expectedUpdatedAt: version,
        });
        if (!result.success) {
          setFeedback(result.error ?? "Could not assign room.");
          void mutate();
          return;
        }
        toast.success("Treatment bed assigned successfully.");
        onAssigned();
        onOpenChange(false);
      } catch (error) {
        setFeedback(error instanceof Error ? error.message : "Could not assign room.");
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
      size="md"
      placement="center"
      ariaLabel={title}
    >
      <AdminOverlayHeader
        title={title}
        description="Accept the recommended room or choose another available space."
      />
      <AdminOverlayBody className="bg-[var(--cs-surface-warm)]">
        <div className="space-y-4">
          {isLoading ? (
            <WorkspaceNotice tone="info">Loading room options...</WorkspaceNotice>
          ) : null}

          {errorMessage ? <WorkspaceNotice tone="error">{errorMessage}</WorkspaceNotice> : null}

          {notApplicable ? (
            <WorkspaceNotice tone="info">{notApplicable.message}</WorkspaceNotice>
          ) : null}

          {options ? (
            <>
              <div className="rounded-xl border border-[var(--cs-border)] bg-[var(--cs-surface)] p-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <SummaryItem label="Customer" value={options.booking.customerName} />
                  <SummaryItem label="Service" value={options.booking.serviceName} />
                  <SummaryItem
                    label="Date / Time"
                    value={`${formatDate(options.booking.bookingDate)} at ${formatTime(options.booking.startTime)}${options.booking.endTime ? " – " + formatTime(options.booking.endTime) : ""}`}
                  />
                  <SummaryItem label="Branch" value={options.booking.branchName} />
                </div>
              </div>

              <section className="rounded-xl border border-[#CADDCF] bg-[#EDF4ED] p-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#28563A]">
                  <Sparkles className="size-4" aria-hidden="true" />
                  SYSTEM RECOMMENDATION
                </div>

                {recommended ? (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-base font-bold text-[#214D36]">
                        {recommended.name}{recommendedBed ? ` · Bed ${recommendedBed.bedNumber}` : ""}
                      </p>
                      <p className="text-xs text-[#47704E]">
                        {recommended.remainingCapacity != null
                          ? `${recommended.remainingCapacity} of ${recommended.capacity} spaces available`
                          : recommended.reason}
                      </p>
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isPending || isValidating || Boolean(loadError) || !recommendedBed}
                      onClick={() => {
                        if (recommendedBed) setSelectedBedId(recommendedBed.bedId);
                        setFeedback(null);
                      }}
                    >
                      Use recommended
                    </Button>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-[var(--cs-text-muted)]">
                    No verified available room. Keep waiting or review room readiness.
                  </p>
                )}
              </section>

              {options.setupWarning ? (
                <WorkspaceNotice tone="warning">
                  {options.setupWarning}{" "}
                  <Link href="/crm/spaces-rules" className="font-semibold underline">
                    Review spaces and rules
                  </Link>
                </WorkspaceNotice>
              ) : null}

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Select a treatment bed</h3>

                  <label className="flex cursor-pointer items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={availableOnly}
                      onChange={event => setAvailableOnly(event.target.checked)}
                      className="size-4 accent-[#28563A]"
                    />
                    Available only
                  </label>
                </div>
                {options.resources.length === 0 ? (
                  <WorkspaceNotice tone="info">
                    No active rooms are available for this branch.
                  </WorkspaceNotice>
                ) : (
                  <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
                    {options.resources
                      .filter(resource => !availableOnly || resource.isAvailable)
                      .map((resource) => (
                      <RoomOptionButton
                        key={resource.id}
                        resource={resource}
                        selectedBedId={selectedBed?.bedId ?? null}
                        disabled={isPending || isValidating || Boolean(loadError)}
                        onSelect={bedId => {
                          setSelectedBedId(bedId);
                          setFeedback(null);
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>

              {!hasAvailableRoom ? (
                <WorkspaceNotice tone="warning">
                  No room is available right now. You can keep the customer waiting or adjust room
                  setup.
                </WorkspaceNotice>
              ) : null}

              <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--cs-border)] bg-white p-3">
                <div className="min-w-0">
                  <p className="text-xs text-[var(--cs-text-muted)]">Selected treatment space</p>
                  <p className="truncate text-sm font-bold">
                    {selectedOption && selectedBed
                      ? `${selectedOption.name} · Bed ${selectedBed.bedNumber}`
                      : "No bed selected"}
                  </p>
                  <p className="text-xs text-[var(--cs-text-muted)]">
                    {selectedBed?.isCurrent
                      ? "Current assignment"
                      : recommendedBed?.bedId === selectedBed?.bedId && selectedBed
                        ? "System recommended"
                        : selectedOption
                          ? "Manually selected"
                          : "Choose an available bed"}
                  </p>
                </div>
                {selectedBed?.available ? (
                  <CheckCircle2 className="size-5 text-[#28563A]" aria-hidden="true" />
                ) : null}
              </div>

              {feedback ? <WorkspaceNotice tone="error">{feedback}</WorkspaceNotice> : null}
            </>
          ) : null}
        </div>
      </AdminOverlayBody>
      <AdminOverlayFooter className="flex flex-col gap-2 bg-[var(--cs-surface)] sm:flex-row sm:items-center sm:justify-between">
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={() => onOpenChange(false)}
        >
          Cancel
        </Button>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            type="button"
            variant="secondary"
            disabled={isPending}
            onClick={() => onOpenChange(false)}
          >
            Keep Waiting
          </Button>
          <Button
            type="button"
            disabled={isPending || isValidating || Boolean(loadError) || !options?.bookingVersion || !selectedOption?.isAvailable || !selectedBed?.available}
            onClick={handleAssign}
          >
            {isPending ? "Assigning…" : isChanging ? "Save Bed Change" : "Assign Bed"}
          </Button>
        </div>
      </AdminOverlayFooter>
    </AdminDialog>
  );
}

function RoomOptionButton({
  resource,
  selectedBedId,
  disabled,
  onSelect,
}: {
  resource: RoomAssignmentResourceOption;
  selectedBedId: string | null;
  disabled: boolean;
  onSelect: (bedId: string) => void;
}) {
  const beds = resource.beds ?? [];

  const selected = beds.some(
    bed => bed.bedId === selectedBedId
  );

  return (
    <section
      aria-label={resource.name}
      className={[
        "min-w-0 rounded-xl border p-3",
        selected
          ? "border-[#286348] bg-[#F0F5EF]"
          : "border-[var(--cs-border)] bg-white",
      ].join(" ")}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm font-bold">
          {resource.name}
        </span>
        {selected ? (
          <CheckCircle2
            className="size-4 shrink-0 text-[#286348]"
            aria-hidden="true"
          />
        ) : null}
      </div>

      <div className="mt-2 flex flex-wrap gap-2">
        {beds.map(bed => {
          const active = selectedBedId === bed.bedId;
          const status = bedStatusLabel(bed);

          return (
            <button
              key={bed.bedId}
              type="button"
              disabled={disabled || !bed.available}
              aria-label={resource.name + " Bed " + bed.bedNumber + " — " + status}
              aria-pressed={active}
              title={status}
              onClick={() => onSelect(bed.bedId)}
              className={[
                "grid min-w-14 gap-1 place-items-center rounded-lg border px-2 py-2",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#28563A]",
                active && bed.available
                  ? "border-[#286348] bg-[#286348] text-white"
                  : bed.available
                    ? "border-[#D4E4D7] bg-[#EAF2E9] text-[#286348] hover:border-[#286348]"
                    : "cursor-not-allowed border-stone-200 bg-stone-100 text-stone-500",
              ].join(" ")}
            >
              <BedSingle className="size-5" aria-hidden="true" />
              <span className="text-[10px] font-semibold">
                Bed {bed.bedNumber}
              </span>
              <span className="text-[9px]">
                {active && bed.available
                  ? "Selected"
                  : bed.available
                    ? "Free"
                    : bed.reason === "reserved"
                      ? "Reserved"
                      : bed.reason === "cleaning"
                        ? "Cleaning"
                        : "Blocked"}
              </span>
            </button>
          );
        })}
      </div>

      <p className="mt-2 text-xs text-[var(--cs-text-muted)]">
        {resource.isAvailable
          ? beds.filter(bed => bed.available).length +
            " of " + (resource.capacity ?? beds.length) + " available"
          : resource.reason}
      </p>

      <div className="mt-1 flex flex-wrap gap-1">
        {resource.isCurrent ? <Badge label="Current room" /> : null}
        {resource.isRecommended ? <Badge label="Recommended" /> : null}
      </div>
    </section>
  );
}

function Badge({ label }: { label: string }) {
  return (
    <span className="rounded-full bg-[var(--cs-sand-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--cs-sand)]">
      {label}
    </span>
  );
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[0.65rem] font-bold uppercase tracking-wide text-[var(--cs-text-muted)]">
        {label}
      </div>
      <div className="mt-1 truncate text-sm font-medium text-[var(--cs-text)]" title={value}>
        {value}
      </div>
    </div>
  );
}
