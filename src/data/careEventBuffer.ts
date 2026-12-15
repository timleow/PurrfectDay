/** Wait this long after the latest tap, then send the accumulated events FIFO. */
export const CARE_EVENT_BUFFER_MS = 1_000;
export const CARE_UNDO_REVEAL_MS = 10_000;

/** FIFO buffer with O(1) enqueue/cancel and stable event order. */
export class CareEventBuffer<T extends { id: string }> {
  private order: string[] = [];
  private entries = new Map<string, { value: T; enqueuedAt: number }>();
  private head = 0;
  private flushTimer: number | null = null;

  enqueue(entry: T, enqueuedAt = Date.now()) {
    if (this.entries.has(entry.id)) return;
    this.order.push(entry.id);
    this.entries.set(entry.id, { value: entry, enqueuedAt });
  }

  remove(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    this.entries.delete(id);
    this.compactIfNeeded();
    return entry.value;
  }

  drainReady(now = Date.now()) {
    const ready: T[] = [];
    this.skipCancelledHead();
    while (this.head < this.order.length) {
      const id = this.order[this.head];
      const entry = this.entries.get(id);
      if (!entry) {
        this.head += 1;
        continue;
      }
      if (now - entry.enqueuedAt < CARE_EVENT_BUFFER_MS) break;
      ready.push(entry.value);
      this.entries.delete(id);
      this.head += 1;
    }
    this.compactIfNeeded();
    return ready;
  }

  drainAll() {
    const ready: T[] = [];
    for (let index = this.head; index < this.order.length; index += 1) {
      const entry = this.entries.get(this.order[index]);
      if (entry) ready.push(entry.value);
    }
    this.order = [];
    this.entries.clear();
    this.head = 0;
    return ready;
  }

  values() {
    const values: T[] = [];
    for (let index = this.head; index < this.order.length; index += 1) {
      const entry = this.entries.get(this.order[index]);
      if (entry) values.push(entry.value);
    }
    return values;
  }

  get nextFlushDelay() {
    this.skipCancelledHead();
    const firstId = this.order[this.head];
    const first = firstId ? this.entries.get(firstId) : undefined;
    return first ? Math.max(0, first.enqueuedAt + CARE_EVENT_BUFFER_MS - Date.now()) : null;
  }

  scheduleFlush(callback: () => void, delay = CARE_EVENT_BUFFER_MS) {
    // A trailing debounce batches only consecutive taps. A new tap restarts the
    // quiet period, instead of allowing the first tap to flush mid-burst.
    this.clearScheduledFlush();
    const wait = delay;
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      callback();
    }, wait);
  }

  clearScheduledFlush() {
    if (this.flushTimer !== null) window.clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  get size() {
    return this.entries.size;
  }

  private skipCancelledHead() {
    while (this.head < this.order.length && !this.entries.has(this.order[this.head])) this.head += 1;
    this.compactIfNeeded();
  }

  private compactIfNeeded() {
    if (this.head >= 64 && this.head * 2 >= this.order.length) {
      this.order = this.order.slice(this.head);
      this.head = 0;
    }
  }
}
