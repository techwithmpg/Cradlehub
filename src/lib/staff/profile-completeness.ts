/**
 * Staff profile completeness & operational readiness evaluation.
 *
 * Used in CRM onboarding/review panels AND unified Staff PWA More / Readiness cards.
 * Pure evaluation — does not depend on React or perform database writes.
 */

export interface StaffProfileCompleteness {
  isComplete: boolean;
  missingItems: string[];
  warnings: string[];
  percentComplete: number;
}

export interface StaffProfileInputs {
  fullName?: string | null;
  phone?: string | null;
  staffType?: string | null;
  branchId?: string | null;
  isActive?: boolean | null;
  tier?: string | null;
  serviceCount?: number;
  scheduleExists?: boolean;
}

const REQUIRED_FIELDS: {
  key: keyof StaffProfileInputs;
  label: string;
  check: (v: unknown) => boolean;
}[] = [
  {
    key: "fullName",
    label: "Full name",
    check: (v) => typeof v === "string" && v.trim().length > 0,
  },
  {
    key: "phone",
    label: "Contact phone",
    check: (v) => typeof v === "string" && v.trim().length > 0,
  },
  {
    key: "staffType",
    label: "Job role / staff type",
    check: (v) => typeof v === "string" && v.trim().length > 0,
  },
  {
    key: "branchId",
    label: "Branch assignment",
    check: (v) => typeof v === "string" && v.trim().length > 0,
  },
];

/**
 * Evaluate how complete a staff profile is (legacy CRM / onboarding contract preserved).
 *
 * Rules:
 * - name, contact, staff_type, branch = required
 * - if therapist: tier must be assigned (not "n/a" or missing)
 * - service capabilities OR legacy fallback warning
 * - schedule is a soft requirement (warns but does not block completeness)
 */
export function evaluateStaffProfileCompleteness(
  inputs: StaffProfileInputs
): StaffProfileCompleteness {
  const missingItems: string[] = [];
  const warnings: string[] = [];

  for (const field of REQUIRED_FIELDS) {
    if (!field.check(inputs[field.key])) {
      missingItems.push(field.label);
    }
  }

  if (inputs.isActive !== true) {
    missingItems.push("Account activation");
  }

  const isTherapist = inputs.staffType === "therapist";
  if (isTherapist) {
    const hasTier =
      typeof inputs.tier === "string" && inputs.tier !== "n/a" && inputs.tier.trim().length > 0;
    if (!hasTier) {
      missingItems.push("Therapist level (Junior / Mid / Senior)");
    }
  }

  const hasServices = typeof inputs.serviceCount === "number" && inputs.serviceCount > 0;
  if (!hasServices) {
    warnings.push(
      "Service capabilities are not configured. This staff member is temporarily using legacy scheduling behavior."
    );
  }

  if (inputs.scheduleExists === false) {
    warnings.push(
      "No weekly schedule is set. This staff member will not appear in availability searches."
    );
  }

  const totalChecks = REQUIRED_FIELDS.length + 1 + (isTherapist ? 1 : 0);
  const passedChecks = totalChecks - missingItems.length;
  const percentComplete = Math.round((passedChecks / totalChecks) * 100);

  return {
    isComplete: missingItems.length === 0,
    missingItems,
    warnings,
    percentComplete,
  };
}

/**
 * Quick check: is this staff member a therapist-type role?
 */
export function isTherapistRole(staffType: string | null | undefined): boolean {
  if (!staffType) return false;
  return staffType === "therapist" || staffType === "salon_head";
}

/**
 * Quick check: does this staff type require a tier/level assignment?
 */
export function requiresTierAssignment(staffType: string | null | undefined): boolean {
  return isTherapistRole(staffType);
}

// ── Unified Staff PWA Role-Aware Profile & System Readiness ────────────────────

export type ProfileRequirementStatus =
  | "complete"
  | "incomplete"
  | "requires_management"
  | "not_applicable"
  | "unavailable";

export type ProfileRequirementCategory = "identity" | "work_setup" | "attendance" | "notifications";

export type ProfileChecklistItemId =
  | "full_name"
  | "avatar_url"
  | "contact_phone"
  | "staff_role"
  | "account_active"
  | "branch_assignment"
  | "professional_level"
  | "service_capabilities"
  | "working_schedule"
  | "attendance_phone"
  | "notification_permission"
  | "push_subscription";

