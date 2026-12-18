"use client";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { formatTime12h } from "@/lib/utils/time-format";
import { MapPin, Navigation } from "lucide-react";
import {
  isJourneyLegOwner,
  journeyLabel,
  nextJourneyAction,
  journeySchema,
  travellingStages,
  type DriverJourney,
} from "@/lib/driver/journey";
import { DriverJourneyRouteMap, type DriverJourneyRouteLoader } from "./driver-journey-route-map";

function lifecycleStatusBadge(opts: {
  stage: DriverJourney["stage"];
  isLegOwner: boolean;
  isFutureTrip: boolean;
  awaitingShift: boolean;
  bookingDate?: string;
}): { label: string; toneClass: string } {
  if (travellingStages.has(opts.stage)) {
    return { label: "Active transport", toneClass: "bg-[#163A2B] text-[#FFFDF8]" };
  }
  if (opts.stage.endsWith("_arrived") || opts.stage === "service_active") {
    return { label: "On site / in progress", toneClass: "bg-[#EDF0E7] text-[#163A2B]" };
  }
  if (opts.stage === "review") {
    return { label: "Dispatch review", toneClass: "bg-amber-100 text-amber-900" };
  }
  if (!opts.isLegOwner) {
    return { label: "Queued · Collection later", toneClass: "bg-[#F3EFE6] text-[#785925]" };
  }
  if (opts.isFutureTrip) {
    return {
      label: opts.bookingDate ? `Scheduled · ${opts.bookingDate}` : "Scheduled",
      toneClass: "bg-[#F3EFE6] text-[#785925]",
    };
  }
  if (opts.awaitingShift) {
    return { label: "Queued · Awaiting shift", toneClass: "bg-amber-50 text-amber-900" };
  }
  return { label: "Ready to start", toneClass: "bg-[#EEE3CA] text-[#785925]" };
}

