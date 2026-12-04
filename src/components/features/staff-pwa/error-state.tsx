"use client";

import { AlertCircle, AlertTriangle, RefreshCw } from "lucide-react";
import { StaffPrimaryAction } from "./primary-action";

type StaffErrorStateProps = {
  title?: string;
  message: string;
  isUnconfirmedOutcome?: boolean;
  onRetry?: () => void;
  retryLabel?: string;
  onSecondaryAction?: () => void;
  secondaryLabel?: string;
};

export function StaffErrorState({
  title = "Something went wrong",
  message,
  isUnconfirmedOutcome = false,
  onRetry,
  retryLabel = "Try again",
  onSecondaryAction,
  secondaryLabel,
}: StaffErrorStateProps) {
  const Icon = isUnconfirmedOutcome ? AlertTriangle : AlertCircle;

  return (
    <div
      role="alert"
      className="flex flex-col items-center justify-center rounded-[20px] bg-[#F6E7E1] p-6 text-center text-[#783E35]"
    >
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[#F3DFD8] text-[#A44B3F]">
        <Icon size={24} aria-hidden="true" />
      </div>

      <h2
        className="mb-1 text-[21px] font-medium text-[#783E35]"
        style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
      >
        {title}
      </h2>

      <p className="mb-5 max-w-xs text-xs leading-relaxed text-[#783E35]/85">{message}</p>

      {isUnconfirmedOutcome && (
        <div className="mb-4 w-full rounded-xl bg-[#F1E8D6] p-3 text-left text-xs text-[#785925]">
          <p className="mb-0.5 font-semibold">Outcome not yet confirmed</p>
          <p className="text-[11px] leading-normal">
            Your request may have reached the server. Check your current schedule or work list
            before retrying to prevent duplicates.
          </p>
        </div>
      )}

      <div className="flex w-full flex-col gap-2">
        {onRetry ? (
          <StaffPrimaryAction variant="primary" onClick={onRetry} className="w-full">
            <span className="flex items-center justify-center gap-2">
              <RefreshCw size={16} aria-hidden="true" />
              <span>{retryLabel}</span>
            </span>
          </StaffPrimaryAction>
        ) : null}

        {onSecondaryAction && secondaryLabel ? (
          <StaffPrimaryAction variant="secondary" onClick={onSecondaryAction} className="w-full">
            {secondaryLabel}
          </StaffPrimaryAction>
        ) : null}
      </div>
    </div>
  );
}
