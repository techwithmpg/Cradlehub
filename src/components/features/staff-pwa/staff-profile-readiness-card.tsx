"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Lock,
  MinusCircle,
  Radio,
  ShieldCheck,
  Wifi,
  WifiOff,
} from "lucide-react";
import { UserAvatar } from "@/components/shared/user-avatar";
import { NotificationSettingsPanel } from "@/components/features/notifications/notification-settings-dialog";
import { useStaffNotifications } from "@/components/features/staff-pwa/staff-notifications-provider";
import {
  evaluateStaffOperationalProfileReadiness,
  type ProfileChecklistItem,
  type ProfileRequirementStatus,
} from "@/lib/staff/profile-completeness";
import type {
  StaffMoreReadinessData,
  StaffReadinessSourceStaff,
} from "@/lib/staff-pwa/profile-readiness-server";

function subscribeOnline(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

type ClientRuntimeSignals = {
  hydrated: boolean;
  swReady: boolean | null;
  notificationPermission: NotificationPermission | "unsupported" | "unavailable";
  pushSubscribed: boolean | null;
  geolocationPermission: PermissionState | "unsupported" | "unavailable";
};

function useClientReadinessSignals(): ClientRuntimeSignals {
  const [signals, setSignals] = useState<ClientRuntimeSignals>({
    hydrated: false,
    swReady: null,
    notificationPermission: "unavailable",
    pushSubscribed: null,
    geolocationPermission: "unavailable",
  });

  useEffect(() => {
    let active = true;
    async function probe() {
      const notifPerm: ClientRuntimeSignals["notificationPermission"] =
        typeof Notification !== "undefined" ? Notification.permission : "unsupported";

      let swReady: boolean | null = null;
      let pushSub: boolean | null = null;
      if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        try {
          const reg = await navigator.serviceWorker.getRegistration("/");
          swReady = Boolean(reg?.active || reg?.installing || reg?.waiting);
          if (reg && "pushManager" in reg) {
            const sub = await reg.pushManager.getSubscription();
            pushSub = Boolean(sub);
          } else {
            pushSub = false;
          }
        } catch {
          swReady = null;
          pushSub = null;
        }
      } else {
        swReady = false;
        pushSub = false;
      }

      let geoPerm: ClientRuntimeSignals["geolocationPermission"] = "unavailable";
      if (typeof navigator !== "undefined" && "permissions" in navigator) {
        try {
          const perm = await navigator.permissions.query({ name: "geolocation" });
          geoPerm = perm.state;
        } catch {
          geoPerm = "unavailable";
        }
      }

      if (active) {
        setSignals({
          hydrated: true,
          swReady,
          notificationPermission: notifPerm,
          pushSubscribed: pushSub,
          geolocationPermission: geoPerm,
        });
      }
    }
    void probe();
    return () => {
      active = false;
    };
  }, []);

  return signals;
}

function statusPill(status: ProfileRequirementStatus) {
  switch (status) {
    case "complete":
      return {
        label: "Complete",
        className: "bg-[#DFE8DF] text-[#163A2B]",
        icon: <CheckCircle2 size={14} className="shrink-0 text-[#1F5A3F]" aria-hidden="true" />,
      };
    case "incomplete":
      return {
        label: "Action needed",
        className: "bg-[#F9EDCE] text-[#7D5211]",
        icon: <AlertCircle size={14} className="shrink-0 text-[#A16207]" aria-hidden="true" />,
      };
    case "requires_management":
      return {
        label: "Management required",
        className: "bg-[#FAE2E2] text-[#9B2218]",
        icon: <Lock size={14} className="shrink-0 text-[#B42318]" aria-hidden="true" />,
      };
    case "not_applicable":
      return {
        label: "Not applicable",
        className: "bg-stone-100 text-stone-600",
        icon: <MinusCircle size={14} className="shrink-0 text-stone-500" aria-hidden="true" />,
      };
    default:
      return {
        label: "Unverified",
        className: "bg-stone-100 text-stone-700",
        icon: <HelpCircle size={14} className="shrink-0 text-stone-500" aria-hidden="true" />,
      };
  }
}

