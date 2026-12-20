import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { Sidebar } from "@/components/features/dashboard/sidebar";
import { Header } from "@/components/features/dashboard/header";
import { OfflineBanner } from "@/components/shared/offline-banner";
import { isDevAuthBypassEnabled, getDevBypassLayoutStaff } from "@/lib/dev-bypass";
import { getLayoutStaffContext } from "@/lib/queries/staff-context";
import { getUserWorkspaceAccess } from "@/lib/auth/get-user-workspace-access";
import { getStaffDisplayName } from "@/lib/staff/display-name";
import { canViewMasterSheetReview } from "@/lib/auth/crm-permissions";
import { OperationsAssistantProvider } from "@/components/features/optimization/floating-operations-assistant";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const [ctx, hdrs] = await Promise.all([getLayoutStaffContext(), headers()]);
  const staffPwaRoute = hdrs.get("x-cradle-staff-pwa-route") === "1";
  const externalLiveBoard = hdrs.get("x-cradle-live-external") === "1";
  const chromelessLayout = staffPwaRoute || externalLiveBoard;
  if (!ctx) redirect(staffPwaRoute ? "/staff/login" : "/login");

  const { me } = ctx;
  const resolvedMe = me ?? (isDevAuthBypassEnabled() ? getDevBypassLayoutStaff() : null);

  if (!resolvedMe) redirect(staffPwaRoute ? "/staff/login" : "/login");

  const branchId = resolvedMe.branch_id ?? null;
  const displayName = getStaffDisplayName(resolvedMe);

  // The header no longer renders readiness. Keep readiness evaluation in the
  // operational pages that actually consume it, off the shared startup path.
  const workspaces = chromelessLayout
    ? []
    : await getUserWorkspaceAccess(ctx.user.id).catch(() => []);

  const content = (
    <div
      style={{
        display: "flex",
        minHeight: "100dvh",
        height: staffPwaRoute ? undefined : "100vh",
        background: staffPwaRoute ? "#F7F3EB" : "var(--cs-bg)",
      }}
    >
      <OfflineBanner />
      {!chromelessLayout && (
        <Sidebar
          role={resolvedMe.system_role}
          canReviewMasterSheet={Boolean(me && canViewMasterSheetReview(me.system_role))}
          fullName={resolvedMe.full_name}
          nickname={resolvedMe.nickname}
          avatarUrl={resolvedMe.avatar_url}
          branchName={(resolvedMe.branches as { name: string } | null)?.name}
        />
      )}

      <div
        style={{
          flex: 1,
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
        }}
      >
        {!chromelessLayout && (
          <div className="hidden md:block">
            <Header
              role={resolvedMe.system_role}
              userId={ctx.user.id}
              fullName={resolvedMe.full_name}
              displayName={displayName}
              avatarUrl={resolvedMe.avatar_url}
              workspaces={workspaces}
            />
          </div>
        )}
        <main
          data-testid="workspace-main"
          className={chromelessLayout ? "p-0" : "p-0 md:p-5"}
          style={{
            flex: 1,
            minWidth: 0,
            width: "100%",
            overflowY: "auto",
          }}
        >
          {children}
        </main>
      </div>
    </div>
  );

  if (chromelessLayout) return content;
  return (
    <OperationsAssistantProvider branchId={branchId ?? undefined}>
      {content}
    </OperationsAssistantProvider>
  );
}

