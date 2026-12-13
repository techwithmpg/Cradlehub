"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveSuperAdminContext } from "@/lib/auth/super-admin";
import {
  buildWorkspaceAccessFromStaffProfile,
  getWorkspaceSwitchDestination,
} from "@/lib/auth/workspace-access";

export type PublicCustomerSessionState = {
  signedIn: boolean;
  userId: string | null;
  email: string | null;
  fullName: string | null;
  avatarUrl: string | null;
  emailVerified: boolean;
  hasStaffAccess: boolean;
  staffDestination: string | null;
  bookingPrefill: {
    fullName: string | null;
    email: string | null;
    phone: string | null;
  };
};

const ANONYMOUS_SESSION: PublicCustomerSessionState = {
  signedIn: false,
  userId: null,
  email: null,
  fullName: null,
  avatarUrl: null,
  emailVerified: false,
  hasStaffAccess: false,
  staffDestination: null,
  bookingPrefill: {
    fullName: null,
    email: null,
    phone: null,
  },
};

export async function getPublicCustomerSessionAction(): Promise<PublicCustomerSessionState> {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return ANONYMOUS_SESSION;
  }

  const email = user.email ?? null;
  const emailVerified = Boolean(user.email_confirmed_at || user.confirmed_at);
  const metadata = (user.user_metadata ?? {}) as Record<string, unknown>;
  const metadataName =
    typeof metadata.full_name === "string"
      ? metadata.full_name
      : typeof metadata.name === "string"
        ? metadata.name
        : null;
  const avatarUrl =
    typeof metadata.avatar_url === "string"
      ? metadata.avatar_url
      : typeof metadata.picture === "string"
        ? metadata.picture
        : null;

  let hasStaffAccess = false;
  let staffDestination: string | null = null;
  let customerFullName: string | null = metadataName;
  let customerPhone: string | null = null;

  const superAdmin = await resolveSuperAdminContext(user.id).catch(() => null);
  if (superAdmin) {
    hasStaffAccess = true;
    staffDestination = "/select-workspace";
  } else {
    const admin = createAdminClient();
    const { data: staff } = await admin
      .from("staff")
      .select("id, full_name, is_active, archived_at, merged_into_staff_id, system_role, staff_type, branch_id, branches(name)")
      .eq("auth_user_id", user.id)
      .maybeSingle();

    if (
      staff &&
      staff.is_active &&
      !staff.archived_at &&
      !staff.merged_into_staff_id
    ) {
      const workspaces = buildWorkspaceAccessFromStaffProfile({
        id: staff.id,
        full_name: staff.full_name,
        system_role: staff.system_role,
        staff_type: staff.staff_type,
        branch_id: staff.branch_id,
        branches: staff.branches,
      });
      if (workspaces.length > 0) {
        hasStaffAccess = true;
        staffDestination = getWorkspaceSwitchDestination(workspaces);
      }
    }

    if (email && emailVerified) {
      const { data: existingCustomer } = await admin
        .from("customers")
        .select("full_name, phone")
        .ilike("email", email)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (existingCustomer) {
        customerFullName = existingCustomer.full_name || customerFullName;
        customerPhone = existingCustomer.phone || null;
      }
    }
  }

  return {
    signedIn: true,
    userId: user.id,
    email,
    fullName: customerFullName,
    avatarUrl,
    emailVerified,
    hasStaffAccess,
    staffDestination,
    bookingPrefill: {
      fullName: customerFullName,
      email: emailVerified ? email : null,
      phone: customerPhone,
    },
  };
}
