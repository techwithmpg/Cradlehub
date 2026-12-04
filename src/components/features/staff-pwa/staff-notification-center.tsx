"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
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
import { formatStaffNoticeTimestamp } from "@/lib/staff-pwa/notice-formatting";
import type { StaffNotice } from "@/lib/staff-pwa/notices-runtime";
import { NotificationSettingsDialog } from "@/components/features/notifications/notification-settings-dialog";
import { useNetworkStatus } from "@/hooks/use-network-status";

type StaffNotificationCenterProps = {
  open: boolean;
  onClose: () => void;
  fallbackHref: string;
  unreadCount: number;
  onUnreadCountChange: (count: number) => void;
  workspace: "staff" | "driver" | "utility" | "crm";
};

export function StaffNotificationCenter({
  open,
  onClose,
  fallbackHref,
  unreadCount,
  onUnreadCountChange,
  workspace,
}: StaffNotificationCenterProps) {
  const router = useRouter();
  const { isOffline } = useNetworkStatus();
  const [items, setItems] = useState<StaffNotice[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [pending, startTransition] = useTransition();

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
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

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
        setItems((prev) => {
          const next = prev.map((item) =>
            item.id === id ? { ...item, status: "read" } : item
          );
          onUnreadCountChange(next.filter((i) => i.status === "unread").length);
          return next;
        });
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
        await loadNotices();
        router.refresh();
      } catch {
        setError("Could not submit your response.");
      }
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#0E2B20]/45 backdrop-blur-[2px] sm:items-start sm:justify-end sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Notification center"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="flex max-h-[86dvh] w-full max-w-[460px] flex-col overflow-hidden rounded-t-[26px] border border-[#DEDFD5] bg-[#F7F3EB] text-[#163A2B] shadow-[0_20px_50px_rgba(14,43,32,0.28)] transition-transform duration-200 sm:mt-14 sm:max-h-[78dvh] sm:rounded-[24px]"
        style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
      >
        {/* Drag Handle (mobile sheet cue) */}
        <div className="flex justify-center pt-2.5 sm:hidden" aria-hidden="true">
          <span className="h-1 w-10 rounded-full bg-[#C7CFC4]" />
        </div>

        {/* Sticky Overlay Header */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#DEDFD5] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <h2
              className="truncate text-[21px] font-medium leading-none text-[#0E2B20]"
              style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
            >
              Notifications
            </h2>
            {unreadCount > 0 ? (
              <span className="rounded-full bg-[#EEE3CA] px-2.5 py-0.5 text-[11px] font-bold text-[#785925]">
                {unreadCount > 99 ? "99+" : unreadCount} unread
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setShowSettings((prev) => !prev)}
              aria-expanded={showSettings}
              aria-label="Notification settings"
              className={`grid size-9 place-items-center rounded-full border transition ${
                showSettings
                  ? "border-[#163A2B] bg-[#163A2B] text-[#F7F3EB]"
                  : "border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B] hover:bg-[#EDF0E7]"
              }`}
            >
              <Settings2 size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notifications"
              className="grid size-9 place-items-center rounded-full border border-[#DEDFD5] bg-[#FFFDF8] text-[#163A2B] transition hover:bg-[#EDF0E7]"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Sub-toolbar: Mark all read / Refresh / Inline Settings */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#DEDFD5]/75 bg-[#FFFDF8]/70 px-5 py-2">
          <div className="flex items-center gap-2">
            {hasUnread && !isOffline && workspace !== "crm" ? (
              <button
                type="button"
                disabled={pending}
                onClick={handleMarkAllRead}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-[#DFE8DF] px-3 text-[11px] font-bold text-[#163A2B] transition active:scale-95 disabled:opacity-50"
              >
                <CheckCheck size={13} aria-hidden="true" />
                Mark all read
              </button>
            ) : (
              <span className="text-[11px] text-[#6B766E]">
                {items.length > 0 ? "Recent updates" : "Up to date"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadNotices()}
              disabled={loading || isOffline}
              aria-label="Refresh notifications"
              className="inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 text-[11px] font-semibold text-[#6B766E] hover:bg-[#EDF0E7] hover:text-[#163A2B] disabled:opacity-50"
            >
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} aria-hidden="true" />
              Refresh
            </button>
            <Link
              href={fallbackHref}
              onClick={onClose}
              className="inline-flex min-h-8 items-center gap-0.5 text-[11px] font-semibold text-[#8F733D] hover:underline"
            >
              Full view
              <ChevronRight size={12} aria-hidden="true" />
            </Link>
          </div>
        </div>

        {/* Collapsible Notification Preferences Inside Overlay */}
        {showSettings ? (
          <div className="shrink-0 border-b border-[#DEDFD5] bg-[#FFFDF8] px-5 py-3">
            <div className="mb-2 text-[10px] font-bold uppercase tracking-[0.14em] text-[#8F733D]">
              Alert preferences &amp; push
            </div>
            <NotificationSettingsDialog role={workspace === "crm" ? "crm" : "staff"} />
          </div>
        ) : null}

        {/* Offline / Error Banner */}
        {isOffline ? (
          <div className="mx-5 mt-3 flex items-center gap-2 rounded-2xl bg-[#EDE0C3] px-3.5 py-2.5 text-xs font-semibold text-[#785925]">
            <WifiOff size={14} className="shrink-0" aria-hidden="true" />
            <span>Offline — read and response updates require a connection.</span>
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="mx-5 mt-3 rounded-2xl border border-[#DFC2BD] bg-[#FAF0EE] px-3.5 py-2.5 text-xs text-[#A44B3F]"
          >
            {error}
          </div>
        ) : null}

        {/* Internally Scrollable Notification Feed */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-3.5">
          {loading && items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-10 text-xs text-[#6B766E]">
              <Loader2 size={20} className="animate-spin text-[#C8A96B]" aria-hidden="true" />
              <span>Loading notifications…</span>
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-[20px] border border-[#DEDFD5] bg-[#FFFDF8] px-5 py-8 text-center">
              <div className="mx-auto mb-2.5 grid size-10 place-items-center rounded-full bg-[#EDF0E7] text-[#163A2B]">
                <Bell size={18} aria-hidden="true" />
              </div>
              <p
                className="text-[18px] font-medium text-[#163A2B]"
                style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
              >
                All caught up
              </p>
              <p className="mt-1 text-xs text-[#6B766E]">
                Shift updates, bookings, and attendance alerts appear here.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5 pb-2">
              {items.slice(0, 30).map((item) => {
                const isUnread = item.status === "unread";
                return (
                  <article
                    key={item.id}
                    className={`rounded-[18px] border p-3.5 transition-colors ${
                      isUnread
                        ? "border-[#C8A96B] bg-[#FFFDF8]"
                        : "border-[#DEDFD5] bg-[#FFFDF8]/75"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-[13.5px] font-bold leading-snug text-[#163A2B]">
                        {item.title}
                      </h3>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {item.isExpiredHistorical ? (
                          <span className="rounded-full bg-[#EDF0E7] px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.06em] text-[#6B766E]">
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
                      <p className="mt-1 text-xs leading-relaxed text-[#4A554E]">{item.body}</p>
                    ) : null}

                    <div className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-[#6B766E]">
                      <Clock size={11} aria-hidden="true" />
                      <span>{formatStaffNoticeTimestamp(item.createdAt)}</span>
                    </div>

                    {item.responseRequired ? (
                      <form
                        className="mt-2.5 space-y-2 border-t border-[#DEDFD5]/60 pt-2.5"
                        onSubmit={(event) => {
                          event.preventDefault();
                          handleAttendanceResponse(item.id, event.currentTarget);
                        }}
                      >
                        <label
                          htmlFor={`overlay-response-${item.id}`}
                          className="block text-[10px] font-bold uppercase tracking-[0.12em] text-[#8F733D]"
                        >
                          Your response
                        </label>
                        <textarea
                          id={`overlay-response-${item.id}`}
                          name="response"
                          required
                          maxLength={1000}
                          rows={2}
                          className="w-full rounded-xl border border-[#DEDFD5] bg-[#F7F3EB]/60 p-2.5 text-xs text-[#163A2B]"
                        />
                        <button
                          type="submit"
                          disabled={pending || isOffline}
                          className="min-h-9 rounded-full bg-[#163A2B] px-4 text-xs font-semibold text-[#FFFDF8] disabled:opacity-50"
                        >
                          Send response
                        </button>
                      </form>
                    ) : null}

                    <div className="mt-2.5 flex items-center justify-between gap-3 border-t border-[#DEDFD5]/60 pt-2">
                      <Link
                        href={item.href}
                        onClick={onClose}
                        className="inline-flex min-h-8 items-center gap-1 text-xs font-semibold text-[#163A2B] underline underline-offset-4"
                      >
                        {item.isExpiredHistorical ? "View history" : "Open"}
                        <ChevronRight size={13} aria-hidden="true" />
                      </Link>
                      {isUnread ? (
                        <button
                          type="button"
                          disabled={pending || isOffline}
                          onClick={() => handleMarkRead(item.id)}
                          className="min-h-8 text-[11px] font-semibold text-[#8F733D] underline disabled:opacity-50"
                        >
                          Mark read
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#6B766E]">Read</span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
