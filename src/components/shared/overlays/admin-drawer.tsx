"use client";

import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import { cn } from "@/lib/utils";
import { X } from "lucide-react";

export type AdminDrawerSize = "sm" | "md" | "lg";

const SIZE_CLASSES: Record<AdminDrawerSize, string> = {
  sm: "sm:max-w-[440px]",
  md: "sm:max-w-[540px]",
  lg: "sm:max-w-[680px]",
};

export type AdminDrawerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
  size?: AdminDrawerSize;
  className?: string;
  showCloseButton?: boolean;
};

export function AdminDrawer({
  open,
  onOpenChange,
  children,
  size = "md",
  className,
  showCloseButton = true,
}: AdminDrawerProps) {
  return (
    <SheetPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <SheetPrimitive.Portal>
        <SheetPrimitive.Backdrop
          className={cn(
            "fixed inset-0 z-50 bg-stone-950/35 backdrop-blur-xs transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0"
          )}
        />
        <SheetPrimitive.Popup
          className={cn(
            "fixed inset-y-0 right-0 z-50 flex h-[100dvh] w-full max-w-[92vw] flex-col overflow-hidden border-l border-stone-200/90 bg-white text-stone-900 shadow-2xl transition duration-200 ease-in-out data-ending-style:opacity-0 data-starting-style:opacity-0 data-ending-style:translate-x-[2.5rem] data-starting-style:translate-x-[2.5rem]",
            SIZE_CLASSES[size],
            className
          )}
        >
          {children}
          {showCloseButton && (
            <SheetPrimitive.Close
              aria-label="Close drawer"
              className="absolute top-3.5 right-4 grid size-8 place-items-center rounded-xl border border-transparent text-stone-400 transition hover:border-stone-200 hover:bg-stone-100 hover:text-stone-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006044]"
            >
              <X className="size-4" />
              <span className="sr-only">Close</span>
            </SheetPrimitive.Close>
          )}
        </SheetPrimitive.Popup>
      </SheetPrimitive.Portal>
    </SheetPrimitive.Root>
  );
}
