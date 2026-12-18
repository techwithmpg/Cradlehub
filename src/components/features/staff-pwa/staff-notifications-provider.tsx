"use client";

import {
  createContext,
  Suspense,
  use,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import {
  requiresScannerDocumentNavigation,
} from "@/lib/scanner/camera-navigation";
import {
  StaffNotificationToastController,
  type IncomingStaffToastInput,
} from "@/lib/staff-pwa/toast-notifications";
import type { StaffProfileReminderPayload } from "@/lib/staff-pwa/profile-readiness-server";
import { StaffToastBanner } from "@/components/features/staff-pwa/staff-toast-banner";

type StaffNotificationWorkspace = "staff" | "driver" | "utility" | "crm";
export type StaffRealtimeStatus = "connecting" | "connected" | "disconnected" | "unavailable";

const REMINDER_BLOCKED_PREFIXES = [
  "/staff/scan",
  "/staff/progress",
  "/staff/driver/map",
  "/staff/driver/trips",
  "/staff/utility/rooms",
];
const PROFILE_REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function readReminderRecord(key: string): { at: number; signature: string } | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: unknown; signature?: unknown };
    if (typeof parsed.at === "number" && typeof parsed.signature === "string") {
      return { at: parsed.at, signature: parsed.signature };
    }
    return null;
  } catch {
    return null;
  }
}

function writeReminderRecord(key: string, at: number, signature: string) {
  try {
    window.localStorage.setItem(key, JSON.stringify({ at, signature }));
  } catch {
    // Ignore storage quota / private mode failures gracefully.
  }
}

function clearReminderRecord(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage failures.
  }
}

type StaffNotificationsContextValue = {
  staffId: string;
  branchId?: string | null;
  workspace: StaffNotificationWorkspace;
  unreadCount: number;
  realtimeStatus: StaffRealtimeStatus;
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
  profileReminder = null,
  children,
}: {
  staffId: string;
  branchId?: string | null;
  workspace: StaffNotificationWorkspace;
  defaultNoticesHref?: string;
  profileReminder?: StaffProfileReminderPayload | Promise<StaffProfileReminderPayload | null> | null;
  children: ReactNode;
}) {
  const router = useRouter();
  const [unreadCount, setUnreadCount] = useState(0);
  const [realtimeStatus, setRealtimeStatus] = useState<StaffRealtimeStatus>("connecting");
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
                  const destination = new URL(
                    href,
                    window.location.href
                  );

                  if (
                    destination.origin === window.location.origin &&
                    requiresScannerDocumentNavigation(
                      window.location.pathname,
                      destination.pathname
                    )
                  ) {
                    window.location.assign(destination.href);
                    return;
                  }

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
    let subscribedOnce = false;

    const initialSyncTimer = window.setTimeout(() => {
      if (active) void refreshUnreadCount();
    }, 0);

    let supabase: ReturnType<typeof createClient> | null = null;
    try {
      supabase = createClient();
    } catch {
      supabase = null;
    }

    if (!supabase) {
      queueMicrotask(() => {
        if (active) setRealtimeStatus("unavailable");
      });
    }

    const realtimeFilter =
      workspace === "crm"
        ? branchId
          ? `branch_id=eq.${branchId}`
          : "target_workspace=eq.crm"
        : `recipient_staff_id=eq.${staffId}`;

    const channel = supabase
      ? supabase.channel(`staff-layout-notices:${workspace}:${staffId}:${branchId ?? "any"}`).on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "workspace_notifications",
            filter: realtimeFilter,
          },
          (payload) => handleRealtimeNotice(payload)
        )
      : null;

    function handleRealtimeNotice(
      payload: {
        eventType: string;
        new?: unknown;
        old?: unknown;
      },
      utilityBranchOnly = false
    ) {
      if (!active) return;
      const row = (payload.new ?? payload.old ?? null) as {
        id?: string;
        dedupe_key?: string | null;
        type?: string | null;
        priority?: string | null;
        requires_action?: boolean | null;
        target_workspace?: string;
        target_role?: string | null;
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

      if (utilityBranchOnly) {
        if (
          !row ||
          !branchId ||
          row.branch_id !== branchId ||
          row.recipient_staff_id ||
          row.target_workspace !== "utility" ||
          (row.target_role && row.target_role !== "utility") ||
          row.entity_type !== "branch_resource" ||
          row.type !== "booking_status_changed" ||
          typeof row.dedupe_key !== "string" ||
          !row.dedupe_key.startsWith("utility-turnover-alert:")
        )
          return;
      }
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
      if (workspace === "driver") {
        window.dispatchEvent(new Event("CRADLEHUB_DRIVER_DISPATCH_UPDATE"));
      }
    }

    if (channel && workspace === "utility" && branchId) {
      channel.on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "workspace_notifications",
          filter: `branch_id=eq.${branchId}`,
        },
        (payload) => handleRealtimeNotice(payload, true)
      );
    }

    channel?.subscribe((status) => {
      if (!active) return;
      if (status === "SUBSCRIBED") {
        setRealtimeStatus("connected");

        if (subscribedOnce) {
          void refreshUnreadCount();
          routerRef.current.refresh();
        }

        subscribedOnce = true;
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        setRealtimeStatus("disconnected");
      }
    });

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
        window.dispatchEvent(new Event("CRADLEHUB_DRIVER_DISPATCH_UPDATE"));
        routerRef.current.refresh();
      }
    };

    const handleOnlineOrVisible = () => {
      if (active && document.visibilityState === "visible") {
        void refreshUnreadCount();
        routerRef.current.refresh();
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
      realtimeStatus,
      setUnreadCount,
      refreshUnreadCount,
      presentNotificationToast,
    }),
    [
      staffId,
      branchId,
      workspace,
      unreadCount,
      realtimeStatus,
      refreshUnreadCount,
      presentNotificationToast,
    ]
  );

  return (
    <StaffNotificationsContext.Provider value={value}>
      {children}
      <Suspense fallback={null}>
        <StaffProfileReminder payload={profileReminder} defaultNoticesHref={defaultNoticesHref} />
      </Suspense>
    </StaffNotificationsContext.Provider>
  );
}

