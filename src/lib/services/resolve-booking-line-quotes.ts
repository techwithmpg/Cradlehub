import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { validateBranchServiceEligibility } from "@/lib/services/service-catalog";
import type { ServiceLineRequest } from "@/lib/validations/booking";
import type { ServiceDeliveryMode } from "./service-types";
import { quoteVersionFor } from "./resolve-service-line-quote";
import {
  calculateServiceLineQuote,
  ServiceLineQuoteError,
  type ServiceLineQuote,
} from "./service-line-quote";

export type BookingLineQuoteAttendee = {
  serviceIds: string[];
  serviceLines?: ServiceLineRequest[];
};

function assertAlignedLines(input: BookingLineQuoteAttendee) {
  if (input.serviceLines && (
    input.serviceLines.length !== input.serviceIds.length ||
    input.serviceLines.some((line, index) => line.serviceId !== input.serviceIds[index])
  )) throw new ServiceLineQuoteError("INVALID_SERVICE_DURATION");
}

/**
 * Resolves every attendee from one authoritative catalog snapshot. Repeated
 * services share database reads, while duration and quote-version checks remain
 * independent for each ordered line.
 */
export async function resolveBookingLineQuotesForAttendees(input: {
  branchId: string;
  attendees: BookingLineQuoteAttendee[];
  audience: "public" | "crm";
  deliveryMode: Exclude<ServiceDeliveryMode, "any">;
}): Promise<ServiceLineQuote[][]> {
  for (const attendee of input.attendees) assertAlignedLines(attendee);
  const serviceIds = [...new Set(input.attendees.flatMap((attendee) => attendee.serviceIds))];
  if (serviceIds.length === 0) return input.attendees.map(() => []);

  const eligibility = await validateBranchServiceEligibility({
    branchId: input.branchId,
    serviceIds,
    audience: input.audience,
    deliveryMode: input.deliveryMode,
    useAdminClient: true,
  });
  if (!eligibility.ok) throw new ServiceLineQuoteError("SERVICE_INELIGIBLE");

  const admin = createAdminClient();
  const [serviceResult, branchResult] = await Promise.all([
    admin.from("services")
      .select("id, duration_policy, duration_minutes, price, extension_increment_minutes, extension_price, maximum_duration_minutes")
      .in("id", serviceIds),
    admin.from("branch_services")
      .select("service_id, custom_duration_minutes, custom_price")
      .eq("branch_id", input.branchId)
      .in("service_id", serviceIds)
      .eq("is_active", true),
  ]);
  if (serviceResult.error || branchResult.error || !serviceResult.data || !branchResult.data) {
    throw new ServiceLineQuoteError("SERVICE_DURATION_CONFIGURATION_INVALID");
  }

  const services = new Map<string, (typeof serviceResult.data)[number]>();
  const branches = new Map<string, (typeof branchResult.data)[number]>();
  for (const service of serviceResult.data) {
    if (services.has(service.id)) {
      throw new ServiceLineQuoteError("SERVICE_DURATION_CONFIGURATION_INVALID");
    }
    services.set(service.id, service);
  }
  for (const branch of branchResult.data) {
    if (branches.has(branch.service_id)) {
      throw new ServiceLineQuoteError("SERVICE_DURATION_CONFIGURATION_INVALID");
    }
    branches.set(branch.service_id, branch);
  }
  if (serviceIds.some((serviceId) => !services.has(serviceId) || !branches.has(serviceId))) {
    throw new ServiceLineQuoteError("SERVICE_DURATION_CONFIGURATION_INVALID");
  }

  return input.attendees.map((attendee) => attendee.serviceIds.map((serviceId, index) => {
    const service = services.get(serviceId)!;
    const branch = branches.get(serviceId)!;
    const line = attendee.serviceLines?.[index];
    const calculated = calculateServiceLineQuote({
      service,
      branch,
      requestedDurationMinutes: line?.requestedDurationMinutes,
    });
    const quote = { ...calculated, quoteVersion: quoteVersionFor(input.branchId, calculated) };
    if (line?.expectedQuoteVersion && line.expectedQuoteVersion !== quote.quoteVersion) {
      throw new ServiceLineQuoteError("SERVICE_QUOTE_CHANGED");
    }
    return quote;
  }));
}

/** Aligns one guest's line requests to the existing ordered serviceIds contract. */
export async function resolveBookingLineQuotes(input: BookingLineQuoteAttendee & {
  branchId: string;
  audience: "public" | "crm";
  deliveryMode: Exclude<ServiceDeliveryMode, "any">;
}): Promise<ServiceLineQuote[]> {
  const [quotes] = await resolveBookingLineQuotesForAttendees({
    branchId: input.branchId,
    attendees: [{ serviceIds: input.serviceIds, serviceLines: input.serviceLines }],
    audience: input.audience,
    deliveryMode: input.deliveryMode,
  });
  return quotes ?? [];
}
