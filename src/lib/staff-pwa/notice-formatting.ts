const BUSINESS_TIMEZONE = "Asia/Manila";

const ISO_TIMESTAMP_PATTERN =
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g;

/**
 * Formats an authoritative ISO timestamp into a concise staff-facing Asia/Manila label
 * such as "Nov 22, 2026 · 9:12 AM". Falls back cleanly without leaking raw ISO strings.
 */
export function formatStaffNoticeTimestamp(
  value: string,
  timeZone: string = BUSINESS_TIMEZONE
): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return "Recent update";
  }
  const datePart = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  }).format(parsed);
  const timePart = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone,
  }).format(parsed);
  return `${datePart} · ${timePart}`;
}

/**
 * Formats an ISO timestamp into time-only Asia/Manila display ("9:00 AM").
 */
export function formatStaffTimeManila(
  value: string,
  timeZone: string = BUSINESS_TIMEZONE
): string | null {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone,
  }).format(parsed);
}

/**
 * Formats YYYY-MM-DD into a human-readable date ("Nov 22, 2026").
 */
export function formatStaffDateLabel(
  ymd: string,
  timeZone: string = BUSINESS_TIMEZONE
): string | null {
  const match = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const parsed = new Date(`${ymd}T12:00:00+08:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  }).format(parsed);
}

/**
 * Returns today's YYYY-MM-DD business date in Asia/Manila.
 */
export function getBusinessTodayYmd(
  now: Date = new Date(),
  timeZone: string = BUSINESS_TIMEZONE
): string {
  return new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).format(now);
}

function formatEmbeddedIsoIntervals(text: string, timeZone: string): string {
  // Replace raw interval ranges "(2026-11-22T01:00:00+00:00–2026-11-22T10:00:00+00:00)"
  let result = text.replace(
    /\(\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)\s*[–-]\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)\s*\)/g,
    (_full, startIso: string, endIso: string) => {
      const startTime = formatStaffTimeManila(startIso, timeZone);
      const endTime = formatStaffTimeManila(endIso, timeZone);
      if (startTime && endTime) {
        return `(${startTime} – ${endTime})`;
      }
      return "";
    }
  );

  // Replace any remaining standalone ISO timestamps
  result = result.replace(ISO_TIMESTAMP_PATTERN, (iso) =>
    formatStaffNoticeTimestamp(iso, timeZone)
  );

  return result;
}

export function sanitizeStaffNoticeText(input: {
  type: string;
  title: string;
  body: string | null;
  createdAt?: string | null;
  metadata?: unknown;
  now?: Date;
  timeZone?: string;
}): {
  title: string;
  body: string | null;
  isExpiredHistorical: boolean;
  historicalDateLabel: string | null;
} {
  const timeZone = input.timeZone ?? BUSINESS_TIMEZONE;
  const now = input.now ?? new Date();
  const todayYmd = getBusinessTodayYmd(now, timeZone);
  const meta =
    input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata)
      ? (input.metadata as Record<string, unknown>)
      : {};

  const createdYmd = input.createdAt
    ? getBusinessTodayYmd(new Date(input.createdAt), timeZone)
    : null;
  const noticeYmd =
    typeof meta.businessDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(meta.businessDate)
      ? meta.businessDate
      : typeof meta.targetDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(meta.targetDate)
        ? meta.targetDate
        : createdYmd;

  const isPastDay = Boolean(noticeYmd && noticeYmd < todayYmd);
  const expiresAtRaw = typeof meta.expires_at === "string" ? Date.parse(meta.expires_at) : Number.NaN;
  const isExpiredByMeta = Number.isFinite(expiresAtRaw) && expiresAtRaw <= now.getTime();
  const isDateSensitive =
    input.type === "attendance_clock_in_reminder" ||
    input.type === "attendance_clock_out_reminder" ||
    input.type.startsWith("booking_") ||
    input.type === "home_service_assigned";

  const isExpiredHistorical = isExpiredByMeta || (isPastDay && isDateSensitive);
  const historicalDateLabel =
    isPastDay && noticeYmd ? formatStaffDateLabel(noticeYmd, timeZone) : null;

  let cleanTitle = formatEmbeddedIsoIntervals(input.title, timeZone);
  let cleanBody = input.body ? formatEmbeddedIsoIntervals(input.body, timeZone) : null;

  if (isExpiredHistorical && historicalDateLabel && cleanBody) {
    cleanBody = cleanBody
      .replace(/\btoday\b/gi, `on ${historicalDateLabel}`)
      .replace(/Tap here to open the QR scanner\.?/i, "This shift date has already passed.");
    if (input.type === "attendance_clock_in_reminder") {
      cleanTitle = `Past shift reminder · ${historicalDateLabel}`;
    }
  }

  return {
    title: cleanTitle,
    body: cleanBody,
    isExpiredHistorical,
    historicalDateLabel,
  };
}
