import { Suspense } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { WorkspacePwaRuntime } from "@/components/features/pwa/workspace-pwa-runtime";
import { DesktopPwaSessionGuard } from "@/components/features/pwa/desktop-pwa-session-guard";
import { CrmWorkspaceWarmup } from "@/components/features/pwa/crm-workspace-warmup";
import { WORKSPACE_PWA_CONFIG } from "@/lib/pwa/workspace-pwa-config";
import { WorkspaceOnlyPresentation } from "@/components/features/cradle-live/workspace-only-presentation";
import { CrmDualScreenLauncher } from "@/components/features/cradle-live/crm-dual-screen-launcher";
import { CrmStationControlBar } from "@/components/features/crm/station/crm-station-control-bar";
import { WorkspaceInactivityGuard } from "@/components/features/crm/station/workspace-inactivity-guard";
import { getLayoutStaffContext } from "@/lib/queries/staff-context";
/**
 * CRM Route Layout — Phase 9F
 *
 * Wraps all /crm/* routes with shared booking tools, front desk controls, and the AI coach.
 *
 * This layout is nested inside (dashboard)/layout.tsx, which already
 * renders the sidebar, header, and main scroll container.
 */

import { AgentCoachProvider } from "@/components/agent/agent-context-provider";
import { CoachBubble } from "@/components/agent/coach-bubble";
import { InlineTip } from "@/components/agent/inline-tip";
import { AdministrativeBookingModalProvider } from "@/components/features/bookings/booking-modal/booking-modal-provider";
import { PendingBookingRequests } from "@/components/features/bookings/pending-booking-requests";
import { CrmBookingsRealtimeBridge } from "@/components/features/bookings/crm-bookings-realtime-bridge";
import { CrmPendingBookingAlert } from "@/components/features/notifications/crm-pending-booking-alert";
import { CrmOperationalAlertBar } from "@/components/features/notifications/crm-operational-alert-bar";
import { GlobalServiceStartProvider } from "@/components/features/bookings/global-service-start-provider";
import { GlobalServiceCompletionProvider } from "@/components/features/bookings/global-service-completion-provider";
import { getAgentCoachAvailability } from "@/lib/agents/config";
import { RetainedWorkspaceProvider } from "@/components/features/dashboard/retained-workspace-provider";
import { isRetainedWorkspaceEnabled } from "@/lib/config/mvp-flags";
import { getFrontDeskContext } from "@/lib/queries/crm-context";
import { CrmOperationalAlertOverlay } from "@/components/features/notifications/crm-operational-alert-overlay";

const crmPwa = WORKSPACE_PWA_CONFIG.crm;

export const metadata: Metadata = {
  applicationName: crmPwa.name,
  manifest: crmPwa.manifestPath,
  title: {
    template: `%s | ${crmPwa.name}`,
    default: crmPwa.name,
  },
  appleWebApp: {
    capable: true,
    title: crmPwa.shortName,
    statusBarStyle: "default",
  },
  icons: {
    icon: [
      { url: crmPwa.icons.icon48, sizes: "48x48", type: "image/png" },
      { url: crmPwa.icons.icon192, sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: crmPwa.icons.apple180, sizes: "180x180", type: "image/png" }],
  },
};

