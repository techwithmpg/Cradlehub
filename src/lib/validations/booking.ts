import { z } from "zod";
import { getPhilippineMobileNumberError } from "@/lib/bookings/philippine-mobile";

// Accept canonical Postgres UUID/GUID format used by seeded and live records.
// z.string().uuid() is stricter in Zod v4 and can reject some existing IDs.
const uuid = z.guid("Invalid ID");
const phone = z
  .string()
  .min(7, "Phone number too short")
  .max(20, "Phone number too long")
  .regex(/^[0-9+\-\s()]+$/, "Invalid phone number");
const optionalPhone = z.string().max(32, "Phone number too long").optional().or(z.literal(""));

// Only anonymous/public booking submissions require a Philippine mobile contact.
// CRM/manual booking schemas intentionally retain their existing phone policy.
const publicPhone = z
  .string()
  .max(32, "Phone number too long")
  .superRefine((value, ctx) => {
    const error = getPhilippineMobileNumberError(value);
    if (error) ctx.addIssue({ code: "custom", message: error });
  });

// Online booking: today ≤ date ≤ today + 365 days.
// Branch-level max advance rules are enforced in the booking actions.
const onlineBookingDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD")
  .refine((d) => {
    const date = new Date(d + "T00:00:00");
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const max = new Date(today);
    max.setDate(max.getDate() + 365);
    return date >= today && date <= max;
  }, "You can book up to 365 days in advance");

const anyDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD");
const timeStr = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, "Time must be HH:MM");
export const serviceLineRequestSchema = z
  .object({
    serviceId: uuid,
    requestedDurationMinutes: z.number().int().positive().optional(),
    expectedQuoteVersion: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .strict();
export type ServiceLineRequest = z.infer<typeof serviceLineRequestSchema>;
export const PRECISE_HOME_SERVICE_LOCATION_MESSAGE =
  "Please select your address from the Google suggestions so our therapist and driver can find you accurately.";
export const CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE =
  "Please select a valid address from the search results so distance can be calculated.";

const googleAddressComponentSchema = z.object({
  long_name: z.string().max(200),
  short_name: z.string().max(100),
  types: z.array(z.string().max(80)).max(12),
});

function isPreciseHomeServiceLocation(input: {
  homeServicePlaceId?: string;
  homeServiceFormattedAddress?: string;
  homeServiceLat?: number | null;
  homeServiceLng?: number | null;
}): boolean {
  return (
    !!input.homeServicePlaceId?.trim() &&
    !!input.homeServiceFormattedAddress?.trim() &&
    typeof input.homeServiceLat === "number" &&
    Number.isFinite(input.homeServiceLat) &&
    Math.abs(input.homeServiceLat) <= 90 &&
    typeof input.homeServiceLng === "number" &&
    Number.isFinite(input.homeServiceLng) &&
    Math.abs(input.homeServiceLng) <= 180
  );
}

// ── Public online booking ──────────────────────────────────────────────────
export const createOnlineBookingSchema = z
  .object({
    website: z.string().max(0, "Unable to submit this request").optional(),
    branchId: uuid,
    serviceId: uuid,
    requestedDurationMinutes: z.number().int().positive().optional(),
    expectedQuoteVersion: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    staffId: uuid.optional(), // undefined = "any therapist"
    date: onlineBookingDate,
    startTime: timeStr,
    type: z.enum(["online", "home_service"]).default("online"),
    deliveryType: z.enum(["in_spa", "home_service"]).optional(),
    travelBufferMins: z.number().int().min(0).max(240).optional(),
    fullName: z.string().min(2, "Name must be at least 2 characters").max(100),
    phone: publicPhone,
    smsConsentChoice: z.enum(["opt_in", "opt_out"]).optional(),
    promotionalSmsOptIn: z.boolean().optional(),
    email: z.string().email("Invalid email").optional().or(z.literal("")),
    notes: z.string().max(500).optional(),
  })
  .strict();
export type CreateOnlineBookingInput = z.infer<typeof createOnlineBookingSchema>;

// ── Manager walk-in / home service at front desk ───────────────────────────
export const createWalkinBookingSchema = z
  .object({
    serviceId: uuid,
    staffId: uuid, // required — manager picks therapist
    resourceId: uuid.optional().nullable(),
    date: anyDate, // no 30-day limit for front desk
    startTime: timeStr,
    type: z.enum(["walkin", "home_service"]).default("walkin"),
    deliveryType: z.enum(["in_spa", "home_service"]).optional(),
    travelBufferMins: z.number().int().min(0).max(240).optional(),
    fullName: z.string().min(2).max(100),
    phone: optionalPhone,
    email: z.string().email().optional().or(z.literal("")),
    notes: z.string().max(500).optional(),
  })
  .superRefine((data, ctx) => {
    const isHome = data.deliveryType === "home_service" || data.type === "home_service";
    const cleanPhone = (data.phone ?? "").trim();
    if (isHome) {
      if (!cleanPhone) {
        ctx.addIssue({
          code: "custom",
          message: "Enter the customer's phone number for home service.",
          path: ["phone"],
        });
      } else if (cleanPhone.length < 7 || !/^[0-9+\-\s()]+$/.test(cleanPhone)) {
        ctx.addIssue({
          code: "custom",
          message: "Please enter a valid phone number.",
          path: ["phone"],
        });
      }
    } else if (cleanPhone) {
      if (cleanPhone.length < 7 || !/^[0-9+\-\s()]+$/.test(cleanPhone)) {
        ctx.addIssue({
          code: "custom",
          message: "Please enter a valid phone number.",
          path: ["phone"],
        });
      }
    }
  });
export type CreateWalkinBookingInput = z.infer<typeof createWalkinBookingSchema>;

// ── In-house wizard booking (CRM/Manager): multi-service + optional therapist ──
const inhouseBookingFieldsSchema = z
  .object({
    idempotencyKey: uuid.optional(),
    pendingRequestId: uuid.optional(),
    pendingRequestRevision: z.number().int().positive().max(2147483646).optional(),
    confirmAttendeeIds: z.array(uuid).min(1).optional(),
    rebookedFromBookingId: uuid.optional(),
    rebookedRecipientName: z.string().trim().min(1).max(100).optional(),
    branchId: uuid.optional(), // defaults to operator's branch when omitted
    customerId: uuid.optional(),
    serviceIds: z.array(uuid).min(1, "Select a service."),
    serviceLines: z.array(serviceLineRequestSchema).optional(),
    bookingFor: z.enum(["me", "me_and_others", "someone_else"]).optional(),
    attendees: z
      .array(
        z
          .object({
            id: uuid,
            name: z.string().trim().min(2, "Enter each guest's name.").max(100),
            isOrganizer: z.boolean(),
            serviceIds: z.array(uuid).min(1, "Select a service for each guest."),
            serviceLines: z.array(serviceLineRequestSchema).optional(),
            staffId: uuid.optional(),
            resourceId: uuid.optional(),
            resourceBedId: uuid.optional().nullable(),
            startTime: timeStr.optional(),
          })
          .strict()
      )
      .min(1)
      .optional(),
    staffId: uuid.optional(), // undefined = auto-assign by seniority
    customerRequestedTherapist: z.boolean().optional(),
    resourceId: uuid.optional().nullable(),
    resourceBedId: uuid.optional().nullable(),
    date: anyDate,
    startTime: timeStr,
    type: z.enum(["walkin", "home_service"]).default("walkin"),
    deliveryType: z.enum(["in_spa", "home_service"]).optional(),
    crmBookingMode: z.enum(["walkin", "phone", "home_service", "standard_future"]).optional(),
    markArrived: z.boolean().optional(),
    allowPastStartTime: z.boolean().optional(),
    travelBufferMins: z.number().int().min(0).max(240).optional(),
    fullName: z.string().min(2, "Name must be at least 2 characters").max(100),
    phone: optionalPhone,
    smsConsentChoice: z.enum(["opt_in", "opt_out"]).optional(),
    promotionalSmsOptIn: z.boolean().optional(),
    email: z.string().email("Invalid email").optional().or(z.literal("")),
    notes: z.string().max(500).optional(),
    // Home service address (required when type=home_service, validated in action)
    homeServiceAddress: z.string().max(500).optional(),
    homeServiceAddressDetails: z.string().max(300).optional(),
    homeServiceBarangay: z.string().max(100).optional(),
    homeServiceCity: z.string().max(100).optional(),
    homeServiceLandmark: z.string().max(200).optional(),
    homeServiceParkingNotes: z.string().max(300).optional(),
    homeServiceCustomerNotes: z.string().max(500).optional(),
    homeServiceAccessNote: z.string().max(300).optional(),
    homeServiceZone: z.string().max(50).optional(),
    // Captured client-side by Places Autocomplete — skip server geocoding when present
    homeServiceLat: z.number().optional().nullable(),
    homeServiceLng: z.number().optional().nullable(),
    homeServicePlaceId: z.string().max(300).optional(),
    homeServiceFormattedAddress: z.string().max(500).optional(),
    homeServiceAddressComponents: z.array(googleAddressComponentSchema).max(24).optional(),
    homeServiceMapUrl: z.string().url().max(1000).optional(),
    // Optional, explicitly authorized full advance payment at booking creation.
    paymentReceived: z.boolean().optional(),
    driverId: uuid.optional().nullable(),
    driverArrangement: z.enum(["automatic", "manual", "later"]).optional(),
    paymentMethod: z
      .enum(["cash", "gcash", "maya", "card", "other"], {
        message: "Please select a payment method.",
      })
      .optional(),
    paymentReference: z.string().max(100).optional(),
    paymentNote: z.string().max(500).optional(),
    financialAccountId: uuid.optional(),
    payments: z
      .array(
        z.object({
          amount: z.number().positive().multipleOf(0.01),
          paymentMethod: z.enum(["cash", "gcash", "maya", "card", "bank_transfer"]),
          financialAccountId: uuid.optional(),
          externalReference: z.string().max(100).optional(),
        })
      )
      .min(1)
      .optional(),
  })
  .strict();

function validateInhouseBookingInput(
  data: z.infer<typeof inhouseBookingFieldsSchema>,
  ctx: z.RefinementCtx,
  requireConfirmedArrangement: boolean
) {
  if (requireConfirmedArrangement && data.customerRequestedTherapist && !data.staffId) {
    ctx.addIssue({
      code: "custom",
      message: "Select a therapist requested by the customer.",
      path: ["staffId"],
    });
  }
  if (requireConfirmedArrangement && data.driverArrangement === "manual" && !data.driverId) {
    ctx.addIssue({code:"custom",message:"Select the requested driver or use Automatic / arrange later.",path:["driverId"]});
  }
  if (data.attendees) {
    if (data.confirmAttendeeIds && (!data.pendingRequestId || new Set(data.confirmAttendeeIds).size !== data.confirmAttendeeIds.length ||
      data.confirmAttendeeIds.some((id) => !data.attendees?.some((guest) => guest.id===id)))) {
      ctx.addIssue({code:"custom",message:"Confirm an explicit selection of saved, unconfirmed guests.",path:["confirmAttendeeIds"]});
    }
    for (const [index, attendee] of data.attendees.entries()) {
      if (attendee.startTime && attendee.startTime < data.startTime) {
        ctx.addIssue({
          code: "custom",
          message: "Guest start time cannot be earlier than the group's requested start.",
          path: ["attendees", index, "startTime"],
        });
      }
    }
    const attendeeIds = data.attendees.map((attendee) => attendee.id);
    if (new Set(attendeeIds).size !== attendeeIds.length) {
      ctx.addIssue({
        code: "custom",
        message: "Each guest must have a distinct ID.",
        path: ["attendees"],
      });
    }
    if (
      data.attendees.filter((attendee) => attendee.isOrganizer).length !== 1 ||
      !data.attendees[0]?.isOrganizer
    ) {
      ctx.addIssue({
        code: "custom",
        message: "The first guest must be the organizer.",
        path: ["attendees"],
      });
    }
    if (data.attendees[0]?.name.toLocaleLowerCase() !== data.fullName.trim().toLocaleLowerCase()) {
      ctx.addIssue({
        code: "custom",
        message: "The organizer name must match the customer.",
        path: ["attendees", 0, "name"],
      });
    }
    const union = new Set(data.attendees.flatMap((attendee) => attendee.serviceIds));
    if (
      union.size !== new Set(data.serviceIds).size ||
      [...union].some((id) => !data.serviceIds.includes(id))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Guest services must match the selected services.",
        path: ["serviceIds"],
      });
    }
    if (data.attendees.length > 1 && data.bookingFor !== "me_and_others") {
      ctx.addIssue({
        code: "custom",
        message: "Choose booking for me and others when adding guests.",
        path: ["bookingFor"],
      });
    }
    if (
      data.bookingFor === "me_and_others" &&
      (!data.attendees[0]?.isOrganizer ||
        data.attendees.slice(1).some((attendee) => attendee.isOrganizer))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "The first guest must be the organizer.",
        path: ["attendees"],
      });
    }
    if (
      data.bookingFor === "me_and_others" &&
      data.attendees[0]?.name.toLocaleLowerCase() !== data.fullName.trim().toLocaleLowerCase()
    ) {
      ctx.addIssue({
        code: "custom",
        message: "The organizer name must match the customer.",
        path: ["attendees", 0, "name"],
      });
    }
  }
  const deliveryType =
    data.deliveryType ?? (data.type === "home_service" ? "home_service" : "in_spa");
  const isHomeService = deliveryType === "home_service";
  const isFutureOrHome =
    isHomeService || data.crmBookingMode === "phone" || data.crmBookingMode === "standard_future";
  const cleanPhone = (data.phone ?? "").trim();

  if (isFutureOrHome) {
    if (!cleanPhone) {
      ctx.addIssue({
        code: "custom",
        message: isHomeService
          ? "Enter the customer's phone number for home service."
          : "Enter the customer's phone number for future bookings.",
        path: ["phone"],
      });
    } else if (cleanPhone.length < 7 || !/^[0-9+\-\s()]+$/.test(cleanPhone)) {
      ctx.addIssue({
        code: "custom",
        message: "Please enter a valid phone number (at least 7 digits).",
        path: ["phone"],
      });
    }
  } else if (cleanPhone) {
    if (cleanPhone.length < 7 || !/^[0-9+\-\s()]+$/.test(cleanPhone)) {
      ctx.addIssue({
        code: "custom",
        message: "Please enter a valid phone number (at least 7 digits).",
        path: ["phone"],
      });
    }
  }

  if (deliveryType !== "home_service" && data.driverId) {
    ctx.addIssue({
      code: "custom",
      message: "Driver assignment is only available for home-service bookings.",
      path: ["driverId"],
    });
  }

  if (
    requireConfirmedArrangement &&
    deliveryType === "home_service" &&
    !isPreciseHomeServiceLocation(data)
  ) {
    ctx.addIssue({
      code: "custom",
      message: CRM_PRECISE_HOME_SERVICE_LOCATION_MESSAGE,
      path: ["homeServicePlaceId"],
    });
  }

  if (
    !requireConfirmedArrangement &&
    isHomeService &&
    !data.homeServiceAddress?.trim() &&
    !data.homeServiceFormattedAddress?.trim()
  ) {
    ctx.addIssue({
      code: "custom",
      message: "Enter the Home Service address.",
      path: ["homeServiceAddress"],
    });
  }
  if (
    requireConfirmedArrangement &&
    Boolean(data.pendingRequestId) !== Boolean(data.pendingRequestRevision)
  ) {
    ctx.addIssue({
      code: "custom",
      message: "Reopen the saved customer request before confirming.",
      path: ["pendingRequestId"],
    });
  }
  const paymentReceived = requireConfirmedArrangement && (data.paymentReceived ?? false);
  if (paymentReceived && !data.paymentMethod) {
    ctx.addIssue({
      code: "custom",
      message: "Please select a payment method.",
      path: ["paymentMethod"],
    });
  }
  if (paymentReceived && !data.idempotencyKey) {
    ctx.addIssue({
      code: "custom",
      message: "A stable booking request key is required when payment is collected.",
      path: ["idempotencyKey"],
    });
  }
}

