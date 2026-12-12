"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import Link from "@/components/features/staff-pwa/camera-boundary-link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Bell,
  CheckCheck,
  ChevronRight,
  Clock,
  Loader2,
  RefreshCw,
  Settings2,
  WifiOff,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { formatStaffNoticeTimestamp } from "@/lib/staff-pwa/notice-formatting";
import type { StaffNotice } from "@/lib/staff-pwa/notices-runtime";
import {
  computeAnchoredPopoverPosition,
  type ComputedPopoverStyle,
} from "@/lib/staff-pwa/popover-position";
import { NotificationSettingsPanel } from "@/components/features/notifications/notification-settings-dialog";
import { useNetworkStatus } from "@/hooks/use-network-status";

function broadcastStaffNoticesSync() {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const channel = new BroadcastChannel("cradlehub:staff-notices-sync");
    channel.postMessage({ type: "reconciled", at: Date.now() });
    channel.close();
  } catch {
    // Best-effort cross-tab sync
  }
}

type StaffNotificationCenterProps = {
  open: boolean;
  onClose: () => void;
  anchorRef?: RefObject<HTMLElement | null>;
  fallbackHref: string;
  unreadCount: number;
  onUnreadCountChange: (count: number) => void;
  workspace: "staff" | "driver" | "utility" | "crm";
};

