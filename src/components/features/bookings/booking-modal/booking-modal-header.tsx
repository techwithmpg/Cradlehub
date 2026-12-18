"use client";

import { Calendar, Home, UserPlus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { BOOKING_MODES, type CrmBookingMode } from "./booking-modal-types";
import type { BookingModalStateHandle } from "./use-booking-modal-state";

type BookingModalHeaderProps = {
  state: BookingModalStateHandle;
  showClose?: boolean;
};

function ModeIcon({ mode }: { mode: CrmBookingMode }) {
  if (mode === "home_service") return <Home className="h-3.5 w-3.5" aria-hidden="true" />;
  if (mode === "phone") return <Calendar className="h-3.5 w-3.5" aria-hidden="true" />;
  return <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />;
}

/**
 * Compact fixed modal header containing title, branch context, booking type switch, and close button.
 */
export function BookingModalHeader({ state, showClose = true }: BookingModalHeaderProps) {
  return (
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--cs-border)] bg-[var(--cs-surface)] px-4 py-2 sm:flex-nowrap sm:gap-3 sm:px-5 sm:py-2.5">
      <div className="order-1 flex min-w-0 items-baseline gap-2.5">
        <h2 className="truncate text-[15px] font-bold tracking-tight text-[var(--cs-text)]">
          {state.isReschedule ? "Reschedule Booking" : "New Booking"}
        </h2>
        <span className="truncate text-xs font-medium text-[var(--cs-text-muted)]">
          {state.branchName}
        </span>
        {state.groupBooking ? (
          <span className="hidden text-xs font-semibold text-[#1F4E33] sm:inline">
            · Group ({state.attendeeDrafts.length} guests)
          </span>
        ) : null}
      </div>

      <div
        role="group"
        aria-label="Booking type"
        className="order-3 grid w-full grid-cols-3 items-center rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface-warm)] p-0.5 sm:order-2 sm:ml-auto sm:inline-flex sm:w-auto"
      >
        {BOOKING_MODES.map((option) => {
          const targetMode =
            option.value === "phone" && state.initialMode === "standard_future"
              ? "standard_future"
              : option.value;
          const active =
            option.value === state.mode ||
            (option.value === "phone" && state.mode === "standard_future");
          const disabled = state.isSaving || state.isReschedule;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              disabled={disabled}
              title={
                state.isReschedule
                  ? "Booking type cannot be changed during rescheduling."
                  : option.shortHint
              }
              onClick={() => state.changeMode(targetMode)}
              className={cn(
                "inline-flex h-7 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-55 sm:px-2.5",
                active
                  ? "bg-[#1F4E33] text-white shadow-xs"
                  : "text-[var(--cs-text-muted)] hover:bg-[var(--cs-surface)] hover:text-[var(--cs-text)]"
              )}
            >
              <ModeIcon mode={option.value} />
              <span className="truncate">{option.label}</span>
            </button>
          );
        })}
      </div>

      {showClose ? (
        <button
          type="button"
          aria-label="Close"
          onClick={state.handleCancel}
          className="order-2 grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-transparent text-[var(--cs-text-muted)] transition-colors hover:border-[var(--cs-border)] hover:bg-[var(--cs-surface-warm)] hover:text-[var(--cs-text)] sm:order-3"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
    </header>
  );
}
