"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  APIProvider,
  Map as GoogleMap,
  Marker,
  useMap,
  useMapsLibrary,
} from "@vis.gl/react-google-maps";
import { AlertTriangle, LocateFixed, MapPin, Navigation, RefreshCw } from "lucide-react";
import { updateBookingProgressAction } from "@/app/(dashboard)/staff-portal/actions";
import { recordAssignedDriverLiveLocationAction } from "@/app/(dashboard)/staff/driver/map/live-location-action";
import { getNextDriverAction } from "@/lib/staff-pwa/driver-ui-model";
import { invalidateStaffSafeMemory } from "@/components/features/staff-pwa/safe-memory";
import { startLiveRefresh } from "@/lib/realtime/live-refresh";
import { createClient } from "@/lib/supabase/client";
import {
  calculateDriverCombinedRouteAction,
  getDriverDispatchSnapshotAction,
  type DriverDispatchSnapshot,
  type DriverCombinedRouteResult,
} from "@/app/(dashboard)/staff/driver/map/actions";
import { DriverScreenAwakeToggle } from "./driver-screen-awake-toggle";

const MAPS_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_BROWSER_KEY ?? "";
const RECALC_MS = 90000;
const MIN_RECALC_METERS = 500;
type Location = { lat: number; lng: number };
type GoodRoute = Extract<DriverCombinedRouteResult, { ok: true }>;

function routeDistanceMeters(a: Location, b: Location): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function CombinedRoadOverlay({ encodedPolyline }: { encodedPolyline: string }) {
  const map = useMap();
  const geometry = useMapsLibrary("geometry");
  useEffect(() => {
    if (!map || !geometry || !encodedPolyline) return;
    let points: google.maps.LatLng[];
    try {
      points = geometry.encoding.decodePath(encodedPolyline);
    } catch {
      return;
    }
    if (!points.length) return;
    const line = new google.maps.Polyline({
      map,
      path: points,
      strokeColor: "#146c47",
      strokeWeight: 6,
      strokeOpacity: 0.95,
    });
    const bounds = new google.maps.LatLngBounds();
    points.forEach((point) => bounds.extend(point));
    map.fitBounds(bounds, 50);
    return () => line.setMap(null);
  }, [encodedPolyline, geometry, map]);
  return null;
}

