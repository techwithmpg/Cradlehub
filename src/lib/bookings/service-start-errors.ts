export type ServiceStartFailureCode =
  | "55P03"
  | "SERVICE_PROVIDER_NOT_CLOCKED_IN"
  | "FORBIDDEN"
  | "ROOM_IN_TURNOVER"
  | "BOOKING_CLOSED"
  | "RESOURCE_CONFLICT"
  | "DATABASE_ERROR";

export function serviceStartError(error: { code?: string; message?: string } | null | undefined): {
  code: ServiceStartFailureCode;
  message: string;
} {
  const message = error?.message ?? "";
  if (error?.code === "55P03")
    return {
      code: "55P03",
      message:
        "Another attendance or service operation is being processed. Refresh and retry once it finishes.",
    };
  if (message.includes("SERVICE_PROVIDER_NOT_CLOCKED_IN"))
    return {
      code: "SERVICE_PROVIDER_NOT_CLOCKED_IN",
      message:
        "The assigned therapist must clock in at this branch for a valid active shift before service can start. Review Attendance if the clock-in needs attention.",
    };
  if (
    message.includes("RECOVERY_NOT_AUTHORIZED") ||
    message.includes("START_NOT_AUTHORIZED") ||
    message.includes("SOURCE_INVALID")
  )
    return {
      code: "FORBIDDEN",
      message:
        "You are not authorized to start this service. Refresh and use the normal service-start action.",
    };
  if (message.includes("ROOM_IN_TURNOVER"))
    return {
      code: "ROOM_IN_TURNOVER",
      message:
        "Assigned room is awaiting or undergoing cleaning turnover. Complete room turnover in Utility before starting service.",
    };
  if (message.includes("BOOKING_CLOSED"))
    return {
      code: "BOOKING_CLOSED",
      message: "This booking is already closed. Refresh the booking before continuing.",
    };
  if (message.includes("RESOURCE_CONFLICT") || message.includes("RESOURCE_INVALID"))
    return {
      code: "RESOURCE_CONFLICT",
      message:
        "The assigned room could not be verified. Refresh the booking and review its room assignment.",
    };
  return {
    code: "DATABASE_ERROR",
    message: "Service could not be started. Refresh the booking and try again.",
  };
}
