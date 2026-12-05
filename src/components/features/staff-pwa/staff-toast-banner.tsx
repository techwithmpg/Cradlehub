"use client";

import type { ReactNode } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  Bell,
  CalendarCheck2,
  Car,
  CheckCircle2,
  Clock3,
  DoorOpen,
  PackageCheck,
  Sparkles,
  X,
} from "lucide-react";
import type {
  ClassifiedStaffToast,
  StaffToastCategory,
} from "@/lib/staff-pwa/toast-notifications";

function categoryVisual(category: StaffToastCategory): {
  icon: ReactNode;
  wrapperClass: string;
  badgeClass: string;
  actionClass: string;
} {
  switch (category) {
    case "error":
      return {
        icon: <AlertTriangle size={16} aria-hidden="true" />,
        wrapperClass: "border-[#DFC2BD] bg-[#FAF0EE] text-[#1B2821]",
        badgeClass: "bg-[#F2DCDA] text-[#A44B3F]",
        actionClass: "bg-[#A44B3F] text-[#FFFDF8] hover:bg-[#8E3F34]",
      };
    case "attendance_reminder":
      return {
        icon: <Clock3 size={16} aria-hidden="true" />,
        wrapperClass: "border-[#DFC99B] bg-[#FFFDF8] text-[#1B2821]",
        badgeClass: "bg-[#EEE3CA] text-[#785925]",
        actionClass: "bg-[#163A2B] text-[#FFFDF8] hover:bg-[#0E2B20]",
      };
    case "driver_assignment":
      return {
        icon: <Car size={16} aria-hidden="true" />,
        wrapperClass: "border-[#C8A96B]/70 bg-[#FFFDF8] text-[#1B2821]",
        badgeClass: "bg-[#DFE8DF] text-[#163A2B]",
        actionClass: "bg-[#163A2B] text-[#FFFDF8] hover:bg-[#0E2B20]",
      };
    case "pickup_instruction":
      return {
        icon: <PackageCheck size={16} aria-hidden="true" />,
        wrapperClass: "border-[#C8A96B]/70 bg-[#FFFDF8] text-[#1B2821]",
        badgeClass: "bg-[#EEE3CA] text-[#785925]",
        actionClass: "bg-[#163A2B] text-[#FFFDF8] hover:bg-[#0E2B20]",
      };
    case "room_turnover":
      return {
        icon: <DoorOpen size={16} aria-hidden="true" />,
        wrapperClass: "border-[#C8A96B]/70 bg-[#FFFDF8] text-[#1B2821]",
        badgeClass: "bg-[#DFE8DF] text-[#163A2B]",
        actionClass: "bg-[#163A2B] text-[#FFFDF8] hover:bg-[#0E2B20]",
      };
    case "shift_request":
      return {
        icon: <ArrowLeftRight size={16} aria-hidden="true" />,
        wrapperClass: "border-[#DFC99B] bg-[#FFFDF8] text-[#1B2821]",
        badgeClass: "bg-[#EEE3CA] text-[#785925]",
        actionClass: "bg-[#163A2B] text-[#FFFDF8] hover:bg-[#0E2B20]",
      };
    case "shift_approval":
    case "success":
      return {
        icon: <CheckCircle2 size={16} aria-hidden="true" />,
        wrapperClass: "border-[#B8CEBD] bg-[#F6FAF6] text-[#1B2821]",
        badgeClass: "bg-[#DFE8DF] text-[#163A2B]",
        actionClass: "bg-[#163A2B] text-[#FFFDF8] hover:bg-[#0E2B20]",
      };
    case "service_assignment":
      return {
        icon: <Sparkles size={16} aria-hidden="true" />,
        wrapperClass: "border-[#C8A96B]/75 bg-[#FFFDF8] text-[#1B2821]",
        badgeClass: "bg-[#EEE3CA] text-[#785925]",
        actionClass: "bg-[#163A2B] text-[#FFFDF8] hover:bg-[#0E2B20]",
      };
    case "booking_update":
      return {
        icon: <CalendarCheck2 size={16} aria-hidden="true" />,
        wrapperClass: "border-[#DEDFD5] bg-[#FFFDF8] text-[#1B2821]",
        badgeClass: "bg-[#DFE8DF] text-[#163A2B]",
        actionClass: "bg-[#163A2B] text-[#FFFDF8] hover:bg-[#0E2B20]",
      };
    default:
      return {
        icon: <Bell size={16} aria-hidden="true" />,
        wrapperClass: "border-[#DEDFD5] bg-[#FFFDF8] text-[#1B2821]",
        badgeClass: "bg-[#DFE8DF] text-[#163A2B]",
        actionClass: "bg-[#163A2B] text-[#FFFDF8] hover:bg-[#0E2B20]",
      };
  }
}

export function StaffToastBanner({
  item,
  onAction,
  onDismiss,
}: {
  item: ClassifiedStaffToast;
  onAction?: (href: string) => void;
  onDismiss: () => void;
}) {
  const visual = categoryVisual(item.category);

  return (
    <div
      role={item.importance === "critical" ? "alert" : "status"}
      aria-live={item.importance === "critical" ? "assertive" : "polite"}
      className={`pointer-events-auto flex w-full max-w-[436px] items-start gap-2.5 rounded-[18px] border px-3 py-2.5 shadow-[0_8px_24px_rgba(14,43,32,0.12)] motion-reduce:transition-none ${visual.wrapperClass}`}
      style={{ fontFamily: "var(--font-dm-sans), 'DM Sans', sans-serif" }}
    >
      <span
        className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl ${visual.badgeClass}`}
      >
        {visual.icon}
      </span>

      <div className="min-w-0 flex-1">
        <p className="line-clamp-1 text-[13px] font-bold leading-snug text-[#0E2B20]">
          {item.title}
        </p>
        {item.body ? (
          <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-[#4A554E]">
            {item.body}
          </p>
        ) : null}
        {item.actionHref && item.actionLabel && onAction ? (
          <div className="mt-1.5 flex items-center gap-2">
            <button
              type="button"
              onClick={() => onAction(item.actionHref!)}
              className={`inline-flex min-h-7 items-center rounded-full px-3 text-[11px] font-bold transition active:scale-95 motion-reduce:transition-none ${visual.actionClass}`}
            >
              {item.actionLabel}
            </button>
          </div>
        ) : null}
      </div>

      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="grid size-7 shrink-0 place-items-center rounded-full text-[#6C746D] transition hover:bg-[#163A2B]/8 hover:text-[#163A2B] active:scale-95 motion-reduce:transition-none"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