function readSafeAreaPixels(propertyName: string): number {
  if (typeof document === "undefined") return 0;
  const target =
    document.querySelector(".staff-pwa-scope") ?? document.documentElement;
  const raw = getComputedStyle(target).getPropertyValue(propertyName);
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function StaffNotificationCenter({
  open,
  onClose,
  anchorRef,
  fallbackHref,
  unreadCount,
  onUnreadCountChange,
  workspace,
}: StaffNotificationCenterProps) {
  const router = useRouter();
  const { isOffline } = useNetworkStatus();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<StaffNotice[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"feed" | "settings">("feed");
  const [pending, startTransition] = useTransition();
  const [positionStyle, setPositionStyle] = useState<ComputedPopoverStyle>({
    top: 68,
    left: 12,
    width: 344,
    maxHeight: 440,
  });

  const handleClose = useCallback(() => {
    setView("feed");
    onClose();
  }, [onClose]);

  const updatePopoverPosition = useCallback(() => {
    if (typeof window === "undefined") return;
    const viewport = {
      width: window.innerWidth,
      height: window.innerHeight,
      safeTop: readSafeAreaPixels("--safe-area-inset-top"),
      safeBottom: readSafeAreaPixels("--safe-area-inset-bottom"),
    };
    const anchorRect = anchorRef?.current?.getBoundingClientRect();
    const fallbackRect = {
      top: 12,
      left: Math.max(12, viewport.width - 56),
      right: Math.max(56, viewport.width - 14),
      bottom: 58,
      width: 40,
      height: 40,
    };
    setPositionStyle(
      computeAnchoredPopoverPosition(anchorRect ?? fallbackRect, viewport)
    );
  }, [anchorRef]);

  const loadNotices = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/staff/notices", { cache: "no-store" });
      if (!response.ok) {
        setError("Could not load notifications right now.");
        return;
      }
      const res = (await response.json()) as {
        items: StaffNotice[];
        error: string | null;
        unreadCount: number;
      };
      setItems(res.items ?? []);
      if (res.error) {
        setError(res.error);
      } else {
        onUnreadCountChange(res.unreadCount ?? 0);
      }
    } catch {
      setError("Could not load notifications right now.");
    } finally {
      setLoading(false);
    }
  }, [onUnreadCountChange]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePopoverPosition();
    window.addEventListener("resize", updatePopoverPosition);
    window.addEventListener("scroll", updatePopoverPosition, true);
    return () => {
      window.removeEventListener("resize", updatePopoverPosition);
      window.removeEventListener("scroll", updatePopoverPosition, true);
    };
  }, [open, updatePopoverPosition]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) void loadNotices();
    });
    return () => {
      cancelled = true;
    };
  }, [open, loadNotices]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") handleClose();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorRef?.current?.contains(target)) return;
      handleClose();
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, handleClose, anchorRef]);

  if (!open || typeof document === "undefined") return null;

  const hasUnread = items.some((item) => item.status === "unread");

  function handleMarkRead(id: string) {
    if (isOffline) return;
    startTransition(async () => {
      setError(null);
      try {
        const response = await fetch("/api/staff/notices", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "mark_read", id }),
        });
        const res = (await response.json()) as { ok: boolean; error?: string };
        if (!response.ok || !res.ok) {
          setError(res.error ?? "Could not mark notification as read.");
          return;
        }
        const targetWasUnread = items.some((item) => item.id === id && item.status === "unread");
        setItems((prev) =>
          prev.map((item) => (item.id === id ? { ...item, status: "read" } : item))
        );
        if (targetWasUnread) {
          onUnreadCountChange(Math.max(0, unreadCount - 1));
        }
        broadcastStaffNoticesSync();
        void loadNotices();
        router.refresh();
      } catch {
        setError("Could not mark notification as read.");
      }
    });
  }

  function handleMarkAllRead() {
    if (isOffline) return;
    startTransition(async () => {
      setError(null);
      try {
        const response = await fetch("/api/staff/notices", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "mark_all_read" }),
        });
        const res = (await response.json()) as { ok: boolean; error?: string };
        if (!response.ok || !res.ok) {
          setError(res.error ?? "Could not mark all notifications as read.");
          return;
        }
        setItems((prev) => prev.map((item) => ({ ...item, status: "read" })));
        onUnreadCountChange(0);
        broadcastStaffNoticesSync();
        toast.success("All notifications marked as read.");
        router.refresh();
      } catch {
        setError("Could not mark all notifications as read.");
      }
    });
  }

  function handleAttendanceResponse(id: string, form: HTMLFormElement) {
    if (isOffline) return;
    const responseText = String(new FormData(form).get("response") ?? "");
    startTransition(async () => {
      setError(null);
      try {
        const response = await fetch("/api/staff/notices", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "respond", id, response: responseText }),
        });
        const res = (await response.json()) as { ok: boolean; error?: string };
        if (!response.ok || !res.ok) {
          setError(res.error ?? "Could not submit your response.");
          return;
        }
        form.reset();
        toast.success("Attendance response submitted.");
        await loadNotices();
        router.refresh();
      } catch {
        setError("Could not submit your response.");
      }
    });
  }

  const popover = (
    <div
      ref={popoverRef}
      role="dialog"
      aria-modal="false"
      aria-label={view === "settings" ? "Notification settings" : "Notifications"}
      className="fixed z-50 flex flex-col overflow-hidden rounded-[22px] border border-[#C8A96B]/55 bg-[#F7F3EB] text-[#163A2B] shadow-[0_14px_34px_rgba(14,43,32,0.16)] motion-reduce:transition-none"
      style={{
        top: `${positionStyle.top}px`,
        left: `${positionStyle.left}px`,
        width: `${positionStyle.width}px`,
        maxHeight: `${positionStyle.maxHeight}px`,
        fontFamily: "var(--font-dm-sans), 'DM Sans', sans-serif",
      }}
    >
      {/* Compact Popover Header */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[#DEDFD5] bg-[#FFFDF8] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {view === "settings" ? (
            <button
              type="button"
              onClick={() => setView("feed")}
              aria-label="Back to notifications"
              className="grid size-7 shrink-0 place-items-center rounded-full text-[#163A2B] hover:bg-[#EDF0E7]"
            >
              <ArrowLeft size={15} aria-hidden="true" />
            </button>
          ) : null}
          <h2 className="truncate text-[15px] font-bold tracking-[-0.01em] text-[#0E2B20]">
            {view === "settings" ? "Notification settings" : "Notifications"}
          </h2>
          {view === "feed" && unreadCount > 0 ? (
            <span className="shrink-0 rounded-full bg-[#EEE3CA] px-2 py-0.5 text-[10.5px] font-bold text-[#785925]">
              {unreadCount > 99 ? "99+" : unreadCount} unread
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setView((prev) => (prev === "settings" ? "feed" : "settings"))}
            aria-expanded={view === "settings"}
            aria-label={view === "settings" ? "Back to notifications" : "Notification settings"}
            className={`grid size-8 place-items-center rounded-full border transition ${
              view === "settings"
                ? "border-[#163A2B] bg-[#163A2B] text-[#FFFDF8]"
                : "border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B] hover:bg-[#EDF0E7]"
            }`}
          >
            <Settings2 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close notifications"
            className="grid size-8 place-items-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B] transition hover:bg-[#EDF0E7]"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </header>

      {view === "settings" ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-3">
          <p className="mb-2.5 text-[11.5px] leading-snug text-[#6C746D]">
            Control push alerts and sounds without leaving your workspace.
          </p>
          <NotificationSettingsPanel
            role={workspace === "crm" ? "crm" : "staff"}
            compact
          />
          <div className="mt-3 flex items-center justify-between border-t border-[#DEDFD5]/75 pt-2.5">
            <button
              type="button"
              onClick={() => setView("feed")}
              className="text-[11.5px] font-semibold text-[#163A2B] underline underline-offset-2"
            >
              Back to notifications
            </button>
            <Link
              href={fallbackHref}
              onClick={handleClose}
              className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-[#8F733D] hover:underline"
            >
              Full history
              <ChevronRight size={12} aria-hidden="true" />
            </Link>
          </div>
        </div>
      ) : (
        <>
          {/* Compact Sub-Toolbar */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#DEDFD5]/75 bg-[#FFFDF8]/80 px-4 py-1.5">
            <div className="flex items-center gap-2">
              {hasUnread && !isOffline && workspace !== "crm" ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={handleMarkAllRead}
                  className="inline-flex min-h-7 items-center gap-1 rounded-full bg-[#DFE8DF] px-2.5 text-[11px] font-bold text-[#163A2B] transition active:scale-95 disabled:opacity-50"
                >
                  <CheckCheck size={12} aria-hidden="true" />
                  Mark all read
                </button>
              ) : (
                <span className="text-[11px] text-[#6C746D]">
                  {items.length > 0 ? "Recent updates" : "Up to date"}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void loadNotices()}
                disabled={loading || isOffline}
                aria-label="Refresh notifications"
                className="inline-flex min-h-7 items-center gap-1 rounded-full px-2 text-[11px] font-semibold text-[#6C746D] hover:bg-[#EDF0E7] hover:text-[#163A2B] disabled:opacity-50"
              >
                <RefreshCw size={11} className={loading ? "animate-spin" : ""} aria-hidden="true" />
                Refresh
              </button>
              <Link
                href={fallbackHref}
                onClick={handleClose}
                className="inline-flex min-h-7 items-center gap-0.5 text-[11px] font-semibold text-[#8F733D] hover:underline"
              >
                History
                <ChevronRight size={12} aria-hidden="true" />
              </Link>
            </div>
          </div>

          {isOffline ? (
            <div className="mx-3.5 mt-2.5 flex items-center gap-2 rounded-xl bg-[#EDE0C3] px-3 py-2 text-[11px] font-semibold text-[#785925]">
              <WifiOff size={13} className="shrink-0" aria-hidden="true" />
              <span>Offline — read updates require a connection.</span>
            </div>
          ) : null}

          {error ? (
            <div
              role="alert"
              className="mx-3.5 mt-2.5 rounded-xl border border-[#DFC2BD] bg-[#FAF0EE] px-3 py-2 text-[11.5px] text-[#A44B3F]"
            >
              {error}
            </div>
          ) : null}

          {/* Internally Scrollable List */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-2.5">
            {loading && items.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-8 text-xs text-[#6C746D]">
                <Loader2 size={18} className="animate-spin text-[#C8A96B]" aria-hidden="true" />
                <span>Loading notifications…</span>
              </div>
            ) : items.length === 0 ? (
              <div className="rounded-2xl border border-[#DEDFD5] bg-[#FFFDF8] px-4 py-6 text-center">
                <div className="mx-auto mb-2 grid size-9 place-items-center rounded-full bg-[#DFE8DF] text-[#163A2B]">
                  <Bell size={16} aria-hidden="true" />
                </div>
                <p className="text-[14px] font-bold text-[#163A2B]">All caught up</p>
                <p className="mt-0.5 text-[11.5px] text-[#6C746D]">
                  Shift updates, bookings, and attendance alerts appear here.
                </p>
              </div>
            ) : (
              <div className="space-y-2 pb-1">
                {items.slice(0, 25).map((item) => {
                  const isUnread = item.status === "unread";
                  return (
                    <article
                      key={item.id}
                      className={`rounded-2xl border p-3 transition-colors ${
                        isUnread
                          ? "border-[#C8A96B] bg-[#FFFDF8]"
                          : "border-[#DEDFD5] bg-[#FFFDF8]/75"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-[13px] font-bold leading-snug text-[#163A2B]">
                          {item.title}
                        </h3>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {item.isExpiredHistorical ? (
                            <span className="rounded-full bg-[#EDF0E7] px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.06em] text-[#6C746D]">
                              Past shift
                            </span>
                          ) : null}
                          {isUnread ? (
                            <span
                              className="mt-1 size-2 shrink-0 rounded-full bg-[#C8A96B]"
                              aria-label="Unread"
                            />
                          ) : null}
                        </div>
                      </div>

                      {item.body ? (
                        <p className="mt-1 line-clamp-3 text-[11.5px] leading-relaxed text-[#4A554E]">
                          {item.body}
                        </p>
                      ) : null}

                      <div className="mt-1.5 flex items-center gap-1 text-[10.5px] font-medium text-[#6C746D]">
                        <Clock size={10} aria-hidden="true" />
                        <span>{formatStaffNoticeTimestamp(item.createdAt)}</span>
                      </div>

                      {item.responseRequired ? (
                        <form
                          className="mt-2 space-y-1.5 border-t border-[#DEDFD5]/60 pt-2"
                          onSubmit={(event) => {
                            event.preventDefault();
                            handleAttendanceResponse(item.id, event.currentTarget);
                          }}
                        >
                          <label
                            htmlFor={`popover-response-${item.id}`}
                            className="block text-[10px] font-bold uppercase tracking-[0.12em] text-[#8F733D]"
                          >
                            Your response
                          </label>
                          <textarea
                            id={`popover-response-${item.id}`}
                            name="response"
                            required
                            maxLength={1000}
                            rows={2}
                            className="w-full rounded-xl border border-[#DEDFD5] bg-[#F7F3EB]/60 p-2 text-xs text-[#163A2B]"
                          />
                          <button
                            type="submit"
                            disabled={pending || isOffline}
                            className="min-h-8 rounded-full bg-[#163A2B] px-3.5 text-[11px] font-semibold text-[#FFFDF8] disabled:opacity-50"
                          >
                            Send response
                          </button>
                        </form>
                      ) : null}

                      <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#DEDFD5]/60 pt-1.5">
                        <Link
                          href={item.href}
                          onClick={handleClose}
                          className="inline-flex min-h-7 items-center gap-0.5 text-[11.5px] font-semibold text-[#163A2B] underline underline-offset-2"
                        >
                          {item.isExpiredHistorical ? "View history" : "Open"}
                          <ChevronRight size={12} aria-hidden="true" />
                        </Link>
                        {isUnread ? (
                          <button
                            type="button"
                            disabled={pending || isOffline}
                            onClick={() => handleMarkRead(item.id)}
                            className="min-h-7 text-[11px] font-semibold text-[#8F733D] underline disabled:opacity-50"
                          >
                            Mark read
                          </button>
                        ) : (
                          <span className="text-[11px] text-[#6C746D]">Read</span>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );

  return createPortal(popover, document.body);
}
