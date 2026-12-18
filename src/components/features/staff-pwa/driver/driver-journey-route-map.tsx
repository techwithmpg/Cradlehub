"use client";

import { useEffect, useRef, useState } from "react";
import { APIProvider, Map as GoogleMap, Marker, useMap, useMapsLibrary } from "@vis.gl/react-google-maps";

const MAPS_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_BROWSER_KEY ?? "";

type LatLng = { lat: number; lng: number };
export type DriverJourneyRouteLoader = (input: {
  bookingId: string;
  originLat: number;
  originLng: number;
}) => Promise<
  | { ok: true; encodedPolyline: string; durationSeconds: number | null; distanceMeters: number | null }
  | { ok: false; message: string }
>;

function RoutePolyline({ encodedPolyline }: { encodedPolyline: string }) {
  const map = useMap();
  const geometry = useMapsLibrary("geometry");

  useEffect(() => {
    if (!map || !geometry || !encodedPolyline) return;
    let path: google.maps.LatLng[];
    try {
      path = geometry.encoding.decodePath(encodedPolyline);
    } catch {
      return;
    }
    if (!path.length) return;
    const line = new google.maps.Polyline({
      map,
      path,
      strokeColor: "#146c47",
      strokeOpacity: 0.95,
      strokeWeight: 5,
    });
    const bounds = new google.maps.LatLngBounds();
    path.forEach((point) => bounds.extend(point));
    map.fitBounds(bounds, 48);
    return () => line.setMap(null);
  }, [encodedPolyline, geometry, map]);

  return null;
}

/**
 * Compact Web PWA route preview & live guidance overlay for active unified journeys.
 * Uses only the single live GPS coordinate shared by the parent tracker (zero duplicate watchers)
 * and renders nothing when hosted inside the native Android navigation shell.
 */
export function DriverJourneyRouteMap({
  bookingId,
  destination,
  position,
  loadRoute,
}: {
  bookingId: string;
  destination: LatLng;
  position: LatLng | null;
  loadRoute?: DriverJourneyRouteLoader;
}) {
  const [route, setRoute] = useState<{
    encodedPolyline: string;
    durationSeconds: number | null;
  } | null>(null);
  const lastRequestedKeyRef = useRef<string | null>(null);

  const isNativeAndroid =
    typeof navigator !== "undefined" && navigator.userAgent.includes("CradleHubDriverAndroid/");

  const requestKey = position ? `${bookingId}:${destination.lat.toFixed(4)},${destination.lng.toFixed(4)}` : null;

  useEffect(() => {
    if (isNativeAndroid || !loadRoute || !position || !requestKey || lastRequestedKeyRef.current === requestKey) return;
    let cancelled = false;
    lastRequestedKeyRef.current = requestKey;
    void loadRoute({
      bookingId,
      originLat: position.lat,
      originLng: position.lng,
    })
      .then((res) => {
        if (!cancelled && res.ok) {
          setRoute({ encodedPolyline: res.encodedPolyline, durationSeconds: res.durationSeconds });
        }
      })
      .catch(() => {
        // Non-blocking: driver can continue acting cleanly if Directions API fails.
      });
    return () => {
      cancelled = true;
    };
  }, [bookingId, isNativeAndroid, loadRoute, position, requestKey]);

  if (isNativeAndroid) return null;

  const etaMinutes = route?.durationSeconds != null ? Math.ceil(route.durationSeconds / 60) : null;

  if (!MAPS_KEY) {
    return (
      <div className="mb-3 rounded-[18px] border border-[#DEDFD5] bg-[#EDF0E7] p-4 text-xs text-[#163A2B]">
        Destination coordinates saved. Live GPS tracking updates CRM automatically.
      </div>
    );
  }

  return (
    <div className="relative mb-3 h-[36dvh] min-h-[220px] overflow-hidden rounded-[18px] border border-[#DEDFD5] bg-[#EDF0E7]">
      <APIProvider apiKey={MAPS_KEY}>
        <GoogleMap
          defaultCenter={destination}
          defaultZoom={13}
          gestureHandling="greedy"
          mapTypeControl={false}
          streetViewControl={false}
          fullscreenControl={false}
          style={{ width: "100%", height: "100%" }}
        >
          <Marker position={destination} title="Destination" />
          {position ? <Marker position={position} title="Your position" /> : null}
          {route ? <RoutePolyline encodedPolyline={route.encodedPolyline} /> : null}
        </GoogleMap>
      </APIProvider>
      {etaMinutes !== null ? (
        <div className="absolute bottom-3 left-3 rounded-full border border-[#DEDFD5] bg-[#FFFDF8] px-3.5 py-1.5 font-mono text-xs font-semibold text-[#163A2B]">
          Estimated drive: {etaMinutes} min
        </div>
      ) : null}
    </div>
  );
}
