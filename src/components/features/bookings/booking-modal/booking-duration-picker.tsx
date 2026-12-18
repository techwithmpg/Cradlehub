"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { cn, formatCurrency } from "@/lib/utils";
import type { ServiceLineQuote } from "@/lib/services/service-line-quote";
import {
  formatDurationLabel,
  type BookingServiceOption,
} from "./booking-modal-types";

async function fetchDurationQuotes(
  branchId: string,
  serviceId: string,
  deliveryMode: "in_spa" | "home_service",
  signal: AbortSignal
): Promise<ServiceLineQuote[]> {
  const response = await fetch("/api/booking/service-line-quotes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ branchId, serviceId, audience: "crm", deliveryMode }),
    signal,
  });
  if (!response.ok) {
    throw new Error("Service duration options could not be loaded.");
  }
  const result = (await response.json()) as { options: ServiceLineQuote[] };
  if (
    !Array.isArray(result.options) ||
    result.options.length === 0 ||
    result.options.some(
      (option, index) =>
        index > 0 &&
        (option.selectedDurationMinutes <= result.options[index - 1]!.selectedDurationMinutes ||
          option.calculatedPrice <= result.options[index - 1]!.calculatedPrice)
    )
  ) {
    throw new Error("Duration options are unavailable.");
  }
  return result.options;
}

export type BookingDurationPickerProps = {
  branchId: string;
  service: BookingServiceOption;
  deliveryMode: "in_spa" | "home_service";
  disabled?: boolean;
  onSelectQuote: (quote: ServiceLineQuote) => void;
};

/** Server-quoted duration controls for a service line, preventing stale quote races. */
export function BookingDurationPicker({
  branchId,
  service,
  deliveryMode,
  disabled = false,
  onSelectQuote,
}: BookingDurationPickerProps) {
  const [options, setOptions] = useState<ServiceLineQuote[]>([]);
  const [loading, setLoading] = useState(service.durationPolicy === "extendable");
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);

  const loadQuotes = useCallback(() => {
    if (service.durationPolicy !== "extendable") return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError(null);

    void fetchDurationQuotes(branchId, service.id, deliveryMode, controller.signal)
      .then((nextOptions) => {
        if (!controller.signal.aborted) {
          setOptions(nextOptions);
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          setError(
            cause instanceof Error ? cause.message : "Service duration options could not be loaded."
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
  }, [branchId, deliveryMode, service.durationPolicy, service.id]);

  useEffect(() => {
    if (service.durationPolicy !== "extendable") return;
    const controller = new AbortController();
    requestRef.current = controller;

    void fetchDurationQuotes(branchId, service.id, deliveryMode, controller.signal)
      .then((nextOptions) => {
        if (!controller.signal.aborted) setOptions(nextOptions);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          setError(
            cause instanceof Error ? cause.message : "Service duration options could not be loaded."
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [branchId, deliveryMode, service.id, service.durationPolicy]);

  async function chooseDuration(minutes: number) {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const latest = await fetchDurationQuotes(
        branchId,
        service.id,
        deliveryMode,
        controller.signal
      );
      if (controller.signal.aborted) return;
      setOptions(latest);
      const selected = latest.find((option) => option.selectedDurationMinutes === minutes);
      if (!selected) {
        throw new Error("This duration is no longer available. Choose another option.");
      }
      onSelectQuote(selected);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(
          cause instanceof Error ? cause.message : "Service duration options could not be loaded."
        );
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  if (service.durationPolicy !== "extendable") {
    return (
      <span
        aria-label={`Fixed duration for ${service.name}`}
        className="inline-flex h-8 items-center rounded-lg border border-[var(--cs-border)] bg-[var(--cs-surface-warm)] px-2.5 text-xs font-semibold text-[var(--cs-text)]"
      >
        {formatDurationLabel(service.durationMinutes)} · fixed
      </span>
    );
  }

  return (
    <div className="min-w-0 space-y-1">
      <div
        role="group"
        aria-label={`Duration options for ${service.name}`}
        className="flex min-h-8 flex-wrap items-center gap-1"
      >
        {options.map((option) => {
          const active = option.selectedDurationMinutes === service.durationMinutes;
          return (
            <button
              key={option.selectedDurationMinutes}
              type="button"
              aria-pressed={active}
              title={`${formatDurationLabel(option.selectedDurationMinutes)} · ${formatCurrency(option.calculatedPrice)}`}
              onClick={() => void chooseDuration(option.selectedDurationMinutes)}
              disabled={disabled || loading}
              className={cn(
                "h-7 min-w-11 rounded-md border px-2 text-xs font-semibold transition-colors disabled:opacity-60",
                active
                  ? "border-[#1F4E33] bg-[#1F4E33] text-white"
                  : "border-[var(--cs-border)] bg-[var(--cs-surface)] text-[var(--cs-text)] hover:border-[#1F4E33]"
              )}
            >
              {formatDurationLabel(option.selectedDurationMinutes)}
            </button>
          );
        })}
        {loading ? (
          <Loader2
            size={13}
            className="animate-spin text-[var(--cs-text-muted)]"
            aria-label="Checking duration prices"
          />
        ) : null}
        {!loading && options.length === 0 ? (
          <span className="text-xs font-medium text-[var(--cs-text)]">
            {formatDurationLabel(service.durationMinutes)}
          </span>
        ) : null}
      </div>

      {error ? (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--cs-error-text)]">
          <span role="alert">{error}</span>
          <button
            type="button"
            onClick={loadQuotes}
            className="font-semibold text-[#1F4E33] underline"
          >
            Retry durations
          </button>
        </div>
      ) : null}
    </div>
  );
}
