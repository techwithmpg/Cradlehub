export type BookingResourceBed = {
  id: string;
  bedNumber: number;
};

/**
 * VIP rooms are booked as whole private suites rather than individual beds.
 */
export function isVipRoomName(name: string | null | undefined): boolean {
  return /\bvip\b/i.test((name ?? "").trim());
}

/**
 * Only non-VIP rooms with multiple beds expose individual bed picks.
 */
export function supportsPerBedSelection(resource: {
  name?: string | null;
  capacity?: number | null;
  beds?: BookingResourceBed[];
}): boolean {
  if (isVipRoomName(resource.name)) return false;
  return (resource.beds?.length ?? 0) > 1;
}

export function encodeRoomBedValue(resourceId: string, resourceBedId?: string | null): string {
  if (!resourceId) return "";
  return resourceBedId ? `${resourceId}:${resourceBedId}` : resourceId;
}

export function decodeRoomBedValue(value: string): {
  resourceId: string;
  resourceBedId: string;
} {
  if (!value) return { resourceId: "", resourceBedId: "" };
  const sep = value.indexOf(":");
  if (sep === -1) return { resourceId: value, resourceBedId: "" };
  return {
    resourceId: value.slice(0, sep),
    resourceBedId: value.slice(sep + 1),
  };
}
