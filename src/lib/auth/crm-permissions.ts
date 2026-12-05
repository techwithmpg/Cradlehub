/**
 * CRM Workspace Permission Helpers
 *
 * Typed helpers that answer "can this role do X inside the CRM workspace?"
 *
 * MVP permission levels:
 *   owner                             — full cross-branch access
 *   manager, assistant_manager,
 *   store_manager                     — management access
 *   crm                               — one branch-scoped Front Desk level
 *   legacy front-desk aliases         — canonicalized to crm
 */

import {
  FRONT_DESK_ROLE_ALIASES,
  canonicalizeSystemRole,
  isFrontDeskRole,
} from "@/constants/staff-roles";

// ── Role catalog ──────────────────────────────────────────────────────────────

/** system_role values that can use the CRM workspace */
export const CRM_WORKSPACE_ROLES = [
  "owner",
  "manager",
  "assistant_manager",
  "store_manager",
  ...FRONT_DESK_ROLE_ALIASES,
] as const;

export type CrmWorkspaceRole = (typeof CRM_WORKSPACE_ROLES)[number];

// ── Role groups (internal) ────────────────────────────────────────────────────

const OWNER_ROLE = "owner" as const;
export const CRM_MANAGEMENT_ROLES = [
  "owner",
  "manager",
  "assistant_manager",
  "store_manager",
] as const;
export const CRM_BRANCH_OPERATIONAL_ROLES = [
  "manager",
  "assistant_manager",
  "store_manager",
  ...FRONT_DESK_ROLE_ALIASES,
] as const;
export const CRM_STAFF_SERVICE_ROLES = CRM_WORKSPACE_ROLES;

const MANAGEMENT_ROLES: readonly string[] = CRM_MANAGEMENT_ROLES;

function isCrmOperationalRole(role: string): boolean {
  const canonicalRole = canonicalizeSystemRole(role);
  return MANAGEMENT_ROLES.includes(canonicalRole) || canonicalRole === "crm";
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Whether this role is allowed into the CRM workspace at all. */
export function canAccessCrmWorkspace(role: string): boolean {
  const canonicalRole = canonicalizeSystemRole(role);
  return MANAGEMENT_ROLES.includes(canonicalRole) || isFrontDeskRole(role);
}

/** External Master Sheet references are visible to approved CRM workspace roles. */
export function canViewMasterSheetReview(role: string): boolean {
  return canAccessCrmWorkspace(role);
}

/** Can configure CRM-wide setup (booking rules, branch settings).
 *  Available to all CRM/front-desk roles; branch scope still applies. */
export function canManageCrmSetup(role: string): boolean {
  return isCrmOperationalRole(role);
}

/**
 * System roles permitted to manage the service catalogue (master services & branch offerings).
 * Reconciled with database public.is_service_admin():
 * - owner
 * - manager, assistant_manager, store_manager (branch management)
 * - crm, csr_head (front-desk leadership)
 * Subordinate front-desk roles (csr, csr_staff) are excluded from shared catalogue administration.
 */
export const SERVICE_ADMIN_ROLES = [
  "owner",
  "manager",
  "assistant_manager",
  "store_manager",
  "crm",
  "csr_head",
] as const;

export type ServiceAdminRole = (typeof SERVICE_ADMIN_ROLES)[number];

/** Can add/edit/configure services.
 *  Restricted to authorized service admin roles (owner, manager, assistant_manager,
 *  store_manager, crm, csr_head). Routine csr and csr_staff are excluded. */
export function canManageServices(role: string): boolean {
  return (SERVICE_ADMIN_ROLES as readonly string[]).includes(role);
}

/** Can create, update, cancel, and manage bookings.
 *  Available to all CRM roles. */
export function canManageBookings(role: string): boolean {
  return isCrmOperationalRole(role);
}

/** Can confirm / record payments. */
export function canConfirmPayments(role: string): boolean {
  return isCrmOperationalRole(role);
}

/** Can view and manage customer records.
 *  Available to all CRM roles. */
export function canManageCustomers(role: string): boolean {
  return isCrmOperationalRole(role);
}

/** Can edit staff operational profiles (name, phone, type, active status).
 *  Owner + management + front-desk roles. */
export function canManageOperationalStaff(role: string): boolean {
  return isCrmOperationalRole(role);
}

/** Prompt-facing alias for operational staff management. */
export function canManageCrmOperationalStaff(role: string): boolean {
  return canManageOperationalStaff(role);
}

/** Can assign and reassign staff to bookings / shifts.
 *  Owner + management + front-desk roles. */
export function canManageStaffAssignments(role: string): boolean {
  return isCrmOperationalRole(role);
}

/** Can assign/remove service capabilities for staff (staff_services).
 *  Owner + management + all CRM roles. */
export function canManageStaffServices(role: string): boolean {
  return isCrmOperationalRole(role);
}

/** Prompt-facing alias for staff capability management. */
export function canManageStaffCapabilities(role: string): boolean {
  return canManageStaffServices(role);
}

/** Owner is the only CRM role with cross-branch staff-service authority. */
export function canManageStaffServicesAcrossBranches(role: string): boolean {
  return canonicalizeSystemRole(role) === OWNER_ROLE;
}

/** Can update service visibility (public / internal) for branch services.
 *  Owner + management + front-desk roles. */
export function canUpdateServiceVisibility(role: string): boolean {
  return isCrmOperationalRole(role);
}

/** Can manage resources (rooms, equipment).
 *  Available to all CRM/front-desk roles; branch scope still applies. */
export function canManageResources(role: string): boolean {
  return isCrmOperationalRole(role);
}

/** Prompt-facing alias for branch resource management. */
export function canManageBranchResources(role: string): boolean {
  return canManageResources(role);
}

/** Can view and act on the dispatch queue.
 *  Available to all CRM roles. */
export function canManageDispatch(role: string): boolean {
  return isCrmOperationalRole(role);
}

/**
 * Authorized CRM & administrative roles permitted to access Boutique Management.
 * Mirrors CRM Front Desk / Management unification while excluding marketer & treatment-only roles.
 */
export function canManageBoutique(role: string): boolean {
  return isCrmOperationalRole(role);
}

/**
 * Only owners may authorize catalog publish/merchandising approvals or future operational cutovers.
 */
export function canApproveBoutiqueCatalogChanges(role: string): boolean {
  return canonicalizeSystemRole(role) === "owner";
}

/**
 * Operational capability flags for Boutique CRM, storefront reservations, stock ledger,
 * gift vouchers, and combined/standalone retail payments.
 * Catalog price/SKU master mutations remain restricted to `owner` via `canApproveBoutiqueCatalogChanges`.
 */
export const BOUTIQUE_OPERATIONAL_CAPABILITIES = {
  paymentsEnabled: true,
  stockMutationsEnabled: true,
  orderProcessingEnabled: true,
  giftIssuanceEnabled: true,
} as const;

// Keep a reference so callers can check the owner role constant if needed.
export { OWNER_ROLE };
