"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { cn } from "@/lib/utils";
import { X } from "lucide-react";

export type AdminDialogSize = "sm" | "md" | "lg" | "xl" | "wide" | "full";

const SIZE_CLASSES: Record<AdminDialogSize, string> = {
  sm: "sm:max-w-[460px]",
  md: "sm:max-w-[600px]",
  lg: "sm:max-w-[760px]",
  xl: "sm:max-w-[960px]",
  wide: "sm:max-w-[1140px]",
  full: "sm:max-w-[calc(100vw-2rem)]",
};

export type AdminDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
  size?: AdminDialogSize;
  className?: string;
  showCloseButton?: boolean;
  placement?: "top" | "center";
  ariaLabel?: string;
};

export function AdminDialog({
  open,
  onOpenChange,
  children,
  size = "lg",
  className,
  showCloseButton = true,
  placement = "center",
  ariaLabel,
}: AdminDialogProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          className={cn(
            "fixed inset-0 isolate z-50 bg-stone-950/35 backdrop-blur-xs duration-150 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
          )}
        />
        <DialogPrimitive.Popup
          aria-label={ariaLabel}
          className={cn(
            "fixed left-1/2 z-50 flex w-[calc(100%-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-2xl border border-stone-200/90 bg-white text-stone-900 shadow-2xl duration-150 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            SIZE_CLASSES[size],
            placement === "center"
              ? "top-1/2 max-h-[min(88dvh,860px)] -translate-y-1/2"
              : "top-6 max-h-[calc(100dvh-3rem)]",
            "h-auto",
            className
          )}
        >
          {children}
          {showCloseButton && (
            <DialogPrimitive.Close
              aria-label="Close dialog"
              className="absolute top-3.5 right-4 grid size-8 place-items-center rounded-xl border border-transparent text-stone-400 transition hover:border-stone-200 hover:bg-stone-100 hover:text-stone-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006044]"
            >
              <X className="size-4" />
              <span className="sr-only">Close</span>
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
