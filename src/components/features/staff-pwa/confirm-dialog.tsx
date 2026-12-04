"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { AlertTriangle, X } from "lucide-react";
import { StaffPrimaryAction } from "./primary-action";

type StaffConfirmDialogProps = {
  open: boolean;
  title: string;
  description: string | ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  isDestructive?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

export function StaffConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  isDestructive = false,
  loading = false,
  onConfirm,
  onCancel,
}: StaffConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !loading) {
        onCancel();
      }
    }

    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previous;
    };
  }, [open, loading, onCancel]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="staff-dialog-title"
      className="fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-4"
    >
      <div
        className="fixed inset-0 bg-[#071912]/48 backdrop-blur-[3px] transition-opacity"
        onClick={loading ? undefined : onCancel}
        aria-hidden="true"
      />

      <div
        ref={dialogRef}
        className="relative z-10 w-full max-w-[460px] rounded-t-[27px] bg-[#FFFDF8] px-[22px] pt-3 shadow-[0_-15px_50px_rgba(7,25,18,0.18)] md:rounded-[27px] md:p-6"
        style={{
          paddingBottom: "calc(24px + env(safe-area-inset-bottom, 0px))",
        }}
      >
        <div className="mx-auto mb-4 h-1 w-[38px] rounded-full bg-[#D8D9D1] md:hidden" aria-hidden="true" />

        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {isDestructive ? (
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#F3DFD8] text-[#A44B3F]">
                <AlertTriangle size={18} aria-hidden="true" />
              </span>
            ) : null}
            <h2
              id="staff-dialog-title"
              className="text-[24px] font-medium leading-tight text-[#163A2B]"
              style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
            >
              {title}
            </h2>
          </div>

          {!loading ? (
            <button
              type="button"
              onClick={onCancel}
              aria-label="Close dialog"
              className="flex h-9 w-9 items-center justify-center rounded-full text-[#6C746D] hover:bg-[#163A2B]/6 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#163A2B]"
            >
              <X size={18} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="mb-6 text-[13px] leading-relaxed text-[#6C746D]">{description}</div>

        <div className="flex flex-col gap-2">
          <StaffPrimaryAction
            variant={isDestructive ? "destructive" : "primary"}
            loading={loading}
            onClick={onConfirm}
          >
            {confirmLabel}
          </StaffPrimaryAction>

          {!loading ? (
            <StaffPrimaryAction variant="secondary" onClick={onCancel}>
              {cancelLabel}
            </StaffPrimaryAction>
          ) : null}
        </div>
      </div>
    </div>
  );
}
