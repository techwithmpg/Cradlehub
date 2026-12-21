import { isServiceRoomEligibilityEnabled } from "@/lib/engine/service-resource-eligibility";
import "server-only";

import { getBranchBookingRulesOrDefault } from "@/lib/queries/branch-booking-rules";
import { getBranchBusinessDate } from "@/lib/engine/slot-time";
import { getActiveAssistanceAssignmentsForBranchDate } from "@/lib/staff/interbranch-assistance-eligibility";
import { getBranchServiceCatalog } from "@/lib/services/service-catalog";
import { canActAsBookingServiceProvider } from "@/lib/staff/service-providers";
import { isVipRoomName, type BookingResourceBed } from "@/lib/bookings/booking-room-beds";
import { createAdminClient } from "@/lib/supabase/admin";
import { calculateServiceLineQuote } from "@/lib/services/service-line-quote";
import { quoteVersionFor } from "@/lib/services/resolve-service-line-quote";
import type {
  BookingCustomerOption,
  BookingResourceOption,
  BookingServiceOption,
  BookingStaffOption,
} from "@/components/features/bookings/booking-modal/booking-modal-types";

type ServiceRelation =
  | {
      id?: string;
      name?: string;
      description?: string | null;
      image_url?: string | null;
      is_active?: boolean;
      price?: number | string | null;
      duration_minutes?: number | null;
      duration_policy?: string | null;
      extension_increment_minutes?: number | null;
      extension_price?: number | null;
      maximum_duration_minutes?: number | null;
      category_id?: string | null;
      service_categories?:
        | { id: string; name: string }
        | Array<{ id: string; name: string }>
        | null;
    }
  | Array<{
      id?: string;
      name?: string;
      description?: string | null;
      image_url?: string | null;
      is_active?: boolean;
      price?: number | string | null;
      duration_minutes?: number | null;
      duration_policy?: string | null;
      extension_increment_minutes?: number | null;
      extension_price?: number | null;
      maximum_duration_minutes?: number | null;
      category_id?: string | null;
      service_categories?:
        | { id: string; name: string }
        | Array<{ id: string; name: string }>
        | null;
    }>
  | null;

type BranchServiceRow = {
  custom_price?: number | string | null;
  custom_duration_minutes?: number | null;
  custom_image_url?: string | null;
  public_title?: string | null;
  public_description?: string | null;
  available_in_spa?: boolean;
  available_home_service?: boolean;
  services?: ServiceRelation;
};

type StaffRow = {
  id: string;
  full_name: string;
  nickname: string | null;
  is_active: boolean | null;
  staff_type: string | null;
  system_role: string | null;
  archived_at: string | null;
  merged_into_staff_id: string | null;
  staff_services: { service_id: string }[] | null;
};

function firstRelation<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export async function getQuickBookingCustomerPrefill(
  customerId: string | undefined
): Promise<BookingCustomerOption | null> {
  if (!customerId) return null;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("customers")
    .select("id, full_name, phone, email")
    .eq("id", customerId)
    .maybeSingle();

  if (error) throw new Error("Customer identity could not be loaded.");
  if (!data) return null;
  return {
    id: data.id,
    fullName: data.full_name,
    phone: data.phone ?? "",
    email: data.email,
  };
}

type ResourceBedRow = {
  id: string;
  resource_id: string;
  bed_number: number;
};

const RESOURCE_BEDS_UNAVAILABLE_FALLBACK = {
  data: [] as ResourceBedRow[],
  error: null as unknown,
};

async function fetchBranchResourceBeds(admin: ReturnType<typeof createAdminClient>) {
  const client = admin as unknown as {
    from: (relation: "branch_resource_beds") => {
      select: (columns: string) => {
        order: (
          column: string,
          opts: { ascending: boolean }
        ) => PromiseLike<{ data: ResourceBedRow[] | null; error: unknown }>;
      };
    };
  };
  try {
    return await client
      .from("branch_resource_beds")
      .select("id, resource_id, bed_number")
      .order("bed_number", { ascending: true });
  } catch {
    return RESOURCE_BEDS_UNAVAILABLE_FALLBACK;
  }
}

