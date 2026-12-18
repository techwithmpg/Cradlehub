import { z } from "zod";
import { pendingCrmBookingInputSchema } from "@/lib/validations/booking";
import { parseBookingTime } from "@/lib/bookings/booking-clock-time";

export const pendingDependencySchema = z.enum([
  "therapist",
  "room",
  "driver",
  "time",
  "arrangement",
]);
export type PendingBookingDependency = z.infer<typeof pendingDependencySchema>;

export const savePendingBookingRequestSchema = z
  .object({
    requestId: z.guid(),
    expectedRevision: z.number().int().min(0).max(2147483646),
    input: z.unknown(),
    dependencies: z.array(pendingDependencySchema).max(5).default(["arrangement"]),
  })
  .strict();

export const pendingBookingIdentitySchema = z
  .object({
    requestId: z.guid(),
    expectedRevision: z.number().int().positive().max(2147483646),
  })
  .strict();

export type PendingBookingInput = z.infer<typeof pendingCrmBookingInputSchema>;
export type PendingBookingRequest = {
  id: string;
  branchId: string;
  revision: number;
  status: "pending" | "confirmed" | "cancelled";
  input: PendingBookingInput;
  dependencies: PendingBookingDependency[];
  updatedAt: string;
  confirmedOrderId: string | null;
  confirmedAttendeeIds?: string[];
};

// A saved request is never a receipt, a payment command or an arrival event.
const confirmationOnlyFields = [
  "idempotencyKey",
  "pendingRequestId",
  "pendingRequestRevision",
  "confirmAttendeeIds",
  "paymentReceived",
  "paymentMethod",
  "paymentReference",
  "paymentNote",
  "financialAccountId",
  "payments",
  "markArrived",
] as const;

export function parsePendingBookingInput(raw: unknown, branchId: string) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return pendingCrmBookingInputSchema.safeParse(raw);
  }
  const input = { ...raw } as Record<string, unknown>;
  for (const key of confirmationOnlyFields) delete input[key];
  const parsedTime = typeof input.startTime === "string" ? parseBookingTime(input.startTime) : null;
  if (parsedTime?.ok) input.startTime = parsedTime.value.canonicalTime;
  input.branchId = branchId;
  input.paymentReceived = false;
  input.markArrived = false;
  return pendingCrmBookingInputSchema.safeParse(input);
}

export function pendingRequestErrorMessage(code: string): string {
  if (/REQUEST_CONFIRMED_GUEST_IMMUTABLE/.test(code)) return "Already booked guests must be revised through their existing booking. Reopen the request to arrange only the remaining guests.";
  if (/REQUEST_PARTIAL_SELECTION_INVALID/.test(code)) return "Reopen the request and select only guests who have not already been booked.";
  if (/REQUEST_REVISION_CONFLICT/.test(code)) {
    return "Another staff member changed this request. Reopen it to review the latest version.";
  }
  if (/REQUEST_ALREADY_CONFIRMED/.test(code)) {
    return "This request has already been confirmed. Open the existing booking before continuing.";
  }
  if (/REQUEST_CANCELLED/.test(code)) return "This customer request has been cancelled.";
  if (/42P01|42883|PGRST202|PGRST205/.test(code)) {
    return "Saving customer requests is not available yet. Keep this form open and contact support.";
  }
  return "The request was not confirmed as saved. Keep your details and retry with the same request.";
}
