/** Shares the state of the CRM's single live database channel between modules. */
const listeners = new Set<(connected: boolean) => void>();
let connected = false;

export function setCrmLiveConnection(next: boolean): void {
  if (next === connected) return;
  connected = next;
  for (const listener of [...listeners]) listener(next);
}

export function isCrmLive(): boolean {
  return connected;
}

export function onCrmLiveConnection(listener: (connected: boolean) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
