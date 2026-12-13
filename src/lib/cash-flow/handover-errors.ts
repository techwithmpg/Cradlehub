type DatabaseError = { code?: string; message?: string } | null | undefined;

const messages: Record<string, string> = {
  INCOMING_STAFF_NOT_CLOCKED_IN:
    "The incoming cashier must clock in at this branch before taking custody.",
  INCOMING_STAFF_NOT_ELIGIBLE:
    "The incoming cashier needs a valid active shift and verified attendance at this branch. Refresh eligibility before retrying.",
  INCOMING_STAFF_BRANCH_MISMATCH:
    "The incoming cashier is not authorized to hold this branch's drawer.",
  INCOMING_STAFF_INACTIVE: "The incoming cashier's staff profile is inactive.",
  INCOMING_STAFF_ROLE_UNAUTHORIZED: "The incoming staff member's role cannot hold cash custody.",
  INCOMING_STAFF_NOT_FOUND: "The incoming cashier is no longer available. Refresh eligibility.",
  IDENTICAL_CUSTODIAN: "Select a different incoming cashier from the current custodian.",
  BRANCH_UNAUTHORIZED: "You are not authorized to hand over this branch's drawer.",
  CASH_ROLE_UNAUTHORIZED: "Your role is not authorized to hand over cash custody.",
  SESSION_NOT_OPEN: "This cash session is no longer open. Refresh Cash Flow before continuing.",
  SESSION_NOT_FOUND: "This cash session is unavailable. Refresh Cash Flow before continuing.",
  IDEMPOTENCY_PAYLOAD_MISMATCH:
    "This handover attempt has different details from an earlier request. Refresh the drawer and verify its custody before submitting again.",
  AUTH_REQUIRED: "Your session could not be verified. Sign in again before continuing.",
  STAFF_NOT_FOUND: "An active staff profile is required to hand over cash custody.",
  STAFF_INACTIVE: "An active staff profile is required to hand over cash custody.",
};

export function handoverError(error: DatabaseError) {
  if (error?.code === "55P03")
    return {
      code: "55P03",
      message:
        "Another attendance or cash operation is being processed. Refresh eligibility and retry once it finishes.",
    };
  const code = Object.keys(messages).find(
    (key) => error?.code === key || error?.message?.split(/[:\s]/)[0] === key
  );
  return {
    code: code ?? error?.code ?? "RPC_ERROR",
    message: code
      ? messages[code]!
      : "The handover could not be confirmed. Refresh the drawer to verify custody before retrying with the same details.",
  };
}

export function candidateError(error: DatabaseError) {
  const translated = handoverError(error);
  if (translated.code === "55P03") return translated.message;
  if (
    [
      "AUTH_REQUIRED",
      "STAFF_NOT_FOUND",
      "STAFF_INACTIVE",
      "BRANCH_UNAUTHORIZED",
      "CASH_ROLE_UNAUTHORIZED",
    ].includes(translated.code)
  )
    return translated.message;
  if (error?.code === "42501")
    return "You are not authorized to verify cash handover eligibility at this branch.";
  return "Cashier eligibility could not be verified. Please refresh and try again.";
}