export function StaffMoreProfileReadinessCard({
  readiness = null,
  fallbackStaff = null,
  roleLabel,
  profileHref = "/staff/profile",
}: {
  readiness?: StaffMoreReadinessData | null;
  fallbackStaff?: StaffReadinessSourceStaff | null;
  roleLabel: string;
  profileHref?: string;
}) {
  const [checklistOpen, setChecklistOpen] = useState(false);
  const clientSignals = useClientReadinessSignals();

  const displayName =
    readiness?.displayName ??
    fallbackStaff?.nickname?.trim() ??
    fallbackStaff?.full_name?.trim() ??
    "Staff Member";
  const avatarUrl = readiness?.avatarUrl ?? fallbackStaff?.avatar_url ?? null;
  const branchLabel =
    readiness?.branchName ?? (readiness?.branchId ? "Assigned branch" : "No branch assigned");

  const notifications = useStaffNotifications();
  const evaluation = useMemo(() => {
    const pushSubscribedResolved =
      clientSignals.hydrated && clientSignals.pushSubscribed !== null
        ? clientSignals.pushSubscribed && (readiness?.serverPushSubscribed ?? true)
        : (readiness?.serverPushSubscribed ?? null);

    return evaluateStaffOperationalProfileReadiness({
      staffId: readiness?.staffId ?? fallbackStaff?.id ?? null,
      surface: "staff_pwa",
      fullName: readiness?.fullName ?? fallbackStaff?.full_name ?? null,
      avatarUrl,
      phone: readiness?.phone ?? fallbackStaff?.phone ?? null,
      systemRole: readiness?.systemRole ?? fallbackStaff?.system_role ?? null,
      staffType: readiness?.staffType ?? fallbackStaff?.staff_type ?? null,
      branchId: readiness?.branchId ?? fallbackStaff?.branch_id ?? null,
      isActive: readiness?.isActive ?? fallbackStaff?.is_active ?? false,
      tier: readiness?.tier ?? fallbackStaff?.tier ?? null,
      isScheduleExempt: readiness?.isScheduleExempt ?? null,
      serviceCount: readiness?.serviceCount ?? null,
      scheduleExists: readiness?.scheduleExists ?? null,
      scheduleDetail: readiness?.scheduleDetail ?? null,
      scheduleConflictReason: readiness?.scheduleConflictReason ?? null,
      hasRegisteredDevice: readiness?.hasRegisteredDevice ?? null,
      deviceStatus: readiness?.deviceStatus ?? null,
      activeDeviceCount: readiness?.activeDeviceCount ?? null,
      trustedDeviceCount: readiness?.trustedDeviceCount ?? null,
      revokedDeviceCount: readiness?.revokedDeviceCount ?? null,
      deviceLastSeenAt: readiness?.registeredDeviceLastSeenAt ?? null,
      deviceLastScanAt: readiness?.deviceLastScanAt ?? null,
      deviceLastActivityAt: readiness?.deviceLastActivityAt ?? null,
      deviceTrustedAfter: readiness?.deviceTrustedAfter ?? null,
      notificationPermission: clientSignals.hydrated
        ? clientSignals.notificationPermission
        : "unavailable",
      pushSubscribed: pushSubscribedResolved,
      pushConfigured: readiness?.serverPushConfigured ?? true,
      pushSubscriptionCount: readiness?.pushSubscriptionCount ?? null,
      pushLastSuccessAt: readiness?.pushLastSuccessAt ?? null,
      pushLastFailureAt: readiness?.pushLastFailureAt ?? null,
      pushUpdatedAt: readiness?.pushUpdatedAt ?? null,
      realtimeStatus:
        notifications?.realtimeStatus === "connected"
          ? "connected"
          : notifications?.realtimeStatus === "disconnected"
            ? "offline"
            : notifications?.realtimeStatus === "connecting"
              ? "reconnecting"
              : "unavailable",
    });
  }, [readiness, fallbackStaff, avatarUrl, clientSignals, notifications?.realtimeStatus]);

  const sortedChecklist = useMemo(() => {
    const rank: Record<ProfileChecklistItem["status"], number> = {
      incomplete: 0,
      requires_management: 1,
      unavailable: 2,
      complete: 3,
      not_applicable: 4,
    };
    return [...evaluation.items].sort(
      (a, b) => rank[a.status] - rank[b.status] || a.priority - b.priority
    );
  }, [evaluation.items]);

  return (
    <section
      id="profile-readiness"
      aria-label="Profile completion summary"
      className="sp-hero-service text-[#FFFDF8]"
    >
      <div className="flex items-start gap-3.5">
        <Link href={profileHref} className="shrink-0">
          <UserAvatar
            name={displayName}
            imageUrl={avatarUrl}
            size="sm"
            className="size-15 border-2 border-[#C8A96B]/75"
            fallbackClassName="bg-[#0E2B20] text-base text-[#EEE3CA]"
          />
        </Link>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="font-display truncate text-[21px] font-normal leading-tight text-[#FFFDF8]">
                {displayName}
              </h2>
              <p className="mt-0.5 truncate text-xs text-white/80">
                {roleLabel} · {branchLabel}
              </p>
            </div>
            <span className="shrink-0 rounded-full border border-[#C8A96B]/50 bg-[#0E2B20]/80 px-2.5 py-0.5 text-xs font-bold text-[#EEE3CA]">
              {evaluation.percentComplete}%
            </span>
          </div>

          <div
            role="progressbar"
            aria-label="Profile completion percentage"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={evaluation.percentComplete}
            className="mt-3 h-2 w-full overflow-hidden rounded-full bg-white/20"
          >
            <div
              className="h-full rounded-full bg-[#C8A96B] transition-[width] duration-300"
              style={{ width: `${evaluation.percentComplete}%` }}
            />
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-white/90">
            <span>
              {evaluation.outstandingCount > 0
                ? `${evaluation.outstandingCount} applicable requirement${evaluation.outstandingCount === 1 ? "" : "s"} remaining`
                : "All applicable setup requirements complete"}
              {evaluation.unavailableCount > 0
                ? ` · ${evaluation.unavailableCount} unverified`
                : ""}
            </span>
          </div>
        </div>
      </div>

      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <Link
          href={evaluation.primaryActionHref}
          className="inline-flex min-h-10 flex-1 items-center justify-center rounded-full bg-[#C8A96B] px-4 text-xs font-bold text-[#0E2B20] transition active:scale-[0.99]"
        >
          {evaluation.primaryActionLabel}
        </Link>
        <button
          type="button"
          onClick={() => setChecklistOpen((prev) => !prev)}
          aria-expanded={checklistOpen}
          className="inline-flex min-h-10 items-center gap-1 rounded-full border border-white/25 bg-white/10 px-3.5 text-xs font-semibold text-[#FFFDF8] transition hover:bg-white/15"
        >
          Checklist
          {checklistOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>

      {checklistOpen ? (
        <div className="mt-3.5 rounded-2xl border border-[#DEDFD5] bg-[#FFFDF8] p-3 text-[#1B2821]">
          <p className="mb-2 text-[11px] font-medium text-[#5A685F]">
            Role-aware setup requirements ({evaluation.completedCount}/
            {evaluation.applicableVerifiedCount} verified). Staff cannot self-approve management
            fields.
          </p>
          <ul className="divide-y divide-[#DEDFD5]/75">
            {sortedChecklist.map((item) => {
              const pill = statusPill(item.status);
              return (
                <li
                  key={item.id}
                  className="flex items-start justify-between gap-2.5 py-2.5 first:pt-1 last:pb-1"
                >
                  <div className="flex min-w-0 items-start gap-2">
                    <span className="mt-0.5">{pill.icon}</span>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#163A2B]">{item.label}</div>
                      <p className="mt-0.5 text-[11px] leading-snug text-[#5A685F]">
                        {item.detail}
                      </p>
                      {item.actionHref && item.actionLabel ? (
                        <Link
                          href={item.actionHref}
                          className="mt-1 inline-block text-[11px] font-bold text-[#163A2B] underline"
                        >
                          {item.actionLabel}
                        </Link>
                      ) : null}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${pill.className}`}
                  >
                    {pill.label}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export function StaffSystemReadinessCard({
  readiness = null,
  role = "staff",
  isDriver = false,
}: {
  readiness?: StaffMoreReadinessData | null;
  role?: string;
  isDriver?: boolean;
}) {
  const notifications = useStaffNotifications();
  const clientSignals = useClientReadinessSignals();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const online = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true
  );

  const realtimeLabel = !online
    ? "Offline (paused)"
    : notifications?.realtimeStatus === "connected"
      ? "Subscribed"
      : notifications?.realtimeStatus === "disconnected"
        ? "Disconnected · retrying"
        : notifications?.realtimeStatus === "unavailable"
          ? "Unavailable"
          : "Connecting…";

  const permissionLabel =
    clientSignals.notificationPermission === "granted"
      ? "Granted"
      : clientSignals.notificationPermission === "denied"
        ? "Blocked in browser"
        : clientSignals.notificationPermission === "default"
          ? "Not enabled yet"
          : clientSignals.notificationPermission === "unsupported"
            ? "Browser unsupported"
            : "Checking…";

  const pushLabel =
    readiness?.serverPushConfigured === false
      ? "Push not configured on server"
      : clientSignals.pushSubscribed === true && readiness?.serverPushSubscribed !== false
        ? "Active on this device"
        : clientSignals.pushSubscribed === false
          ? "No active browser subscription"
          : readiness?.serverPushSubscribed === true
            ? "Registered on account (checking browser)"
            : "Checking…";

  const formatVerifiedTime = (iso: string | null | undefined) => {
    if (!iso) return null;
    const ms = new Date(iso).getTime();
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toLocaleString("en-PH", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  };

  const deviceValue =
    readiness?.deviceStatus === "not_required"
      ? "Not required for role"
      : readiness?.deviceStatus === "trusted"
        ? `${readiness.registeredDeviceLabel || "Attendance phone"} (Trusted)`
        : readiness?.deviceStatus === "pending_trust"
          ? `${readiness.registeredDeviceLabel || "Attendance phone"} (Pending trust)`
          : readiness?.deviceStatus === "security_blocked"
            ? "Security restricted"
            : readiness?.deviceStatus === "revoked"
              ? "Previous phone revoked"
              : readiness?.hasRegisteredDevice === true
                ? readiness.registeredDeviceLabel || "Registered"
                : readiness?.hasRegisteredDevice === false
                  ? "Not registered on this device"
                  : "Unverified";

  const pushLastAccepted = formatVerifiedTime(readiness?.pushLastSuccessAt);
  const pushLastFailed = formatVerifiedTime(readiness?.pushLastFailureAt);
  const deviceLastActivity = formatVerifiedTime(
    readiness?.deviceLastActivityAt ?? readiness?.registeredDeviceLastSeenAt
  );

  const rows = [
    {
      label: "Account",
      value:
        readiness?.isActive === false
          ? "Inactive"
          : readiness
            ? "Authenticated & active"
            : "Signed in",
      ok: readiness?.isActive !== false,
    },
    {
      label: "Internet connectivity",
      value: online ? "Online" : "Offline",
      ok: online,
    },
    {
      label: "Realtime channel",
      value: realtimeLabel,
      ok: online && notifications?.realtimeStatus === "connected",
    },
    {
      label: "Service worker",
      value:
        clientSignals.swReady === true
          ? "Registered"
          : clientSignals.swReady === false
            ? "Not active"
            : "Checking…",
      ok: clientSignals.swReady === true,
    },
    {
      label: "Notification permission",
      value: permissionLabel,
      ok: clientSignals.notificationPermission === "granted",
    },
    {
      label: "Push subscription",
      value: pushLabel,
      ok: clientSignals.pushSubscribed === true && readiness?.serverPushSubscribed !== false,
    },
    ...(pushLastAccepted
      ? [
          {
            label: "Last push accepted by provider",
            value: pushLastAccepted,
            ok: true,
          },
        ]
      : []),
    ...(pushLastFailed
      ? [
          {
            label: "Last push delivery failure",
            value: pushLastFailed,
            ok: false,
          },
        ]
      : []),
    {
      label: "Attendance phone",
      value: deviceValue,
      ok:
        readiness?.deviceStatus === "not_required" ||
        readiness?.deviceStatus === "trusted" ||
        readiness?.hasRegisteredDevice === true,
    },
    ...(deviceLastActivity
      ? [
          {
            label: "Last device activity",
            value: deviceLastActivity,
            ok: true,
          },
        ]
      : []),
    ...(isDriver
      ? [
          {
            label: "Driver location permission",
            value:
              clientSignals.geolocationPermission === "granted"
                ? "Granted"
                : clientSignals.geolocationPermission === "denied"
                  ? "Blocked in browser"
                  : clientSignals.geolocationPermission === "prompt"
                    ? "Prompt on next trip"
                    : "Unverified",
            ok: clientSignals.geolocationPermission === "granted",
          },
        ]
      : []),
  ];

  return (
    <section
      aria-label="System readiness"
      className="rounded-[22px] border border-[#DEDFD5] bg-[#FFFDF8] p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="grid size-8 place-items-center rounded-xl bg-[#DFE8DF] text-[#163A2B]">
            {online ? (
              <ShieldCheck size={16} aria-hidden="true" />
            ) : (
              <WifiOff size={16} className="text-[#A44B3F]" aria-hidden="true" />
            )}
          </span>
          <div>
            <h3 className="text-[13.5px] font-semibold text-[#163A2B]">System readiness</h3>
            <p className="text-[10.5px] text-[#6B766E]">
              Live connection, push delivery &amp; device checks
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-[#EDF0E7] px-2.5 py-0.5 text-[10px] font-semibold text-[#163A2B]">
          {online ? <Wifi size={11} /> : <Radio size={11} />}
          {online ? "Online" : "Offline"}
        </span>
      </div>

      <dl className="mt-3 divide-y divide-[#DEDFD5]/75 text-xs">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-3 py-2">
            <dt className="text-[#5A685F]">{row.label}</dt>
            <dd
              className={`text-right font-semibold ${row.ok ? "text-[#163A2B]" : "text-[#8F5915]"}`}
            >
              {row.value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setSettingsOpen((prev) => !prev)}
          aria-expanded={settingsOpen}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-[#DEDFD5] bg-[#F7F3EB] px-3.5 text-[11.5px] font-semibold text-[#163A2B]"
        >
          {settingsOpen ? "Hide alert repair & test push" : "Test alert delivery / Repair push"}
        </button>
        <Link
          href={
            isDriver ? "/staff/driver/profile#attendance-phone" : "/staff/profile#attendance-phone"
          }
          className="text-[11px] font-semibold text-[#8F733D] underline"
        >
          Manage device
        </Link>
      </div>

      {settingsOpen ? (
        <div className="mt-3 rounded-xl border border-[#DEDFD5] bg-[#F7F3EB]/70 p-3">
          <NotificationSettingsPanel role={role} compact />
        </div>
      ) : null}
    </section>
  );
}
