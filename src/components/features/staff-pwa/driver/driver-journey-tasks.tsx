"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatTime12h } from "@/lib/utils/time-format";
import { MapPin, Navigation } from "lucide-react";
import {
  journeyLabel,
  nextJourneyAction,
  journeySchema,
  travellingStages,
  type DriverJourney,
} from "@/lib/driver/journey";
export function DriverJourneyTasks({
  journeys,
  error,
  navigationPane = false,
}: {
  journeys: DriverJourney[];
  error?: string;
  navigationPane?: boolean;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [current, setCurrent] = useState<DriverJourney | null>(null);
  async function confirm(j: DriverJourney) {
    const action = nextJourneyAction(j);
    if (!action) return;
    start(async () => {
      setMessage(null);
      try {
        const response = await fetch("/api/staff/driver/journeys", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            bookingId: j.bookingId,
            requestId: crypto.randomUUID(),
            expectedRevision: j.revision,
            action: action.action,
          }),
        });
        const result = await response.json();
        const verified = journeySchema.safeParse(result.journey);
        if (!response.ok || !result.ok || !verified.success) {
          setMessage(result.message ?? "The journey was not confirmed. Refresh before retrying.");
          router.refresh();
          return;
        }
        setCurrent(verified.data);
        router.refresh();
      } catch {
        setMessage("Connection lost. Refresh the journey before acting again.");
      }
    });
  }
  return (
    <section aria-label="Transport journeys">
      {error && (
        <p role="alert" className="my-3 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
          {error}
        </p>
      )}
      {journeys
        .filter((j) => j.stage !== "complete")
        .map((original) => {
          const j =
            current?.bookingId === original.bookingId && current.revision >= original.revision
              ? current
              : original;
          const action = nextJourneyAction(j);
          return (
            <article
              key={j.bookingId}
              className="mt-4 rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8] p-5"
            >
              <p className="sp-eyebrow text-[#785925]">
                {j.leg ?? "Service and collection"}
              </p>
              <h2
                className="mt-2 text-[22px] font-medium leading-snug text-[#163A2B]"
                style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
              >
                {journeyLabel(j)}
              </h2>
              <p className="mt-2 text-xs font-semibold text-[#1B2821]">
                Therapist: {j.therapistName ?? "Assigned provider"}
              </p>
              {j.customerName && (
                <p className="mt-1 text-xs text-[#6C746D]">
                  Customer: <strong className="text-[#1B2821]">{j.customerName}</strong>
                </p>
              )}
              {j.bookingDate && j.startTime && (
                <p className="mt-2 font-mono text-xs font-semibold text-[#163A2B]">
                  Appointment: {j.bookingDate} · {formatTime12h(j.startTime)}
                </p>
              )}
              {j.pickupLabel && (
                <p className="mt-2 text-xs text-[#6C746D]">Pickup: {j.pickupLabel}</p>
              )}
              {j.customerAddress && j.leg === "pickup" && (
                <p className="mt-1 text-xs text-[#6C746D]">
                  Customer destination: {j.customerAddress}
                </p>
              )}
              {j.destination && (
                <p className="mt-3 flex gap-2 text-xs font-medium text-[#1B2821]">
                  <MapPin size={16} className="shrink-0 text-[#163A2B]" />
                  {j.destination.label}
                </p>
              )}
              {travellingStages.has(j.stage) && navigationPane ? (
                <p className="mt-4 rounded-[15px] bg-[#EDF0E7] p-4 text-xs leading-relaxed text-[#163A2B]">
                  Trip in progress. Open this trip in the CradleHub Android app for turn-by-turn guidance and automatic GPS arrival.
                </p>
              ) : travellingStages.has(j.stage) ? (
                <a
                  href={`/staff/driver/map?bookingId=${encodeURIComponent(j.bookingId)}&launch=native`}
                  className="sp-primary-btn mt-4 w-full"
                >
                  <Navigation size={17} />
                  Resume navigation
                </a>
              ) : action && action.action === "start" && !navigationPane ? (
                <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                  <button
                    disabled={pending}
                    onClick={() => void confirm(j)}
                    className="sp-primary-btn w-full disabled:opacity-50"
                  >
                    <Navigation size={17} />
                    {pending ? "Starting…" : action.label}
                  </button>
                  <a
                    href={`/staff/driver/map?bookingId=${encodeURIComponent(j.bookingId)}&launch=native`}
                    className="sp-secondary-btn w-full"
                  >
                    View route
                  </a>
                </div>
              ) : action ? (
                <button
                  disabled={pending}
                  onClick={() => void confirm(j)}
                  className="sp-primary-btn mt-4 w-full disabled:opacity-50"
                >
                  {pending ? "Confirming…" : action.label}
                </button>
              ) : (
                <p className="mt-3 rounded-[14px] bg-[#EDF0E7] p-3 text-xs text-[#6C746D]">
                  {j.reason ??
                    "Status comes from the authorized service workflow. Collection is tracked separately."}
                </p>
              )}
            </article>
          );
        })}
      {message && (
        <p role="alert" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {message}
        </p>
      )}
    </section>
  );
}
