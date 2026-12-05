"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Bell,
  ChevronRight,
  ClockArrowDown,
  Download,
  LoaderCircle,
  QrCode,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";
import {
  shouldExposeRemoteClockOut,
  type RemoteClockOutAvailabilityView,
} from "@/lib/staff-pwa/remote-clock-out-ui";
import { NotificationSettingsPanel } from "@/components/features/notifications/notification-settings-dialog";
import { StaffInstallInstructions } from "@/components/features/staff-pwa/install-guide";

function formatLocalTime(value: string | null, timezone: string): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    timeZone: timezone,
  });
}

export function StaffMoreRemoteClockOutSection({
  clockState,
  portalClockOut,
  timezone = "Asia/Manila",
}: {
  clockState?: "clocked_in" | "clocked_out" | "not_clocked_in" | null;
  portalClockOut?: RemoteClockOutAvailabilityView | null;
  timezone?: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const submitting = useRef(false);
  const completed = useRef(false);
  const [result, setResult] = useState<{
    ok: boolean;
    title: string;
    message: string;
    checkedOutAt?: string;
  } | null>(null);

  if (!shouldExposeRemoteClockOut({ clockState, portalClockOut }) || !portalClockOut) {
    return null;
  }

  const expected = formatLocalTime(portalClockOut.expectedClockOutAt, timezone);
  const nextAssignment = formatLocalTime(portalClockOut.nextAssignmentAt, timezone);

  function submitRemoteClockOut() {
    if (submitting.current || completed.current || result?.ok || !portalClockOut?.enabled) return;
    submitting.current = true;
    startTransition(async () => {
      try {
        const res = await fetch("/api/staff/attendance/clock-out", { method: "POST" });
        const next = (await res.json()) as {
          ok: boolean;
          title: string;
          message: string;
          checkedOutAt?: string;
        };
        setResult(next);
        if (next.ok) {
          completed.current = true;
          toast.success(next.title, { description: next.message });
          router.refresh();
        } else {
          toast.error(next.title, { description: next.message });
        }
      } catch {
        const fallback = {
          ok: false,
          title: "Clock-out unavailable",
          message: "Please retry or ask CRM for help.",
        };
        setResult(fallback);
        toast.error(fallback.title, { description: fallback.message });
      } finally {
        submitting.current = false;
      }
    });
  }

  return (
    <div className="rounded-[20px] border border-[#DEDFD5] bg-[#FFFDF8] p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="grid size-8 place-items-center rounded-xl bg-[#DFE8DF] text-[#163A2B]">
            {portalClockOut.enabled ? (
              <ClockArrowDown size={16} aria-hidden="true" />
            ) : (
              <ShieldAlert size={16} aria-hidden="true" />
            )}
          </span>
          <div>
            <div className="text-[13.5px] font-semibold text-[#163A2B]">Remote Clock-out</div>
            <div className="text-[10.5px] text-[#6B766E]">
              Server-verified attendance eligibility
            </div>
          </div>
        </div>
        <Link
          href="/staff/attendance"
          className="text-[11px] font-semibold text-[#8F733D] underline"
        >
          Details
        </Link>
      </div>

      <div className="mt-2 flex flex-col gap-2.5 rounded-xl border border-[#DEDFD5] bg-[#F7F3EB]/75 p-3">
        <div className="min-w-0" aria-live="polite">
          <p className="text-xs font-bold text-[#163A2B]">
            {result?.title ?? portalClockOut.label}
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-[#4A554E]">
            {result?.message ?? portalClockOut.message}
            {result?.ok && result.checkedOutAt
              ? ` Clocked out at ${formatLocalTime(result.checkedOutAt, timezone)}.`
              : ""}
            {!result && nextAssignment ? ` Next assignment: ${nextAssignment}.` : ""}
            {!result && !nextAssignment && expected ? ` Expected end: ${expected}.` : ""}
          </p>
        </div>
        {portalClockOut.enabled && !result?.ok ? (
          <button
            type="button"
            disabled={isPending}
            onClick={submitRemoteClockOut}
            className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-[#163A2B] px-4 text-xs font-semibold text-[#FFFDF8] transition active:scale-[0.99] disabled:opacity-50"
          >
            {isPending ? (
              <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
            ) : (
              <ClockArrowDown size={15} aria-hidden="true" />
            )}
            {isPending ? "Clocking out…" : "Clock out"}
          </button>
        ) : portalClockOut.code === "use_branch_qr" ? (
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#6B766E]">
            <QrCode className="size-3.5" aria-hidden="true" /> Branch QR required
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function StaffMorePreferencesRows({
  noticesHref,
  role = "staff",
}: {
  noticesHref: string;
  role?: string;
}) {
  const [installOpen, setInstallOpen] = useState(false);
  const [settingsExpanded, setSettingsExpanded] = useState(false);
  const isIOS =
    typeof navigator !== "undefined" &&
    /iPad|iPhone|iPod/.test(navigator.userAgent);

  return (
    <>
      <button
        type="button"
        onClick={() => setSettingsExpanded((prev) => !prev)}
        aria-expanded={settingsExpanded}
        className="flex min-h-[58px] w-full items-center gap-3 px-4 text-left transition active:bg-[#F7F3EB]"
      >
        <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#EDF0E7] text-[#163A2B]">
          <Bell size={17} aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold text-[#163A2B]">Notification settings</div>
          <div className="mt-0.5 truncate text-[10.5px] text-[#6B766E]">
            Push alerts, sounds and delivery preferences
          </div>
        </div>
        <ChevronRight
          size={17}
          className={`shrink-0 text-[#8F733D] transition-transform ${
            settingsExpanded ? "rotate-90" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      {settingsExpanded ? (
        <div className="border-t border-[#DEDFD5]/75 bg-[#F7F3EB]/60 px-4 py-3">
          <NotificationSettingsPanel role={role} compact />
          <div className="mt-2.5 flex justify-end">
            <Link
              href={noticesHref}
              className="text-[11px] font-semibold text-[#163A2B] underline"
            >
              View recent notices archive
            </Link>
          </div>
        </div>
      ) : null}

      <div className="ml-16 h-px bg-[#DEDFD5]/75" />

      <button
        type="button"
        onClick={() => setInstallOpen((prev) => !prev)}
        aria-expanded={installOpen}
        className="flex min-h-[58px] w-full items-center gap-3 px-4 text-left transition active:bg-[#F7F3EB]"
      >
        <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#EDF0E7] text-[#163A2B]">
          <Download size={17} aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold text-[#163A2B]">PWA install guidance</div>
          <div className="mt-0.5 truncate text-[10.5px] text-[#6B766E]">
            Add CradleHub to your phone home screen
          </div>
        </div>
        <ChevronRight
          size={17}
          className={`shrink-0 text-[#8F733D] transition-transform ${
            installOpen ? "rotate-90" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      {installOpen ? (
        <div className="border-t border-[#DEDFD5]/75 bg-[#F7F3EB]/60 px-4 py-3">
          <StaffInstallInstructions isIOS={isIOS} />
        </div>
      ) : null}
    </>
  );
}
