import { createAdminClient } from "@/lib/supabase/admin";

/** These are physical treatment spaces, not equipment or transport units. */
export const TREATMENT_RESOURCE_TYPES = new Set(["room", "bed", "chair"]);

export type ServiceResourceEligibility = {
  resourceIds: string[];
  unconfiguredServiceIds: string[];
};

export function isServiceRoomEligibilityEnabled(): boolean {
  return process.env.CRADLEHUB_SERVICE_ROOM_ELIGIBILITY_ENABLED === "true";
}

/** A multi-service guest keeps one resource, so it must support every service. */
export async function getServiceResourceEligibility(
  branchId: string,
  serviceIds: readonly string[]
): Promise<ServiceResourceEligibility | null> {
  if (!isServiceRoomEligibilityEnabled()) return null;
  const uniqueServiceIds = [...new Set(serviceIds)];
  if (uniqueServiceIds.length === 0) {
    return { resourceIds: [], unconfiguredServiceIds: [] };
  }

  const { data, error } = await createAdminClient()
    .from("branch_service_resources")
    .select("service_id, resource_id")
    .eq("branch_id", branchId)
    .eq("is_active", true)
    .in("service_id", uniqueServiceIds);
  if (error) throw error;

  const idsByService = new Map(uniqueServiceIds.map((id) => [id, new Set<string>()]));
  for (const row of data ?? []) idsByService.get(row.service_id)?.add(row.resource_id);

  const unconfiguredServiceIds = uniqueServiceIds.filter(
    (id) => idsByService.get(id)?.size === 0
  );
  const resourceIds = unconfiguredServiceIds.length
    ? []
    : [...(idsByService.get(uniqueServiceIds[0]!) ?? [])].filter((resourceId) =>
        uniqueServiceIds.every((serviceId) => idsByService.get(serviceId)?.has(resourceId))
      );

  return { resourceIds, unconfiguredServiceIds };
}

export function isEligibleTreatmentResource(
  resource: { id: string; type: string | null; is_active?: boolean },
  eligibility: ServiceResourceEligibility | null
): boolean {
  return resource.is_active !== false &&
    TREATMENT_RESOURCE_TYPES.has(resource.type ?? "") &&
    (eligibility === null || eligibility.resourceIds.includes(resource.id));
}