export const createInhouseBookingMultiSchema = inhouseBookingFieldsSchema.superRefine((data, ctx) =>
  validateInhouseBookingInput(data, ctx, true)
);
export const pendingCrmBookingInputSchema = inhouseBookingFieldsSchema.superRefine((data, ctx) =>
  validateInhouseBookingInput(data, ctx, false)
);
export type CreateInhouseBookingMultiInput = z.infer<typeof createInhouseBookingMultiSchema>;

// ── Manager edit any booking field ────────────────────────────────────────
export const editBookingSchema = z
  .object({
    bookingId: uuid,
    serviceId: uuid.optional(),
    staffId: uuid.optional(),
    resourceId: uuid.optional().nullable(),
    date: anyDate.optional(),
    startTime: timeStr.optional(),
    type: z.enum(["online", "walkin", "home_service"]).optional(),
    deliveryType: z.enum(["in_spa", "home_service"]).optional(),
    travelBufferMins: z.number().int().min(0).max(240).optional(),
    notes: z.string().max(500).optional(),
  })
  .refine(
    (d) => Object.keys(d).length > 1, // must change at least one field
    "At least one field must be updated"
  );
export type EditBookingInput = z.infer<typeof editBookingSchema>;

// ── Status transition ─────────────────────────────────────────────────────
export const updateBookingStatusSchema = z.object({
  bookingId: uuid,
  status: z.enum(["confirmed", "in_progress", "completed", "cancelled", "no_show"]),
  notes: z.string().max(500).optional(),
});
export type UpdateBookingStatusInput = z.infer<typeof updateBookingStatusSchema>;

