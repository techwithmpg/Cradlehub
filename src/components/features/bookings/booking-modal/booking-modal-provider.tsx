"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import dynamic from "next/dynamic";
import { CalendarPlus, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button, type ButtonProps } from "@/components/ui/button";
import {
  AdminDialog,
  AdminOverlayBody,
  ConfirmUnsavedChangesDialog,
} from "@/components/shared/overlays";
import { WorkspaceNotice } from "@/components/features/crm/shared/crm-workspace-primitives";
import {
  getAdministrativeBookingCustomerPrefillAction,
  getAdministrativeBookingOptionsAction,
} from "@/lib/actions/administrative-booking";
import type { getQuickBookingContext } from "@/lib/queries/quick-booking-options";
import { cn } from "@/lib/utils";
import {
  toCrmBookingMode,
  type AdministrativeBookingMode,
  type BookingCustomerOption,
  type BookingModalRequest,
  type BookingResourceOption,
  type BookingServiceOption,
  type BookingStaffOption,
  type BookingSuccessResult,
} from "./booking-modal-types";

const QuickBookingForm = dynamic(() =>
  import("@/components/features/bookings/quick-booking-form").then(
    (module) => module.QuickBookingForm
  )
);
const CrmBookingWorkspace = dynamic(() =>
  import("./crm-booking-workspace").then((module) => module.CrmBookingWorkspace)
);

export type { AdministrativeBookingMode };
export type AdministrativeBookingModalRequest = BookingModalRequest;

type BookingContext = Awaited<ReturnType<typeof getQuickBookingContext>>;

type AdministrativeBookingModalContextValue = {
  openBookingModal: (request?: AdministrativeBookingModalRequest) => void;
  closeBookingModal: () => void;
  branchId: string;
  branchName: string;
  services: BookingServiceOption[];
  staff: BookingStaffOption[];
  resources: BookingResourceOption[];
  optionsReady: boolean;
  optionsError: string | null;
};

const AdministrativeBookingModalContext =
  createContext<AdministrativeBookingModalContextValue | null>(null);

export function useAdministrativeBookingModal() {
  const context = useContext(AdministrativeBookingModalContext);
  if (!context) {
    throw new Error(
      "useAdministrativeBookingModal must be used inside AdministrativeBookingModalProvider."
    );
  }
  return context;
}

