// Self-cleaning service worker: removes legacy caches and unregisters itself
// so Vite dev/HMR bundles and React instances never get stale-cached.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => caches.delete(key)));
      } catch {
        // Ignore cache cleanup errors
      }
      try {
        await self.registration.unregister();
      } catch {
        // Ignore unregister errors
      }
      try {
        await self.clients.claim();
      } catch {
        // Ignore claim errors
      }
    })(),
  );
});
