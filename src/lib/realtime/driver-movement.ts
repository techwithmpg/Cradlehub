/** Channel and event names shared by the sender (server) and CRM map (browser). */
export const DRIVER_MOVED_EVENT = "driver_moved";
export const crmOpsChannel = (branchId: string) => `crm-ops-sync:${branchId}`;
