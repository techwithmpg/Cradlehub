"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PendingBookingRequest } from "@/lib/bookings/pending-request-contract";

type AdvisoryResponse = {
  available?: boolean;
  warning?: string | null;
  message?: string | null;
  error?: string;
  roomSummary?: { enforced: boolean; availableRooms: number } | null;
};

export function describeIntakeAdvisory(result: AdvisoryResponse, deliveryType: string): string {
  if (result.available === false) {
    return result.message || result.warning || "Requested time or resources need adjustment.";
  }
  if (result.available !== true) {
    return "Availability could not be verified. Review before confirming.";
  }
  const warnings = [result.warning];
  if (deliveryType === "home_service") {
    warnings.push("Driver and transport arrangements still require review.");
  } else if (!result.roomSummary) {
    warnings.push("Room availability could not be verified.");
  } else if (result.roomSummary.enforced && result.roomSummary.availableRooms <= 0) {
    warnings.push("No room is available at the requested time.");
  }
  return warnings.filter(Boolean).join(" · ") ||
    "No staff or room warning returned for this check. Confirmation is still required.";
}

/** Advisory only: never writes a booking or reserves any resources. */
export function PendingIntakeAdvisory({
  request,
  automatic,
}: {
  request: PendingBookingRequest;
  automatic: boolean;
}) {
  const { input } = request;
  const remaining = input.attendees?.filter(
    (attendee) => !request.confirmedAttendeeIds?.includes(attendee.id)
  );
  const guest = remaining?.length === 1 ? remaining[0] : undefined;
  const serviceIds = guest?.serviceIds ?? input.serviceIds;
  const deliveryType = input.deliveryType ?? (input.type === "home_service" ? "home_service" : "in_spa");
  const needsJointReview = (remaining?.length ?? 1) !== 1 || serviceIds.length > 5;
  // Stable serialized parameters prevent rechecking an unchanged request on
  // every queue reconciliation. No customer identity or payment data is sent.
  const body = JSON.stringify({
    branchId: request.branchId,
    serviceIds,
    serviceLines: guest?.serviceLines ?? input.serviceLines,
    date: input.date,
    time: guest?.startTime ?? input.startTime,
    staffId: guest?.staffId ?? input.staffId,
    bookingMode: input.crmBookingMode ?? (deliveryType === "home_service" ? "home_service" : "walkin"),
    deliveryType,
    advisoryOnly: true,
  });
  const [result, setResult] = useState<{ message: string; checkedAt: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const flight = useRef<AbortController | null>(null);
  const attempted = useRef(false);
  const review = useCallback(async () => {
    if (needsJointReview || flight.current) return;
    attempted.current = true;
    const controller = new AbortController();
    flight.current = controller;
    setChecking(true);
    const timeout = window.setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch("/api/booking/crm-availability", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body,
        signal: controller.signal,
      });
      const data = (await response.json()) as AdvisoryResponse;
      if (flight.current !== controller || controller.signal.aborted) return;
      const message = response.ok
        ? describeIntakeAdvisory(data, deliveryType)
        : data.error || "Availability review unavailable. Recheck before confirming.";
      setResult({ message, checkedAt: new Date().toLocaleTimeString("en-PH", {
        hour: "2-digit", minute: "2-digit", timeZone: "Asia/Manila",
      }) });
    } catch {
      if (flight.current === controller) {
        setResult({ message: "Availability review unavailable. The received client remains saved.", checkedAt: "" });
      }
    } finally {
      window.clearTimeout(timeout);
      if (flight.current === controller) {
        flight.current = null;
        setChecking(false);
      }
    }
  }, [body, deliveryType, needsJointReview]);

  useEffect(() => {
    // Only the newest visible request is automatically checked. Older requests
    // are explicitly reviewable. Do not poll or launch the whole backlog.
    if (!automatic || attempted.current || needsJointReview) return;
    const timer = window.setTimeout(() => void review(), 500);
    return () => window.clearTimeout(timer);
  }, [automatic, needsJointReview, review]);

  useEffect(() => () => {
    const controller = flight.current;
    flight.current = null;
    controller?.abort();
  }, []);

  if (needsJointReview) return (
    <p className="mt-1 font-medium text-amber-800 dark:text-amber-300">
      Joint guest and service allocation requires review. Client is saved; no capacity is reserved.
    </p>
  );

  return (
    <div className="mt-1">
      <p role="status" className="font-medium text-amber-800 dark:text-amber-300">
        {checking
          ? "Checking staff and room availability…"
          : result
            ? `${result.message}${result.checkedAt ? ` · Checked ${result.checkedAt}` : ""}`
            : "Awaiting arrangement review."}
      </p>
      <button type="button" className="mt-1 underline" disabled={checking} onClick={() => void review()}>
        {result ? "Check arrangements again" : "Check arrangements"}
      </button>
    </div>
  );
}