export function DriverCombinedDispatchMap({
  initialSnapshot,
}: {
  initialSnapshot: DriverDispatchSnapshot;
}) {
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const router = useRouter();
  const [origin, setOrigin] = useState<Location | null>(null);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [lastShare, setLastShare] = useState<"idle" | "sent" | "error">("idle");
  const [progressError, setProgressError] = useState<string | null>(null);
  const [pendingProgress, startProgressTransition] = useTransition();
  const lastGpsWrite = useRef<{ at: number; bookingId: string; position: Location } | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [route, setRoute] = useState<GoodRoute | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [routing, setRouting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const loading = useRef(false);
  const requestVersion = useRef(0);
  const lastCalculated = useRef<{ at: number; pos: Location; fingerprint: string } | null>(null);
  const snapshotRef = useRef(initialSnapshot);
  const gpsRef = useRef<Location | null>(null);

  const refresh = useCallback(async () => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    if (loading.current) return;
    loading.current = true;
    setRefreshing(true);
    try {
      const result = await getDriverDispatchSnapshotAction({ date: snapshotRef.current.date });
      if (!result.ok) {
        setFetchError(result.message);
        // Never continue showing stale customer routes after authorization loss.
        setRoute(null);
        return;
      }
      setFetchError(null);
      if (result.snapshot.fingerprint !== snapshotRef.current.fingerprint) {
        snapshotRef.current = result.snapshot;
        setSnapshot(result.snapshot);
        setRoute(null);
        lastCalculated.current = null;
      }
    } catch {
      setFetchError("Could not refresh assigned bookings. Check your connection.");
    } finally {
      loading.current = false;
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    // A trip taken away from this driver may send no event, because the booking is
    // then no longer theirs to see. So the safety refresh stays at one minute.
    const live = startLiveRefresh({ refresh: () => void refresh(), connectedEveryMs: 60_000 });
    const onVisible = live.changed;
    const onPush = live.refreshNow;
    window.addEventListener("online", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("CRADLEHUB_DRIVER_DISPATCH_UPDATE", onPush);

    let disposed = false;
    let supabaseClient: ReturnType<typeof createClient> | null = null;
    let channel: ReturnType<ReturnType<typeof createClient>["channel"]> | null = null;
    try {
      supabaseClient = createClient();
      channel = supabaseClient
        .channel(`driver-dispatch-bookings:${snapshotRef.current.date}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "bookings",
            filter: "delivery_type=eq.home_service",
          },
          () => {
            if (!disposed) live.changed();
          }
        )
        .subscribe((status) => {
          if (!disposed) live.setConnected(status === "SUBSCRIBED");
        });
    } catch {
      // Environment without browser Supabase config falls back to polling + push events.
    }

    return () => {
      disposed = true;
      live.stop();
      window.removeEventListener("online", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("CRADLEHUB_DRIVER_DISPATCH_UPDATE", onPush);
      if (supabaseClient && channel) {
        void supabaseClient.removeChannel(channel);
      }
    };
  }, [refresh]);

  useEffect(() => {
    if (!("geolocation" in navigator)) return;
    const watcher = navigator.geolocation.watchPosition(
      ({ coords }) => {
        const point = { lat: coords.latitude, lng: coords.longitude };
        gpsRef.current = point;
        setOrigin(point);
        setAccuracy(coords.accuracy);
        setGpsError(null);
      },
      () => setGpsError("Allow location access for the CradleHub map and CRM live tracking."),
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
    );
    return () => navigator.geolocation.clearWatch(watcher);
  }, []);

  const recalc = useCallback(async (point: Location, nextFingerprint: string) => {
    const version = ++requestVersion.current;
    setRouting(true);
    setRouteError(null);
    try {
      const result = await calculateDriverCombinedRouteAction({
        date: snapshotRef.current.date,
        originLat: point.lat,
        originLng: point.lng,
      });
      if (version !== requestVersion.current) return;
      if (snapshotRef.current.fingerprint !== nextFingerprint) return;
      // A provider error must not trigger an unbounded reroute retry loop.
      lastCalculated.current = { at: Date.now(), pos: point, fingerprint: nextFingerprint };
      if (result.ok) {
        setRoute(result);
        setRouteError(null);
      } else {
        setRoute(null);
        setRouteError(result.message);
      }
    } catch {
      if (version === requestVersion.current) {
        lastCalculated.current = { at: Date.now(), pos: point, fingerprint: nextFingerprint };
        setRoute(null);
        setRouteError(
          "Road route is unavailable. Check your connection or ask CRM for assistance."
        );
      }
    } finally {
      if (version === requestVersion.current) setRouting(false);
    }
  }, []);

  useEffect(() => {
    if (!origin || !snapshot.navigable.length || document.visibilityState !== "visible") return;
    const last = lastCalculated.current;
    const newTrips = !last || last.fingerprint !== snapshot.fingerprint;
    const movedEnough = last && routeDistanceMeters(last.pos, origin) >= MIN_RECALC_METERS;
    const oldEnough = last && Date.now() - last.at >= RECALC_MS;
    if (routing || (!newTrips && !(movedEnough && oldEnough))) return;
    // Defer work out of the effect to avoid React synchronous state cascades.
    const timeout = window.setTimeout(() => void recalc(origin, snapshot.fingerprint), 0);
    return () => window.clearTimeout(timeout);
  }, [snapshot.fingerprint, snapshot.navigable.length, origin, route, routing, recalc]);

  // A valid, currently assigned en-route trip is required before sending GPS
  // to CRM. No location samples are submitted before Start travel or after Arrived.
  const activeTrip =
    snapshot.trips.find(
      (job) =>
        job.bookingProgressStatus === "travel_started" &&
        ["confirmed", "in_progress"].includes(job.bookingStatus) &&
        job.dispatchStatus === "in_route"
    ) ?? null;

  useEffect(() => {
    if (
      !activeTrip ||
      !origin ||
      accuracy === null ||
      accuracy <= 0 ||
      accuracy > 150 ||
      document.visibilityState !== "visible"
    )
      return;
    const previous = lastGpsWrite.current;
    if (previous?.bookingId === activeTrip.id && Date.now() - previous.at < 30000) return;

    // This guard is updated before the network request to prevent bursts from
    // watchPosition callbacks. The server also requires current assignment and
    // at least 20 seconds between snapshots.
    lastGpsWrite.current = {
      at: Date.now(),
      bookingId: activeTrip.id,
      position: origin,
    };
    void recordAssignedDriverLiveLocationAction({
      bookingId: activeTrip.id,
      lat: origin.lat,
      lng: origin.lng,
      accuracyMeters: accuracy,
    })
      .then((result) => {
        setLastShare(result.ok ? "sent" : "error");
      })
      .catch(() => setLastShare("error"));
  }, [activeTrip, origin, accuracy]);

  function advanceTrip(bookingId: string, nextStatus: "travel_started" | "arrived") {
    if (pendingProgress) return;
    startProgressTransition(async () => {
      setProgressError(null);
      try {
        const result = await updateBookingProgressAction({ bookingId, nextStatus });
        if (!result.ok) {
          setProgressError(result.message);
          return;
        }
        invalidateStaffSafeMemory(["driverToday", "driverTrips", "driverMap"]);
        await refresh();
        router.refresh();
      } catch {
        setProgressError("Could not update the trip. Check your connection and try again.");
      }
    });
  }

  const ordered = useMemo(() => {
    const lookup = new Map(snapshot.navigable.map((job) => [job.id, job]));
    return (
      route?.stopIds
        .map((id) => lookup.get(id))
        .filter((job): job is NonNullable<typeof job> => Boolean(job)) ??
      snapshot.navigable.slice(0, 8)
    );
  }, [route, snapshot.navigable]);
  const next = ordered[0];
  const nextAction = next ? getNextDriverAction(next) : null;
  const mapCenter =
    origin ?? (next ? { lat: next.lat!, lng: next.lng! } : { lat: 10.676, lng: 122.956 });
  const pendingStops = snapshot.navigable.length - ordered.length;

  return (
    <main className="staff-pwa-scope mx-auto max-w-[460px] space-y-3 px-[18px] pb-28 pt-3 text-[#163A2B]">
      <header className="sp-hero-service">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="sp-kicker text-[#C8A96B]">Driver live dispatch</p>
            <h1 className="font-display mt-1 text-[24px] font-normal leading-tight text-[#FFFDF8]">
              Combined route
            </h1>
          </div>
          <span className="rounded-full border border-white/15 bg-white/10 px-3 py-1 text-[11px] font-semibold text-[#EEE3CA]">
            {snapshot.navigable.length} route stop{snapshot.navigable.length === 1 ? "" : "s"}
          </span>
        </div>
        <p className="mt-2 text-xs text-white/78">
          {snapshot.date} · Changes sync while open · {refreshing ? "Updating…" : "Live workspace"}
        </p>
        {route ? (
          <p className="mt-1.5 font-mono text-xs text-[#EEE3CA]">
            {route.durationSeconds !== null
              ? `Est. driving ${Math.ceil(route.durationSeconds / 60)} min`
              : "Driving ETA unavailable"}
            {route.distanceMeters !== null
              ? ` · ${(route.distanceMeters / 1000).toFixed(1)} km`
              : ""}
          </p>
        ) : null}
      </header>
      {MAPS_KEY && (next || origin) ? (
        <div className="relative h-[48dvh] min-h-[300px] overflow-hidden rounded-[22px] border border-[#DEDFD5] bg-[#EDF0E7]">
          <APIProvider apiKey={MAPS_KEY}>
            <GoogleMap
              defaultCenter={mapCenter}
              defaultZoom={13}
              gestureHandling="greedy"
              mapTypeControl={false}
              streetViewControl={false}
              fullscreenControl={false}
              style={{ width: "100%", height: "100%" }}
            >
              {ordered.map((job, index) => (
                <Marker
                  key={job.id}
                  position={{ lat: job.lat!, lng: job.lng! }}
                  label={String(index + 1)}
                  title={`Stop ${index + 1}: ${job.customerName}`}
                />
              ))}
              {origin ? <Marker position={origin} title="Your current GPS position" /> : null}
              {route ? <CombinedRoadOverlay encodedPolyline={route.encodedPolyline} /> : null}
            </GoogleMap>
          </APIProvider>
        </div>
      ) : (
        <div className="rounded-xl border border-[#d2e0d3] bg-[#eef2ed] p-5 text-sm">
          {MAPS_KEY
            ? "No confirmed routes assigned for this date."
            : "In-app map is not configured. Contact CRM."}
        </div>
      )}
      {fetchError ? (
        <p role="alert" className="text-sm text-red-800">
          {fetchError}
        </p>
      ) : null}
      {gpsError ? (
        <p role="status" className="text-sm text-amber-800">
          {gpsError}
        </p>
      ) : null}
      {routeError ? (
        <p role="status" className="text-sm text-amber-800">
          {routeError}
        </p>
      ) : null}
      {progressError ? (
        <p role="alert" className="text-sm font-semibold text-red-800">
          {progressError}
        </p>
      ) : null}
      {activeTrip ? (
        <p role="status" className="text-xs text-[#176343]">
          {lastShare === "sent"
            ? "En route · Your live location is being shared with CRM while this screen is open."
            : lastShare === "error"
              ? "En route · CRM location update failed; keep this screen open and check your signal."
              : accuracy !== null && accuracy > 150
                ? "En route · Waiting for accurate GPS before sharing with CRM."
                : "En route · Connecting live location to CRM…"}
        </p>
      ) : null}
      {!origin ? (
        <p className="text-xs text-amber-800">
          <LocateFixed size={15} className="mr-1 inline" />
          Allow GPS to calculate your closest driving stop.
        </p>
      ) : null}
      {route?.basis === "schedule_fallback" ? (
        <p className="text-xs text-amber-800">
          Road distances unavailable. Stops are shown by booked time, not nearest-driving order.
        </p>
      ) : null}
      {route?.timingWarnings.map((warning) => (
        <p key={warning} role="alert" className="text-xs font-semibold text-amber-800">
          <AlertTriangle size={14} className="mr-1 inline" /> {warning} Contact CRM to resolve
          schedule conflicts.
        </p>
      ))}
      {pendingStops > 0 ? (
        <p role="status" className="text-xs text-amber-800">
          {pendingStops} more assigned stops are not yet in this bounded route. They remain visible
          in Trips.
        </p>
      ) : null}
      {snapshot.unverified.length ? (
        <p role="alert" className="text-xs text-amber-800">
          {snapshot.unverified.length} confirmed stop(s) have unverified GPS coordinates. CRM must
          correct them.
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => {
            void refresh();
            if (gpsRef.current) void recalc(gpsRef.current, snapshotRef.current.fingerprint);
          }}
          disabled={routing || refreshing}
          className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-[#DEDFD5] bg-[#FFFDF8] px-3 text-sm font-semibold text-[#163A2B] disabled:opacity-50"
        >
          <RefreshCw size={17} /> {routing ? "Routing…" : "Refresh"}
        </button>
        {next && nextAction ? (
          <button
            type="button"
            disabled={pendingProgress || routing}
            onClick={() => advanceTrip(next.id, nextAction.nextStatus)}
            className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-[#163A2B] px-3 text-sm font-semibold text-[#FFFDF8] disabled:opacity-50"
          >
            <Navigation size={17} /> {pendingProgress ? "Updating…" : nextAction.label}
          </button>
        ) : (
          <span className="inline-flex min-h-12 items-center justify-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] px-2 text-xs text-[#6B766E]">
            {next ? "Trip status up to date" : "No next stop"}
          </span>
        )}
      </div>
      <DriverScreenAwakeToggle />
      <section className="rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8] p-4">
        <h2 className="font-display px-1 text-[19px] font-normal text-[#163A2B]">
          Driver stop sequence
        </h2>
        <p className="mt-1 px-1 text-xs text-[#6B766E]">
          {route?.basis === "driving_time"
            ? "Nearest reachable stop first, except imminent booked times."
            : "Confirmed bookings, awaiting road order."}
        </p>
        {ordered.map((job, i) => (
          <Link
            key={job.id}
            href={`/staff/driver/map?bookingId=${encodeURIComponent(job.id)}`}
            className="mt-2.5 flex min-h-16 items-center gap-3 rounded-2xl border border-[#DEDFD5] bg-[#F7F3EB]/60 p-3"
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[#163A2B] font-mono text-sm font-semibold text-[#EEE3CA]">
              {i + 1}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-[#163A2B]">
                {job.customerName}
              </span>
              <span className="block truncate text-xs text-[#6B766E]">
                {job.startTime.slice(0, 5)} · {job.formattedAddress ?? job.area}
              </span>
            </span>
            <MapPin size={16} className="shrink-0 text-[#8F733D]" />
          </Link>
        ))}
        {!ordered.length ? (
          <p className="mt-3 text-sm text-[#68776d]">
            No confirmed trips currently require travel.
          </p>
        ) : null}
      </section>
      <p className="px-1 text-xs leading-5 text-[#66776d]">
        GPS is live while this app screen is active. Road rerouting is limited to meaningful
        movement or changed assignments. Tap Start travel to begin an assigned trip, and Mark
        arrived after reaching the customer. Route lines stay inside CradleHub. The map is a
        driving-route preview, not spoken turn-by-turn guidance.
      </p>
    </main>
  );
}
