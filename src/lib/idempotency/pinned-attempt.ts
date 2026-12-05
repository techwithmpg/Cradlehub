export type PinnedAttemptState = {
  signature: string;
  key: string;
};

/**
 * Generates or reuses a stable client idempotency key for a logical payload signature.
 * Retries with the same payload reuse the same key; changing inputs allocates a fresh key.
 */
export function resolvePinnedIdempotencyKey(
  ref: { current: PinnedAttemptState | null },
  prefix: string,
  signaturePayload: unknown
): string {
  const signature = JSON.stringify(signaturePayload);
  if (ref.current?.signature === signature) {
    return ref.current.key;
  }
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const key = `${prefix}_${suffix}`;
  ref.current = { signature, key };
  return key;
}

export function clearPinnedIdempotencyKey(ref: { current: PinnedAttemptState | null }): void {
  ref.current = null;
}
