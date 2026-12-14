"use client";

import { BookingCustomerSection } from "./booking-customer-section";
import { BookingGuestWorkspace } from "./booking-guest-workspace";
import { BookingModalFooter } from "./booking-modal-footer";
import { BookingModalHeader } from "./booking-modal-header";
import type { CrmBookingWorkspaceProps } from "./booking-modal-types";
import { BookingSummaryPanel } from "./booking-summary-panel";
import { useBookingModalState } from "./use-booking-modal-state";

export type {
  AdministrativeBookingMode,
  BookingCustomerOption,
  BookingResourceOption,
  BookingServiceOption,
  BookingStaffOption,
  CrmBookingMode,
  CrmBookingWorkspaceProps,
} from "./booking-modal-types";

/**
 * Reconstructed CRM booking workspace uniting compact header, responsive two-pane content, and pinned footer.
 */
export function CrmBookingWorkspace(props: CrmBookingWorkspaceProps) {
  const state = useBookingModalState(props);

  return (
    <form
      id={state.formId}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        // Enter receives a new client without waiting for resource allocation.
        // Existing requests, reschedules and recovery still use confirmation.
        if (state.intakeFirst && !state.paymentReceived) {
          void state.savePendingRequest();
        } else {
          void state.submit();
        }
      }}
      className="flex min-h-0 flex-1 flex-col bg-[var(--cs-surface)] text-[var(--cs-text)]"
    >
      <BookingModalHeader state={state} />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:overflow-visible">
        <div className="min-w-0 px-4 py-2.5 sm:px-5">
          <BookingCustomerSection state={state} />
          {state.groupBooking ? <details className="mt-2 rounded-lg border border-[var(--cs-border)] p-2 text-xs">
            <summary className="cursor-pointer font-semibold">Confirmation scope · {state.confirmationGuests.length} selected · {state.confirmedAttendeeIds.length} already booked</summary>
            <p className="my-2 text-[var(--cs-text-muted)]">Only checked guests will be confirmed and charged. Other guests remain on this saved request. Already booked guests cannot be confirmed again.</p>
            <div className="flex flex-wrap gap-3">{state.attendeeDrafts.map((guest,index)=><label key={guest.id} className="flex items-center gap-1.5">
              <input type="checkbox" disabled={state.isSaving||state.confirmedAttendeeIds.includes(guest.id)}
                checked={state.confirmationGuests.some((selected)=>selected.id===guest.id)}
                onChange={(event)=>state.setConfirmationGuestChecked(guest.id,event.target.checked)}/>
              {guest.name||`Guest ${index+1}`}{state.confirmedAttendeeIds.includes(guest.id)?" · booked":""}
            </label>)}</div>
          </details>:null}
          <BookingGuestWorkspace state={state} />
        </div>

        <BookingSummaryPanel state={state} />
      </div>

      <BookingModalFooter state={state} />
    </form>
  );
}

