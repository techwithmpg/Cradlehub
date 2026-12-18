"use client";

import { useId, useState } from "react";
import { Check, ExternalLink, Loader2, MapPin, RotateCcw, Search, UserCheck, X } from "lucide-react";
import { PlacesAutocomplete } from "@/components/public/places-autocomplete";
import { cn } from "@/lib/utils";
import { buildHomeServiceMapHref } from "./booking-location-helpers";
import type { BookingModalStateHandle } from "./use-booking-modal-state";

type BookingCustomerSectionProps = {
  state: BookingModalStateHandle;
};

/**
 * Compact customer combobox, contact fields, and conditional home-service location picker.
 */
export function BookingCustomerSection({ state }: BookingCustomerSectionProps) {
  const customerInputId = useId();
  const customerListboxId = useId();
  const phoneId = useId();
  const emailId = useId();
  const notesId = useId();
  const accessNoteId = useId();
  const [customerFocused, setCustomerFocused] = useState(false);

  const {
    mode,
    isHomeService,
    isReschedule,
    isSaving,
    selectedCustomer,
    customerQuery,
    customerResults,
    searchingCustomers,
    customerSearchOpen,
    setCustomerSearchOpen,
    customerSearchError,
    setCustomerSearchRetry,
    activeCustomerIndex,
    setActiveCustomerIndex,
    loadingCustomerIdentity,
    phone,
    setPhone,
    email,
    setEmail,
    notes,
    setNotes,
    emailExpanded,
    setEmailExpanded,
    selectCustomer,
    handleCustomerQueryChange,
    chooseNewCustomerName,
    clearSelectedCustomer,
    homeServiceAddress,
    setHomeServiceAddress,
    homeServicePlace,
    homeServiceAccessNote,
    setHomeServiceAccessNote,
    placesStatus,
    setPlacesStatus,
    homeServiceDistanceStatus,
    homeServiceDistanceError,
    homeServiceDistanceQuote,
    savedCustomerPlaces,
    handleHomeServicePlaceSelect,
    applySavedCustomerPlace,
    clearHomeServiceLocation,
    fieldErrors,
    setFieldErrors,
  } = state;

  const trimmedQuery = customerQuery.trim();
  const showNewCustomerOption =
    trimmedQuery.length >= 2 &&
    !customerResults.some(
      (customer) => customer.fullName.trim().toLowerCase() === trimmedQuery.toLowerCase()
    );
  const listboxVisible =
    customerSearchOpen && !selectedCustomer && !isReschedule && trimmedQuery.length >= 2;
  const totalOptions = customerResults.length + (showNewCustomerOption ? 1 : 0);

  const activeDescendantId =
    listboxVisible && activeCustomerIndex >= 0 && activeCustomerIndex < totalOptions
      ? `${customerListboxId}-opt-${activeCustomerIndex}`
      : undefined;

  const mapHref = buildHomeServiceMapHref({
    address: homeServiceAddress,
    lat: homeServicePlace?.lat ?? null,
    lng: homeServicePlace?.lng ?? null,
  });

  function handleCustomerKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (isReschedule || selectedCustomer) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!customerSearchOpen && trimmedQuery.length >= 2) {
        setCustomerSearchOpen(true);
      }
      if (totalOptions > 0) {
        setActiveCustomerIndex((current) =>
          current + 1 >= totalOptions ? 0 : current + 1
        );
      }
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (totalOptions > 0) {
        setActiveCustomerIndex((current) =>
          current - 1 < 0 ? totalOptions - 1 : current - 1
        );
      }
      return;
    }

    if (event.key === "Enter") {
      if (!listboxVisible) return;
      event.preventDefault();
      if (activeCustomerIndex >= 0 && activeCustomerIndex < customerResults.length) {
        const chosen = customerResults[activeCustomerIndex];
        if (chosen) void selectCustomer(chosen);
        return;
      }
      chooseNewCustomerName();
      return;
    }

    if (event.key === "Escape") {
      setCustomerSearchOpen(false);
      setActiveCustomerIndex(-1);
    }
  }

  return (
    <section
      aria-label="Customer details"
      className="space-y-2 border-b border-[var(--cs-border)] pb-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-bold tracking-wide text-[var(--cs-text)] uppercase">
          Customer
        </h3>
        {state.rebookedFromBookingId ? (
          <p className="w-full rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-950">
            Rebooking from cancelled appointment — creates a fresh booking and payment record while preserving organizer
            {state.rebookedGuestName ? ` and guest (${state.rebookedGuestName})` : ""} identity.
          </p>
        ) : null}
        {loadingCustomerIdentity ? (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1F4E33]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            <span>Loading customer profile…</span>
          </span>
        ) : selectedCustomer ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1 font-medium text-[#1F4E33]">
              <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Existing customer selected</span>
            </span>
            {!isReschedule ? (
              <button
                type="button"
                onClick={clearSelectedCustomer}
                disabled={isSaving}
                className="font-semibold text-[#1F4E33] underline underline-offset-2 hover:text-[#173c27] disabled:opacity-50"
              >
                Change
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Primary row: Customer Combobox + Phone */}
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1.25fr)_minmax(0,0.85fr)]">
        <div className="relative min-w-0">
          <label
            htmlFor={customerInputId}
            className="mb-1 block text-xs font-medium text-[var(--cs-text)]"
          >
            Customer name
          </label>
          <div className="relative">
            <Search
              size={14}
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[var(--cs-text-muted)]"
            />
            <input
              id={customerInputId}
              type="text"
              role="combobox"
              aria-label="Customer name"
              aria-expanded={listboxVisible}
              aria-controls={customerListboxId}
              aria-activedescendant={activeDescendantId}
              aria-autocomplete="list"
              autoComplete="off"
              disabled={isSaving || loadingCustomerIdentity || isReschedule}
              value={customerQuery}
              onChange={(event) => handleCustomerQueryChange(event.target.value)}
              onFocus={() => {
                setCustomerFocused(true);
                if (!selectedCustomer && !isReschedule && trimmedQuery.length >= 2) {
                  setCustomerSearchOpen(true);
                }
              }}
              onBlur={() => {
                setCustomerFocused(false);
                window.setTimeout(() => {
                  setCustomerSearchOpen(false);
                }, 150);
              }}
              onKeyDown={handleCustomerKeyDown}
              placeholder="Search name or enter new customer"
              className={cn(
                "h-9 w-full rounded-lg border bg-[var(--cs-surface)] pr-3 pl-8 text-sm text-[var(--cs-text)] placeholder:text-[var(--cs-text-muted)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25 disabled:bg-[var(--cs-surface-warm)] disabled:text-[var(--cs-text-muted)]",
                fieldErrors.customer || fieldErrors.fullName
                  ? "border-red-400"
                  : "border-[var(--cs-border)]"
              )}
            />
          </div>

          {listboxVisible ? (
            <div
              id={customerListboxId}
              role="listbox"
              aria-label="Possible customers"
              className="absolute right-0 left-0 z-30 mt-1 max-h-56 overflow-y-auto rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] py-1 shadow-md"
            >
              {searchingCustomers ? (
                <div className="flex items-center gap-2 px-3 py-2 text-xs text-[var(--cs-text-muted)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>Searching customers…</span>
                </div>
              ) : null}

              {customerSearchError ? (
                <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-red-700">
                  <span>{customerSearchError}</span>
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setCustomerSearchRetry((count) => count + 1)}
                    className="inline-flex items-center gap-1 font-semibold underline"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                </div>
              ) : null}

              {customerResults.map((customer, index) => {
                const isActive = index === activeCustomerIndex;
                return (
                  <button
                    key={customer.id}
                    id={`${customerListboxId}-opt-${index}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActiveCustomerIndex(index)}
                    onClick={() => void selectCustomer(customer)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors",
                      isActive
                        ? "bg-[#1F4E33]/10 text-[#1F4E33]"
                        : "text-[var(--cs-text)] hover:bg-[var(--cs-surface-warm)]"
                    )}
                  >
                    <span className="truncate font-medium">{customer.fullName}</span>
                    <span className="shrink-0 font-mono text-[11px] text-[var(--cs-text-muted)]">
                      {customer.phoneSuffix ? `•••• ${customer.phoneSuffix}` : "No phone"}
                    </span>
                  </button>
                );
              })}

              {!searchingCustomers &&
              !customerSearchError &&
              customerResults.length === 0 &&
              trimmedQuery.length >= 2 ? (
                <p className="px-3 py-1.5 text-xs text-[var(--cs-text-muted)]">
                  No matching customer found.
                </p>
              ) : null}

              {showNewCustomerOption ? (
                <button
                  id={`${customerListboxId}-opt-${customerResults.length}`}
                  type="button"
                  role="option"
                  aria-selected={activeCustomerIndex === customerResults.length}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActiveCustomerIndex(customerResults.length)}
                  onClick={chooseNewCustomerName}
                  className={cn(
                    "flex w-full items-center gap-1.5 border-t border-[var(--cs-border)] px-3 py-2 text-left text-xs font-medium",
                    activeCustomerIndex === customerResults.length
                      ? "bg-[#1F4E33]/10 text-[#1F4E33]"
                      : "text-[#1F4E33] hover:bg-[var(--cs-surface-warm)]"
                  )}
                >
                  <span>Use new customer &ldquo;{trimmedQuery}&rdquo;</span>
                </button>
              ) : null}

              {!searchingCustomers &&
              !customerSearchError &&
              customerResults.length === 0 &&
              !showNewCustomerOption &&
              customerFocused ? null : null}
            </div>
          ) : null}

          {fieldErrors.customer || fieldErrors.fullName ? (
            <p className="mt-1 text-[11px] font-medium text-red-700">
              {fieldErrors.customer ?? fieldErrors.fullName}
            </p>
          ) : null}
        </div>

        <div className="min-w-0">
          <label
            htmlFor={phoneId}
            className="mb-1 block text-xs font-medium text-[var(--cs-text)]"
          >
            Phone{mode === "walkin" ? " (optional)" : ""}
          </label>
          <input
            id={phoneId}
            aria-label="Phone"
            type="tel"
            value={phone}
            disabled={
              isSaving ||
              Boolean(selectedCustomer) ||
              loadingCustomerIdentity ||
              isReschedule
            }
            onChange={(event) => {
              setPhone(event.target.value);
              setFieldErrors((current) => ({ ...current, phone: undefined }));
            }}
            placeholder={mode === "walkin" ? "Phone number" : "Phone number"}
            className={cn(
              "h-9 w-full rounded-lg border bg-[var(--cs-surface)] px-3 text-sm text-[var(--cs-text)] placeholder:text-[var(--cs-text-muted)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25 disabled:bg-[var(--cs-surface-warm)] disabled:text-[var(--cs-text-muted)]",
              fieldErrors.phone ? "border-red-400" : "border-[var(--cs-border)]"
            )}
          />
          {fieldErrors.phone ? (
            <p className="mt-1 text-[11px] font-medium text-red-700">{fieldErrors.phone}</p>
          ) : null}
        </div>
      </div>

      {/* Notes + optional collapsible Email */}
      <div
        className={cn(
          "grid gap-2",
          emailExpanded ? "sm:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]" : "sm:grid-cols-[minmax(0,1fr)_auto]"
        )}
      >
        <div className="min-w-0">
          <div className="mb-1 flex items-center justify-between gap-2">
            <label htmlFor={notesId} className="text-xs font-medium text-[var(--cs-text)]">
              Notes
            </label>
            {!emailExpanded ? (
              <button
                type="button"
                disabled={isSaving || isReschedule}
                onClick={() => setEmailExpanded(true)}
                className="text-[11px] font-semibold text-[#1F4E33] hover:underline disabled:opacity-50"
              >
                Add email
              </button>
            ) : null}
          </div>
          <input
            id={notesId}
            aria-label="Notes"
            type="text"
            value={notes}
            disabled={isSaving}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Special requests or booking notes"
            className="h-9 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 text-sm text-[var(--cs-text)] placeholder:text-[var(--cs-text-muted)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25 disabled:bg-[var(--cs-surface-warm)]"
          />
        </div>

        {emailExpanded ? (
          <div className="min-w-0">
            <div className="mb-1 flex items-center justify-between gap-2">
              <label htmlFor={emailId} className="text-xs font-medium text-[var(--cs-text)]">
                Email
              </label>
              <button
                type="button"
                disabled={isSaving || isReschedule}
                onClick={() => setEmailExpanded(false)}
                className="text-[11px] font-medium text-[var(--cs-text-muted)] hover:text-[var(--cs-text)] disabled:opacity-50"
              >
                Hide email
              </button>
            </div>
            <input
              id={emailId}
              aria-label="Email"
              type="email"
              value={email}
              disabled={
                isSaving ||
                Boolean(selectedCustomer) ||
                loadingCustomerIdentity ||
                isReschedule
              }
              onChange={(event) => setEmail(event.target.value)}
              placeholder="customer@email.com (optional)"
              className="h-9 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-3 text-sm text-[var(--cs-text)] placeholder:text-[var(--cs-text-muted)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25 disabled:bg-[var(--cs-surface-warm)]"
            />
          </div>
        ) : null}
      </div>

      {/* Conditional Home Service Location & Dispatch Instructions */}
      {isHomeService ? (
        <div
          aria-label="Home service location"
          className="space-y-2 rounded-xl border border-[var(--cs-border)] bg-white p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--cs-text)]">
              <MapPin className="h-3.5 w-3.5 text-[#1F4E33]" aria-hidden="true" />
              <span>Service Location</span>
            </span>
            <div className="flex items-center gap-2.5 text-xs">
              {mapHref ? (
                <a
                  href={mapHref}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-[#1F4E33] hover:underline"
                >
                  <span>Review map</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              ) : null}
              {homeServiceAddress || homeServicePlace ? (
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={clearHomeServiceLocation}
                  className="inline-flex items-center gap-1 font-medium text-[var(--cs-text-muted)] hover:text-[var(--cs-text)] disabled:opacity-50"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                  <span>Clear</span>
                </button>
              ) : null}
            </div>
          </div>

          {savedCustomerPlaces.length > 0 && !isReschedule ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {savedCustomerPlaces.map((saved) => {
                const selected =
                  homeServicePlace?.placeId === saved.placeId &&
                  homeServiceAddress === saved.formattedAddress;
                return (
                  <button
                    key={saved.key}
                    type="button"
                    disabled={isSaving}
                    onClick={() => applySavedCustomerPlace(saved)}
                    className={cn(
                      "inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1 text-left text-xs transition",
                      selected
                        ? "border-[#1F4E33] bg-[#1F4E33]/10 font-semibold text-[#1F4E33]"
                        : "border-[var(--cs-border)] bg-[var(--cs-surface)] text-[var(--cs-text)] hover:border-[#1F4E33]/40"
                    )}
                  >
                    <span className="truncate">{saved.formattedAddress}</span>
                  </button>
                );
              })}
              <button
                type="button"
                disabled={isSaving}
                onClick={clearHomeServiceLocation}
                className="rounded-lg border border-dashed border-[var(--cs-border)] bg-[var(--cs-surface)] px-2.5 py-1 text-xs font-medium text-[#1F4E33] hover:border-[#1F4E33]/50"
              >
                + Enter new location
              </button>
            </div>
          ) : null}

          <div className="grid gap-2 sm:grid-cols-[minmax(0,1.35fr)_minmax(0,0.85fr)]">
            <div className="min-w-0">
              <PlacesAutocomplete
                value={homeServiceAddress}
                onChange={(nextValue) => {
                  setHomeServiceAddress(nextValue);
                  if (homeServicePlace && nextValue !== homeServicePlace.formattedAddress) {
                    handleHomeServicePlaceSelect(null);
                  }
                }}
                onPlaceSelect={handleHomeServicePlaceSelect}
                onStatusChange={setPlacesStatus}
                placeholder="Search street, barangay, condo, or landmark"
                theme="default"
              />
            </div>

            <div className="min-w-0">
              <label htmlFor={accessNoteId} className="sr-only">
                Access instructions
              </label>
              <input
                id={accessNoteId}
                aria-label="Home Service access instructions"
                type="text"
                value={homeServiceAccessNote}
                disabled={isSaving}
                onChange={(event) => setHomeServiceAccessNote(event.target.value)}
                placeholder="Access note: gate code, unit, landmark (optional)"
                className="h-[42px] w-full rounded-lg border border-[var(--cs-border)] bg-white px-3 text-sm text-[var(--cs-text)] placeholder:text-[var(--cs-text-muted)] focus:outline-none focus:ring-2 focus:ring-[#1F4E33]/25 disabled:bg-[var(--cs-surface-warm)]"
              />
            </div>
          </div>

          {(fieldErrors.homeServiceAddress ||
            placesStatus === "missing_key" ||
            placesStatus === "failed" ||
            homeServicePlace ||
            homeServiceDistanceStatus === "loading" ||
            (homeServiceDistanceStatus === "ready" && homeServiceDistanceQuote) ||
            homeServiceDistanceError) ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              {fieldErrors.homeServiceAddress ? (
                <span className="font-medium text-red-700">
                  {fieldErrors.homeServiceAddress}
                </span>
              ) : placesStatus === "missing_key" || placesStatus === "failed" ? (
                <span className="text-amber-800">
                  Google Places suggestions are unavailable; select a verified suggestion if shown.
                </span>
              ) : homeServicePlace ? (
                <span className="inline-flex items-center gap-1 font-medium text-[#1F4E33]">
                  <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>
                    Verified: {homeServiceAddress || homeServicePlace.formattedAddress}
                  </span>
                </span>
              ) : <span />}

              {homeServiceDistanceStatus === "loading" ? (
                <span className="text-[var(--cs-text-muted)]">Calculating distance…</span>
              ) : homeServiceDistanceStatus === "ready" && homeServiceDistanceQuote ? (
                <span className="font-medium text-[#1F4E33]">
                  {homeServiceDistanceQuote.distanceKm.toFixed(1)} km · ₱
                  {homeServiceDistanceQuote.travelFee.toLocaleString("en-PH")} travel fee
                </span>
              ) : homeServiceDistanceError ? (
                <span className="font-medium text-red-700">{homeServiceDistanceError}</span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