export type ProfileRequirementScope = "profile_configuration" | "operational_readiness";

export type StaffDeviceOperationalStatus =
  | "trusted"
  | "pending_trust"
  | "security_blocked"
  | "revoked"
  | "unregistered"
  | "not_required"
  | "unavailable";

export type StaffPushOperationalStatus =
  | "active"
  | "failing"
  | "missing"
  | "not_configured"
  | "unavailable";

export type StaffRealtimeConnectivityStatus =
  | "connected"
  | "reconnecting"
  | "offline"
  | "unavailable";

export type OperationalReadinessOverallStatus =
  | "ready"
  | "degraded"
  | "action_required"
  | "unverified";

export type ReadinessSurface = "staff_pwa" | "crm" | "manager" | "owner";

export interface ProfileChecklistItem {
  id: ProfileChecklistItemId;
  label: string;
  scope: ProfileRequirementScope;
  category: ProfileRequirementCategory;
  status: ProfileRequirementStatus;
  requiredForRole: boolean;
  managementManaged: boolean;
  detail: string;
  verifiedAt?: string | null;
  actionHref: string | null;
  actionLabel: string | null;
  priority: number;
}

export interface StaffOperationalReadinessInputs {
  staffId?: string | null;
  surface?: ReadinessSurface;
  fullName?: string | null;
  avatarUrl?: string | null;
  phone?: string | null;
  systemRole?: string | null;
  staffType?: string | null;
  branchId?: string | null;
  isActive?: boolean | null;
  tier?: string | null;
  /** True when the staff member is exempt from weekly scheduling/device attendance checks. */
  isScheduleExempt?: boolean | null;
  /** `null` or `undefined` indicates capabilities count could not be verified. */
  serviceCount?: number | null;
  /** `null` or `undefined` indicates schedule lookup could not be verified. */
  scheduleExists?: boolean | null;
  scheduleDetail?: string | null;
  scheduleConflictReason?: string | null;
  /** `null` or `undefined` indicates registered device status could not be verified. */
  hasRegisteredDevice?: boolean | null;
  deviceStatus?: StaffDeviceOperationalStatus | null;
  activeDeviceCount?: number | null;
  trustedDeviceCount?: number | null;
  revokedDeviceCount?: number | null;
  deviceLastSeenAt?: string | null;
  deviceLastScanAt?: string | null;
  deviceLastActivityAt?: string | null;
  deviceTrustedAfter?: string | null;
  notificationPermission?: NotificationPermission | "unsupported" | "unavailable" | null;
  pushSubscribed?: boolean | null;
  pushConfigured?: boolean | null;
  pushSubscriptionCount?: number | null;
  pushLastSuccessAt?: string | null;
  pushLastFailureAt?: string | null;
  pushUpdatedAt?: string | null;
  realtimeStatus?: StaffRealtimeConnectivityStatus | null;
  realtimeVerifiedAt?: string | null;
}

export interface StaffOperationalReadinessSummary {
  status: OperationalReadinessOverallStatus;
  summaryLabel: string;
  detail: string;
  deviceStatus: StaffDeviceOperationalStatus;
  notificationPermissionStatus: NotificationPermission | "unsupported" | "unavailable";
  pushSubscriptionStatus: StaffPushOperationalStatus;
  realtimeConnectivityStatus: StaffRealtimeConnectivityStatus;
  timestamps: {
    deviceLastSeenAt: string | null;
    deviceLastScanAt: string | null;
    deviceLastActivityAt: string | null;
    deviceTrustedAfter: string | null;
    pushUpdatedAt: string | null;
    pushLastSuccessAt: string | null;
    pushLastFailureAt: string | null;
    realtimeVerifiedAt: string | null;
  };
  verifiedCounts: {
    activeDevices: number;
    trustedDevices: number;
    revokedDevices: number;
    activePushSubscriptions: number;
  };
}

export interface StaffOperationalReadinessResult {
  roleGroup: "clinical_provider" | "driver" | "utility" | "crm_csr" | "exempt_management";
  percentComplete: number;
  applicableVerifiedCount: number;
  completedCount: number;
  outstandingCount: number;
  staffActionCount: number;
  managementActionCount: number;
  unavailableCount: number;
  operationalOutstandingCount: number;
  items: ProfileChecklistItem[];
  profileItems: ProfileChecklistItem[];
  operationalItems: ProfileChecklistItem[];
  outstandingItems: ProfileChecklistItem[];
  operationalReadiness: StaffOperationalReadinessSummary;
  primaryActionHref: string;
  primaryActionLabel: string;
}