export default async function CrmLayout({ children }: { children: React.ReactNode }) {
  const [frontDesk, staffCtx, hdrs] = await Promise.all([
    getFrontDeskContext(),
    getLayoutStaffContext().catch(() => null),
    headers(),
  ]);
  const isExternalLiveWindow = hdrs.get("x-cradle-live-external") === "1";
  const staffDisplayName = staffCtx?.me?.nickname || staffCtx?.me?.full_name || "CRM Operator";
  const userEmail = staffCtx?.user?.email ?? null;
  const staffId = staffCtx?.me?.id;
  const branchId = frontDesk.branchId;
  const branchName = frontDesk.branchName;
  const coachAvailability = getAgentCoachAvailability({
    workspace: "crm",
    role: frontDesk.role,
  });
  const canShowCoach =
    !isExternalLiveWindow && coachAvailability.available && frontDesk.userId && branchId;
  const scopeKey =
    frontDesk.userId && branchId ? `${frontDesk.userId}:${frontDesk.role}:${branchId}` : null;
  const retainedChildren =
    branchId && frontDesk.userId ? (
      <RetainedWorkspaceProvider
        workspace="crm"
        userId={frontDesk.userId}
        role={frontDesk.role}
        branchId={branchId}
        enabled={isRetainedWorkspaceEnabled("crm") && !isExternalLiveWindow}
        warmupSlot={
          !isExternalLiveWindow && scopeKey ? (
            <CrmWorkspaceWarmup scopeKey={scopeKey} branchId={branchId} />
          ) : null
        }
      >
        {children}
      </RetainedWorkspaceProvider>
    ) : (
      children
    );
  const workspaceContent = branchId && !isExternalLiveWindow ? (
    <AdministrativeBookingModalProvider
      key={`booking-modal-${branchId}`}
      branchId={branchId}
      branchName={branchName}
    >
      <PendingBookingRequests />
      <GlobalServiceCompletionProvider branchId={branchId}>
        {process.env.CRADLEHUB_SERVICE_REMINDERS_ENABLED === "true" ? (
          <GlobalServiceStartProvider key={branchId} branchId={branchId}>
            {retainedChildren}
          </GlobalServiceStartProvider>
        ) : (
          retainedChildren
        )}
      </GlobalServiceCompletionProvider>
    </AdministrativeBookingModalProvider>
  ) : (
    retainedChildren
  );

  return (
    <div className="cs-crm-workspace">
      <Suspense fallback={null}>
        <DesktopPwaSessionGuard
          workspace="crm"
          isExternalLiveWindow={isExternalLiveWindow}
        />
      </Suspense>
      {!isExternalLiveWindow ? <WorkspacePwaRuntime workspace="crm" /> : null}
      {!isExternalLiveWindow ? <CrmDualScreenLauncher /> : null}
      {!isExternalLiveWindow ? (
        <Suspense fallback={null}>
          <WorkspaceInactivityGuard
            userEmail={userEmail}
            displayName={staffDisplayName}
            role={frontDesk.role}
          />
        </Suspense>
      ) : null}
      {branchId && !isExternalLiveWindow ? (
        <CrmStationControlBar
          key={`station-bar-${branchId}:${staffId ?? frontDesk.userId}`}
          branchId={branchId}
          branchName={branchName}
          currentUserId={frontDesk.userId}
          currentStaffId={staffId}
          currentStaffName={staffDisplayName}
          role={frontDesk.role}
        />
      ) : null}
      {branchId ? <CrmBookingsRealtimeBridge branchId={branchId} /> : null}
      <WorkspaceOnlyPresentation>
      {branchId ? (
        <CrmOperationalAlertOverlay>
          <CrmOperationalAlertBar branchId={branchId} role={frontDesk.role} />
        </CrmOperationalAlertOverlay>
      ) : null}
      {branchId &&
      frontDesk.role === "crm" &&
      process.env.CRADLEHUB_PENDING_BOOKING_ALERTS_ENABLED === "true" ? (
        <CrmPendingBookingAlert branchId={branchId} userId={frontDesk.userId} />
      ) : null}

      </WorkspaceOnlyPresentation>

      {canShowCoach ? (
        <AgentCoachProvider
          workspace="crm"
          role={frontDesk.role}
          branchId={branchId}
          branchName={branchName}
          userId={frontDesk.userId}
        >
          {workspaceContent}
          <WorkspaceOnlyPresentation>
            <CoachBubble />
            <InlineTip />
          </WorkspaceOnlyPresentation>
        </AgentCoachProvider>
      ) : (
        workspaceContent
      )}
    </div>
  );
}
