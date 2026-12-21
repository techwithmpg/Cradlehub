import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { redirect } from "next/navigation";
import { WorkspacePwaRuntime } from "@/components/features/pwa/workspace-pwa-runtime";
import { DesktopPwaSessionGuard } from "@/components/features/pwa/desktop-pwa-session-guard";
import { WORKSPACE_PWA_CONFIG } from "@/lib/pwa/workspace-pwa-config";
import { WorkspaceRoutePrefetcher } from "@/components/features/workspace/workspace-route-prefetcher";
import { OWNER_PREFETCH } from "@/components/features/workspace/workspace-prefetch-config";
import { getCurrentUserWorkspaceAccess } from "@/lib/auth/get-user-workspace-access";
import { getWorkspaceSwitchDestination, hasWorkspaceAccess } from "@/lib/auth/workspace-access";
import { getLayoutStaffContext } from "@/lib/queries/staff-context";
import { isDevAuthBypassEnabled, getDevBypassLayoutStaff } from "@/lib/dev-bypass";
import { getAgentCoachAvailability } from "@/lib/agents/config";
import { AgentCoachProvider } from "@/components/agent/agent-context-provider";
import { CoachBubble } from "@/components/agent/coach-bubble";
import { InlineTip } from "@/components/agent/inline-tip";
import { OwnerRuntimeScope } from "@/components/features/dashboard/owner-runtime-scope";
import { getOwnerScopeBranches } from "@/lib/owner/operational-scope-server";
import { resolveOwnerFrontDeskBranch } from "@/lib/queries/front-desk-branch";
import { isRetainedWorkspaceEnabled } from "@/lib/config/mvp-flags";

const ownerPwa = WORKSPACE_PWA_CONFIG.owner;

export const metadata: Metadata = {
  applicationName: ownerPwa.name,
  manifest: ownerPwa.manifestPath,
  title: {
    template: `%s | ${ownerPwa.name}`,
    default: ownerPwa.name,
  },
  appleWebApp: {
    capable: true,
    title: ownerPwa.shortName,
    statusBarStyle: "default",
  },
  icons: {
    icon: [
      { url: ownerPwa.icons.icon48, sizes: "48x48", type: "image/png" },
      { url: ownerPwa.icons.icon192, sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: ownerPwa.icons.apple180, sizes: "180x180", type: "image/png" }],
  },
};

export default async function OwnerLayout({ children }: { children: ReactNode }) {
  const [access, ctx] = await Promise.all([
    getCurrentUserWorkspaceAccess(),
    getLayoutStaffContext(),
  ]);

  if (!access) redirect("/login");

  if (!hasWorkspaceAccess(access.workspaces, "owner")) {
    redirect(getWorkspaceSwitchDestination(access.workspaces));
  }

  const me = ctx?.me ?? (isDevAuthBypassEnabled() ? getDevBypassLayoutStaff() : null);
  const coachAvailability = getAgentCoachAvailability({
    workspace: "owner",
    role: me?.system_role,
  });
  const canShowCoach = coachAvailability.available && ctx?.user.id && me?.branch_id;

  const [authorizedBranches, dispatchBranch] = await Promise.all([
    getOwnerScopeBranches(),
    ctx?.user.id && me
      ? resolveOwnerFrontDeskBranch(ctx.user.id, me.branch_id)
      : Promise.resolve(null),
  ]);

  const retainedChildren = ctx?.user.id && me?.system_role ? (
    <OwnerRuntimeScope
      userId={ctx.user.id}
      role={me.system_role}
      authorizedBranches={authorizedBranches}
      dispatchBranchId={dispatchBranch?.id ?? null}
      enabled={isRetainedWorkspaceEnabled("owner")}
    >
      {children}
    </OwnerRuntimeScope>
  ) : (
    children
  );

  return (
    <>
      <Suspense fallback={null}>
        <DesktopPwaSessionGuard workspace="owner" />
      </Suspense>
      <WorkspacePwaRuntime workspace="owner" />
      <WorkspaceRoutePrefetcher
        eagerIdle
        config={OWNER_PREFETCH}
        mobileIdleRoutes={["/owner", "/owner/bookings"]}
      />
      {canShowCoach ? (
        <AgentCoachProvider
          workspace="owner"
          role={me.system_role}
          branchId={me.branch_id}
          branchName={Array.isArray(me.branches) ? me.branches[0]?.name ?? "Your Branch" : (me.branches as { name: string } | null)?.name ?? "Your Branch"}
          userId={ctx.user.id}
        >
          {retainedChildren}
          <CoachBubble />
          <InlineTip />
        </AgentCoachProvider>
      ) : (
        retainedChildren
      )}
    </>
  );
}

