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
        void state.submit();
      }}
      className="flex min-h-0 flex-1 flex-col bg-[var(--cs-surface)] text-[var(--cs-text)]"
    >
      <BookingModalHeader state={state} />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:overflow-hidden">
        <div className="min-w-0 px-4 py-2.5 sm:px-5 lg:min-h-0 lg:overflow-y-auto">
          <BookingCustomerSection state={state} />
          <BookingGuestWorkspace state={state} />
        </div>

        <BookingSummaryPanel state={state} />
      </div>

      <BookingModalFooter state={state} />
    </form>
  );
}
