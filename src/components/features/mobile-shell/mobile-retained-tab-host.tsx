"use client";

import {
  Activity,
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMobileNavigationProgress } from "./mobile-navigation-progress-provider";
import { WorkspaceEntityDeltaBridge } from "@/components/features/dashboard/workspace-entity-delta-bridge";
import { AutoPushSubscriptionManager } from "@/components/features/notifications/auto-push-subscription-manager";
import { useWorkspaceEntityDelta } from "@/lib/workspace/entity-delta-bus";
import { WORKSPACE_DOMAIN_EVENT } from "@/components/features/dashboard/workspace-domain-events";

export const MOBILE_INSTANT_NAV_EVENT = "cradlehub:mobile-instant-nav";
const PENDING_NAV_WATCHDOG_MS = 3500;

export function emitMobileInstantNav(href: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ href: string }>(MOBILE_INSTANT_NAV_EVENT, { detail: { href } })
  );
}

/**
 * Canonicalize trailing slashes (notably /staff/ vs /staff) so Link targets
 * and Next.js usePathname() resolve to identical cache keys.
 */
export function normalizeMobileRouteKey(rawPath: string, rawSearch = ""): string {
  let pathPart = rawPath;
  let searchPart = rawSearch;
  const qIndex = rawPath.indexOf("?");
  if (qIndex >= 0 && !rawSearch) {
    pathPart = rawPath.slice(0, qIndex);
    searchPart = rawPath.slice(qIndex + 1);
  }
  const trimmedPath =
    pathPart.length > 1 && pathPart.endsWith("/") ? pathPart.slice(0, -1) : pathPart;
  const search = searchPart.startsWith("?") ? searchPart.slice(1) : searchPart;
  return search ? `${trimmedPath}?${search}` : trimmedPath;
}

class TabContentErrorBoundary extends Component<
  { routeKey: string; onRetry: () => void; children: ReactNode },
  { hasError: boolean }
> {
  constructor(props: { routeKey: string; onRetry: () => void; children: ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (process.env.NODE_ENV === "development") {
      console.error("[MobileRetainedTabHost] tab error:", error, info);
    }
  }

  componentDidUpdate(prevProps: { routeKey: string }) {
    if (prevProps.routeKey !== this.props.routeKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="mx-auto flex min-h-[60dvh] max-w-[460px] items-center justify-center bg-[#F7F3EB] px-4 py-8 text-center"
        >
          <div className="w-full rounded-[22px] border border-[#DFC2BD] bg-[#FAF0EE] p-5 text-[#783E35]">
            <h2 className="text-base font-bold">This view hit a temporary issue</h2>
            <p className="mt-1.5 text-xs leading-relaxed">
              Tap Try again to refresh this screen. Bottom navigation remains ready.
            </p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false });
                this.props.onRetry();
              }}
              className="mt-4 inline-flex min-h-10 items-center justify-center rounded-full bg-[#163A2B] px-5 text-xs font-bold text-[#FFFDF8]"
            >
              Try again
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function MobileFirstLoadSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading mobile view"
      className="mx-auto min-h-dvh w-full max-w-[460px] space-y-4 bg-[#F7F3EB] px-4 pt-5 pb-24"
    >
      <div className="rounded-[20px] border border-[#DEDFD5] bg-[#FFFDF8] p-4 shadow-2xs space-y-2.5">
        <div className="h-5 w-40 animate-pulse rounded-lg bg-[#E7E5DD]" />
        <div className="h-3.5 w-60 animate-pulse rounded-md bg-[#ECEAE2]" />
      </div>

      <div className="grid grid-cols-3 gap-2.5">
        <div className="h-20 animate-pulse rounded-2xl bg-[#E7E5DD]/85" />
        <div className="h-20 animate-pulse rounded-2xl bg-[#E7E5DD]/75" />
        <div className="h-20 animate-pulse rounded-2xl bg-[#E7E5DD]/65" />
      </div>

      <div className="rounded-[20px] border border-[#DEDFD5] bg-[#FFFDF8] p-4 shadow-2xs space-y-3">
        <div className="flex items-center justify-between">
          <div className="h-4 w-28 animate-pulse rounded-md bg-[#E7E5DD]" />
          <div className="h-6 w-20 animate-pulse rounded-full bg-[#ECEAE2]" />
        </div>
        <div className="h-16 w-full animate-pulse rounded-xl bg-[#ECEAE2]" />
        <div className="h-10 w-full animate-pulse rounded-xl bg-[#E7E5DD]" />
      </div>

      <div className="space-y-2.5">
        <div className="h-20 w-full animate-pulse rounded-2xl bg-[#E7E5DD]/80" />
        <div className="h-20 w-full animate-pulse rounded-2xl bg-[#ECEAE2]/75" />
      </div>
    </div>
  );
}

