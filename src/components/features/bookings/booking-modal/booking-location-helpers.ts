import type { PlaceSelectResult } from "@/components/public/places-autocomplete";
import {
  getBarangayFromGooglePlace,
  getCityFromGooglePlace,
} from "@/lib/location/google-address-components";

/**
 * Extracts normalized Philippine barangay and city labels from a Google Places selection.
 */
export function getPlacesComponentsForResult(result: PlaceSelectResult): {
  barangay: string;
  city: string;
} {
  return {
    barangay: getBarangayFromGooglePlace(result),
    city: getCityFromGooglePlace(result),
  };
}

/**
 * Builds an inspectable Google Maps preview URL for a pinned home-service address or coordinates.
 */
export function buildHomeServiceMapHref(params: {
  address: string;
  lat: number | null;
  lng: number | null;
}): string | null {
  if (
    typeof params.lat === "number" &&
    Number.isFinite(params.lat) &&
    typeof params.lng === "number" &&
    Number.isFinite(params.lng)
  ) {
    return `https://www.google.com/maps/search/?api=1&query=${params.lat},${params.lng}`;
  }
  const trimmed = params.address.trim();
  if (!trimmed) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(trimmed)}`;
}
