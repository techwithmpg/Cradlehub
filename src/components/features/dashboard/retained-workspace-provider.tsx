"use client";

import {
  Activity,
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useSWRConfig } from "swr";
import { BOOKINGS_CHANGED_EVENT } from "@/lib/bookings/bookings-client-events";
import { isRetainedWorkspaceEnabled } from "@/lib/config/mvp-flags";
import {
  WorkspaceModuleLifecycleContext,
  type WorkspaceModuleLifecycleValue,
} from "./use-workspace-visibility";
import {
  createWorkspaceRegistryState,
  reduceWorkspaceRegistry,
  type RetainedWorkspaceEntry,
  type WorkspaceRegistryAction,
} from "./workspace-module-registry";
import {
  affectedModulesForBookingChange,
  resolveWorkspaceModule,
  retainedModuleKey,
  WORKSPACE_RETENTION_LIMITS,
  type RetainedWorkspace,
} from "./workspace-retention-policy";
import {
  WORKSPACE_NAVIGATION_EVENT,
  type WorkspaceNavigationDetail,
  WORKSPACE_RETENTION_STATE_EVENT,
  type WorkspaceRetentionStateDetail,
} from "./workspace-navigation-events";
import { WorkspaceSWRScopeContext } from "./workspace-swr-cache";
import {
  createWorkspaceGenerationStore,
  type WorkspaceGenerationStore,
  type WorkspaceValidation,
} from "./workspace-generation";
import { WorkspaceGenerationContext } from "./use-workspace-generation";
import {
  WORKSPACE_DOMAIN_EVENT,
  affectedWorkspaceModules,
  type WorkspaceDomainEvent,
} from "./workspace-domain-events";
import type { OwnerEventScope } from "@/lib/owner/operational-scope";
import {
  WORKSPACE_ENTITY_DELTA_EVENT,
  type WorkspaceEntityDelta,
} from "@/lib/workspace/entity-delta-bus";
import { WorkspaceModuleFirstLoadSkeleton } from "./workspace-module-skeleton";
import { WorkspaceEntityDeltaBridge } from "./workspace-entity-delta-bridge";

type RetainedWorkspaceProviderProps = {
  workspace: RetainedWorkspace;
  userId: string;
  role: string;
  branchId: string;
  enabled: boolean;
  ownerEventScope?: OwnerEventScope;
  canRetainUrl?: (pathname: string, search: URLSearchParams) => boolean;
  warmupSlot?: ReactNode;
  children: ReactNode;
};

type PendingNavigation = {
  key: string;
  moduleId: RetainedWorkspaceEntry["moduleId"];
  pathname: string;
  search: string;
};

type RetainedWorkspaceRegistration = {
  register: (moduleId: RetainedWorkspaceEntry["moduleId"], node: ReactNode) => void;
  isRegistered: (moduleId: RetainedWorkspaceEntry["moduleId"]) => boolean;
};

const RetainedWorkspaceRegistrationContext =
  createContext<RetainedWorkspaceRegistration | null>(null);

export function RetainedWorkspaceModule({
  moduleId,
  children,
}: {
  moduleId: RetainedWorkspaceEntry["moduleId"];
  children: ReactNode;
}) {
  const registration = useContext(RetainedWorkspaceRegistrationContext);
  const registerModule = registration?.register;
  const workspace = moduleId.startsWith("owner-") ? "owner" : "crm";
  const enabled = isRetainedWorkspaceEnabled(workspace, {
    NEXT_PUBLIC_RETAINED_WORKSPACES: process.env.NEXT_PUBLIC_RETAINED_WORKSPACES,
  });
  useLayoutEffect(() => {
    if (enabled) registerModule?.(moduleId, children);
  }, [children, enabled, moduleId, registerModule]);

  if (!enabled) return children;
  if (registration?.isRegistered(moduleId)) return null;
  return <>{children}</>;
}

