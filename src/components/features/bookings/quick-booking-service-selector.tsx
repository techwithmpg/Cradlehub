"use client";
/* eslint-disable @next/next/no-img-element */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { cn, formatCurrency } from "@/lib/utils";
import type { QuickBookingServiceOption } from "@/components/features/bookings/quick-booking-form";
import type { ServiceLineQuote } from "@/lib/services/service-line-quote";
import { InlineServiceDurationDropdown } from "@/components/features/bookings/inline-service-duration-dropdown";

type QuickBookingServiceSelectorProps = {
  services: QuickBookingServiceOption[];
  selectedServiceIds: string[];
  onChange: (serviceIds: string[]) => void;
  onAdjust?: (service: QuickBookingServiceOption) => void;
  onSelectQuote?: (service: QuickBookingServiceOption, quote: ServiceLineQuote) => void;
  branchId?: string;
  isHomeService: boolean;
  disabled?: boolean;
  error?: string;
  maxServices?: number;
  durationPresentation?: "dropdown" | "guest-buttons";
};

export function formatServiceDuration(minutes: number): string {
  if (minutes <= 0) return "0 min";
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours === 0) return `${mins} min`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

export function QuickBookingServiceSelector({
  services,
  selectedServiceIds,
  onChange,
  onAdjust,
  onSelectQuote,
  branchId,
  isHomeService,
  disabled = false,
  error,
  maxServices = Number.POSITIVE_INFINITY,
  durationPresentation = "dropdown",
}: QuickBookingServiceSelectorProps) {
  const searchId = useId();
  const carouselRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [visibleCount, setVisibleCount] = useState(4);

  useEffect(() => {
    const updateCount = () => {
      const width = carouselRef.current?.clientWidth || window.innerWidth;
      setVisibleCount(width >= 920 ? 4 : width >= 540 ? 3 : width >= 340 ? 2 : 1);
    };
    updateCount();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateCount);
    if (observer && carouselRef.current) observer.observe(carouselRef.current);
    window.addEventListener("resize", updateCount);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateCount);
    };
  }, []);

  const categories = useMemo(() => {
    const unique = new Map<string, string>();
    for (const service of services) {
      if (service.categoryId && service.categoryName) {
        unique.set(service.categoryId, service.categoryName);
      }
    }
    return Array.from(unique, ([id, name]) => ({ id, name }));
  }, [services]);

  const selectedServices = useMemo(
    () =>
      selectedServiceIds
        .map((id) => services.find((service) => service.id === id))
        .filter((service): service is QuickBookingServiceOption => Boolean(service)),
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

  function changeCategory(nextId: string | null) {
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
    <div className="min-w-0 space-y-2.5">
      {/* Search + Category Filter Row */}
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <div className="relative min-w-0 lg:w-72 lg:shrink-0">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400"
          />
          <input
            id={searchId}
            type="search"
            aria-label="Search all services"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setOffset(0);
            }}
            disabled={disabled}
            placeholder="Search services…"
            className="h-9 w-full rounded-lg border border-stone-200 bg-stone-50/70 pl-8.5 pr-14 text-xs text-stone-900 outline-none transition placeholder:text-stone-400 focus:border-[#006044] focus:bg-white focus:ring-2 focus:ring-[#006044]/10"
          />
          <span
            className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-medium text-stone-400 tabular-nums"
            role="status"
            aria-live="polite"
          >
            {filteredServices.length
              ? `${currentOffset + 1}–${currentOffset + visibleServices.length}/${filteredServices.length}`
              : "0"}
          </span>
        </div>

        {categories.length > 0 ? (
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5"
            role="group"
            aria-label="Service categories"
          >
            <button
              type="button"
              onClick={() => changeCategory(null)}
              aria-pressed={!categoryId}
              className={cn(
                "h-8 shrink-0 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006044]",
                !categoryId
                  ? "bg-stone-900 text-white"
                  : "bg-stone-100/80 text-stone-600 hover:bg-stone-200/70 hover:text-stone-900"
              )}
            >
              All ({services.length})
            </button>
            {categories.map((category) => (
              <button
                key={category.id}
                type="button"
                onClick={() => changeCategory(category.id)}
                aria-pressed={categoryId === category.id}
                className={cn(
                  "h-8 shrink-0 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006044]",
                  categoryId === category.id
                    ? "bg-stone-900 text-white"
                    : "bg-stone-100/80 text-stone-600 hover:bg-stone-200/70 hover:text-stone-900"
                )}
                title={category.name}
              >
                {category.name}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* Service Cards Grid */}
      <div
        ref={carouselRef}
        className="flex min-w-0 items-stretch gap-2"
        aria-label="Service choices"
      >
        <button
          type="button"
          onClick={() => setOffset(Math.max(0, currentOffset - visibleCount))}
          disabled={disabled || currentOffset === 0}
          aria-label="Previous services"
          className="grid w-8 shrink-0 place-items-center rounded-xl border border-stone-200 bg-white text-stone-600 transition hover:border-stone-300 hover:bg-stone-50 disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006044]"
        >
          <ChevronLeft size={16} />
        </button>

        <div
          className="grid min-w-0 flex-1 gap-2.5"
          style={{ gridTemplateColumns: `repeat(${visibleCount}, minmax(0, 1fr))` }}
        >
          {visibleServices.length ? (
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
                  aria-label={`${service.name}, ${formatServiceDuration(service.durationMinutes)}, ${formatCurrency(service.price)}`}
                  className={cn(
                    "group relative flex min-h-[76px] min-w-0 items-center gap-3 rounded-xl border p-2.5 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006044]",
                    selected
                      ? "border-[#006044] bg-[#f2f9f5] ring-1 ring-[#006044]/20"
                      : "border-stone-200/90 bg-white hover:border-stone-300 hover:bg-stone-50/70",
                    atLimit && "opacity-45"
                  )}
                >
                  <span className="relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-lg bg-stone-100 text-[#006044]">
                    <Sparkles size={16} />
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
                      className="block truncate text-xs font-semibold text-stone-900"
                      title={service.name}
                    >
                      {service.name}
                    </span>
                    {service.description ? (
                      <span
                        className="mt-0.5 block truncate text-[11px] text-stone-500"
                        title={service.description}
                      >
                        {service.description}
                      </span>
                    ) : null}
                    <span className="mt-1.5 flex items-center gap-1.5 text-xs tabular-nums">
                      <span className="font-bold text-stone-900">
                        {formatCurrency(service.price)}
                      </span>
                      <span className="text-stone-300">·</span>
                      <span className="text-stone-500">
                        {formatServiceDuration(service.durationMinutes)}
                      </span>
                    </span>
                  </span>
                  {selected ? (
                    <span className="grid size-5 shrink-0 place-items-center rounded-full bg-[#006044] text-white">
                      <Check size={12} />
                    </span>
                  ) : null}
                </button>
              );
            })
          ) : (
            <div className="col-span-full flex min-h-[76px] items-center justify-center rounded-xl border border-dashed border-stone-200 bg-stone-50/50 px-3 text-xs text-stone-500">
              No services match your search or category.
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => setOffset(Math.min(maxOffset, currentOffset + visibleCount))}
          disabled={disabled || currentOffset >= maxOffset}
          aria-label="Next services"
          className="grid w-8 shrink-0 place-items-center rounded-xl border border-stone-200 bg-white text-stone-600 transition hover:border-stone-300 hover:bg-stone-50 disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#006044]"
        >
          <ChevronRight size={16} />
        </button>
      </div>

      {/* Selected Services Pill Bar */}
      {selectedServices.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-stone-50/80 px-3 py-2"
          aria-label="Selected services"
        >
          <span className="text-[11px] font-semibold uppercase tracking-wider text-stone-400">
            Selected
          </span>
          {selectedServices.map((service) => (
            <div
              key={service.id}
              className="flex h-7 min-w-0 items-center gap-1.5 rounded-lg border border-stone-200 bg-white pl-2.5 pr-1 text-xs shadow-2xs"
            >
              <span className="max-w-44 truncate font-medium text-stone-900" title={service.name}>
                {service.name}
              </span>
              {durationPresentation === "guest-buttons" ? (
                <span className="text-[11px] text-stone-500">
                  {formatServiceDuration(service.durationMinutes)}
                </span>
              ) : service.durationPolicy === "extendable" && branchId ? (
                <InlineServiceDurationDropdown
                  branchId={branchId}
                  service={service}
                  deliveryMode={isHomeService ? "home_service" : "in_spa"}
                  disabled={disabled}
                  onSelectQuote={(quote) => onSelectQuote?.(service, quote)}
                />
              ) : service.durationPolicy === "extendable" && onAdjust ? (
                <button
                  type="button"
                  onClick={() => onAdjust(service)}
                  disabled={disabled}
                  title="Adjust duration"
                  className="inline-flex items-center gap-0.5 rounded border border-stone-200 px-1 text-[11px]"
                >
                  <span>{formatServiceDuration(service.durationMinutes)}</span>
                  <ChevronDown size={11} />
                </button>
              ) : (
                <span className="text-[11px] text-stone-500">
                  {formatServiceDuration(service.durationMinutes)}
                </span>
              )}
              <button
                type="button"
                onClick={() => toggleService(service.id)}
                disabled={disabled}
                aria-label={`Remove ${service.name}`}
                className="grid size-5 place-items-center rounded text-stone-400 hover:bg-red-50 hover:text-red-600 focus-visible:outline-2 focus-visible:outline-[#006044]"
              >
                <X size={12} />
              </button>
            </div>
          ))}
          <div className="ml-auto flex items-center gap-2.5 pl-2">
            <span className="whitespace-nowrap text-xs font-semibold text-stone-800 tabular-nums">
              {formatServiceDuration(selectedMinutes)} · {formatCurrency(selectedPrice)}
            </span>
            <button
              type="button"
              onClick={() => onChange([])}
              disabled={disabled}
              aria-label="Clear selected services"
              title="Clear selected services"
              className="grid size-6 place-items-center rounded text-stone-400 hover:bg-red-50 hover:text-red-600 focus-visible:outline-2 focus-visible:outline-[#006044]"
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>
      ) : null}

      {Number.isFinite(maxServices) && selectedServiceIds.length >= maxServices ? (
        <p className="text-xs text-amber-700">
          Maximum {maxServices} services per guest.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs font-medium text-red-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}
