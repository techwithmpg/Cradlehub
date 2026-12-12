import { z } from "zod";

export const bookingBedOptionSchema = z.object({
  resourceId: z.guid(),
  bedId: z.guid(),
  bedNumber: z.number().int().positive(),
  isCurrent: z.boolean(),
  available: z.boolean(),
  reason: z.string().nullable(),
});

export const bookingBedOptionsSchema =
  z.array(bookingBedOptionSchema).superRefine((beds, ctx) => {
    const ids = new Set<string>();
    const slots = new Set<string>();

    for (const bed of beds) {
      const slot = bed.resourceId + ":" + bed.bedNumber;

      if (ids.has(bed.bedId) || slots.has(slot)) {
        ctx.addIssue({
          code: "custom",
          message: "Duplicate bed identity.",
        });
      }

      ids.add(bed.bedId);
      slots.add(slot);
    }

    if (beds.filter(bed => bed.isCurrent).length > 1) {
      ctx.addIssue({
        code: "custom",
        message: "Conflicting current bed assignments.",
      });
    }
  });

export type BookingBedOption =
  z.infer<typeof bookingBedOptionSchema>;

type RoomWithBeds = {
  id: string;
  beds?: readonly BookingBedOption[];
};

export function pickInitialBed(
  rooms: readonly RoomWithBeds[],
  currentResourceId?: string | null,
  recommendedResourceId?: string | null
): BookingBedOption | null {
  const current = rooms
    .flatMap(room => room.beds ?? [])
    .find(bed => bed.isCurrent);

  if (current) return current;

  const roomId = currentResourceId ?? recommendedResourceId;

  return rooms
    .find(room => room.id === roomId)
    ?.beds?.find(bed => bed.available) ?? null;
}

export function bedStatusLabel(bed: BookingBedOption): string {
  if (bed.isCurrent && bed.available) return "Current bed";
  if (bed.available) return "Available";

  switch (bed.reason) {
    case "reserved":
      return "Reserved";
    case "legacy_assignment_unknown":
      return "Bed assignment needs verification";
    case "cleaning":
      return "Cleaning";
    case "not_compatible":
      return "Not compatible";
    case "room_unavailable":
      return "Room unavailable";
    default:
      return "Availability not verified";
  }
}