function workspaceScrollTop(): number {
  if (typeof document === "undefined") return 0;
  const main = document.querySelector<HTMLElement>('[data-testid="workspace-main"]');
  return main?.scrollTop ?? 0;
}

function restoreWorkspaceScroll(scrollTop: number): void {
  const main = document.querySelector<HTMLElement>('[data-testid="workspace-main"]');
  if (!main) return;
  window.requestAnimationFrame(() => {
    main.scrollTop = scrollTop;
  });
}

const RetainedModuleFrame = memo(function RetainedModuleFrame({
  entry,
  active,
  pendingRefresh,
  dispatch,
  generations,
}: {
  entry: RetainedWorkspaceEntry;
  active: boolean;
  pendingRefresh: boolean;
  dispatch: (action: WorkspaceRegistryAction) => void;
  generations: WorkspaceGenerationStore;
}) {
  const validation = useRef<WorkspaceValidation | null>(null);
  const markDirty = useCallback(() => {
    generations.invalidate(entry.moduleId);
  }, [generations, entry.moduleId]);
  const markClean = useCallback(() => {
    if (validation.current && generations.completeValidation(entry.moduleId, validation.current)) {
      dispatch({ type: "mark-clean", key: entry.key, at: Date.now() });
    }
  }, [dispatch, entry.key, entry.moduleId, generations]);
  const setRefreshing = useCallback((refreshing: boolean) => {
    if (refreshing) validation.current = generations.beginValidation(entry.moduleId);
    else if (validation.current) {
      generations.failValidation(entry.moduleId, validation.current);
      validation.current = null;
    }
  }, [entry.moduleId, generations]);
  const setUnsavedChanges = useCallback((unsaved: boolean) => {
    dispatch({ type: "set-unsaved", key: entry.key, unsaved });
  }, [dispatch, entry.key]);
  const lifecycle = useMemo<WorkspaceModuleLifecycleValue>(() => ({
    isActive: active,
    isRetained: true,
    isDirty: entry.dirty,
    invalidationGeneration: entry.invalidationGeneration,
    validatedGeneration: entry.validatedGeneration,
    isStale: entry.lastActivatedAt - entry.lastRefreshedAt >= entry.staleTimeMs,
    isRefreshing: entry.isRefreshing,
    hasUnsavedChanges: entry.hasUnsavedChanges,
    becameActiveAt: entry.becameActiveAt,
    markDirty,
    markClean,
    setRefreshing,
    setUnsavedChanges,
  }), [
    active,
    entry.becameActiveAt,
    entry.dirty,
    entry.invalidationGeneration,
    entry.validatedGeneration,
    entry.hasUnsavedChanges,
    entry.isRefreshing,
    entry.lastActivatedAt,
    entry.lastRefreshedAt,
    entry.staleTimeMs,
    markClean,
    markDirty,
    setRefreshing,
    setUnsavedChanges,
  ]);
  const showRefreshing = active && (entry.isRefreshing || pendingRefresh);

  return (
    <Activity mode={active ? "visible" : "hidden"} name={entry.moduleId}>
      <WorkspaceModuleLifecycleContext.Provider value={lifecycle}>
        <div
          data-retained-workspace-module={entry.moduleId}
          data-retention-cost={entry.cost}
          data-retained-scroll-top={entry.scrollTop}
          className={active ? "cs-module-reveal" : undefined}
          hidden={!active}
          aria-hidden={active ? undefined : true}
          inert={!active}
          style={{ position: "relative" }}
        >
          {showRefreshing ? (
            <>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 z-30 h-[2px] overflow-hidden bg-emerald-950/10"
              >
                <div className="h-full w-1/3 animate-pulse rounded-full bg-gradient-to-r from-transparent via-emerald-700 to-amber-500" />
              </div>
              <div
                role="status"
                aria-live="polite"
                className="pointer-events-none absolute right-3 top-2.5 z-20 inline-flex items-center gap-1.5 rounded-full border border-emerald-900/15 bg-[var(--cs-surface)]/95 px-2.5 py-1 text-[11px] font-medium text-[var(--cs-text-muted)] shadow-sm backdrop-blur-md transition-all duration-200"
              >
                <span
                  className="size-2.5 animate-spin rounded-full border-[1.5px] border-emerald-700 border-t-transparent"
                  style={{ animationDuration: "600ms" }}
                />
                <span>Syncing</span>
              </div>
            </>
          ) : null}
          {entry.node}
        </div>
      </WorkspaceModuleLifecycleContext.Provider>
    </Activity>
  );
});