export function resolveProfileRoleGroup(
  systemRole: string | null | undefined,
  staffType: string | null | undefined
): StaffOperationalReadinessResult["roleGroup"] {
  const sys = (systemRole ?? "").trim().toLowerCase();
  const type = (staffType ?? "").trim().toLowerCase();

  if (sys === "driver" || type === "driver") return "driver";
  if (sys === "utility" || type === "utility") return "utility";
  if (sys === "crm" || sys === "csr" || type === "csr") return "crm_csr";
  if (
    type === "therapist" ||
    type === "nail_tech" ||
    type === "aesthetician" ||
    type === "salon_head" ||
    sys === "service_head"
  ) {
    return "clinical_provider";
  }
  if (sys === "owner" || sys === "digital_marketer" || type === "managerial") {
    return "exempt_management";
  }
  return "crm_csr";
}

function nonEmpty(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function hasValidPhone(value: string | null | undefined): boolean {
  if (!nonEmpty(value)) return false;
  const cleaned = value!.trim();
  return cleaned !== "0000000000";
}

function resolveActionHrefs(inputs: StaffOperationalReadinessInputs, isDriver: boolean) {
  const surface: ReadinessSurface = inputs.surface ?? "staff_pwa";
  const staffId = inputs.staffId ?? null;

  if (surface === "staff_pwa") {
    return {
      profileHref: isDriver ? "/staff/driver/profile" : "/staff/profile",
      servicesHref: "/staff/profile",
      scheduleHref: isDriver ? "/staff/shift-requests" : "/staff/schedule",
      phoneHref: isDriver
        ? "/staff/driver/profile#attendance-phone"
        : "/staff/profile#attendance-phone",
      notificationsHref: "/staff/enable-notifications",
    };
  }

  if (surface === "crm") {
    const staffParam = staffId ? `?staffId=${encodeURIComponent(staffId)}` : "";
    return {
      profileHref: `/crm/staff${staffParam}`,
      servicesHref: `/crm/staff${staffParam}`,
      scheduleHref: "/crm/schedule",
      phoneHref: "/crm/attendance?tab=devices",
      notificationsHref: `/crm/staff${staffParam}`,
    };
  }

  const base = surface === "manager" ? "/manager" : "/owner";
  const staffDetailHref = staffId
    ? `${base}/staff/${encodeURIComponent(staffId)}`
    : `${base}/staff`;
  return {
    profileHref: staffDetailHref,
    servicesHref: staffDetailHref,
    scheduleHref: surface === "manager" ? "/manager/schedule" : staffDetailHref,
    phoneHref: staffDetailHref,
    notificationsHref: staffDetailHref,
  };
}

function resolveDeviceStatus(
  inputs: StaffOperationalReadinessInputs,
  requiresShiftAndDevice: boolean
): StaffDeviceOperationalStatus {
  if (!requiresShiftAndDevice) return "not_required";
  if (inputs.deviceStatus) return inputs.deviceStatus;
  if (inputs.hasRegisteredDevice === true) return "trusted";
  if (inputs.hasRegisteredDevice === false) {
    if ((inputs.revokedDeviceCount ?? 0) > 0) return "revoked";
    return "unregistered";
  }
  return "unavailable";
}

function resolvePushStatus(inputs: StaffOperationalReadinessInputs): StaffPushOperationalStatus {
  if (inputs.pushConfigured === false) return "not_configured";
  if (inputs.pushSubscribed === true) {
    if (
      inputs.pushLastFailureAt &&
      (!inputs.pushLastSuccessAt ||
        new Date(inputs.pushLastFailureAt).getTime() > new Date(inputs.pushLastSuccessAt).getTime())
    ) {
      return "failing";
    }
    return "active";
  }
  if (inputs.pushSubscribed === false) return "missing";
  return "unavailable";
}

export function evaluateStaffOperationalProfileReadiness(
  inputs: StaffOperationalReadinessInputs
): StaffOperationalReadinessResult {
  const roleGroup = resolveProfileRoleGroup(inputs.systemRole, inputs.staffType);
  const isDriver = roleGroup === "driver";
  const isClinical = roleGroup === "clinical_provider";
  const isExemptMgmt = roleGroup === "exempt_management";

  const hrefs = resolveActionHrefs(inputs, isDriver);
  const { profileHref, servicesHref, scheduleHref, phoneHref, notificationsHref } = hrefs;

  const requiresTierAndServices = isClinical;
  const requiresShiftAndDevice = !isExemptMgmt && inputs.isScheduleExempt !== true;

  const hasName = nonEmpty(inputs.fullName);
  const hasAvatar = nonEmpty(inputs.avatarUrl);
  const hasPhone = hasValidPhone(inputs.phone);
  const hasRole = nonEmpty(inputs.systemRole) || nonEmpty(inputs.staffType);
  const isActive = inputs.isActive === true;
  const hasBranch = nonEmpty(inputs.branchId);
  const hasTier =
    typeof inputs.tier === "string" && inputs.tier !== "n/a" && inputs.tier.trim().length > 0;

  const resolvedDeviceStatus = resolveDeviceStatus(inputs, requiresShiftAndDevice);
  const resolvedPushStatus = resolvePushStatus(inputs);
  const notificationPermissionStatus = inputs.notificationPermission ?? "unavailable";
  const realtimeConnectivityStatus: StaffRealtimeConnectivityStatus =
    inputs.realtimeStatus ?? "unavailable";
  const latestDeviceActivityAt =
    inputs.deviceLastActivityAt ?? inputs.deviceLastScanAt ?? inputs.deviceLastSeenAt ?? null;

  const deviceRequirementComplete =
    resolvedDeviceStatus === "trusted" || resolvedDeviceStatus === "pending_trust";
  const deviceRequirementUnavailable = resolvedDeviceStatus === "unavailable";

  const scheduleDetailText = !requiresShiftAndDevice
    ? "Weekly schedule template not required for exempt role."
    : inputs.scheduleConflictReason
      ? `Schedule conflict detected: ${inputs.scheduleConflictReason}`
      : inputs.scheduleExists == null
        ? "Schedule availability could not be verified right now."
        : inputs.scheduleExists
          ? (inputs.scheduleDetail ?? "Active schedule or override verified.")
          : "No active schedule configured. Ask your branch manager to set your schedule.";

  const deviceDetailText = !requiresShiftAndDevice
    ? "Not required for exempt role."
    : resolvedDeviceStatus === "trusted"
      ? "Registered attendance phone is active and trusted."
      : resolvedDeviceStatus === "pending_trust"
        ? "Registered attendance phone is active (trust window pending)."
        : resolvedDeviceStatus === "security_blocked"
          ? "Attendance device is flagged with a security restriction and cannot scan."
          : resolvedDeviceStatus === "revoked"
            ? "Previous attendance phone was revoked. Register or approve an active phone."
            : resolvedDeviceStatus === "unavailable"
              ? "Attendance device registration could not be verified right now."
              : "Register an active attendance phone for QR scanning and clock-out.";

  const pushDetailText =
    resolvedPushStatus === "not_configured"
      ? "Web Push delivery is not configured on this server environment."
      : resolvedPushStatus === "active"
        ? "Active Web Push subscription registered."
        : resolvedPushStatus === "failing"
          ? "Active subscription exists, but the latest push provider attempt failed."
          : resolvedPushStatus === "missing"
            ? "No active Web Push subscription registered on a device yet."
            : "Push subscription status could not be verified right now.";

  const items: ProfileChecklistItem[] = [
    {
      id: "full_name",
      label: "Full name",
      scope: "profile_configuration",
      category: "identity",
      status: hasName ? "complete" : "incomplete",
      requiredForRole: true,
      managementManaged: false,
      detail: hasName ? "Verified on staff profile." : "Add full name in profile settings.",
      actionHref: hasName ? null : profileHref,
      actionLabel: hasName ? null : "Update name",
      priority: 4,
    },
    {
      id: "avatar_url",
      label: "Profile picture",
      scope: "profile_configuration",
      category: "identity",
      status: hasAvatar ? "complete" : "incomplete",
      requiredForRole: true,
      managementManaged: false,
      detail: hasAvatar
        ? "Profile photo uploaded."
        : "Upload a clear profile photo so CRM and guests recognize you.",
      actionHref: hasAvatar ? null : profileHref,
      actionLabel: hasAvatar ? null : "Upload photo",
      priority: 7,
    },
    {
      id: "contact_phone",
      label: "Contact phone",
      scope: "profile_configuration",
      category: "identity",
      status: hasPhone ? "complete" : "requires_management",
      requiredForRole: true,
      managementManaged: true,
      detail: hasPhone
        ? "Branch contact number on file."
        : "Missing valid contact number. Management or CRM must record a valid phone.",
      actionHref: hasPhone ? null : profileHref,
      actionLabel: hasPhone ? null : "Update contact details",
      priority: 5,
    },
    {
      id: "staff_role",
      label: "Staff role & classification",
      scope: "profile_configuration",
      category: "work_setup",
      status: hasRole ? "complete" : "requires_management",
      requiredForRole: true,
      managementManaged: true,
      detail: hasRole
        ? "Assigned role confirmed."
        : "Role classification is incomplete. Management must assign role.",
      actionHref: hasRole ? null : profileHref,
      actionLabel: hasRole ? null : "Assign role",
      priority: 2,
    },
    {
      id: "account_active",
      label: "Active account status",
      scope: "profile_configuration",
      category: "work_setup",
      status: isActive ? "complete" : "requires_management",
      requiredForRole: true,
      managementManaged: true,
      detail: isActive
        ? "Account is active."
        : "Account is inactive or awaiting management activation.",
      actionHref: isActive ? null : profileHref,
      actionLabel: isActive ? null : "Review account status",
      priority: 1,
    },
    {
      id: "branch_assignment",
      label: "Branch assignment",
      scope: "profile_configuration",
      category: "work_setup",
      status: hasBranch ? "complete" : "requires_management",
      requiredForRole: true,
      managementManaged: true,
      detail: hasBranch
        ? "Assigned to home branch."
        : "No home branch assigned yet. Management must assign branch.",
      actionHref: hasBranch ? null : profileHref,
      actionLabel: hasBranch ? null : "Assign branch",
      priority: 1,
    },
    {
      id: "professional_level",
      label: "Professional tier / level",
      scope: "profile_configuration",
      category: "work_setup",
      status: !requiresTierAndServices
        ? "not_applicable"
        : hasTier
          ? "complete"
          : "requires_management",
      requiredForRole: requiresTierAndServices,
      managementManaged: true,
      detail: !requiresTierAndServices
        ? "Not required for this role."
        : hasTier
          ? "Professional tier verified."
          : "Requires management assignment of practitioner level.",
      actionHref: !requiresTierAndServices || hasTier ? null : profileHref,
      actionLabel: !requiresTierAndServices || hasTier ? null : "Assign tier",
      priority: 6,
    },
    {
      id: "service_capabilities",
      label: "Approved service capabilities",
      scope: "profile_configuration",
      category: "work_setup",
      status: !requiresTierAndServices
        ? "not_applicable"
        : inputs.serviceCount == null
          ? "unavailable"
          : inputs.serviceCount > 0
            ? "complete"
            : "requires_management",
      requiredForRole: requiresTierAndServices,
      managementManaged: true,
      detail: !requiresTierAndServices
        ? "Not required for this role."
        : inputs.serviceCount == null
          ? "Service capabilities could not be verified right now."
          : inputs.serviceCount > 0
            ? `${inputs.serviceCount} authorized branch service${inputs.serviceCount === 1 ? "" : "s"} linked.`
            : "No authorized branch services linked yet. Configure capabilities.",
      actionHref:
        !requiresTierAndServices || inputs.serviceCount == null || inputs.serviceCount > 0
          ? null
          : servicesHref,
      actionLabel:
        !requiresTierAndServices || inputs.serviceCount == null || inputs.serviceCount > 0
          ? null
          : "Manage services",
      priority: 3,
    },
    {
      id: "working_schedule",
      label: "Valid working schedule",
      scope: "profile_configuration",
      category: "attendance",
      status: !requiresShiftAndDevice
        ? "not_applicable"
        : inputs.scheduleExists == null
          ? "unavailable"
          : inputs.scheduleExists
            ? "complete"
            : "requires_management",
      requiredForRole: requiresShiftAndDevice,
      managementManaged: true,
      detail: scheduleDetailText,
      actionHref: !requiresShiftAndDevice || inputs.scheduleExists !== false ? null : scheduleHref,
      actionLabel:
        !requiresShiftAndDevice || inputs.scheduleExists !== false ? null : "Manage schedule",
      priority: 2,
    },
    {
      id: "attendance_phone",
      label: "Registered attendance phone",
      scope: "profile_configuration",
      category: "attendance",
      status: !requiresShiftAndDevice
        ? "not_applicable"
        : deviceRequirementUnavailable
          ? "unavailable"
          : deviceRequirementComplete
            ? "complete"
            : "incomplete",
      requiredForRole: requiresShiftAndDevice,
      managementManaged: false,
      detail: deviceDetailText,
      verifiedAt: latestDeviceActivityAt,
      actionHref:
        !requiresShiftAndDevice || deviceRequirementComplete || deviceRequirementUnavailable
          ? null
          : phoneHref,
      actionLabel:
        !requiresShiftAndDevice || deviceRequirementComplete || deviceRequirementUnavailable
          ? null
          : inputs.surface === "staff_pwa" || !inputs.surface
            ? "Register attendance phone"
            : "Attendance phone setup",
      priority: 1,
    },
    {
      id: "notification_permission",
      label: "Browser notification permission",
      scope: "operational_readiness",
      category: "notifications",
      status:
        notificationPermissionStatus === "granted"
          ? "complete"
          : notificationPermissionStatus === "denied" || notificationPermissionStatus === "default"
            ? "incomplete"
            : "unavailable",
      requiredForRole: true,
      managementManaged: false,
      detail:
        notificationPermissionStatus === "granted"
          ? "Browser alert permission granted on current session."
          : notificationPermissionStatus === "denied"
            ? "Notifications are blocked in browser settings."
            : notificationPermissionStatus === "default"
              ? "Enable browser notifications to receive timely shift & task alerts."
              : "Browser permission is only directly readable on the employee's active device.",
      actionHref:
        notificationPermissionStatus === "denied" || notificationPermissionStatus === "default"
          ? notificationsHref
          : null,
      actionLabel:
        notificationPermissionStatus === "denied" || notificationPermissionStatus === "default"
          ? "Enable notifications"
          : null,
      priority: 4,
    },
    {
      id: "push_subscription",
      label: "Active push subscription",
      scope: "operational_readiness",
      category: "notifications",
      status:
        resolvedPushStatus === "not_configured" || resolvedPushStatus === "unavailable"
          ? "unavailable"
          : resolvedPushStatus === "active"
            ? "complete"
            : "incomplete",
      requiredForRole: true,
      managementManaged: false,
      detail: pushDetailText,
      verifiedAt: inputs.pushLastSuccessAt ?? inputs.pushUpdatedAt ?? null,
      actionHref:
        resolvedPushStatus === "missing" || resolvedPushStatus === "failing"
          ? notificationsHref
          : null,
      actionLabel:
        resolvedPushStatus === "missing" || resolvedPushStatus === "failing"
          ? "Repair push alerts"
          : null,
      priority: 5,
    },
  ];

  const profileItems = items.filter((item) => item.scope === "profile_configuration");
  const operationalItems = items.filter((item) => item.scope === "operational_readiness");

  // Exclude non-applicable, unavailable, and transient operational readiness items from profile
  // percentage so temporary connectivity, browser permission, or unverified telemetry never
  // lowers persistent profile completion.
  const applicableVerifiedProfile = profileItems.filter(
    (item) => item.status !== "not_applicable" && item.status !== "unavailable"
  );
  const completedCount = applicableVerifiedProfile.filter(
    (item) => item.status === "complete"
  ).length;
  const outstandingProfileItems = applicableVerifiedProfile
    .filter((item) => item.status === "incomplete" || item.status === "requires_management")
    .sort((a, b) => a.priority - b.priority);
  const operationalOutstandingCount = operationalItems.filter(
    (item) => item.status === "incomplete" || item.status === "requires_management"
  ).length;
  const unavailableCount = items.filter((item) => item.status === "unavailable").length;
  const staffActionCount = outstandingProfileItems.filter((item) => !item.managementManaged).length;
  const managementActionCount = outstandingProfileItems.filter(
    (item) => item.managementManaged
  ).length;

  const percentComplete =
    applicableVerifiedProfile.length === 0
      ? 100
      : Math.round((completedCount / applicableVerifiedProfile.length) * 100);

  let opStatus: OperationalReadinessOverallStatus = "ready";
  let opSummaryLabel = "Operationally Ready";
  let opDetail = "Verified device and notification channels look healthy.";

  if (
    resolvedDeviceStatus === "security_blocked" ||
    resolvedDeviceStatus === "revoked" ||
    resolvedDeviceStatus === "unregistered" ||
    resolvedPushStatus === "missing" ||
    notificationPermissionStatus === "denied"
  ) {
    opStatus = "action_required";
    opSummaryLabel = "Setup Action Needed";
    opDetail =
      resolvedDeviceStatus === "security_blocked" || resolvedDeviceStatus === "revoked"
        ? "Attendance device requires re-registration or security review."
        : resolvedDeviceStatus === "unregistered"
          ? "No active attendance phone registered."
          : notificationPermissionStatus === "denied"
            ? "Browser notification permission is blocked."
            : "Active Web Push subscription missing.";
  } else if (
    resolvedPushStatus === "failing" ||
    resolvedDeviceStatus === "pending_trust" ||
    realtimeConnectivityStatus === "offline" ||
    realtimeConnectivityStatus === "reconnecting"
  ) {
    opStatus = "degraded";
    opSummaryLabel = "Degraded Readiness";
    opDetail =
      realtimeConnectivityStatus === "offline" || realtimeConnectivityStatus === "reconnecting"
        ? "Realtime connection is currently disrupted; persistent profile remains intact."
        : resolvedPushStatus === "failing"
          ? "Latest push delivery attempt failed; verify device notification registration."
          : "Attendance device is registered and awaiting trust-window maturation.";
  } else if (
    resolvedDeviceStatus === "unavailable" ||
    resolvedPushStatus === "unavailable" ||
    realtimeConnectivityStatus === "unavailable"
  ) {
    opStatus =
      resolvedDeviceStatus === "trusted" && resolvedPushStatus === "active"
        ? "ready"
        : "unverified";
    opSummaryLabel = opStatus === "ready" ? "Push & Device Verified" : "Partially Verified";
    opDetail =
      opStatus === "ready"
        ? "Active device and push subscription verified; live browser connection is only observable on the employee's device."
        : "Some telemetry could not be verified remotely.";
  }

  const topActionable =
    outstandingProfileItems.find((item) => !item.managementManaged && item.actionHref) ??
    outstandingProfileItems.find((item) => item.actionHref) ??
    operationalItems.find(
      (item) =>
        (item.status === "incomplete" || item.status === "requires_management") && item.actionHref
    ) ??
    null;

  return {
    roleGroup,
    percentComplete,
    applicableVerifiedCount: applicableVerifiedProfile.length,
    completedCount,
    outstandingCount: outstandingProfileItems.length,
    staffActionCount,
    managementActionCount,
    unavailableCount,
    operationalOutstandingCount,
    items,
    profileItems,
    operationalItems,
    outstandingItems: outstandingProfileItems,
    operationalReadiness: {
      status: opStatus,
      summaryLabel: opSummaryLabel,
      detail: opDetail,
      deviceStatus: resolvedDeviceStatus,
      notificationPermissionStatus,
      pushSubscriptionStatus: resolvedPushStatus,
      realtimeConnectivityStatus,
      timestamps: {
        deviceLastSeenAt: inputs.deviceLastSeenAt ?? null,
        deviceLastScanAt: inputs.deviceLastScanAt ?? null,
        deviceLastActivityAt: latestDeviceActivityAt,
        deviceTrustedAfter: inputs.deviceTrustedAfter ?? null,
        pushUpdatedAt: inputs.pushUpdatedAt ?? null,
        pushLastSuccessAt: inputs.pushLastSuccessAt ?? null,
        pushLastFailureAt: inputs.pushLastFailureAt ?? null,
        realtimeVerifiedAt: inputs.realtimeVerifiedAt ?? null,
      },
      verifiedCounts: {
        activeDevices:
          inputs.activeDeviceCount ??
          (resolvedDeviceStatus === "trusted" || resolvedDeviceStatus === "pending_trust" ? 1 : 0),
        trustedDevices: inputs.trustedDeviceCount ?? (resolvedDeviceStatus === "trusted" ? 1 : 0),
        revokedDevices: inputs.revokedDeviceCount ?? (resolvedDeviceStatus === "revoked" ? 1 : 0),
        activePushSubscriptions:
          inputs.pushSubscriptionCount ??
          (resolvedPushStatus === "active" || resolvedPushStatus === "failing" ? 1 : 0),
      },
    },
    primaryActionHref: topActionable?.actionHref ?? profileHref,
    primaryActionLabel:
      outstandingProfileItems.length > 0 ? "Complete My Profile" : "Manage Profile",
  };
}
