"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, CheckCircle2, Clock3 } from "lucide-react";
import { toast } from "sonner";
import {
  StaffButton,
  StaffCard,
  StaffFeedback,
  StaffScreen,
  StaffStatusChip,
} from "@/components/features/staff-pwa/native-foundation";
import { invalidateStaffSafeMemory } from "@/components/features/staff-pwa/safe-memory";
import {
  markRoomReadyAction,
  startRoomCleaningAction,
} from "@/app/(dashboard)/staff/utility/actions";
import type { UtilityRoomTurnoverItem } from "@/lib/staff-pwa/utility-runtime";

function displayTime(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

export function UtilityRoomDetail({
  item,
  staffId,
}: {
  item: UtilityRoomTurnoverItem;
  staffId: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState(item.status);
  const [owned, setOwned] = useState(item.assignedToStaffId === staffId);
  const [confirmReady, setConfirmReady] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const isTeammateTask = status === "in_progress" && !owned;

  function updateAfterMutation(next: "in_progress" | "completed") {
    setStatus(next);
    setOwned(true);
    setConfirmReady(false);
    setFeedback(next === "completed" ? "Room marked ready." : "Cleaning started.");
    invalidateStaffSafeMemory(["utilityHome", "utilityTasks", "utilityRooms"]);
    router.refresh();
  }

  function startCleaning() {
    setError(null);
    setFeedback(null);
    startTransition(async () => {
      const result = await startRoomCleaningAction(item.taskId);
      if (result.ok) {
        updateAfterMutation("in_progress");
        toast.success("Cleaning started", { description: item.roomName });
      } else {
        const msg = result.error ?? "Could not start cleaning. Refresh the task and try again.";
        setError(msg);
        toast.error(msg);
      }
    });
  }

  function markReady() {
    setError(null);
    setFeedback(null);
    startTransition(async () => {
      const result = await markRoomReadyAction(item.taskId);
      if (result.ok) {
        updateAfterMutation("completed");
        toast.success("Room marked ready", { description: item.roomName });
      } else {
        setConfirmReady(false);
        const msg =
          result.error ?? "Could not mark this room ready. Refresh the task and try again.";
        setError(msg);
        toast.error(msg);
      }
    });
  }

  return (
    <StaffScreen>
      <Link
        href="/staff/utility/work"
        className="mb-4 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-[#163A2B]"
      >
        <ArrowLeft size={17} aria-hidden="true" /> Back to tasks
      </Link>
      <section className="sp-hero-service mb-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="sp-kicker text-[#C8A96B]">{item.resourceType ?? "Room turnover"}</p>
            <h1 className="font-display mt-1.5 text-[28px] font-normal leading-tight text-[#FFFDF8]">
              {item.roomName}
            </h1>
            <p className="mt-1 text-sm text-white/80">Turnover after {item.serviceName}</p>
          </div>
          <StaffStatusChip tone={status === "open" ? "gold" : "green"}>
            {status === "completed"
              ? "Ready"
              : status === "in_progress"
                ? "In progress"
                : "Waiting"}
          </StaffStatusChip>
        </div>
      </section>
      <StaffCard className="overflow-hidden p-4">
        <div className="sp-timeline">
          <div className="sp-timeline-item">
            <span className="sp-timeline-dot is-done" />
            <div className="text-sm font-semibold text-[#163A2B]">Turnover task opened</div>
            <div className="mt-0.5 text-xs text-[#6B766E]">
              <Clock3 size={13} className="mr-1 inline" aria-hidden="true" />
              {displayTime(item.createdAt) ?? "recently"}
            </div>
          </div>
          <div className="sp-timeline-item">
            <span className={`sp-timeline-dot ${item.startedAt || status !== "open" ? "is-done" : "is-current"}`} />
            <div className="text-sm font-semibold text-[#163A2B]">Cleaning in progress</div>
            <div className="mt-0.5 text-xs text-[#6B766E]">
              {item.startedAt
                ? `Cleaning started ${displayTime(item.startedAt) ?? "earlier"}`
                : status === "in_progress"
                  ? "Cleaning active"
                  : "Waiting to start"}
            </div>
          </div>
          <div className="sp-timeline-item">
            <span className={`sp-timeline-dot ${status === "completed" ? "is-done" : ""}`} />
            <div className="text-sm font-semibold text-[#163A2B]">Room ready for check-in</div>
            <div className="mt-0.5 text-xs text-[#6B766E]">
              {status === "completed"
                ? `Ready since ${displayTime(item.completedAt) ?? "recently"}`
                : "Mark ready after final inspection"}
            </div>
          </div>
        </div>
      </StaffCard>

      {error ? (
        <StaffFeedback error className="mt-4">
          {error}
        </StaffFeedback>
      ) : null}
      {feedback ? <StaffFeedback className="mt-4">{feedback}</StaffFeedback> : null}

      {status === "completed" ? (
        <StaffCard className="mt-5 p-5 text-center">
          <CheckCircle2 size={38} className="mx-auto text-[#163A2B]" aria-hidden="true" />
          <h2 className="font-display mt-3 text-[22px] font-normal text-[#163A2B]">Room ready</h2>
          <p className="mt-1 text-sm text-[#6B766E]">This turnover task is complete.</p>
          <Link
            href="/staff/utility/work"
            className="mt-4 inline-flex min-h-11 items-center text-sm font-semibold text-[#163A2B] underline"
          >
            View more tasks
          </Link>
        </StaffCard>
      ) : isTeammateTask ? (
        <StaffFeedback className="mt-5">
          This room is being cleaned by another Utility team member.
        </StaffFeedback>
      ) : status === "open" ? (
        <StaffButton className="mt-5 w-full" onClick={startCleaning} disabled={pending}>
          {pending ? "Starting…" : "Start cleaning"}
        </StaffButton>
      ) : confirmReady ? (
        <StaffCard className="mt-5 p-4">
          <h2 className="text-base font-semibold">Mark room ready?</h2>
          <p className="mt-1 text-sm text-[#65746b]">
            This completes the turnover task for {item.roomName}.
          </p>
          <div className="mt-4 flex gap-2">
            <StaffButton
              variant="secondary"
              className="flex-1"
              onClick={() => setConfirmReady(false)}
              disabled={pending}
            >
              Cancel
            </StaffButton>
            <StaffButton className="flex-1" onClick={markReady} disabled={pending}>
              {pending ? "Saving…" : "Confirm ready"}
            </StaffButton>
          </div>
        </StaffCard>
      ) : (
        <StaffButton className="mt-5 w-full" onClick={() => setConfirmReady(true)}>
          Mark room ready
        </StaffButton>
      )}
    </StaffScreen>
  );
}
