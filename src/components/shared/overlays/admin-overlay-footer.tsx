"use client";

import { cn } from "@/lib/utils";

export type AdminOverlayFooterProps = {
  children: React.ReactNode;
  className?: string;
};

export function AdminOverlayFooter({
  children,
  className,
}: AdminOverlayFooterProps) {
  return (
    <div
      className={cn(
        "shrink-0 border-t border-stone-200/80 bg-[#FAF9F6] px-6 py-3.5",
        className
      )}
    >
      {children}
    </div>
  );
}