// ── Home-service address fields (shared by public + inhouse) ─────────────────
export const HOME_SERVICE_ZONES = [
  "central_bacolod",
  "north_bacolod_talisay",
  "south_bacolod_alijis",
  "east_bacolod",
  "outside_bacolod",
  "unknown",
] as const;
export type HomeServiceZone = (typeof HOME_SERVICE_ZONES)[number];

export const homeServiceAddressSchema = z.object({
  homeServiceAddress: z.string().min(5, "Full address is required").max(500),
  homeServiceBarangay: z.string().min(2, "Barangay is required").max(100),
  homeServiceCity: z.string().min(2, "City is required").max(100),
  homeServiceLandmark: z.string().max(200).optional(),
  homeServiceParkingNotes: z.string().max(300).optional(),
  homeServiceZone: z.string().max(50).optional(),
});
export type HomeServiceAddressInput = z.infer<typeof homeServiceAddressSchema>;

// ── Attendee input for multi-guest booking orders ───────────────────────────
export const bookingAttendeeInputSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().trim().min(2, "Enter each guest's name.").max(100),
  isOrganizer: z.boolean().optional(),
  serviceIds: z.array(uuid).min(1, "Select at least one service"),
  serviceLines: z.array(serviceLineRequestSchema).optional(),
  notes: z.string().max(500).optional(),
});
export type BookingAttendeeInput = z.infer<typeof bookingAttendeeInputSchema>;

