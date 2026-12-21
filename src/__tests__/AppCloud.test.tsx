import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WORKSPACE_CACHE_TTL, writeWorkspaceCache } from "../data/workspaceCache";
import { CARE_EVENT_BUFFER_MS } from "../data/careEventBuffer";
import { supabase } from "../data/supabase";
import App from "../App";

const cloudMocks = vi.hoisted(() => ({
  channelCallback: null as null | (() => void),
  persistedEvents: [] as Array<Record<string, unknown>>,
  returnStaleEvents: false,
  getCatPhotoUrl: vi.fn(),
  getMyFamily: vi.fn(),
  listCats: vi.fn(),
  listFamilyMembers: vi.fn(),
  listTargets: vi.fn(),
  listCareEvents: vi.fn(),
  recordCareEvents: vi.fn(),
  savePushSubscription: vi.fn(),
  sendCarePushNotifications: vi.fn(),
}));

vi.mock("../data/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { user: { id: "person-1", email: "member@example.com" } } }, error: null })),
      onAuthStateChange: vi.fn((callback: (event: string, session: { user: { id: string; email: string } }) => void) => {
        queueMicrotask(() => callback("INITIAL_SESSION", { user: { id: "person-1", email: "member@example.com" } }));
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      }),
    },
    channel: vi.fn(() => {
      const channel = {
        on: vi.fn((_event: unknown, _filter: unknown, callback: () => void) => {
          cloudMocks.channelCallback = callback;
          return channel;
        }),
        subscribe: vi.fn(() => channel),
      };
      return channel;
    }),
    removeChannel: vi.fn(),
  },
}));

vi.mock("../data/familyService", () => ({
  addCat: vi.fn(),
  archiveCat: vi.fn(),
  getCatPhotoUrl: cloudMocks.getCatPhotoUrl,
  getMyFamily: cloudMocks.getMyFamily,
  listCareEvents: cloudMocks.listCareEvents,
  listCats: cloudMocks.listCats,
  listFamilyMembers: cloudMocks.listFamilyMembers,
  listTargets: cloudMocks.listTargets,
  recordCareEvents: cloudMocks.recordCareEvents,
  savePushSubscription: cloudMocks.savePushSubscription,
  sendCarePushNotifications: cloudMocks.sendCarePushNotifications,
  saveTarget: vi.fn(),
  saveCatCareActions: vi.fn(),
  updateCat: vi.fn(),
  uploadCatPhoto: vi.fn(),
}));

vi.mock("../components/FamilyPortal", () => ({ default: () => null }));

afterEach(() => { cleanup(); vi.useRealTimers(); window.history.replaceState(null, "", "/"); });
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  if (supabase) vi.mocked(supabase.channel).mockClear();
  document.documentElement.dataset.theme = "";
  cloudMocks.channelCallback = null;
  cloudMocks.getCatPhotoUrl.mockReset();
  cloudMocks.persistedEvents = [];
  cloudMocks.returnStaleEvents = false;
  cloudMocks.getMyFamily.mockResolvedValue({ id: "family-1", name: "My family", timezone: "Asia/Singapore" });
  cloudMocks.listCats.mockResolvedValue([{ id: "cat-1", family_id: "family-1", name: "Mochi", color: "#79B8A9", photo_path: null, archived_at: null }]);
  cloudMocks.listFamilyMembers.mockResolvedValue([{ id: "member-1", family_id: "family-1", user_id: "person-1", email: "member@example.com", display_name: "Member", added_at: "2026-01-01T00:00:00.000Z" }]);
  cloudMocks.listTargets.mockResolvedValue([]);
  cloudMocks.listCareEvents.mockImplementation(async () => cloudMocks.returnStaleEvents ? [] : [...cloudMocks.persistedEvents]);
  cloudMocks.recordCareEvents.mockImplementation(async (events: Array<Record<string, unknown>>) => {
    const savedEvents = events.map((event) => ({ ...event, id: event.id ?? `event-${cloudMocks.persistedEvents.length + 1}`, actor_user_id: "person-1" }));
    cloudMocks.persistedEvents.push(...savedEvents);
    return savedEvents;
  });
  cloudMocks.sendCarePushNotifications.mockResolvedValue(undefined);
});

