"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import {
  StaffNotificationToastController,
  type IncomingStaffToastInput,
} from "@/lib/staff-pwa/toast-notifications";
import { StaffToastBanner } from "@/components/features/staff-pwa/staff-toast-banner";

type StaffNotificationWorkspace = "staff" | "driver" | "utility" | "crm";

type StaffNotificationsContextValue = {
  staffId: string;
  branchId?: string | null;
  workspace: StaffNotificationWorkspace;
  unreadCount: number;
  setUnreadCount: (count: number) => void;
  refreshUnreadCount: () => Promise<void>;
  presentNotificationToast: (input: IncomingStaffToastInput) => void;
};

const StaffNotificationsContext = createContext<StaffNotificationsContextValue | null>(null);

export function useStaffNotifications(): StaffNotificationsContextValue | null {
  return useContext(StaffNotificationsContext);
}

export function StaffNotificationsProvider({
  staffId,
  branchId,
  workspace,
  defaultNoticesHref = "/staff/notices",
  children,
}: {
  staffId: string;
  branchId?: string | null;
  workspace: StaffNotificationWorkspace;
  defaultNoticesHref?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const [unreadCount, setUnreadCount] = useState(0);
  const controllerRef = useRef<StaffNotificationToastController | null>(null);
  const routerRef = useRef(router);
  const workspaceRef = useRef(workspace);
  const defaultHrefRef = useRef(defaultNoticesHref);

  useEffect(() => {
    routerRef.current = router;
    workspaceRef.current = workspace;
    defaultHrefRef.current = defaultNoticesHref;
  }, [router, workspace, defaultNoticesHref]);

  const getController = useCallback(() => {
    if (controllerRef.current) return controllerRef.current;

    const controller = new StaffNotificationToastController({
      staffId,
      adapter: {
        show: (item, { toastKey, onDismiss }) => {
          return toast.custom(
            (toastId) => (
              <StaffToastBanner
                item={item}
                onDismiss={() => {
                  toast.dismiss(toastId);
                  onDismiss();
                }}
                onAction={(href) => {
                  toast.dismiss(toastId);
                  onDismiss();
                  routerRef.current.push(href);
                }}
              />
            ),
            {
              id: `staff-toast:${toastKey}`,
              duration: item.duration,
              onDismiss: () => onDismiss(),
              onAutoClose: () => onDismiss(),
            }
          );
        },
        dismiss: (toastId) => toast.dismiss(toastId),
      },
    });
    controllerRef.current = controller;
    return controller;
  }, [staffId]);

  useEffect(() => {
    return () => {
      controllerRef.current?.clearActive();
      controllerRef.current = null;
    };
  }, [staffId]);

  const presentNotificationToast = useCallback(
    (input: IncomingStaffToastInput) => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      getController().enqueue({
        ...input,
        workspace: input.workspace ?? workspaceRef.current,
        fallbackHref: input.fallbackHref ?? defaultHrefRef.current,
      });
    },
    [getController]
  );

  const refreshUnreadCount = useCallback(async () => {
    if (!staffId) return;
    try {
      const response = await fetch("/api/staff/notices", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as {
        unreadCount?: number;
        error?: string | null;
      };
      if (!data.error && typeof data.unreadCount === "number") {
        setUnreadCount(data.unreadCount);
      }
    } catch {
      // Preserve last known unread count while transiently offline.
    }
  }, [staffId]);

  useEffect(() => {
    if (!staffId) return;
    let active = true;

    const initialSyncTimer = window.setTimeout(() => {
      if (active) void refreshUnreadCount();
    }, 0);

    let supabase: ReturnType<typeof createClient> | null = null;
    try {
      supabase = createClient();
    } catch {
      supabase = null;
    }

    const realtimeFilter =
      workspace === "crm"
        ? branchId
          ? `branch_id=eq.${branchId}`
          : "target_workspace=eq.crm"
        : `recipient_staff_id=eq.${staffId}`;

    const channel = supabase
      ? supabase
          .channel(`staff-layout-notices:${workspace}:${staffId}:${branchId ?? "any"}`)
          .on(
            "postgres_changes",
            {
              event: "*",
              schema: "public",
              table: "workspace_notifications",
              filter: realtimeFilter,
            },
            (payload) => {
              const row = (payload.new ?? payload.old ?? null) as {
                id?: string;
                dedupe_key?: string | null;
                type?: string | null;
                priority?: string | null;
                requires_action?: boolean | null;
                target_workspace?: string;
                recipient_staff_id?: string | null;
                branch_id?: string | null;
                entity_type?: string | null;
                entity_id?: string | null;
                action_href?: string | null;
                created_at?: string | null;
                metadata?: unknown;
                title?: string | null;
                body?: string | null;
              } | null;
              if (row?.target_workspace && row.target_workspace !== workspace) return;
              if (workspace === "crm") {
                if (branchId && row?.branch_id && row.branch_id !== branchId) return;
                if (row?.recipient_staff_id && row.recipient_staff_id !== staffId) return;
              } else if (row?.recipient_staff_id && row.recipient_staff_id !== staffId) {
                return;
              }

              void refreshUnreadCount();
              if (payload.eventType === "INSERT" && row?.title) {
                presentNotificationToast({
                  id: row.id ?? null,
                  dedupeKey: row.dedupe_key ?? null,
                  type: row.type ?? null,
                  priority: row.priority ?? null,
                  requiresAction: row.requires_action ?? null,
                  title: row.title,
                  body: row.body ?? null,
                  actionHref: row.action_href ?? null,
                  createdAt: row.created_at ?? null,
                  metadata: row.metadata,
                  entityType: row.entity_type ?? null,
                  entityId: row.entity_id ?? null,
                  workspace,
                  fallbackHref: defaultHrefRef.current,
                });
              }
              routerRef.current.refresh();
            }
          )
          .subscribe()
      : null;

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: unknown;
        notificationId?: unknown;
        actionHref?: unknown;
        title?: unknown;
        body?: unknown;
      } | null;
      if (!data || typeof data !== "object") return;

      if (data.type === "CRADLEHUB_PUSH_RECONCILE") {
        void refreshUnreadCount();
        const title = typeof data.title === "string" && data.title.trim() ? data.title : null;
        if (title) {
          presentNotificationToast({
            id: typeof data.notificationId === "string" ? data.notificationId : null,
            title,
            body: typeof data.body === "string" ? data.body : null,
            actionHref: typeof data.actionHref === "string" ? data.actionHref : null,
            workspace,
            fallbackHref: defaultHrefRef.current,
          });
        }
        routerRef.current.refresh();
      } else if (data.type === "CRADLEHUB_DRIVER_DISPATCH_WAKE") {
        void refreshUnreadCount();
      }
    };

    const handleOnlineOrVisible = () => {
      if (document.visibilityState === "visible") {
        void refreshUnreadCount();
      }
    };

    const syncChannel =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel("cradlehub:staff-notices-sync")
        : null;
    if (syncChannel) {
      syncChannel.onmessage = (event) => {
        const msg = event.data as { type?: string; staffId?: string } | null;
        if (msg?.type === "reconciled" && (!msg.staffId || msg.staffId === staffId)) {
          void refreshUnreadCount();
          routerRef.current.refresh();
        }
      };
    }

    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", handleServiceWorkerMessage);
    }
    document.addEventListener("visibilitychange", handleOnlineOrVisible);
    window.addEventListener("online", handleOnlineOrVisible);

    return () => {
      active = false;
      window.clearTimeout(initialSyncTimer);
      syncChannel?.close();
      if (channel && supabase) {
        void supabase.removeChannel(channel);
      }
      if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", handleServiceWorkerMessage);
      }
      document.removeEventListener("visibilitychange", handleOnlineOrVisible);
      window.removeEventListener("online", handleOnlineOrVisible);
    };
  }, [staffId, branchId, workspace, refreshUnreadCount, presentNotificationToast]);

  const value = useMemo<StaffNotificationsContextValue>(
    () => ({
      staffId,
      branchId,
      workspace,
      unreadCount,
      setUnreadCount,
      refreshUnreadCount,
      presentNotificationToast,
    }),
    [staffId, branchId, workspace, unreadCount, refreshUnreadCount, presentNotificationToast]
  );

  return (
    <StaffNotificationsContext.Provider value={value}>
      {children}
    </StaffNotificationsContext.Provider>
  );
}
