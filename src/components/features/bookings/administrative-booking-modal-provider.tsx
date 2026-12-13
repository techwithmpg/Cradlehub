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
import { CalendarPlus, Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  AdminDialog,
  AdminOverlayBody,
  ConfirmUnsavedChangesDialog,
} from "@/components/shared/overlays";
import { WorkspaceNotice } from "@/components/features/crm/shared/crm-workspace-primitives";
import { Button, type ButtonProps } from "@/components/ui/button";
import {
  QuickBookingForm,
  type QuickBookingCustomerOption,
  type QuickBookingMode,
  type QuickBookingResourceOption,
  type QuickBookingServiceOption,
  type QuickBookingStaffOption,
} from "@/components/features/bookings/quick-booking-form";
import {
  getAdministrativeBookingCustomerPrefillAction,
  getAdministrativeBookingOptionsAction,
} from "@/lib/actions/administrative-booking";
import type { getQuickBookingContext } from "@/lib/queries/quick-booking-options";
import { cn } from "@/lib/utils";

export type AdministrativeBookingMode =
  | "standard"
  | "standard_future"
  | "walk_in"
  | "walkin"
  | "phone"
  | "home_service";

export type AdministrativeBookingModalRequest = {
  mode?: AdministrativeBookingMode;
  customerId?: string;
  branchId?: string;
  serviceId?: string;
  staffId?: string;
  resourceId?: string;
  date?: string;
  time?: string;
  name?: string;
  phone?: string;
  notes?: string;
  rescheduleBookingId?: string;
  rescheduleOrderId?: string | null;
  homeServiceAddress?: string;
  homeServiceAccessNote?: string;
};

type AdministrativeBookingModalContextValue = {
  openBookingModal: (request?: AdministrativeBookingModalRequest) => void;
  closeBookingModal: () => void;
  branchId: string;
  branchName: string;
  services: QuickBookingServiceOption[];
  staff: QuickBookingStaffOption[];
  resources: QuickBookingResourceOption[];
  optionsReady: boolean;
  optionsError: string | null;
};

type BookingContext = Awaited<ReturnType<typeof getQuickBookingContext>>;

type AdministrativeBookingModalProviderProps = {
  children: ReactNode;
  branchId: string;
  branchName: string;
};

const AdministrativeBookingModalContext =
  createContext<AdministrativeBookingModalContextValue | null>(null);

function toQuickBookingMode(mode: AdministrativeBookingMode | undefined): QuickBookingMode {
  if (mode === "phone") return "phone";
  if (mode === "home_service") return "home_service";
  if (mode === "standard" || mode === "standard_future") return "standard_future";
  return "walkin";
}

