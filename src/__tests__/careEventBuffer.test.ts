import { afterEach, describe, expect, it, vi } from "vitest";
import { CARE_EVENT_BUFFER_MS, CareEventBuffer } from "../data/careEventBuffer";

describe("ordered care event buffer", () => {
  afterEach(() => vi.useRealTimers());

  it("uses the undo display interval as its holding period", () => {
    expect(CARE_EVENT_BUFFER_MS).toBe(10_000);
  });

  it("drains events in FIFO order while allowing an exact queued event to be canceled", () => {
    const buffer = new CareEventBuffer<{ id: string; value: number }>();
    buffer.enqueue({ id: "first", value: 1 });
    buffer.enqueue({ id: "second", value: 2 });
    buffer.enqueue({ id: "third", value: 3 });

    expect(buffer.remove("second")).toEqual({ id: "second", value: 2 });
    expect(buffer.drainAll()).toEqual([{ id: "first", value: 1 }, { id: "third", value: 3 }]);
    expect(buffer.size).toBe(0);
  });

  it("keeps each event for its full window and drains the matured FIFO prefix as a batch", () => {
    vi.useFakeTimers();
    const buffer = new CareEventBuffer<{ id: string }>();
    const flush = vi.fn();
    buffer.enqueue({ id: "first" });
    buffer.scheduleFlush(flush);
    vi.advanceTimersByTime(CARE_EVENT_BUFFER_MS - 1);
    expect(flush).not.toHaveBeenCalled();

    buffer.enqueue({ id: "second" });
    buffer.scheduleFlush(flush);
    vi.advanceTimersByTime(1);
    expect(flush).toHaveBeenCalledOnce();
    expect(buffer.drainReady()).toEqual([{ id: "first" }]);
    expect(buffer.size).toBe(1);
    buffer.scheduleFlush(flush);
    vi.advanceTimersByTime(CARE_EVENT_BUFFER_MS - 2);
    expect(flush).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(flush).toHaveBeenCalledTimes(2);
    expect(buffer.drainReady()).toEqual([{ id: "second" }]);
  });
});