// ── Multi-service public online booking ───────────────────────────────────────
export const createOnlineBookingMultiSchema = z
  .object({
    website: z.string().max(0, "Unable to submit this request").optional(),
    branchId: uuid,
    serviceIds: z.array(uuid).min(1, "Select at least one service"),
    serviceLines: z.array(serviceLineRequestSchema).optional(),
    staffId: uuid.optional(),
    idempotencyKey: z.string().uuid("Invalid idempotency key").optional(),
    date: onlineBookingDate,
    startTime: timeStr,
    type: z.enum(["online", "home_service"]).default("online"),
    deliveryType: z.enum(["in_spa", "home_service"]).optional(),
    travelBufferMins: z.number().int().min(0).max(240).optional(),
    bookingFor: z.enum(["me", "me_and_others", "someone_else"]).optional(),
    recipientName: z.string().max(100).optional(),
    attendees: z.array(bookingAttendeeInputSchema).min(1).optional(),
    paymentChoice: z.enum(["pay_later", "pay_now"]).optional(),
    fullName: z.string().min(2, "Name must be at least 2 characters").max(100),
    phone: publicPhone,
    smsConsentChoice: z.enum(["opt_in", "opt_out"]).optional(),
    promotionalSmsOptIn: z.boolean().optional(),
    email: z.string().email("Invalid email").optional().or(z.literal("")),
    notes: z.string().max(500).optional(),
    // Home service address (required when type=home_service, validated in action)
    homeServiceAddress: z.string().max(500).optional(),
    homeServiceAddressDetails: z.string().max(300).optional(),
    homeServiceBarangay: z.string().max(100).optional(),
    homeServiceCity: z.string().max(100).optional(),
    homeServiceLandmark: z.string().max(200).optional(),
    homeServiceParkingNotes: z.string().max(300).optional(),
    homeServiceCustomerNotes: z.string().max(500).optional(),
    homeServiceZone: z.string().max(50).optional(),
    // Captured client-side by Places Autocomplete — skip server geocoding when present
    homeServiceLat: z.number().optional().nullable(),
    homeServiceLng: z.number().optional().nullable(),
    homeServicePlaceId: z.string().max(300).optional(),
    homeServiceFormattedAddress: z.string().max(500).optional(),
    homeServiceAddressComponents: z.array(googleAddressComponentSchema).max(24).optional(),
    homeServiceMapUrl: z.string().url().max(1000).optional(),
    dryRun: z.boolean().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.attendees) {
      const ids = data.attendees.map((attendee) => attendee.id);
      if (new Set(ids).size !== ids.length) {
        ctx.addIssue({
          code: "custom",
          message: "Each guest must have a distinct ID.",
          path: ["attendees"],
        });
      }
      const selected = new Set(data.attendees.flatMap((attendee) => attendee.serviceIds));
      if (
        selected.size !== new Set(data.serviceIds).size ||
        [...selected].some((id) => !data.serviceIds.includes(id))
      ) {
        ctx.addIssue({
          code: "custom",
          message: "Guest services must match the selected services.",
          path: ["serviceIds"],
        });
      }
      if (data.attendees.length > 1 && data.bookingFor !== "me_and_others") {
        ctx.addIssue({
          code: "custom",
          message: "Choose booking for me and others when adding guests.",
          path: ["bookingFor"],
        });
      }
    }
    const deliveryType =
      data.deliveryType ?? (data.type === "home_service" ? "home_service" : "in_spa");

    if (deliveryType !== "home_service") return;

    if (!isPreciseHomeServiceLocation(data)) {
      ctx.addIssue({
        code: "custom",
        message: PRECISE_HOME_SERVICE_LOCATION_MESSAGE,
        path: ["homeServicePlaceId"],
      });
    }
  });
