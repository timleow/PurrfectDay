import { beforeEach, describe, expect, it } from "vitest";
import { readCareEventOutbox, writeCareEventOutbox } from "../data/careEventOutbox";

describe("care event outbox", () => {
  beforeEach(() => localStorage.clear());

  it("persists pending events separately for each signed-in user", () => {
    writeCareEventOutbox("person-a", [{ id: "event-a" }]);
    writeCareEventOutbox("person-b", [{ id: "event-b" }]);
    expect(readCareEventOutbox<{ id: string }>("person-a")).toEqual([{ id: "event-a" }]);
    expect(readCareEventOutbox<{ id: string }>("person-b")).toEqual([{ id: "event-b" }]);
  });

  it("clears the outbox after the server confirms all pending events", () => {
    writeCareEventOutbox("person-a", [{ id: "event-a" }]);
    writeCareEventOutbox("person-a", []);
    expect(readCareEventOutbox("person-a")).toEqual([]);
  });
});