type RetainedTabEntry = {
  key: string;
  pathname: string;
  node: ReactNode;
  scrollTop: number;
  updatedAt: number;
};

type EntriesState = {
  scope: string;
  lastKey: string;
  lastChildren: ReactNode;
  entries: RetainedTabEntry[];
};

const MAX_RETAINED_MOBILE_TABS = 8;

function upsertRetainedEntry(
  prevState: EntriesState,
  scope: string,
  routeKey: string,
  pathname: string,
  children: ReactNode
): EntriesState {
  if (prevState.scope !== scope) {
    return {
      scope,
      lastKey: routeKey,
      lastChildren: children,
      entries: [
        {
          key: routeKey,
          pathname,
          node: children,
          scrollTop: 0,
          updatedAt: Date.now(),
        },
      ],
    };
  }

  const prev = prevState.entries;
  const existingIdx = prev.findIndex((item) => item.key === routeKey);
  if (existingIdx >= 0) {
    const next = [...prev];
    next[existingIdx] = {
      ...next[existingIdx]!,
      node: children,
      updatedAt: Date.now(),
    };
    return { scope, lastKey: routeKey, lastChildren: children, entries: next };
  }

  const appended = [
    ...prev,
    {
      key: routeKey,
      pathname,
      node: children,
      scrollTop: 0,
      updatedAt: Date.now(),
    },
  ];
  const trimmed =
    appended.length > MAX_RETAINED_MOBILE_TABS
      ? appended.slice(appended.length - MAX_RETAINED_MOBILE_TABS)
      : appended;
  return { scope, lastKey: routeKey, lastChildren: children, entries: trimmed };
}

