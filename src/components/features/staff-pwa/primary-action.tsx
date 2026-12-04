"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Loader2 } from "lucide-react";
import type { ActionButtonVariant } from "./types";
import { cn } from "@/lib/utils";

type StaffPrimaryActionProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  children: ReactNode;
  variant?: ActionButtonVariant;
  loading?: boolean;
  loadingText?: string;
  disabledReason?: string;
  fullWidth?: boolean;
};

export function StaffPrimaryAction({
  children,
  variant = "primary",
  loading = false,
  loadingText,
  disabled = false,
  disabledReason,
  fullWidth = true,
  className,
  ...rest
}: StaffPrimaryActionProps) {
  let variantClasses =
    "bg-[#163A2B] text-white hover:bg-[#10261D] active:bg-[#0D1E16] shadow-xs";

  switch (variant) {
    case "primary":
      variantClasses =
        "border border-[#163A2B] bg-[#163A2B] text-[#FFFDF8] hover:bg-[#0E2B20] active:bg-[#091D15]";
      break;
    case "secondary":
      variantClasses =
        "border border-[#CBD2C7] bg-[#FFFDF8] text-[#163A2B] hover:bg-[#F7F3EB] active:bg-[#EDE8DE]";
      break;
    case "outline":
      variantClasses =
        "border border-[#163A2B] bg-transparent text-[#163A2B] hover:bg-[#163A2B]/5 active:bg-[#163A2B]/10";
      break;
    case "destructive":
      variantClasses =
        "border border-[#D9B5AE] bg-[#FFF8F5] text-[#A44B3F] hover:bg-[#F3DFD8]/60";
      break;
    case "ghost":
      variantClasses =
        "bg-transparent text-[#163A2B] hover:bg-[#163A2B]/6 active:bg-[#163A2B]/10";
      break;
  }

  const isActuallyDisabled = disabled || loading;

  return (
    <div className={cn("flex flex-col gap-1", fullWidth && "w-full")}>
      <button
        type="button"
        disabled={isActuallyDisabled}
        aria-disabled={isActuallyDisabled ? "true" : undefined}
        className={cn(
          "relative flex min-h-[50px] items-center justify-center rounded-[15px] px-[18px] py-3 text-[14px] font-bold transition duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C8A96B] focus-visible:ring-offset-2 select-none",
          fullWidth && "w-full",
          isActuallyDisabled
            ? "cursor-not-allowed opacity-50 shadow-none pointer-events-none"
            : variantClasses,
          className
        )}
        {...rest}
      >
        {loading ? (
          <span className="flex items-center gap-2">
            <Loader2 size={18} className="animate-spin" aria-hidden="true" />
            <span>{loadingText ?? children}</span>
          </span>
        ) : (
          children
        )}
      </button>

      {disabled && disabledReason ? (
        <span className="text-center text-xs text-[#64748B] px-1" role="note">
          {disabledReason}
        </span>
      ) : null}
    </div>
  );
}