describe("rapid shared-care updates", () => {
  it("updates Recent immediately and keeps a care event visible after it persists", async () => {
    window.history.replaceState(null, "", "/?tab=care");
    const { container } = render(<App />);
    await screen.findByRole("heading", { name: "Mochi" });
    const user = userEvent.setup();
    const careTab = await screen.findByRole("button", { name: /^Care$/ });
    await waitFor(() => expect(careTab.hasAttribute("disabled")).toBe(false));
    await user.click(careTab);
    const tapButton = await screen.findByRole("button", { name: "Tap to add one" });
    await user.click(tapButton);

    await waitFor(() => expect(container.querySelector(".mobile-tracker .recent-care-entry")?.textContent).toContain("Added 1 treat"));
    expect(container.querySelector(".mobile-tracker .recent-care-entry")?.textContent).toContain("Added 1 treat");

    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + CARE_EVENT_BUFFER_MS);
    await act(async () => { window.dispatchEvent(new Event("online")); await Promise.resolve(); });
    vi.restoreAllMocks();
    await waitFor(() => expect(cloudMocks.recordCareEvents).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(localStorage.getItem("purrfect-care-event-outbox-v1:person-1")).toBeNull());
    expect(container.querySelector(".mobile-tracker .recent-care-entry")?.textContent).toContain("Added 1 treat");
  });

  it("does not carry daily care totals into today from a previous day", async () => {
    const yesterday = new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString();
    cloudMocks.persistedEvents = [{
      id: "yesterday-treat", family_id: "family-1", cat_id: "cat-1", actor_user_id: "person-1",
      metric: "treats", amount_delta: 3, unit: "treats", detail: "Added 3 treats", occurred_at: yesterday,
      action_name_snapshot: "Dental treats", action_icon_snapshot: "treat", action_unit_snapshot: "treats",
    }];
    const { container } = render(<App />);
    await screen.findByRole("heading", { name: "Mochi" });
    expect(container.querySelector(".big-tap-card .big-count")?.textContent).toContain("0");
  });

  it("loads a separate care menu for each cat", async () => {
    const actionFor = (name: string) => ({ key: "treats", name, shortName: name, icon: "treat", color: "treat-green", unit: "treats", behavior: "numeric", targetCadence: "daily", targetAmount: 4, animation: "playful" });
    cloudMocks.listCats.mockResolvedValue([
      { id: "cat-1", family_id: "family-1", name: "Mochi", color: "#79B8A9", photo_path: null, archived_at: null, care_actions: [actionFor("Mochi treats")] },
      { id: "cat-2", family_id: "family-1", name: "Bean", color: "#91A8D4", photo_path: null, archived_at: null, care_actions: [actionFor("Bean treats")] },
    ]);
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole("heading", { name: "Mochi" });
    await user.click(screen.getByRole("button", { name: "Open care menu" }));
    let menu = screen.getByRole("dialog", { name: "Care tracker" });
    expect(within(menu).getByText("Mochi treats")).not.toBeNull();
    await user.click(within(menu).getByRole("button", { name: "Close tracking options" }));
    await user.click(screen.getByRole("button", { name: "Track care for Bean" }));
    await user.click(screen.getByRole("button", { name: "Open care menu" }));
    menu = screen.getByRole("dialog", { name: "Care tracker" });
    expect(within(menu).getByText("Bean treats")).not.toBeNull();
    expect(within(menu).queryByText("Mochi treats")).toBeNull();
  });

  it("shows only other members' active care actions and stores notification reads per user", async () => {
    const now = Date.now();
    cloudMocks.listFamilyMembers.mockResolvedValue([
      { id: "member-1", family_id: "family-1", user_id: "person-1", email: "member@example.com", display_name: "Member", added_at: "2026-01-01T00:00:00.000Z" },
      { id: "member-2", family_id: "family-1", user_id: "person-2", email: "other@example.com", display_name: "Other", added_at: "2026-01-01T00:00:00.000Z" },
    ]);
    cloudMocks.persistedEvents = [
      { id: "own-action", family_id: "family-1", cat_id: "cat-1", actor_user_id: "person-1", metric: "treats", amount_delta: 1, unit: "treats", detail: "Added 1 treat", occurred_at: new Date(now - 40_000).toISOString() },
      { id: "undone-action", family_id: "family-1", cat_id: "cat-1", actor_user_id: "person-2", metric: "treats", amount_delta: 1, unit: "treats", detail: "Added 1 treat", occurred_at: new Date(now - 30_000).toISOString() },
      { id: "undo-action", family_id: "family-1", cat_id: "cat-1", actor_user_id: "person-2", metric: "treats", amount_delta: -1, unit: "treats", detail: "Removed 1 treat", occurred_at: new Date(now - 20_000).toISOString() },
      { id: "other-active-action", family_id: "family-1", cat_id: "cat-1", actor_user_id: "person-2", metric: "treats", amount_delta: 2, unit: "treats", detail: "Added 2 treats", occurred_at: new Date(now - 10_000).toISOString() },
    ];
    localStorage.setItem("purrfect-notifications-seen-at:person-2", "123");
    localStorage.setItem("purrfect-notifications-seen-at", "456");

    const user = userEvent.setup();
    render(<App />);
    await waitFor(() => expect(cloudMocks.listCareEvents).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Care notifications" }).querySelector(".notification-badge")?.textContent).toBe("1");
    await user.click(await screen.findByRole("button", { name: "Care notifications" }));

    const recentCare = screen.getByRole("dialog", { name: "Recent care activity" });
    expect(within(recentCare).getByText("Other · Mochi")).not.toBeNull();
    expect(within(recentCare).getByText(/Added 2 treats/)).not.toBeNull();
    expect(within(recentCare).queryByText("Member · Mochi")).toBeNull();
    expect(within(recentCare).queryByText("Added 1 treat")).toBeNull();
    expect(within(recentCare).queryByText("Removed 1 treat")).toBeNull();
    expect(Number(localStorage.getItem("purrfect-notifications-seen-at:person-1"))).toBeGreaterThan(now - 60_000);
    expect(localStorage.getItem("purrfect-notifications-seen-at:person-2")).toBe("123");
    expect(localStorage.getItem("purrfect-notifications-seen-at")).toBe("456");
  });

  it("groups notifications under Today and Yesterday and reuses care menu event colors", async () => {
    const now = Date.now();
    cloudMocks.listFamilyMembers.mockResolvedValue([
      { id: "member-1", family_id: "family-1", user_id: "person-1", email: "member@example.com", display_name: "Member", added_at: "2026-01-01T00:00:00.000Z" },
      { id: "member-2", family_id: "family-1", user_id: "person-2", email: "other@example.com", display_name: "Other", added_at: "2026-01-01T00:00:00.000Z" },
    ]);
    cloudMocks.persistedEvents = [
      { id: "today", family_id: "family-1", cat_id: "cat-1", actor_user_id: "person-2", metric: "treats", amount_delta: 1, unit: "treats", detail: "Added 1 treat", occurred_at: new Date(now - 60_000).toISOString() },
      { id: "yesterday", family_id: "family-1", cat_id: "cat-1", actor_user_id: "person-2", metric: "kibble", amount_delta: 1, unit: "spoons", detail: "Added 1 spoon", occurred_at: new Date(now - 24 * 60 * 60 * 1000).toISOString() },
    ];
    const user = userEvent.setup();
    const { container } = render(<App />);

    await user.click(await screen.findByRole("button", { name: "Care notifications" }));
    const recentCare = screen.getByRole("dialog", { name: "Recent care activity" });
    expect(within(recentCare).getByRole("region", { name: "Today" })).not.toBeNull();
    expect(within(recentCare).getByRole("region", { name: "Yesterday" })).not.toBeNull();
    expect(within(recentCare).getAllByText("Other · Mochi")).toHaveLength(2);
    expect(within(recentCare).getByText(/Added 1 treat/).closest("li")?.querySelector(".notification-icon")?.classList.contains("treat-green")).toBe(true);
    expect(within(recentCare).getByText(/Added 1 spoon/).closest("li")?.querySelector(".notification-icon")?.classList.contains("kibble-brown")).toBe(true);

    await user.click(screen.getByRole("button", { name: "Cats" }));
    await user.click(await screen.findByRole("button", { name: /Care log/ }));
    const logIcons = container.querySelectorAll(".activity-log-list .activity-log-dot");
    expect([...logIcons].some((icon) => icon.classList.contains("treat-green"))).toBe(true);
  });

  it("refreshes shared data when the user pulls down from the top", async () => {
    render(<App />);
    await waitFor(() => expect(cloudMocks.listCareEvents).toHaveBeenCalledTimes(1));

    fireEvent.touchStart(window, { touches: [{ identifier: 1, clientX: 120, clientY: 10 }] });
    fireEvent.touchMove(window, { touches: [{ identifier: 1, clientX: 122, clientY: 100 }] });
    fireEvent.touchEnd(window, { changedTouches: [{ identifier: 1, clientX: 122, clientY: 100 }] });

    await waitFor(() => expect(cloudMocks.listCareEvents).toHaveBeenCalledTimes(2));
  });

  it("hydrates week-old localStorage data immediately while refreshing it from Supabase", async () => {
    const family = { id: "family-1", name: "My family", timezone: "Asia/Singapore" };
    const event = { id: "cached-event", family_id: "family-1", cat_id: "cat-1", actor_user_id: "person-1", metric: "treats", amount_delta: 2, unit: "treats", detail: "Added 2 treats", occurred_at: new Date().toISOString() };
    writeWorkspaceCache("person-1", {
      family,
      cats: [{ id: "cat-1", family_id: "family-1", name: "Mochi", color: "#79B8A9", photo_path: "family-1/cat-1/mochi.jpg", archived_at: null, initial: "M", photo: "https://storage.example/mochi.jpg" }],
      members: [{ id: "member-1", family_id: "family-1", user_id: "person-1", email: "member@example.com", display_name: "Member", added_at: "2026-01-01T00:00:00.000Z" }],
      targets: [],
      events: [event],
    });
    const cacheKey = "purrfect-workspace-v1:person-1";
    const cachedWorkspace = JSON.parse(localStorage.getItem(cacheKey) ?? "{}") as { savedAt: number };
    localStorage.setItem(cacheKey, JSON.stringify({ ...cachedWorkspace, savedAt: Date.now() - WORKSPACE_CACHE_TTL + 1000 }));
    let resolveFamily!: (value: typeof family) => void;
    cloudMocks.listCats.mockResolvedValueOnce([{ id: "cat-1", family_id: "family-1", name: "Fresh Mochi", color: "#79B8A9", photo_path: null, archived_at: null }]);
    cloudMocks.getMyFamily.mockImplementationOnce(() => new Promise((resolve) => { resolveFamily = resolve; }));
    const { container } = render(<App />);

    expect((await screen.findAllByRole("img", { name: "Mochi" }))[0].getAttribute("src")).toBe("https://storage.example/mochi.jpg");
    expect(container.querySelector(".big-tap-card .big-count")?.textContent).toContain("2");
    expect(cloudMocks.getMyFamily).toHaveBeenCalledTimes(1);

    resolveFamily(family);
    await waitFor(() => expect(cloudMocks.listCats).toHaveBeenCalledWith("family-1"));
    expect((await screen.findAllByRole("heading", { name: "Fresh Mochi" })).length).toBeGreaterThan(0);
  });

  it("refreshes family membership and cats when an invited member returns to the app", async () => {
    cloudMocks.getMyFamily.mockResolvedValueOnce(null);
    cloudMocks.listCats.mockResolvedValueOnce([{ id: "cat-1", family_id: "family-1", name: "Mochi", color: "#79B8A9", photo_path: "family-1/cat-1/mochi.jpg", archived_at: null }]);
    cloudMocks.getCatPhotoUrl.mockResolvedValue("https://storage.example/mochi.jpg");
    const { container } = render(<App />);
    expect(await screen.findByRole("heading", { name: "Your cats start with family" })).not.toBeNull();
    await waitFor(() => expect(supabase?.channel).toHaveBeenCalledWith("pending-family-person-1"));

    act(() => window.dispatchEvent(new Event("focus")));

    await waitFor(() => expect(cloudMocks.getMyFamily).toHaveBeenCalledTimes(2), { timeout: 5000 });
    expect((await screen.findAllByText("Mochi", {}, { timeout: 5000 })).length).toBeGreaterThan(0);
    expect(cloudMocks.getMyFamily).toHaveBeenCalledTimes(2);
    expect(cloudMocks.listCats).toHaveBeenCalledWith("family-1");
    expect(cloudMocks.getCatPhotoUrl).toHaveBeenCalledWith("family-1/cat-1/mochi.jpg");
    expect((await screen.findAllByRole("img", { name: "Mochi" })).length).toBeGreaterThan(0);
  });

  it("keeps quick taps visible when a stale server snapshot arrives", async () => {
    window.history.replaceState(null, "", "/?tab=care");
    const { container } = render(<App />);
    await screen.findByRole("heading", { name: "Mochi" });
    const user = userEvent.setup();
    const careTab = await screen.findByRole("button", { name: /^Care$/ });
    await waitFor(() => expect(careTab.hasAttribute("disabled")).toBe(false));
    await user.click(careTab);
    const tapButton = await screen.findByRole("button", { name: "Tap to add one" });
    await user.click(tapButton);
    await user.click(tapButton);
    expect(container.querySelector(".big-tap-card .big-count")?.textContent).toContain("2");
    await waitFor(() => expect(container.querySelector(".mobile-tracker .recent-care-entry")?.textContent).toContain("Added 2 treats"));
    const recentList = container.querySelector(".mobile-tracker .recent-care-list");
    expect(recentList?.querySelector(".recent-care-entry")?.textContent).toContain("Added 2 treats");
    expect(JSON.parse(localStorage.getItem("purrfect-care-event-outbox-v1:person-1") ?? "[]")).toHaveLength(2);
    expect(cloudMocks.recordCareEvents).not.toHaveBeenCalled();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + CARE_EVENT_BUFFER_MS);
    await act(async () => { window.dispatchEvent(new Event("online")); await Promise.resolve(); });
    vi.restoreAllMocks();
    expect(cloudMocks.recordCareEvents).toHaveBeenCalledTimes(1);
    expect(cloudMocks.recordCareEvents.mock.calls[0][0]).toHaveLength(2);
    expect(cloudMocks.recordCareEvents.mock.calls[0][0].map((event: Record<string, unknown>) => event.detail)).toEqual(["Added 1 treat", "Added 1 treat"]);
    await waitFor(() => expect(localStorage.getItem("purrfect-care-event-outbox-v1:person-1")).toBeNull());
    expect(recentList?.querySelector(".recent-care-entry")?.textContent).toContain("Added 2 treats");

    cloudMocks.returnStaleEvents = true;
    expect(cloudMocks.channelCallback).not.toBeNull();
    act(() => cloudMocks.channelCallback?.());
    await waitFor(() => expect(cloudMocks.listCareEvents).toHaveBeenCalledTimes(2), { timeout: 1500 });
    expect(cloudMocks.listCareEvents).toHaveBeenCalledTimes(2);
    expect(container.querySelector(".big-tap-card .big-count")?.textContent).toContain("2");
    expect(screen.getByRole("button", { name: /Who fed\?/ }).querySelector("span")?.textContent).toBe("2");

    cloudMocks.returnStaleEvents = false;
    act(() => cloudMocks.channelCallback?.());
    await waitFor(() => expect(cloudMocks.listCareEvents).toHaveBeenCalledTimes(3), { timeout: 1500 });
    expect(cloudMocks.listCareEvents).toHaveBeenCalledTimes(3);
    expect(container.querySelector(".big-tap-card .big-count")?.textContent).toContain("2");
    expect(screen.getByRole("button", { name: /Who fed\?/ }).querySelector("span")?.textContent).toBe("2");
  });

  it("keeps a batched Today row anchored to its first event time as more taps arrive", async () => {
    const now = Date.now();
    cloudMocks.persistedEvents = [
      { id: "early-treats", family_id: "family-1", cat_id: "cat-1", actor_user_id: "person-1", metric: "treats", amount_delta: 1, unit: "treats", detail: "Added 1 treat", occurred_at: new Date(now - 120_000).toISOString(), action_name_snapshot: "Dental treats", action_icon_snapshot: "treat", action_unit_snapshot: "treats" },
      { id: "later-kibble", family_id: "family-1", cat_id: "cat-1", actor_user_id: "person-1", metric: "kibble", amount_delta: 1, unit: "spoons", detail: "Added 1 spoon", occurred_at: new Date(now - 60_000).toISOString(), action_name_snapshot: "Kibble", action_icon_snapshot: "bowl", action_unit_snapshot: "spoons" },
    ];
    const { container } = render(<App />);
    await screen.findByRole("heading", { name: "Mochi" });
    const user = userEvent.setup();
    const careTab = await screen.findByRole("button", { name: /^Care$/ });
    await waitFor(() => expect(careTab.hasAttribute("disabled")).toBe(false));
    await user.click(careTab);
    await user.click(await screen.findByRole("button", { name: "Tap to add one" }));

    await waitFor(() => expect(container.querySelectorAll(".mobile-tracker .recent-care-entry")).toHaveLength(2));
    const rows = [...container.querySelectorAll(".mobile-tracker .recent-care-entry")];
    expect(rows[0].textContent).toContain("Kibble");
    expect(rows[1].textContent).toContain("Dental treats");
    expect(rows[1].textContent).toContain("Added 2 treats");
  });

  it("persists an undo as a reversal of the exact care event it undoes", async () => {
    render(<App />);
    const tap = await screen.findByRole("button", { name: "Tap to add one" });
    const user = userEvent.setup();
    await user.click(tap);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + CARE_EVENT_BUFFER_MS);
    await act(async () => { window.dispatchEvent(new Event("online")); await Promise.resolve(); });
    vi.restoreAllMocks();
    const savedOriginalEvent = cloudMocks.recordCareEvents.mock.calls[0][0][0] as Record<string, unknown>;

    expect(screen.getAllByRole("button", { name: /Undo recent care action/ })).toHaveLength(2);
    await user.click(screen.getAllByRole("button", { name: /Undo recent care action/ })[0]);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + CARE_EVENT_BUFFER_MS);
    await act(async () => { window.dispatchEvent(new Event("online")); await Promise.resolve(); });
    vi.restoreAllMocks();
    expect(cloudMocks.recordCareEvents).toHaveBeenCalledTimes(2);
    const undoEvent = cloudMocks.recordCareEvents.mock.calls[1][0][0] as Record<string, unknown>;
    expect(undoEvent.reverses_event_id).toBe(savedOriginalEvent.id);
  });

  it("removes an undone action from the local buffer instead of sending either event", async () => {
    render(<App />);
    const tap = await screen.findByRole("button", { name: "Tap to add one" });
    const user = userEvent.setup();
    await user.click(tap);
    await user.click(screen.getAllByRole("button", { name: /Undo recent care action/ })[0]);
    expect(screen.getByRole("button", { name: "Tap to add one" })).not.toBeNull();
    await act(async () => { window.dispatchEvent(new Event("online")); await Promise.resolve(); });
    expect(cloudMocks.recordCareEvents).not.toHaveBeenCalled();
  });
});