export type CreateOnlineBookingMultiInput = z.infer<typeof createOnlineBookingMultiSchema>;

// ── Availability query ────────────────────────────────────────────────────
export const getAvailableSlotsSchema = z.object({
  branchId: uuid,
  serviceId: uuid,
  staffId: uuid.optional(),
  date: anyDate,
  requestedDurationMinutes: z.coerce.number().int().positive().optional(),
});
export type GetAvailableSlotsInput = z.infer<typeof getAvailableSlotsSchema>;

// ── Payment constants ─────────────────────────────────────────────────────
export const PAYMENT_METHODS = [
  "cash",
  "gcash",
  "maya",
  "card",
  "bank_transfer",
  "pay_on_site",
  "other",
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = ["unpaid", "pending", "paid", "refunded"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: "Cash",
  gcash: "GCash",
  maya: "Maya",
  card: "Card",
  bank_transfer: "Bank Transfer",
  pay_on_site: "Pay on Site",
  other: "Other",
};

// ── CRM confirm pending-payment booking ───────────────────────────────────
const bookingTenderSchema = z.object({
  amount: z.number().positive(),
  paymentMethod: z.enum(["cash", "gcash", "maya", "card", "bank_transfer"]),
  financialAccountId: uuid.optional(),
  externalReference: z.string().max(100).optional(),
});

const canonicalPaymentOptions = {
  financialAccountId: uuid.optional(),
  payments: z.array(bookingTenderSchema).min(1).optional(),
  idempotencyKey: z.string().trim().min(1).max(255).optional(),
  businessDate: anyDate.optional(),
};

export const confirmBookingPaymentSchema = z.object({
  bookingId: uuid,
  paymentMethod: z.enum(["cash", "gcash", "maya", "card", "bank_transfer", "other"]),
  paymentReference: z.string().max(100).optional(),
  amountPaid: z.number().min(0).optional(),
  note: z.string().max(500).optional(),
  ...canonicalPaymentOptions,
});
export type ConfirmBookingPaymentInput = z.infer<typeof confirmBookingPaymentSchema>;

// ── Update booking payment ────────────────────────────────────────────────
export const updateBookingPaymentSchema = z.object({
  bookingId: uuid,
  paymentMethod: z.enum(PAYMENT_METHODS),
  paymentStatus: z.enum(PAYMENT_STATUSES),
  amountPaid: z.number().min(0, "Amount cannot be negative"),
  paymentReference: z.string().max(100).optional(),
  paymentPurpose: z.enum(["final_settlement", "deposit", "advance", "partial"]).optional(),
  reason: z.string().max(500).optional(),
  ...canonicalPaymentOptions,
});
export type UpdateBookingPaymentInput = z.infer<typeof updateBookingPaymentSchema>;
