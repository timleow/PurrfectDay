/** Small account-scoped durable queue for taps not yet confirmed by Supabase. */
export function readCareEventOutbox<T>(userId: string): T[] {
  try {
    const value = JSON.parse(localStorage.getItem(key(userId)) ?? "[]");
    return Array.isArray(value) ? value as T[] : [];
  } catch {
    return [];
  }
}

export function writeCareEventOutbox<T>(userId: string, entries: T[]) {
  try {
    const storageKey = key(userId);
    if (entries.length) localStorage.setItem(storageKey, JSON.stringify(entries));
    else localStorage.removeItem(storageKey);
  } catch {
    // Keep recording in memory if local storage is unavailable or full.
  }
}

function key(userId: string) {
  return `purrfect-care-event-outbox-v1:${userId}`;
}
