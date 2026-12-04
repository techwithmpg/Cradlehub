"use client";

import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";

type StaffActionSheetProps = {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
};

export function StaffActionSheet({
  open,
  title,
  onClose,
  children,
}: StaffActionSheetProps) {
  useEffect(() => {
    if (!open) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }

    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex flex-col items-center justify-end"
    >
      <div
        className="fixed inset-0 bg-[#071912]/48 backdrop-blur-[3px] transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        className="relative z-10 max-h-[88dvh] w-full max-w-[460px] overflow-y-auto rounded-t-[27px] bg-[#FFFDF8] px-[22px] pt-3 shadow-[0_-15px_50px_rgba(7,25,18,0.18)] md:mb-4 md:rounded-[27px]"
        style={{
          paddingBottom: "calc(24px + env(safe-area-inset-bottom, 0px))",
        }}
      >
        <div className="mx-auto mb-5 h-1 w-[38px] rounded-full bg-[#D8D9D1]" aria-hidden="true" />

        <div className="mb-4 flex items-center justify-between border-b border-[#DEDFD5] pb-3">
          <h2
            className="text-[22px] font-medium text-[#163A2B]"
            style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
          >
            {title}
          </h2>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close sheet"
            className="flex h-10 w-10 items-center justify-center rounded-full text-[#6C746D] transition hover:bg-[#163A2B]/6 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#163A2B]"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-col gap-2.5">{children}</div>
      </div>
    </div>
  );
}
