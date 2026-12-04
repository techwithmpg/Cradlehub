"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, Navigation } from "lucide-react";
import { toast } from "sonner";
import {
  StaffButton,
  StaffCard,
  StaffFeedback,
  StaffScreen,
  StaffScreenHeader,
  StaffStatusChip,
} from "@/components/features/staff-pwa/native-foundation";
import { invalidateStaffSafeMemory } from "@/components/features/staff-pwa/safe-memory";
import { updateBookingProgressAction } from "@/app/(dashboard)/staff-portal/actions";
import {
  getDriverProgressLabel,
  getNextDriverAction,
} from "@/lib/staff-pwa/driver-ui-model";
import { formatTime12h } from "@/lib/utils/time-format";
import type { RealDispatchItem } from "@/lib/queries/dispatch-queries";

function timeLabel(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString("en-PH", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

export function DriverNativeDetail({ job }: { job: RealDispatchItem }) {
  const router = useRouter();
  const [progress, setProgress] = useState(job.bookingProgressStatus);
  const [travelStartedAt, setTravelStartedAt] = useState(job.travelStartedAt);
  const [arrivedAt, setArrivedAt] = useState(job.arrivedAt);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const current = { ...job, bookingProgressStatus: progress };
  const action = getNextDriverAction(current);
  const inAppRoute = `/staff/driver/map?bookingId=${encodeURIComponent(job.id)}&launch=native`;
  const destination = job.formattedAddress ?? job.area;

  function advance() {
    if (!action || pending) return;
    const next = action.nextStatus;
    startTransition(async () => {
      setError(null);
      setFeedback(null);
      try {
        const result = await updateBookingProgressAction({ bookingId: job.id, nextStatus: next });
        if (!result.ok) {
          setError(result.message);
          toast.error(result.message);
          return;
        }
        setProgress(next);
        if (next === "travel_started") setTravelStartedAt(result.timestamp);
        else setArrivedAt(result.timestamp);
        const msg = next === "arrived" ? "Arrival confirmed." : "Travel started.";
        setFeedback(msg);
        toast.success(msg);
        invalidateStaffSafeMemory(["driverToday", "driverTrips", "driverMap"]);
        router.refresh();
        if (next === "travel_started") router.push(inAppRoute);
      } catch {
        const msg = "Trip update could not be confirmed. Refresh before retrying.";
        setError(msg);
        toast.error(msg);
      }
    });
  }

  return (
    <StaffScreen>
      <Link
        href="/staff/driver/trips"
        className="mb-4 inline-flex min-h-11 items-center gap-2 text-xs font-bold text-[#163A2B]"
      >
        <ArrowLeft size={17} aria-hidden="true" /> Back to trips
      </Link>
      <div className="sp-eyebrow mb-1">
        {job.bookingDate} · {formatTime12h(job.startTime)}
      </div>
      <StaffScreenHeader
        title={job.customerName}
        subtitle={job.serviceName}
        trailing={
          <StaffStatusChip tone={progress === "not_started" ? "gold" : "green"}>
            {getDriverProgressLabel(current)}
          </StaffStatusChip>
        }
      />

      <div className="sp-info-panel soft">
        <div className="flex items-start gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-full bg-[#FFFDF8] text-[#163A2B]">
            <Navigation size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-[13px] font-bold text-[#1B2821]">Destination</h2>
            <p className="mt-1 text-xs leading-relaxed text-[#6C746D]">
              {destination ?? "Destination pending"}
            </p>
            <p className="mt-1 font-mono text-[11px] font-semibold text-[#163A2B]">
              {formatTime12h(job.startTime)} – {formatTime12h(job.endTime)}
            </p>
          </div>
        </div>
        <Link
          href={inAppRoute}
          className="sp-secondary-btn mt-4 w-full"
        >
          <Navigation size={16} aria-hidden="true" /> View route in CradleHub
        </Link>
      </div>

      <section className="mt-6">
        <h2 className="mb-3 text-[14px] font-bold text-[#0E2B20]">Journey timeline</h2>
        <div className="sp-timeline">
          <div className={`sp-timeline-item ${travelStartedAt ? "done" : ""}`}>
            <strong className="text-[13px] text-[#1B2821]">Travel started</strong>
            <p className="mt-0.5 text-xs text-[#6C746D]">
              {travelStartedAt ? timeLabel(travelStartedAt) : "Waiting for travel start"}
            </p>
          </div>
          <div className={`sp-timeline-item ${arrivedAt ? "done" : ""}`}>
            <strong className="text-[13px] text-[#1B2821]">Arrival confirmed</strong>
            <p className="mt-0.5 text-xs text-[#6C746D]">
              {arrivedAt ? timeLabel(arrivedAt) : "Pending GPS arrival"}
            </p>
          </div>
          <div className={`sp-timeline-item ${job.sessionStartedAt ? "done" : ""}`}>
            <strong className="text-[13px] text-[#1B2821]">Provider service</strong>
            <p className="mt-0.5 text-xs text-[#6C746D]">
              {job.sessionStartedAt
                ? `Started ${timeLabel(job.sessionStartedAt)}`
                : "The assigned provider controls service start and completion."}
            </p>
          </div>
          <div className={`sp-timeline-item ${job.completedAt ? "done" : ""}`}>
            <strong className="text-[13px] text-[#1B2821]">Completed</strong>
            <p className="mt-0.5 text-xs text-[#6C746D]">
              {job.completedAt ? timeLabel(job.completedAt) : `Current state: ${getDriverProgressLabel(current)}`}
            </p>
          </div>
        </div>
      </section>

      {error ? (
        <StaffFeedback error className="mt-4">
          {error}
        </StaffFeedback>
      ) : null}
      {feedback ? <StaffFeedback className="mt-4">{feedback}</StaffFeedback> : null}
      {action ? (
        <StaffButton className="mt-5 w-full" onClick={advance} disabled={pending}>
          {pending ? "Updating…" : action.label}
        </StaffButton>
      ) : progress === "completed" ? (
        <StaffCard className="mt-5 p-5 text-center">
          <CheckCircle2 size={38} className="mx-auto text-[#19563c]" aria-hidden="true" />
          <p className="mt-2 text-base font-semibold">Service completed</p>
          <Link
            href="/staff/driver/trips"
            className="mt-3 inline-flex min-h-12 items-center text-sm font-semibold text-[#19563c]"
          >
            View trips
          </Link>
        </StaffCard>
      ) : null}
    </StaffScreen>
  );
}