function ScopedRetainedWorkspace({
  workspace,
  userId,
  role,
  branchId,
  ownerEventScope,
  canRetainUrl,
  warmupSlot,
  children,
}: Omit<RetainedWorkspaceProviderProps, "enabled">) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const scopeKey = `${userId}:${role}:${branchId}`;
  const { cache: swrCache } = useSWRConfig();
  const descriptor = useMemo(
    () => resolveWorkspaceModule(workspace, pathname, search),
    [pathname, search, workspace]
  );
  const moduleKey = descriptor ? retainedModuleKey(scopeKey, descriptor) : null;
  const [registry, dispatch] = useReducer(
    reduceWorkspaceRegistry,
    WORKSPACE_RETENTION_LIMITS[workspace],
    createWorkspaceRegistryState
  );
  const [generations] = useState(createWorkspaceGenerationStore);
  const [pendingNavigation, setPendingNavigation] = useState<PendingNavigation | null>(null);
  const registryRef = useRef(registry);
  useLayoutEffect(() => {
    registryRef.current = registry;
  }, [registry]);

  useLayoutEffect(() => {
    generations.connect();
    const unsubscribe = generations.subscribe(() => {
      const entries = [...registryRef.current.entries, ...Object.values(registryRef.current.restoration)];
      dispatch({
        type: "sync-generations",
        snapshots: new Map(entries.map((entry) => [entry.moduleId, generations.getSnapshot(entry.moduleId)])),
      });
    });
    return () => {
      unsubscribe();
      generations.disconnect();
    };
  }, [generations]);

  const register = useCallback<RetainedWorkspaceRegistration["register"]>((moduleId, node) => {
    if (!descriptor || !moduleKey || descriptor.moduleId !== moduleId) return;
    const activeEntry = registryRef.current.entries.find(
      (entry) => entry.key === registryRef.current.activeKey
    );
    // Not marked clean: this page may come from the router cache and predate a change.
    dispatch({
      type: "activate-server",
      key: moduleKey,
      descriptor,
      role,
      branchId,
      node,
      at: Date.now(),
      previousScrollTop: activeEntry?.scrollTop ?? workspaceScrollTop(),
    });
  }, [branchId, descriptor, moduleKey, role]);

  const activeModuleRegistered = Boolean(
    moduleKey && registry.entries.some((entry) => entry.key === moduleKey)
  );
  const registration = useMemo<RetainedWorkspaceRegistration>(
    () => ({
      register,
      isRegistered: (moduleId) => descriptor?.moduleId === moduleId && activeModuleRegistered,
    }),
    [descriptor?.moduleId, activeModuleRegistered, register]
  );

  useLayoutEffect(() => {
    const activeEntry = registryRef.current.entries.find(
      (entry) => entry.key === registryRef.current.activeKey
    );
    if (moduleKey) {
      if (registryRef.current.entries.some((entry) => entry.key === moduleKey)) {
        dispatch({
          type: "activate-retained",
          key: moduleKey,
          at: Date.now(),
          previousScrollTop: activeEntry?.scrollTop ?? workspaceScrollTop(),
          descriptor: descriptor ?? undefined,
        });
      }
    } else {
      dispatch({
        type: "deactivate",
        previousScrollTop: activeEntry?.scrollTop ?? workspaceScrollTop(),
      });
    }
  }, [descriptor, moduleKey]);

  const restoreRetainedSearch = useCallback((href: string): string => {
    const parsedUrl = new URL(href, window.location.origin);
    if (parsedUrl.origin !== window.location.origin || parsedUrl.search) return href;
    if (canRetainUrl && !canRetainUrl(parsedUrl.pathname, parsedUrl.searchParams)) return href;
    const target = resolveWorkspaceModule(workspace, parsedUrl.pathname, parsedUrl.searchParams);
    if (!target) return href;
    const key = retainedModuleKey(scopeKey, target);
    const retained =
      registryRef.current.entries.find((entry) => entry.key === key) ??
      registryRef.current.restoration[key];
    if (!retained?.stableSearchState) return href;
    parsedUrl.search = retained.stableSearchState;
    if (canRetainUrl && !canRetainUrl(parsedUrl.pathname, parsedUrl.searchParams)) return href;
    return `${parsedUrl.pathname}${parsedUrl.search}${parsedUrl.hash}`;
  }, [scopeKey, workspace, canRetainUrl]);

  const activateRetainedUrl = useCallback((href: string) => {
    const parsedUrl = new URL(href, window.location.origin);
    if (canRetainUrl && !canRetainUrl(parsedUrl.pathname, parsedUrl.searchParams)) return;
    if (parsedUrl.origin !== window.location.origin || !parsedUrl.pathname.startsWith(`/${workspace}`)) {
      return;
    }
    const currentKey = registryRef.current.activeKey;
    if (currentKey) {
      dispatch({
        type: "save-scroll",
        key: currentKey,
        scrollTop: workspaceScrollTop(),
      });
    }
    const target = resolveWorkspaceModule(workspace, parsedUrl.pathname, parsedUrl.searchParams);
    if (!target) return;
    const key = retainedModuleKey(scopeKey, target);
    if (registryRef.current.entries.some((entry) => entry.key === key)) {
      dispatch({
        type: "activate-retained",
        key,
        at: Date.now(),
        previousScrollTop: workspaceScrollTop(),
      });
    } else if (registryRef.current.restoration[key]) {
      dispatch({
        type: "restore-evicted",
        key,
        at: Date.now(),
        previousScrollTop: workspaceScrollTop(),
      });
    }
    setPendingNavigation({
      key,
      moduleId: target.moduleId,
      pathname: parsedUrl.pathname,
      search: parsedUrl.searchParams.toString(),
    });
  }, [scopeKey, workspace, canRetainUrl]);

  useEffect(() => {
    const onNavigation = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceNavigationDetail>).detail;
      if (detail?.href) activateRetainedUrl(detail.href);
    };
    const onPopState = () => activateRetainedUrl(window.location.href);
    const onDocumentClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const eventTarget = event.target;
      if (!(eventTarget instanceof Element)) return;
      const anchor = eventTarget.closest<HTMLAnchorElement>("a[href]");
      if (!anchor) return;
      if (anchor.target && anchor.target.toLowerCase() !== "_self") return;
      if (anchor.hasAttribute("download")) return;
      const retainedHref = restoreRetainedSearch(anchor.href);
      if (retainedHref !== anchor.href) {
        event.preventDefault();
        activateRetainedUrl(retainedHref);
        router.push(retainedHref);
        return;
      }
      activateRetainedUrl(anchor.href);
    };
    window.addEventListener(WORKSPACE_NAVIGATION_EVENT, onNavigation);
    window.addEventListener("popstate", onPopState);
    document.addEventListener("click", onDocumentClick, true);
    return () => {
      window.removeEventListener(WORKSPACE_NAVIGATION_EVENT, onNavigation);
      window.removeEventListener("popstate", onPopState);
      document.removeEventListener("click", onDocumentClick, true);
    };
  }, [activateRetainedUrl, restoreRetainedSearch, router]);

  useEffect(() => {
    if (!pendingNavigation) return;
    if (pendingNavigation.pathname === pathname && pendingNavigation.search === search) {
      const settled = window.setTimeout(() => setPendingNavigation(null), 0);
      return () => window.clearTimeout(settled);
    }
    const timeout = window.setTimeout(() => setPendingNavigation(null), 10_000);
    return () => window.clearTimeout(timeout);
  }, [pathname, pendingNavigation, search]);

  useEffect(() => {
    const markBookingModulesDirty = () => {
      generations.invalidateMany(affectedModulesForBookingChange(workspace));
    };
    const onDomainEvent = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceDomainEvent>).detail;
      if (!detail || typeof detail.branchId !== "string" || typeof detail.name !== "string") return;
      const affected = affectedWorkspaceModules(detail, {
        workspace,
        branchId,
        role,
        ownerEventScope,
      });
      // Active Intake reconciles the authoritative created rows directly. Hidden Intake
      // remains invalidate-only and performs no work until it is opened again.
      const modules = affected.filter((moduleId) => {
        if (detail.name !== "booking.created") return true;
        if (
          moduleId === "crm-work-queue" &&
          detail.payload.bookingId &&
          generations.getSnapshot(moduleId).isActive
        ) {
          return false;
        }
        if (
          (moduleId === "crm-dispatch" || moduleId === "owner-dispatch") &&
          detail.payload.deliveryType &&
          detail.payload.deliveryType !== "home_service"
        ) {
          return false;
        }
        return true;
      });
      generations.invalidateMany(modules);
    };
    window.addEventListener(BOOKINGS_CHANGED_EVENT, markBookingModulesDirty);
    window.addEventListener(WORKSPACE_DOMAIN_EVENT, onDomainEvent);
    return () => {
      window.removeEventListener(BOOKINGS_CHANGED_EVENT, markBookingModulesDirty);
      window.removeEventListener(WORKSPACE_DOMAIN_EVENT, onDomainEvent);
    };
  }, [workspace, branchId, role, generations, ownerEventScope]);

  // A booking changed on any computer. The open screen patches itself; hidden screens
  // are only marked, so they reload once when opened. Schedule cannot patch.
  useEffect(() => {
    let scheduleTimer: number | null = null;
    const onDelta = (event: Event) => {
      const delta = (event as CustomEvent<WorkspaceEntityDelta>).detail;
      if (delta?.kind !== "booking.status_patched" && delta?.kind !== "booking.upserted") return;
      if (workspace !== "crm" || delta.branchId !== branchId) return;
      const affected = affectedModulesForBookingChange(workspace);
      generations.invalidateMany(affected.filter((id) => !generations.getSnapshot(id).isActive));
      if (!generations.getSnapshot("crm-schedule").isActive || scheduleTimer !== null) return;
      scheduleTimer = window.setTimeout(() => {
        scheduleTimer = null;
        generations.invalidate("crm-schedule");
      }, 400);
    };
    window.addEventListener(WORKSPACE_ENTITY_DELTA_EVENT, onDelta);
    return () => {
      if (scheduleTimer !== null) window.clearTimeout(scheduleTimer);
      window.removeEventListener(WORKSPACE_ENTITY_DELTA_EVENT, onDelta);
    };
  }, [branchId, generations, workspace]);

  useEffect(() => {
    const warnForUnsavedWork = (event: BeforeUnloadEvent) => {
      if (!registryRef.current.entries.some((entry) => entry.hasUnsavedChanges)) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnForUnsavedWork);
    return () => window.removeEventListener("beforeunload", warnForUnsavedWork);
  }, []);

  const unsavedModuleIds = registry.entries
    .filter((entry) => entry.hasUnsavedChanges)
    .map((entry) => entry.moduleId)
    .sort()
    .join(",");

  useEffect(() => {
    const detail: WorkspaceRetentionStateDetail = {
      unsavedModuleIds: unsavedModuleIds ? unsavedModuleIds.split(",") : [],
    };
    window.dispatchEvent(
      new CustomEvent<WorkspaceRetentionStateDetail>(WORKSPACE_RETENTION_STATE_EVENT, {
        detail,
      })
    );
  }, [unsavedModuleIds]);

  useEffect(() => () => {
    window.dispatchEvent(
      new CustomEvent<WorkspaceRetentionStateDetail>(WORKSPACE_RETENTION_STATE_EVENT, {
        detail: { unsavedModuleIds: [] },
      })
    );
  }, []);

  useEffect(() => () => {
    for (const key of swrCache.keys()) swrCache.delete(key);
  }, [swrCache]);

  const effectivePendingNavigation =
    pendingNavigation?.pathname === pathname && pendingNavigation.search === search
      ? null
      : pendingNavigation;
  const actualActiveKey =
    moduleKey && registry.entries.some((entry) => entry.key === moduleKey)
      ? moduleKey
      : null;
  const isPendingColdLoad = Boolean(
    effectivePendingNavigation &&
      !registry.entries.some((entry) => entry.key === effectivePendingNavigation.key)
  );
  const activeKey = isPendingColdLoad
    ? null
    : (effectivePendingNavigation?.key ?? actualActiveKey);

  const activeModuleId = registry.entries.find((entry) => entry.key === activeKey)?.moduleId ?? null;
  useLayoutEffect(() => {
    generations.setActive(activeModuleId);
  }, [activeModuleId, generations]);

  const previousActiveKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!activeKey || previousActiveKey.current === activeKey) return;
    const entry = registry.entries.find((candidate) => candidate.key === activeKey);
    restoreWorkspaceScroll(entry?.scrollTop ?? 0);

    if (previousActiveKey.current) {
      window.requestAnimationFrame(() => {
        const frame = document.querySelector<HTMLElement>(
          `[data-retained-workspace-module="${entry?.moduleId ?? ""}"]`
        );
        const heading = frame?.querySelector<HTMLElement>("h1, [role=heading]");
        if (heading && !heading.hasAttribute("tabindex")) heading.tabIndex = -1;
        heading?.focus({ preventScroll: true });
      });
    }
    previousActiveKey.current = activeKey;
  }, [activeKey, registry.entries]);

  return (
    <WorkspaceSWRScopeContext.Provider value={scopeKey}>
      <WorkspaceGenerationContext.Provider value={generations}>
        <RetainedWorkspaceRegistrationContext.Provider value={registration}>
          <WorkspaceEntityDeltaBridge branchId={branchId} />
          {warmupSlot}
          {registry.entries.map((entry) => {
            const active = entry.key === activeKey;
            const pendingRefresh = Boolean(
              active &&
                effectivePendingNavigation?.key === entry.key &&
                (entry.dirty || entry.lastActivatedAt - entry.lastRefreshedAt >= entry.staleTimeMs)
            );
            return (
              <RetainedModuleFrame
                key={entry.key}
                entry={entry}
                active={active}
                pendingRefresh={pendingRefresh}
                dispatch={dispatch}
                generations={generations}
              />
            );
          })}
          {isPendingColdLoad ? (
            <WorkspaceModuleFirstLoadSkeleton
              moduleId={effectivePendingNavigation?.moduleId}
            />
          ) : (
            children
          )}
        </RetainedWorkspaceRegistrationContext.Provider>
      </WorkspaceGenerationContext.Provider>
    </WorkspaceSWRScopeContext.Provider>
  );
}

export function RetainedWorkspaceProvider(props: RetainedWorkspaceProviderProps) {
  if (!props.enabled) return props.children;
  const scopeKey = `${props.userId}:${props.role}:${props.branchId}`;
  return (
    <ScopedRetainedWorkspace
      key={`${props.workspace}:${scopeKey}`}
      workspace={props.workspace}
      userId={props.userId}
      role={props.role}
      branchId={props.branchId}
      ownerEventScope={props.ownerEventScope}
      canRetainUrl={props.canRetainUrl}
      warmupSlot={props.warmupSlot}
    >
      {props.children}
    </ScopedRetainedWorkspace>
  );
}