function StaffProfileReminder({
  payload,
  defaultNoticesHref,
}: {
  payload: StaffProfileReminderPayload | Promise<StaffProfileReminderPayload | null> | null;
  defaultNoticesHref: string;
}) {
  const profileReminder = payload && "then" in payload ? use(payload) : payload;
  const { staffId, workspace, presentNotificationToast } = useContext(StaffNotificationsContext)!;
  const pathname = usePathname() ?? "";

  useEffect(() => {
    if (!staffId || !profileReminder) return;
    const storageKey = `cradlehub:profile-reminder:${staffId}`;
    if (profileReminder.outstandingCount === 0) {
      clearReminderRecord(storageKey);
      return;
    }
    if (REMINDER_BLOCKED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
      return;
    }
    const timer = window.setTimeout(() => {
      const now = Date.now();
      const prior = readReminderRecord(storageKey);
      if (
        prior &&
        prior.signature === profileReminder.signature &&
        now - prior.at < PROFILE_REMINDER_COOLDOWN_MS
      ) {
        return;
      }
      const dateKey = new Date(now).toISOString().slice(0, 10);
      writeReminderRecord(storageKey, now, profileReminder.signature);
      presentNotificationToast({
        dedupeKey: `profile-readiness:${staffId}:${dateKey}:${profileReminder.signature}`,
        type: "attendance_reminder",
        priority: "normal",
        requiresAction: false,
        title: `Profile setup: ${profileReminder.outstandingCount} item${profileReminder.outstandingCount === 1 ? "" : "s"} remaining`,
        body: profileReminder.summaryText,
        actionHref: profileReminder.primaryHref,
        workspace,
        fallbackHref: defaultNoticesHref,
      });
    }, 900);
    return () => window.clearTimeout(timer);
  }, [staffId, profileReminder, pathname, presentNotificationToast, workspace, defaultNoticesHref]);

  return null;
}