export function AdministrativeBookingModalProvider({
  branchId,
  branchName,
  children,
}: {
  branchId: string;
  branchName: string;
  children: ReactNode;
}) {
  const [loadedBookingContext, setLoadedBookingContext] = useState<{
    branchId: string;
    options: BookingContext;
    retryKey: number;
  } | null>(null);
  const inFlightOptions = useRef<{
    branchId: string;
    retryKey: number;
    promise: ReturnType<typeof getAdministrativeBookingOptionsAction>;
  } | null>(null);
  const bookingContext =
    loadedBookingContext?.branchId === branchId ? loadedBookingContext.options : null;
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [optionsRetryKey, setOptionsRetryKey] = useState(0);
  const [request, setRequest] = useState<AdministrativeBookingModalRequest | null>(null);
  const [modalKey, setModalKey] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [groupBooking, setGroupBooking] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [customerPrefill, setCustomerPrefill] = useState<BookingCustomerOption | null>(null);
  const [customerError, setCustomerError] = useState<string | null>(null);
  const [loadingCustomer, setLoadingCustomer] = useState(false);

  const modalOpen = request !== null;

  useEffect(() => {
    if (!modalOpen) return;

    const pending = inFlightOptions.current;
    if (pending && (pending.branchId !== branchId || pending.retryKey !== optionsRetryKey)) {
      inFlightOptions.current = null;
    }

    if (
      loadedBookingContext?.branchId === branchId &&
      loadedBookingContext.retryKey === optionsRetryKey
    ) {
      return;
    }

    let active = true;
    let entry = inFlightOptions.current;

    if (!entry) {
      const promise = getAdministrativeBookingOptionsAction();
      const nextRequest = { branchId, retryKey: optionsRetryKey, promise };
      entry = nextRequest;
      inFlightOptions.current = nextRequest;

      const clearRequest = () => {
        if (inFlightOptions.current === nextRequest) {
          inFlightOptions.current = null;
        }
      };
      void promise.then(clearRequest, clearRequest);
    }

    void entry.promise
      .then((result) => {
        if (!active) return;
        if (result.branchId !== branchId) {
          setOptionsError("Front Desk branch changed. Refresh this page to continue.");
          return;
        }
        setLoadedBookingContext({
          branchId: result.branchId,
          options: result.options,
          retryKey: optionsRetryKey,
        });
        setOptionsError(null);
      })
      .catch(() => {
        if (active) setOptionsError("Booking options could not be loaded.");
      });

    return () => {
      active = false;
    };
  }, [
    branchId,
    optionsRetryKey,
    modalOpen,
    loadedBookingContext?.branchId,
    loadedBookingContext?.retryKey,
  ]);

  useEffect(() => {
    if (!request?.customerId) return;

    let active = true;
    void getAdministrativeBookingCustomerPrefillAction({ customerId: request.customerId })
      .then((result) => {
        if (!active) return;
        if (result.ok) {
          setCustomerPrefill(result.customer);
          if (!result.customer) setCustomerError("Customer could not be found.");
        } else {
          setCustomerError(result.message);
        }
      })
      .catch(() => {
        if (active) setCustomerError("Customer could not be loaded.");
      })
      .finally(() => {
        if (active) setLoadingCustomer(false);
      });

    return () => {
      active = false;
    };
  }, [modalKey, request?.customerId]);

  const closeBookingModal = useCallback(() => {
    setRequest(null);
    setDirty(false);
    setGroupBooking(false);
    setConfirmOpen(false);
    setCustomerPrefill(null);
    setCustomerError(null);
    setLoadingCustomer(false);
  }, []);

  const requestClose = useCallback(() => {
    if (dirty && bookingContext && !optionsError) {
      setConfirmOpen(true);
      return;
    }
    closeBookingModal();
  }, [bookingContext, closeBookingModal, dirty, optionsError]);

  const openBookingModal = useCallback(
    (nextRequest: AdministrativeBookingModalRequest = {}) => {
      if (nextRequest.branchId && nextRequest.branchId !== branchId) {
        toast.error("Active CRM workspace branch does not match this action.", {
          description: `Expected ${branchName} before creating a booking.`,
        });
        return;
      }

      setRequest(nextRequest);
      setModalKey((current) => current + 1);
      setDirty(false);
      setGroupBooking(false);
      setConfirmOpen(false);
      setCustomerPrefill(null);
      setCustomerError(null);
      setLoadingCustomer(Boolean(nextRequest.customerId));
    },
    [branchId, branchName]
  );

  const contextValue = useMemo<AdministrativeBookingModalContextValue>(
    () => ({
      openBookingModal,
      closeBookingModal: requestClose,
      branchId,
      branchName,
      services: bookingContext?.services ?? [],
      staff: bookingContext?.staff ?? [],
      resources: bookingContext?.resources ?? [],
      optionsReady: bookingContext !== null,
      optionsError,
    }),
    [branchId, branchName, bookingContext, openBookingModal, optionsError, requestClose]
  );

  const activeMode = toCrmBookingMode(request?.mode);
  const useModularWorkspace = Boolean(
    request?.pendingRequest || request?.rebookedFromBookingId
  );

  const handleSuccess = (result: BookingSuccessResult) => {
    if (result.driverAssignmentStatus === "attention_required") {
      toast.warning("Booking created. Driver assignment requires attention.", {
        description: result.driverAssignmentError ?? undefined,
      });
      return;
    }
    closeBookingModal();
    toast.success(
      request?.rescheduleBookingId ? "Booking rescheduled successfully." : "Booking created",
      {
        description:
          result.warning ??
          (result.isHomeService
            ? "Home service surfaces will refresh shortly."
            : "Schedule and booking queues will refresh shortly."),
      }
    );
  };

  const sharedWorkspaceProps = bookingContext
    ? {
        branchId,
        branchName,
        bookingRules: bookingContext.bookingRules,
        initialMode: activeMode,
        initialCustomer: customerPrefill,
        initialName: request?.name ?? "",
        initialPhone: request?.phone ?? "",
        initialServiceId: request?.serviceId,
        initialStaffId: request?.staffId,
        initialResourceId: request?.resourceId,
        initialDate: request?.date,
        initialTime: request?.time,
        initialNotes: request?.notes,
        initialHomeServiceAddress: request?.homeServiceAddress,
        initialHomeServiceAccessNote: request?.homeServiceAccessNote,
        rescheduleBookingId: request?.rescheduleBookingId,
        rescheduleOrderId: request?.rescheduleOrderId,
        services: bookingContext.services,
        staff: bookingContext.staff,
        resources: bookingContext.resources,
        successBehavior: "stay" as const,
        onDirtyChange: setDirty,
        onGroupBookingChange: setGroupBooking,
        onCancel: requestClose,
        onSuccess: handleSuccess,
      }
    : null;

  return (
    <AdministrativeBookingModalContext.Provider value={contextValue}>
      {children}

      <AdminDialog
        open={modalOpen}
        onOpenChange={(open) => {
          if (open) return;
          requestClose();
        }}
        size="full"
        placement="center"
        ariaLabel={
          request?.rescheduleBookingId
            ? "Reschedule booking"
            : request?.rebookedFromBookingId
              ? "Rebook cancelled appointment"
              : "New booking"
        }
        showCloseButton={false}
        className={cn(
          "!top-0 !left-0 !h-auto !max-h-[96dvh] !w-full !max-w-full !translate-x-0 !translate-y-0 !rounded-none !border-0 bg-white shadow-2xl sm:!top-1/2 sm:!left-1/2 sm:!-translate-x-1/2 sm:!-translate-y-1/2 sm:!rounded-2xl sm:!border sm:!border-stone-200/90 sm:!h-auto sm:!max-h-none",
          groupBooking
            ? "sm:!w-[min(1220px,calc(100vw-3rem))] sm:!max-w-[min(1220px,calc(100vw-3rem))]"
            : "sm:!w-[min(1160px,calc(100vw-3rem))] sm:!max-w-[min(1160px,calc(100vw-3rem))]"
        )}
      >
        <AdminOverlayBody
          padded={false}
          className="flex h-auto min-h-0 flex-col overflow-visible bg-white"
        >
          {!sharedWorkspaceProps || loadingCustomer ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-sm font-medium text-stone-500">
              {optionsError ? (
                <div className="grid justify-items-center gap-3">
                  <p role="alert">{optionsError}</p>
                  <div className="flex items-center gap-2">
                    <Button type="button" variant="outline" onClick={closeBookingModal}>
                      Close
                    </Button>
                    <Button
                      type="button"
                      onClick={() => {
                        setOptionsError(null);
                        setOptionsRetryKey((key) => key + 1);
                      }}
                    >
                      Retry
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2">
                    <Loader2 className="size-4 animate-spin text-[#006044]" />
                    {!bookingContext ? "Loading booking workspace…" : "Loading client profile…"}
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={closeBookingModal}>
                    Close
                  </Button>
                </>
              )}
            </div>
          ) : useModularWorkspace ? (
            <CrmBookingWorkspace
              key={modalKey}
              {...sharedWorkspaceProps}
              pendingRequest={request?.pendingRequest}
              rebookedFromBookingId={request?.rebookedFromBookingId}
              rebookedGuestName={request?.rebookedGuestName}
              onRequestSaved={closeBookingModal}
            />
          ) : (
            <QuickBookingForm key={modalKey} {...sharedWorkspaceProps} />
          )}

          {customerError ? (
            <WorkspaceNotice tone="error" className="mx-4 mb-4 sm:mx-5">
              {customerError}
            </WorkspaceNotice>
          ) : null}
        </AdminOverlayBody>
      </AdminDialog>

      <ConfirmUnsavedChangesDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        onConfirm={closeBookingModal}
        title="Discard this unfinished booking?"
        description="You have unsaved booking details. Discard them or keep editing?"
        confirmLabel="Discard"
        cancelLabel="Keep Editing"
      />
    </AdministrativeBookingModalContext.Provider>
  );
}

