import {
  AlertCircle,
  AlertTriangle,
  Check,
  Clock,
  Info,
  WifiOff,
} from "lucide-react";
import type { StatusChipVariant } from "./types";
import { cn } from "@/lib/utils";

type StaffStatusChipProps = {
  label: string;
  variant?: StatusChipVariant;
  liveDot?: boolean;
  className?: string;
};

export function StaffStatusChip({
  label,
  variant = "info",
  liveDot = false,
  className,
}: StaffStatusChipProps) {
  let bgClasses = "bg-[#E8E9E3] text-[#636A63]";
  let Icon = Info;

  switch (variant) {
    case "confirmed":
      bgClasses = "bg-[#E0EADF] text-[#2F5C43]";
      Icon = Check;
      break;
    case "pending":
      bgClasses = "bg-[#EEE3CA] text-[#785925]";
      Icon = Clock;
      break;
    case "stale":
      bgClasses = "bg-[#EEE3CA] text-[#785925]";
      Icon = AlertTriangle;
      break;
    case "offline":
      bgClasses = "bg-[#E8E9E3] text-[#636A63]";
      Icon = WifiOff;
      break;
    case "blocked":
      bgClasses = "bg-[#F3DFD8] text-[#944438]";
      Icon = AlertCircle;
      break;
    case "info":
    default:
      bgClasses = "bg-[#E8E9E3] text-[#47554B]";
      Icon = Info;
      break;
  }

  return (
    <span
      className={cn(
        "inline-flex min-h-[25px] items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.035em] whitespace-nowrap select-none",
        bgClasses,
        className
      )}
    >
      {liveDot ? (
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-current shadow-[0_0_0_3px_rgba(255,255,255,0.2)]"
          aria-hidden="true"
        />
      ) : (
        <Icon size={11} className="shrink-0 stroke-[2.5]" aria-hidden="true" />
      )}
      <span>{label}</span>
    </span>
  );
}