export function DriverJourneyTasks({
  journeys,
  error,
  navigationPane = false,
  businessDate,
  isClockedIn,
  shiftLabel,
  loadRoute,
}: {
  journeys: DriverJourney[];
  error?: string;
  navigationPane?: boolean;
  businessDate?: string;
  isClockedIn?: boolean;
  shiftLabel?: string | null;
  loadRoute?: DriverJourneyRouteLoader;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [current, setCurrent] = useState<DriverJourney | null>(null);
  const [livePos, setLivePos] = useState<{ lat: number; lng: number } | null>(null);

  const mergedJourneys = journeys.map((original) =>
    current?.bookingId === original.bookingId && current.revision >= original.revision
      ? {
          ...current,
          viewerDriverId: current.viewerDriverId ?? original.viewerDriverId,
        }
      : original
  );

  const refreshJourneyState = useCallback(() => {
    router.refresh();
  }, [router]);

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
        setCurrent({
          ...verified.data,
          viewerDriverId: verified.data.viewerDriverId ?? j.viewerDriverId,
        });

        if (action.action === "start" && travellingStages.has(verified.data.stage)) {
          const href = `/staff/driver/map?bookingId=${encodeURIComponent(j.bookingId)}`;

          if (navigator.userAgent.includes("CradleHubDriverAndroid/")) {
            window.location.assign(`${href}&launch=native&request=${Date.now()}`);
            return;
          }

          if (!navigationPane) {
            router.push(href);
            return;
          }
        }

        router.refresh();
      } catch {
        setMessage("Connection lost. Refresh the journey before acting again.");
      }
    });
  }

  const trackedJourney = navigationPane
    ? mergedJourneys.find(
        (j) => travellingStages.has(j.stage) && isJourneyLegOwner(j)
      )
    : undefined;
  const previewJourney = navigationPane
    ? (trackedJourney ?? mergedJourneys.find((j) => j.stage !== "complete" && j.destination))
    : undefined;

  return (
    <section aria-label="Transport journeys">
      {previewJourney?.destination && (
        <DriverJourneyRouteMap
          bookingId={previewJourney.bookingId}
          destination={previewJourney.destination}
          position={livePos}
          loadRoute={loadRoute}
        />
      )}
      {trackedJourney && (
        <DriverJourneyGps
          key={`${trackedJourney.bookingId}:${trackedJourney.revision}`}
          journey={trackedJourney}
          onPosition={setLivePos}
          onRefreshNeeded={refreshJourneyState}
        />
      )}
      {error && (
        <p role="alert" className="my-3 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">
          {error}
        </p>
      )}
      {mergedJourneys
        .filter((j) => j.stage !== "complete")
        .map((j) => {
          const isLegOwner = isJourneyLegOwner(j);
          const isFutureTrip = Boolean(businessDate && j.bookingDate && j.bookingDate > businessDate);
          const awaitingShift = Boolean(
            j.stage.endsWith("_pending") && isLegOwner && !isFutureTrip && isClockedIn === false
          );
          const blockedStart = isFutureTrip || awaitingShift;
          const badge = lifecycleStatusBadge({
            stage: j.stage,
            isLegOwner,
            isFutureTrip,
            awaitingShift,
            bookingDate: j.bookingDate,
          });
          const action = nextJourneyAction(j);
          return (
            <article
              key={j.bookingId}
              className="mt-4 rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8] p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="sp-eyebrow text-[#785925]">
                  {j.leg ?? "Service and collection"}
                </p>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.04em] ${badge.toneClass}`}
                >
                  {badge.label}
                </span>
              </div>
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
              {shiftLabel && awaitingShift && (
                <p className="mt-1 text-xs text-[#785925]">
                  Shift: {shiftLabel}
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
              {travellingStages.has(j.stage) && navigationPane && isLegOwner ? (
                <p className="mt-4 rounded-[15px] bg-[#EDF0E7] p-4 text-xs leading-relaxed text-[#163A2B]">
                  Navigation is active. Live GPS updates CRM automatically while this screen is open; arrival confirms at your destination.
                </p>
              ) : travellingStages.has(j.stage) && isLegOwner ? (
                <a
                  href={`/staff/driver/map?bookingId=${encodeURIComponent(j.bookingId)}&launch=native`}
                  className="sp-primary-btn mt-4 w-full"
                >
                  <Navigation size={17} />
                  Resume navigation
                </a>
              ) : action && action.action === "start" ? (
                <div className="mt-4 flex flex-col gap-2">
                  {blockedStart && (
                    <p className="rounded-[12px] bg-[#F7F3EB] px-3 py-2 text-xs text-[#785925]">
                      {isFutureTrip
                        ? `Scheduled for ${j.bookingDate}. Start unlocks on appointment day.`
                        : "Clock in for your shift via attendance scan before starting navigation."}
                    </p>
                  )}
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button
                      disabled={pending || blockedStart}
                      onClick={() => void confirm(j)}
                      className="sp-primary-btn w-full disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Navigation size={17} />
                      {pending ? "Starting…" : action.label}
                    </button>
                    {!navigationPane && (
                      <a
                        href={`/staff/driver/map?bookingId=${encodeURIComponent(j.bookingId)}&launch=native`}
                        className="sp-secondary-btn w-full"
                      >
                        View route
                      </a>
                    )}
                  </div>
                </div>
              ) : action ? (
                <button
                  disabled={pending}
                  onClick={() => void confirm(j)}
                  className="sp-primary-btn mt-4 w-full disabled:opacity-50"
                >
                  {pending ? "Confirming…" : action.label}
                </button>
              ) : !isLegOwner && j.collectionDriverId && j.viewerDriverId === j.collectionDriverId ? (
                <p className="mt-3 rounded-[14px] bg-[#EDF0E7] p-3 text-xs text-[#6C746D]">
                  Assigned for therapist collection once service delivery is complete.
                </p>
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


function DriverJourneyGps({
  journey,
  onPosition,
  onRefreshNeeded,
}: {
  journey: DriverJourney;
  onPosition: (pos: { lat: number; lng: number } | null) => void;
  onRefreshNeeded: () => void;
}) {
  const [status, setStatus] = useState(
    "Acquiring precise GPS location for live CRM sharing."
  );

  const onPositionRef = useRef(onPosition);
  const onRefreshNeededRef = useRef(onRefreshNeeded);
  useEffect(() => {
    onPositionRef.current = onPosition;
    onRefreshNeededRef.current = onRefreshNeeded;
  });

  const bookingId = journey.bookingId;
  const revision = journey.revision;

  useEffect(() => {
    if (navigator.userAgent.includes("CradleHubDriverAndroid/")) {
      return;
    }

    if (!navigator.geolocation) {
      queueMicrotask(() => setStatus("Location services unavailable on this device."));
      return;
    }

    let disposed = false;
    let inFlight = false;
    let rejected = false;
    let lastAttempt = 0;

    async function publishPosition(position: GeolocationPosition) {
      if (
        disposed ||
        rejected ||
        inFlight ||
        document.visibilityState !== "visible"
      ) return;

      const { latitude, longitude, accuracy } = position.coords;
      const age = Date.now() - position.timestamp;

      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        !Number.isFinite(accuracy) ||
        accuracy <= 0 ||
        age > 30000 ||
        age < -5000
      ) return;

      onPositionRef.current({ lat: latitude, lng: longitude });

      if (accuracy > 50) {
        setStatus(`Refining GPS accuracy (currently ±${Math.round(accuracy)}m)…`);
        return;
      }

      if (Date.now() - lastAttempt < 25000) return;

      lastAttempt = Date.now();
      inFlight = true;

      try {
        const response = await fetch("/api/staff/driver/journeys", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            bookingId,
            requestId: crypto.randomUUID(),
            expectedRevision: revision,
            action: "location",
            point: {
              lat: latitude,
              lng: longitude,
              accuracyMeters: accuracy,
              observedAt: new Date(position.timestamp).toISOString(),
            },
          }),
        });

        const result = await response.json().catch(() => ({}));

        if (disposed) return;

        if (response.status === 401 || response.status === 403) {
          rejected = true;
          setStatus(result.message ?? "Driver authorization changed. Refresh before sharing.");
          return;
        }

        if (response.status === 409) {
          rejected = true;
          setStatus("Journey updated. Syncing latest status…");
          onRefreshNeededRef.current();
          return;
        }

        setStatus(
          response.ok && result.ok
            ? "GPS sharing active"
            : "GPS sharing not verified. Retrying automatically."
        );
      } catch {
        if (!disposed) {
          setStatus("GPS sharing paused while offline. Waiting for connection.");
        }
      } finally {
        inFlight = false;
      }
    }

    function handleGeoError(err: GeolocationPositionError) {
      if (disposed) return;
      if (err.code === 1) {
        setStatus("Location permission denied. Enable precise location to share live progress.");
      } else if (err.code === 2) {
        setStatus("GPS signal unavailable. Retrying automatically.");
      } else {
        setStatus("Acquiring GPS signal… Retrying automatically.");
      }
    }

    const watcher = navigator.geolocation.watchPosition(
      (position) => void publishPosition(position),
      handleGeoError,
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 15000,
      }
    );

    const requestImmediateFix = () => {
      if (disposed || rejected || document.visibilityState !== "visible") return;
      lastAttempt = 0;
      navigator.geolocation.getCurrentPosition(
        (position) => void publishPosition(position),
        handleGeoError,
        { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
      );
    };

    document.addEventListener("visibilitychange", requestImmediateFix);
    window.addEventListener("online", requestImmediateFix);

    return () => {
      disposed = true;
      navigator.geolocation.clearWatch(watcher);
      document.removeEventListener("visibilitychange", requestImmediateFix);
      window.removeEventListener("online", requestImmediateFix);
      onPositionRef.current(null);
    };
  }, [bookingId, revision]);

  return (
    <p role="status" className="mt-3 rounded-xl bg-[#EDF0E7] p-3 text-xs text-[#163A2B]">
      {status}
    </p>
  );
}