export function MobileRetainedTabHost({
  children,
  branchId,
  identity,
}: {
  children: ReactNode;
  branchId?: string | null;
  identity?: string | null;
}) {
  const rawPathname = usePathname() ?? "";
  const pathname = normalizeMobileRouteKey(rawPathname);
  const searchParams = useSearchParams();
  const search = searchParams?.toString() ?? "";
  const routeKey = normalizeMobileRouteKey(rawPathname, search);
  const router = useRouter();
  const { stopNavigation } = useMobileNavigationProgress();
  const scopedIdentity = identity ?? branchId ?? "default";

  const [entriesState, setEntriesState] = useState<EntriesState>(() => ({
    scope: scopedIdentity,
    lastKey: routeKey,
    lastChildren: children,
    entries: [
      {
        key: routeKey,
        pathname,
        node: children,
        scrollTop: 0,
        updatedAt: Date.now(),
      },
    ],
  }));

  // Render-time synchronization prevents setState-in-effect warnings while
  // ensuring retained tab state and identity isolation stay exact.
  if (
    entriesState.scope !== scopedIdentity ||
    entriesState.lastKey !== routeKey ||
    entriesState.lastChildren !== children
  ) {
    setEntriesState((prevState) =>
      upsertRetainedEntry(prevState, scopedIdentity, routeKey, pathname, children)
    );
  }

  const [pendingNav, setPendingNav] = useState<{
    fromRouteKey: string;
    targetKey: string;
  } | null>(null);
  const lastRefreshRef = useRef(0);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clear pendingNav automatically as soon as navigation commits or identity resets,
  // preventing stale pendingNav from hijacking Back/plain-Link return to an earlier route.
  if (
    pendingNav &&
    (entriesState.scope !== scopedIdentity || pendingNav.fromRouteKey !== routeKey)
  ) {
    setPendingNav(null);
  }

  const clearWatchdog = useCallback(() => {
    if (watchdogRef.current) {
      clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
  }, []);

  useEffect(() => {
    stopNavigation();
    if (!pendingNav) {
      clearWatchdog();
    }
  }, [clearWatchdog, pendingNav, routeKey, stopNavigation]);

  const handleInstantNav = useCallback(
    (href: string) => {
      try {
        const url = new URL(href, window.location.origin);
        if (url.origin !== window.location.origin) return;
        const targetKey = normalizeMobileRouteKey(url.pathname, url.search);
        if (targetKey === routeKey) {
          setPendingNav(null);
          return;
        }

        setEntriesState((prevState) => ({
          ...prevState,
          entries: prevState.entries.map((item) =>
            item.key === routeKey ? { ...item, scrollTop: window.scrollY } : item
          ),
        }));

        setPendingNav({ fromRouteKey: routeKey, targetKey });
        clearWatchdog();
        watchdogRef.current = setTimeout(() => {
          setPendingNav(null);
          stopNavigation();
        }, PENDING_NAV_WATCHDOG_MS);
      } catch {
        // Ignore malformed URLs
      }
    },
    [clearWatchdog, routeKey, stopNavigation]
  );

  useEffect(() => {
    const onInstantNav = (event: Event) => {
      const detail = (event as CustomEvent<{ href: string }>).detail;
      if (detail?.href) handleInstantNav(detail.href);
    };
    window.addEventListener(MOBILE_INSTANT_NAV_EVENT, onInstantNav);
    return () => {
      window.removeEventListener(MOBILE_INSTANT_NAV_EVENT, onInstantNav);
      clearWatchdog();
    };
  }, [clearWatchdog, handleInstantNav]);

  const invalidateAndRefresh = useCallback(() => {
    const now = Date.now();
    // Evict background retained tabs so switching back to Today or Trips renders fresh server state.
    setEntriesState((prevState) => {
      const onlyCurrent = prevState.entries.filter((item) => item.key === routeKey);
      if (onlyCurrent.length === prevState.entries.length) return prevState;
      return { ...prevState, entries: onlyCurrent };
    });
    if (now - lastRefreshRef.current > 1500) {
      lastRefreshRef.current = now;
      router.refresh();
    }
  }, [routeKey, router]);

  // Listen for live branch entity deltas and softly refresh active PWA data
  useWorkspaceEntityDelta(branchId, (delta) => {
    if (
      delta.kind === "booking.upserted" ||
      delta.kind === "booking.status_patched" ||
      delta.kind === "workflow.task_changed"
    ) {
      invalidateAndRefresh();
    }
  });

  useEffect(() => {
    const onDriverUpdate = () => invalidateAndRefresh();
    const onDomainEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ name?: string }>).detail;
      if (
        detail?.name === "attendance.changed" ||
        detail?.name === "schedule.shift_updated" ||
        detail?.name === "schedule.assignment_changed" ||
        detail?.name === "booking.assignment_changed"
      ) {
        invalidateAndRefresh();
      }
    };
    window.addEventListener("CRADLEHUB_DRIVER_DISPATCH_UPDATE", onDriverUpdate);
    window.addEventListener(WORKSPACE_DOMAIN_EVENT, onDomainEvent);
    return () => {
      window.removeEventListener("CRADLEHUB_DRIVER_DISPATCH_UPDATE", onDriverUpdate);
      window.removeEventListener(WORKSPACE_DOMAIN_EVENT, onDomainEvent);
    };
  }, [invalidateAndRefresh]);

  const entries = useMemo(
    () => (entriesState.scope === scopedIdentity ? entriesState.entries : []),
    [entriesState, scopedIdentity]
  );

  const activePendingKey =
    pendingNav && pendingNav.fromRouteKey === routeKey && pendingNav.targetKey !== routeKey
      ? pendingNav.targetKey
      : null;

  const effectiveTargetKey = activePendingKey ?? routeKey;
  const isCachedTarget = entries.some((entry) => entry.key === effectiveTargetKey);
  const showFirstLoadSkeleton = Boolean(activePendingKey && !isCachedTarget);
  const hasVisibleEntry =
    !showFirstLoadSkeleton && entries.some((entry) => entry.key === effectiveTargetKey);

  // Restore scroll position when switching back to a cached tab
  useLayoutEffect(() => {
    if (!isCachedTarget) return;
    const match = entries.find((entry) => entry.key === effectiveTargetKey);
    if (match) {
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: match.scrollTop, behavior: "instant" as ScrollBehavior });
      });
    }
  }, [effectiveTargetKey, entries, isCachedTarget]);

  const retryActiveRoute = useCallback(() => {
    router.refresh();
  }, [router]);

  return (
    <>
      <AutoPushSubscriptionManager />
      {branchId ? <WorkspaceEntityDeltaBridge branchId={branchId} /> : null}
      {showFirstLoadSkeleton ? <MobileFirstLoadSkeleton /> : null}
      {!showFirstLoadSkeleton && !hasVisibleEntry ? (
        <TabContentErrorBoundary routeKey={routeKey} onRetry={retryActiveRoute}>
          <div>{children}</div>
        </TabContentErrorBoundary>
      ) : null}
      {entries.map((entry) => {
        const isActive = !showFirstLoadSkeleton && entry.key === effectiveTargetKey;
        return (
          <Activity
            key={entry.key}
            mode={isActive ? "visible" : "hidden"}
            name={`pwa-tab:${entry.key}`}
          >
            <div hidden={!isActive} aria-hidden={isActive ? undefined : true}>
              <TabContentErrorBoundary routeKey={entry.key} onRetry={retryActiveRoute}>
                {entry.node}
              </TabContentErrorBoundary>
            </div>
          </Activity>
        );
      })}
    </>
  );
}