type OpenAdministrativeBookingButtonProps = Omit<ButtonProps, "type" | "onClick"> &
  AdministrativeBookingModalRequest & {
    label?: string;
    showIcon?: boolean;
    onClick?: ComponentPropsWithoutRef<"button">["onClick"];
  };

export function OpenAdministrativeBookingButton({
  mode,
  customerId,
  branchId,
  serviceId,
  staffId,
  resourceId,
  date,
  time,
  name,
  phone,
  notes,
  rescheduleBookingId,
  rescheduleOrderId,
  homeServiceAddress,
  homeServiceAccessNote,
  label = "New Booking",
  showIcon = true,
  children,
  className,
  onClick,
  ...buttonProps
}: OpenAdministrativeBookingButtonProps) {
  const { openBookingModal } = useAdministrativeBookingModal();

  return (
    <Button
      type="button"
      className={cn("gap-2", className)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        openBookingModal({
          mode,
          customerId,
          branchId,
          serviceId,
          staffId,
          resourceId,
          date,
          time,
          name,
          phone,
          notes,
          rescheduleBookingId,
          rescheduleOrderId,
          homeServiceAddress,
          homeServiceAccessNote,
        });
      }}
      {...buttonProps}
    >
      {children ?? (
        <>
          {showIcon ? <CalendarPlus className="size-4" /> : null}
          {label}
        </>
      )}
    </Button>
  );
}
