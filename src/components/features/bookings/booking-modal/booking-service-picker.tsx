"use client";
/* eslint-disable @next/next/no-img-element */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { cn, formatCurrency } from "@/lib/utils";
import {
  formatDurationLabel,
  type BookingServiceOption,
} from "./booking-modal-types";

type BookingServicePickerProps = {
  services: BookingServiceOption[];
  selectedServiceIds: string[];
  onChange: (serviceIds: string[]) => void;
  disabled?: boolean;
  error?: string;
  maxServices?: number;
};

export function BookingServicePicker({
  services,
  selectedServiceIds,
  onChange,
  disabled = false,
  error,
  maxServices = Number.POSITIVE_INFINITY,
}: BookingServicePickerProps) {
  const searchId = useId();
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [visibleCount, setVisibleCount] = useState(4);

  useEffect(() => {
    const measure = () => {
      const width = gridContainerRef.current?.clientWidth || window.innerWidth;
      setVisibleCount(width >= 760 ? 4 : width >= 520 ? 3 : width >= 340 ? 2 : 1);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (observer && gridContainerRef.current) observer.observe(gridContainerRef.current);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const categories = useMemo(() => {
    const map = new Map<string, string>();
    for (const service of services) {
      if (service.categoryId && service.categoryName) {
        map.set(service.categoryId, service.categoryName);
      }
    }
    return Array.from(map, ([id, name]) => ({ id, name }));
  }, [services]);

  const selectedServices = useMemo(
    () =>
      selectedServiceIds
        .map((id) => services.find((service) => service.id === id))
        .filter((service): service is BookingServiceOption => Boolean(service)),
    [selectedServiceIds, services]
  );

  const filteredServices = useMemo(() => {
    const term = query.trim().toLowerCase();
    return services.filter((service) => {
      if (categoryId && service.categoryId !== categoryId) return false;
      if (!term) return true;
      return (
        service.name.toLowerCase().includes(term) ||
        Boolean(service.description?.toLowerCase().includes(term)) ||
        Boolean(service.categoryName?.toLowerCase().includes(term))
      );
    });
  }, [services, categoryId, query]);

  const maxOffset = Math.max(0, filteredServices.length - visibleCount);
  const currentOffset = Math.min(offset, maxOffset);
  const visibleServices = filteredServices.slice(currentOffset, currentOffset + visibleCount);
  const selectedPrice = selectedServices.reduce((sum, service) => sum + service.price, 0);
  const selectedMinutes = selectedServices.reduce(
    (sum, service) => sum + service.durationMinutes,
    0
  );

  function selectCategory(nextId: string | null) {
    setCategoryId(nextId);
    setOffset(0);
  }

  function toggleService(serviceId: string) {
    if (disabled) return;
    if (selectedServiceIds.includes(serviceId)) {
      onChange(selectedServiceIds.filter((id) => id !== serviceId));
    } else if (selectedServiceIds.length < maxServices) {
      onChange([...selectedServiceIds, serviceId]);
    }
  }

  return (
    <div className="min-w-0 space-y-2">
      {/* Search + Category Controls */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <label htmlFor={searchId} className="sr-only">
            Service
          </label>
          <Search
            size={14}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--cs-text-muted)]"
          />
          <input
            id={searchId}
            type="search"
            aria-label="Service"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setOffset(0);
            }}
            disabled={disabled}
            placeholder="Search services..."
            className="h-8 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] pl-8 pr-3 text-xs text-[var(--cs-text)] outline-none placeholder:text-[var(--cs-text-muted)] focus:border-[#1F4E33] focus:ring-2 focus:ring-[#1F4E33]/15 disabled:opacity-60"
          />
        </div>

        {/* Mobile category select */}
        <select
          aria-label="Service category"
          value={categoryId || ""}
          onChange={(event) => selectCategory(event.target.value || null)}
          disabled={disabled}
          className="h-8 w-full rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2 text-xs text-[var(--cs-text)] focus:border-[#1F4E33] focus:outline-none sm:hidden"
        >
          <option value="">All service categories</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>

        {/* Desktop category segmented tabs */}
        {categories.length > 0 ? (
          <div
            className="hidden min-w-0 items-center gap-1 sm:flex"
            role="group"
            aria-label="Service categories"
          >
            <button
              type="button"
              onClick={() => selectCategory(null)}
              aria-pressed={!categoryId}
              className={cn(
                "h-7 shrink-0 rounded-md px-2.5 text-[11px] font-medium transition-colors",
                !categoryId
                  ? "bg-[#1F4E33] text-white"
                  : "border border-[var(--cs-border)] bg-[var(--cs-surface)] text-[var(--cs-text-secondary)] hover:bg-[var(--cs-surface-warm)]"
              )}
            >
              All
            </button>
            {categories.slice(0, 4).map((category) => (
              <button
                key={category.id}
                type="button"
                onClick={() => selectCategory(category.id)}
                aria-pressed={categoryId === category.id}
                title={category.name}
                className={cn(
                  "h-7 max-w-32 shrink-0 truncate rounded-md px-2.5 text-[11px] font-medium transition-colors",
                  categoryId === category.id
                    ? "bg-[#1F4E33] text-white"
                    : "border border-[var(--cs-border)] bg-[var(--cs-surface)] text-[var(--cs-text-secondary)] hover:bg-[var(--cs-surface-warm)]"
                )}
              >
                {category.name}
              </button>
            ))}
            {categories.length > 4 ? (
              <select
                aria-label="More service categories"
                value={
                  categoryId && categories.slice(4).some((cat) => cat.id === categoryId)
                    ? categoryId
                    : ""
                }
                onChange={(event) => selectCategory(event.target.value || null)}
                disabled={disabled}
                className="h-7 max-w-36 rounded-md border border-[var(--cs-border)] bg-[var(--cs-surface)] px-2 text-[11px] text-[var(--cs-text)]"
              >
                <option value="">More...</option>
                {categories.slice(4).map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        ) : null}

        <span
          className="ml-auto shrink-0 text-[11px] tabular-nums text-[var(--cs-text-muted)]"
          role="status"
          aria-live="polite"
        >
          {filteredServices.length
            ? `${currentOffset + 1}–${currentOffset + visibleServices.length} of ${filteredServices.length}`
            : "0 services"}
        </span>
      </div>

      {/* Responsive Service Choice Strip */}
      <div
        ref={gridContainerRef}
        className="flex min-w-0 items-stretch gap-1.5"
        aria-label="Service choices"
      >
        <button
          type="button"
          onClick={() => setOffset(Math.max(0, currentOffset - visibleCount))}
          disabled={disabled || currentOffset === 0}
          aria-label="Previous services"
          className="grid w-7 shrink-0 place-items-center rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] text-[#1F4E33] transition hover:bg-[var(--cs-surface-warm)] disabled:opacity-35"
        >
          <ChevronLeft size={16} />
        </button>

        <div
          className="grid min-w-0 flex-1 gap-1.5"
          style={{ gridTemplateColumns: `repeat(${visibleCount}, minmax(0, 1fr))` }}
        >
          {visibleServices.length > 0 ? (
            visibleServices.map((service) => {
              const selected = selectedServiceIds.includes(service.id);
              const atLimit = !selected && selectedServiceIds.length >= maxServices;
              return (
                <button
                  key={service.id}
                  type="button"
                  onClick={() => toggleService(service.id)}
                  disabled={disabled || atLimit}
                  aria-pressed={selected}
                  aria-label={`${service.name}, ${formatDurationLabel(service.durationMinutes)}, ${formatCurrency(service.price)}`}
                  className={cn(
                    "group flex min-h-[58px] min-w-0 items-center gap-2 rounded-lg border p-1.5 text-left transition-colors",
                    selected
                      ? "border-[#1F4E33] bg-[#EEF7F1] ring-1 ring-[#1F4E33]/25"
                      : "border-[var(--cs-border)] bg-[var(--cs-surface)] hover:border-[#1F4E33]/60 hover:bg-[var(--cs-surface-warm)]",
                    atLimit && "opacity-50"
                  )}
                >
                  <span className="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-md bg-[var(--cs-sand-mist)] text-[#1F4E33]">
                    <Sparkles size={14} />
                    {service.imageUrl ? (
                      <img
                        src={service.imageUrl}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        onError={(event) => {
                          const image = event.currentTarget;
                          const fallback = service.fallbackImageUrl;
                          if (
                            fallback &&
                            image.dataset.fallbackAttempted !== "true" &&
                            fallback !== image.getAttribute("src")
                          ) {
                            image.dataset.fallbackAttempted = "true";
                            image.src = fallback;
                          } else {
                            image.style.display = "none";
                          }
                        }}
                        className="absolute inset-0 h-full w-full object-cover"
                      />
                    ) : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className="block truncate text-xs font-semibold text-[var(--cs-text)]"
                      title={service.name}
                    >
                      {service.name}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[11px] tabular-nums">
                      <span className="text-[var(--cs-text-muted)]">
                        {formatDurationLabel(service.durationMinutes)}
                      </span>
                      <span className="font-semibold text-[var(--cs-text)]">
                        {formatCurrency(service.price)}
                      </span>
                    </span>
                  </span>
                  {selected ? (
                    <span className="grid size-4 shrink-0 place-items-center rounded-full bg-[#1F4E33] text-white">
                      <Check size={11} />
                    </span>
                  ) : null}
                </button>
              );
            })
          ) : (
            <div className="col-span-full flex min-h-[58px] items-center justify-center rounded-lg border border-dashed border-[var(--cs-border)] px-3 text-xs text-[var(--cs-text-muted)]">
              No services match this search or category.
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => setOffset(Math.min(maxOffset, currentOffset + visibleCount))}
          disabled={disabled || currentOffset >= maxOffset}
          aria-label="Next services"
          className="grid w-7 shrink-0 place-items-center rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface)] text-[#1F4E33] transition hover:bg-[var(--cs-surface-warm)] disabled:opacity-35"
        >
          <ChevronRight size={16} />
        </button>
      </div>

      {/* Selected Service Line Summary Strip */}
      {selectedServices.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#CFE5D6] bg-[#EEF7F1]/60 px-2 py-1"
          aria-label="Selected services"
        >
          {selectedServices.map((service) => (
            <span
              key={service.id}
              className="inline-flex h-6 min-w-0 items-center gap-1 rounded-md border border-[#CFE5D6] bg-white pl-2 pr-1 text-xs"
            >
              <span className="max-w-36 truncate font-medium text-[var(--cs-text)]" title={service.name}>
                {service.name}
              </span>
              <span className="text-[11px] text-[var(--cs-text-muted)]">
                {formatDurationLabel(service.durationMinutes)}
              </span>
              <button
                type="button"
                onClick={() => toggleService(service.id)}
                disabled={disabled}
                aria-label={`Remove ${service.name}`}
                className="grid size-4 place-items-center rounded text-[var(--cs-text-muted)] hover:bg-[#EEF7F1] hover:text-[var(--cs-text)] disabled:opacity-40"
              >
                <X size={11} />
              </button>
            </span>
          ))}
          <span className="ml-auto whitespace-nowrap text-[11px] font-semibold tabular-nums text-[#1F4E33]">
            {formatDurationLabel(selectedMinutes)} · {formatCurrency(selectedPrice)}
          </span>
          <button
            type="button"
            onClick={() => onChange([])}
            disabled={disabled}
            aria-label="Clear selected services"
            className="grid size-5 place-items-center rounded text-[var(--cs-text-muted)] hover:text-red-600 disabled:opacity-40"
          >
            <Trash2 size={12} />
          </button>
        </div>
      ) : null}

      {Number.isFinite(maxServices) && selectedServiceIds.length >= maxServices ? (
        <p className="text-[11px] text-[var(--cs-warning-text)]">
          Maximum {maxServices} services per guest.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs font-medium text-[var(--cs-error-text)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
