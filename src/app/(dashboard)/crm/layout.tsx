import { Suspense } from "react";
import { WorkspaceOnlyPresentation } from "@/components/features/cradle-live/workspace-only-presentation";
import { CrmStationControlBar } from "@/components/features/crm/station/crm-station-control-bar";
import { WorkspaceInactivityGuard } from "@/components/features/crm/station/workspace-inactivity-guard";
import { getLayoutStaffContext } from "@/lib/queries/staff-context";
/**
 * CRM Route Layout — Phase 9F
 *
 * Wraps all /crm/* routes with background route warm-up and the AI coach.
 *
 * This layout is nested inside (dashboard)/layout.tsx, which already
 * renders the sidebar, header, and main scroll container.
 */

import { WorkspaceRoutePrefetcher } from "@/components/features/workspace/workspace-route-prefetcher";
import { CRM_PREFETCH } from "@/components/features/workspace/workspace-prefetch-config";
import { AgentCoachProvider } from "@/components/agent/agent-context-provider";
import { CoachBubble } from "@/components/agent/coach-bubble";
import { InlineTip } from "@/components/agent/inline-tip";
import { AdministrativeBookingModalProvider } from "@/components/features/bookings/administrative-booking-modal-provider";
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

export default async function CrmLayout({ children }: { children: React.ReactNode }) {
  const [frontDesk, staffCtx] = await Promise.all([
    getFrontDeskContext(),
    getLayoutStaffContext().catch(() => null),
  ]);
  const staffDisplayName = staffCtx?.me?.nickname || staffCtx?.me?.full_name || "CRM Operator";
  const userEmail = staffCtx?.user?.email ?? null;
  const staffId = staffCtx?.me?.id;
  const branchId = frontDesk.branchId;
  const branchName = frontDesk.branchName;
  const coachAvailability = getAgentCoachAvailability({
    workspace: "crm",
    role: frontDesk.role,
  });
  const canShowCoach = coachAvailability.available && frontDesk.userId && branchId;
  const retainedChildren =
    branchId && frontDesk.userId ? (
      <RetainedWorkspaceProvider
        workspace="crm"
        userId={frontDesk.userId}
        role={frontDesk.role}
        branchId={branchId}
        enabled={isRetainedWorkspaceEnabled("crm")}
      >
        {children}
      </RetainedWorkspaceProvider>
    ) : (
      children
    );
  const workspaceContent = branchId ? (
    <AdministrativeBookingModalProvider
      key={`booking-modal-${branchId}`}
      branchId={branchId}
      branchName={branchName}
    >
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
        <WorkspaceInactivityGuard
          userEmail={userEmail}
          displayName={staffDisplayName}
          role={frontDesk.role}
        />
      </Suspense>
      {branchId ? (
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

      {/* Background route warm-up for CRM workspace */}
      <WorkspaceRoutePrefetcher
        eagerIdle
        config={CRM_PREFETCH}
        mobileIdleRoutes={["/crm/today", "/crm/schedule"]}
      />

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
