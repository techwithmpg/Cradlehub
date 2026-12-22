export const BOOKINGS_CHANGED_EVENT = "cradlehub:bookings-changed";
export const SERVICE_COUNTDOWN_DUE_EVENT = "cradlehub:service-countdown-due";

export function notifyBookingsChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(BOOKINGS_CHANGED_EVENT));
}

export function notifyServiceCountdownDue() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(SERVICE_COUNTDOWN_DUE_EVENT));
}