export async function getQuickBookingOptions(branchId: string): Promise<{
  services: BookingServiceOption[];
  staff: BookingStaffOption[];
  resources: BookingResourceOption[];
}> {
  const admin = createAdminClient();
  const today = getBranchBusinessDate();
  const [branchServices, staffResult, borrowedEntries, resourcesResult, bedsResult, eligibilityResult] = await Promise.all([
    getBranchServiceCatalog(branchId, { audience: "crm" }),
    admin
      .from("staff")
      .select(
        "id, full_name, nickname, is_active, staff_type, system_role, archived_at, merged_into_staff_id, staff_services(service_id)"
      )
      .eq("branch_id", branchId)
      .eq("is_active", true)
      .is("archived_at", null)
      .is("merged_into_staff_id", null)
      .order("full_name", { ascending: true }),
    getActiveAssistanceAssignmentsForBranchDate({
      branchId,
      date: today,
      statuses: ["arrived_clocked_in"],
      supabase: admin as never,
    }).catch(() => []),
    admin
      .from("branch_resources")
      .select("id, name, type, capacity")
      .eq("branch_id", branchId)
      .eq("is_active", true)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
    fetchBranchResourceBeds(admin),
    isServiceRoomEligibilityEnabled()
      ? admin.from("branch_service_resources").select("service_id, resource_id").eq("branch_id", branchId).eq("is_active", true)
      : null,
  ]);
  if (eligibilityResult?.error) throw eligibilityResult.error;

  const services = (branchServices as BranchServiceRow[])
    .map((row): BookingServiceOption | null => {
      const service = firstRelation(row.services);
      if (!service?.id || !service.name || service.is_active === false) return null;
      let quoteVersion: string | undefined;
      if (service.duration_policy === "fixed" || service.duration_policy === "extendable") {
        try {
          const quote = calculateServiceLineQuote({
            service: {
              id: service.id,
              duration_policy: service.duration_policy,
              duration_minutes: Number(service.duration_minutes),
              price: service.price ?? 0,
              extension_increment_minutes: service.extension_increment_minutes ?? null,
              extension_price: service.extension_price ?? null,
              maximum_duration_minutes: service.maximum_duration_minutes ?? null,
            },
            branch: {
              custom_duration_minutes: row.custom_duration_minutes ?? null,
              custom_price: row.custom_price ?? null,
            },
          });
          quoteVersion = quoteVersionFor(branchId, quote);
        } catch {
          /* The quote endpoint will report the configuration error. */
        }
      }
      const categoryRel = firstRelation(service.service_categories);
      return {
        id: service.id,
        name: service.name,
        price: Number(row.custom_price ?? service.price ?? 0),
        durationMinutes: Number(row.custom_duration_minutes ?? service.duration_minutes ?? 0),
        durationPolicy:
          service.duration_policy === "extendable" ? ("extendable" as const) : ("fixed" as const),
        quoteVersion,
        availableInSpa: row.available_in_spa ?? true,
        availableHomeService: row.available_home_service ?? false,
        description: row.public_description || service.description || null,
        imageUrl: row.custom_image_url?.trim() || service.image_url?.trim() || null,
        fallbackImageUrl: service.image_url?.trim() || null,
        categoryId: service.category_id || categoryRel?.id || null,
        categoryName: categoryRel?.name || null,
      };
    })
    .filter((service): service is BookingServiceOption => service !== null);

  const homeStaffRows = (staffResult.data ?? []) as unknown as StaffRow[];
  const homeStaffIds = new Set(homeStaffRows.map((member) => member.id));
  const combinedStaffRows: StaffRow[] = [
    ...homeStaffRows,
    ...borrowedEntries
      .filter((entry) => !homeStaffIds.has(entry.staff.id))
      .map((entry) => ({
        id: entry.staff.id,
        full_name: entry.staff.full_name,
        nickname: entry.staff.nickname,
        is_active: entry.staff.is_active,
        staff_type: entry.staff.staff_type,
        system_role: entry.staff.system_role,
        archived_at: entry.staff.archived_at,
        merged_into_staff_id: entry.staff.merged_into_staff_id,
        staff_services: entry.staff.staff_services ?? [],
      })),
  ];

  const staff = combinedStaffRows
    .filter((member) =>
      canActAsBookingServiceProvider(member, (member.staff_services ?? []).length > 0)
    )
    .map((member) => ({
      id: member.id,
      name: member.full_name,
      nickname: member.nickname,
      serviceIds: (member.staff_services ?? []).map((row) => row.service_id),
    }));

  const bedsByResourceId = new Map<string, BookingResourceBed[]>();
  for (const bed of bedsResult.data ?? []) {
    const list = bedsByResourceId.get(bed.resource_id) ?? [];
    list.push({ id: bed.id, bedNumber: bed.bed_number });
    bedsByResourceId.set(bed.resource_id, list);
  }

  const resources = (resourcesResult.data ?? []).map((resource) => {
    const maxCap = Math.max(1, Number(resource.capacity ?? 1));
    const roomBeds = isVipRoomName(resource.name)
      ? []
      : (bedsByResourceId.get(resource.id) ?? []).filter((bed) => bed.bedNumber <= maxCap);
    return {
      id: resource.id,
      name: resource.name,
      type: resource.type,
      capacity: resource.capacity,
      beds: roomBeds.length > 1 ? roomBeds : undefined,
      eligibleServiceIds: eligibilityResult
        ? (eligibilityResult.data ?? []).filter((entry) => entry.resource_id === resource.id).map((entry) => entry.service_id)
        : undefined,
    };
  });

  return { services, staff, resources };
}

export async function getQuickBookingContext(branchId: string) {
  const [options, bookingRules] = await Promise.all([
    getQuickBookingOptions(branchId),
    getBranchBookingRulesOrDefault(branchId),
  ]);

  return {
    ...options,
    bookingRules,
  };
}