export function AdministrativeBookingModalProvider({
  children,
  branchId,
  branchName,
}: AdministrativeBookingModalProviderProps) {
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
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [customerPrefill, setCustomerPrefill] = useState<QuickBookingCustomerOption | null>(null);
  const [customerError, setCustomerError] = useState<string | null>(null);
  const [loadingCustomer, setLoadingCustomer] = useState(false);

  const modalOpen = request !== null;

  useEffect(() => {
    const pending = inFlightOptions.current;

    if (
      pending &&
      (pending.branchId !== branchId ||
        pending.retryKey !== optionsRetryKey)
    ) {
      inFlightOptions.current = null;
    }

    if (
      loadedBookingContext?.branchId === branchId &&
      loadedBookingContext.retryKey === optionsRetryKey
    ) {
      return;
    }

    let active = true;

    const loadOptions = () => {
      if (!active) return;

      let entry = inFlightOptions.current;

      if (!entry) {
        const promise = getAdministrativeBookingOptionsAction();
        const request = {
          branchId,
          retryKey: optionsRetryKey,
          promise,
        };

        entry = request;
        inFlightOptions.current = request;

        const clearRequest = () => {
          if (inFlightOptions.current === request) {
            inFlightOptions.current = null;
          }
        };

        void promise.then(clearRequest, clearRequest);
      }

      void entry.promise
        .then((result) => {
          if (!active) return;

          if (result.branchId !== branchId) {
            setOptionsError(
              "Front Desk branch changed. Refresh this page to continue."
            );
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
          if (active) {
            setOptionsError("Booking options could not be loaded.");
          }
        });
    };

    if (modalOpen || optionsRetryKey > 0 || inFlightOptions.current) {
      loadOptions();
      return () => {
        active = false;
      };
    }

    const timerId = window.setTimeout(loadOptions, 1200);

    return () => {
      active = false;
      window.clearTimeout(timerId);
    };
  }, [
    branchId,
    optionsRetryKey,
    modalOpen,
    loadedBookingContext?.branchId,
    loadedBookingContext?.retryKey,
  ]);

  const openBookingModal = useCallback((nextRequest: AdministrativeBookingModalRequest = {}) => {
    setRequest(nextRequest);
    setModalKey((current) => current + 1);
    setDirty(false);
    setConfirmOpen(false);
    setCustomerPrefill(null);
    setCustomerError(null);
    setLoadingCustomer(Boolean(nextRequest.customerId));
  }, []);

  const closeBookingModal = useCallback(() => {
    setRequest(null);
    setDirty(false);
    setConfirmOpen(false);
    setCustomerPrefill(null);
    setCustomerError(null);
    setLoadingCustomer(false);
  }, []);

  const requestClose = useCallback(() => {
    if (dirty) {
      setConfirmOpen(true);
      return;
    }
    closeBookingModal();
  }, [closeBookingModal, dirty]);

  const value = useMemo(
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

  useEffect(() => {
    if (!request?.customerId) {
      return;
    }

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

  const quickMode = toQuickBookingMode(request?.mode);

  return (
    <AdministrativeBookingModalContext.Provider value={value}>
      {children}

      <AdminDialog
        open={modalOpen}
        onOpenChange={(open) => {
          if (open) return;
          requestClose();
        }}
        size="xl"
        placement="center"
        ariaLabel="New booking"
        showCloseButton={false}
        className="top-0 left-0 h-[100dvh] max-h-[100dvh] w-full max-w-full translate-x-0 translate-y-0 rounded-none border-0 bg-[var(--cs-surface)] sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border sm:h-[min(86dvh,820px)] sm:max-h-[min(86dvh,820px)] sm:w-[min(1180px,calc(100vw-40px))] sm:max-w-[min(1180px,calc(100vw-40px))]"
      >
        <AdminOverlayBody padded={false} className="overflow-y-auto bg-[var(--cs-bg)]">
          {!bookingContext || loadingCustomer ? (
            <div className="flex min-h-[360px] flex-col items-center justify-center gap-3 p-6 text-sm font-semibold text-[var(--cs-text-muted)]">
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
                    <Loader2 className="size-4 animate-spin" />
                    {!bookingContext ? "Loading booking options…" : "Loading customer…"}
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={closeBookingModal}>
                    Close
                  </Button>
                </>
              )}
            </div>
          ) : (
            <QuickBookingForm
              key={modalKey}
              branchId={branchId}
              branchName={branchName}
              bookingRules={bookingContext.bookingRules}
              initialMode={quickMode}
              initialCustomer={customerPrefill}
              initialName={request?.name ?? ""}
              initialPhone={request?.phone ?? ""}
              initialServiceId={request?.serviceId}
              initialStaffId={request?.staffId}
              initialResourceId={request?.resourceId}
              initialDate={request?.date}
              initialTime={request?.time}
              initialNotes={request?.notes}
              initialHomeServiceAddress={request?.homeServiceAddress}
              initialHomeServiceAccessNote={request?.homeServiceAccessNote}
              rescheduleBookingId={request?.rescheduleBookingId}
              rescheduleOrderId={request?.rescheduleOrderId}
              services={bookingContext.services}
              staff={bookingContext.staff}
              resources={bookingContext.resources}
              successBehavior="stay"
              onDirtyChange={setDirty}
              onCancel={requestClose}
              onSuccess={(result) => {
                if (result.driverAssignmentStatus === "attention_required") {
                  toast.warning("Booking created. Driver assignment requires attention.", {
                    description: result.driverAssignmentError ?? undefined,
                  });
                  return;
                }
                closeBookingModal();
                toast.success(
                  request?.rescheduleBookingId
                    ? "Booking rescheduled successfully."
                    : "Booking created",
                  {
                    description:
                      (result as { warning?: string }).warning ??
                      (result.isHomeService
                        ? "Home service surfaces will refresh shortly."
                        : "Schedule and booking queues will refresh shortly."),
                  }
                );
              }}
            />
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

export function useAdministrativeBookingModal() {
  const context = useContext(AdministrativeBookingModalContext);
  if (!context) {
    throw new Error(
      "useAdministrativeBookingModal must be used inside AdministrativeBookingModalProvider."
    );
  }
  return context;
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
  date,
  time,
  name,
  phone,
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
          date,
          time,
          name,
          phone,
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
