"use client";

import { cn } from "@/lib/utils";

export type AdminOverlayHeaderProps = {
  title: string;
  description?: string;
  children?: React.ReactNode;
  className?: string;
};

export function AdminOverlayHeader({
  title,
  description,
  children,
  className,
}: AdminOverlayHeaderProps) {
  return (
    <div
      className={cn(
        "shrink-0 border-b border-stone-200/80 bg-white px-6 py-4 pr-12",
        className
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display truncate text-lg font-bold tracking-tight text-stone-900">
            {title}
          </h2>
          {description ? (
            <p className="mt-0.5 text-xs leading-relaxed text-stone-500">
              {description}
            </p>
          ) : null}
        </div>
        {children}
      </div>
    </div>
  );
}
