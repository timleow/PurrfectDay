const SHELL_CACHE = "purrfectday-shell-v2";
const ASSET_CACHE = "purrfectday-assets-v2";
const APP_SHELL = ["/", "/site.webmanifest?v=2", "/favicon.svg?v=2", "/cat-mark.png", "/apple-touch-icon.png?v=2", "/icon-192.png?v=2", "/icon-512.png?v=2"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("purrfectday-") && name !== SHELL_CACHE && name !== ASSET_CACHE).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    const refreshShell = fetch(request, { cache: "no-cache" }).then(async (response) => {
      if (response.ok && !response.redirected && new URL(response.url).origin === self.location.origin) {
        const cache = await caches.open(SHELL_CACHE);
        await cache.put("/", response.clone());
      }
      return response;
    }).catch(() => null);
    event.waitUntil(refreshShell.then(() => undefined));
    event.respondWith((async () => (await caches.match("/")) || (await refreshShell) || Response.error())());
    return;
  }

  const isStaticAsset = ["script", "style", "image", "font"].includes(request.destination)
    || url.pathname === "/site.webmanifest";
  if (!isStaticAsset) return;

  event.respondWith((async () => {
    const cache = await caches.open(ASSET_CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && response.type === "basic") await cache.put(request, response.clone());
    return response;
  })());
});

self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data?.json() ?? {}; } catch { payload = { body: event.data?.text() ?? "A new care update is available." }; }
  event.waitUntil(self.registration.showNotification(payload.title ?? "PurrfectDay", {
    body: payload.body ?? "A family member logged a care update.",
    icon: "/icon-192.png?v=2",
    badge: "/favicon.svg?v=2",
    tag: payload.tag ?? "purrfectday-care-update",
    data: { url: payload.url ?? "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url ?? "/", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find((client) => "focus" in client);
    if (existing) {
      await existing.navigate(target);
      return existing.focus();
    }
    return self.clients.openWindow(target);
  })());
});
