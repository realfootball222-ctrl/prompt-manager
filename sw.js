// Service Worker для Промт.ИИ (Этап 6)
// Стратегия Network-First для файлов приложения — правки на GitHub прилетают сразу,
// а при отсутствии интернета приложение мгновенно стартует из локального кэша.

const CACHE_NAME = "prompt-ai-shell-v1";

// Локальные файлы оболочки приложения
const APP_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./icon.svg",
  "./css/style.css",
  "./css/inspector.css",
  "./css/features.css",
  "./js/firebase.js",
  "./js/store.js",
  "./js/canvas.js",
  "./js/inspector.js",
  "./js/features.js",
  "./js/settings.js",
  "./js/app.js"
];

// Модули Firebase SDK (кэшируем отдельно, чтобы JS-импорты не падали в офлайне)
const FIREBASE_CDN_ASSETS = [
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js",
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js",
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js"
];

// Хосты, которые нельзя перехватывать (живые запросы к БД и Google Auth)
function shouldBypass(url) {
  const host = url.hostname;
  return (
    host.includes("firestore.googleapis.com") ||
    host.includes("identitytoolkit.googleapis.com") ||
    host.includes("securetoken.googleapis.com") ||
    host.includes("accounts.google.com") ||
    host.includes("googleapis.com") && !host.includes("fonts.googleapis.com")
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // Кэшируем каркас сайта
      await cache.addAll(APP_ASSETS);

      // Кэшируем SDK Firebase (ошибку сети при установке не делаем фатальной)
      await Promise.allSettled(
        FIREBASE_CDN_ASSETS.map((url) => cache.add(url))
      );

      // Сразу активируем свежую версию Service Worker без ожидания закрытия всех вкладок
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  if (shouldBypass(url)) return;

  // 1. Наши файлы на GitHub Pages: сначала сеть (свежие правки), при офлайне — кэш
  if (url.origin === self.location.origin) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const networkResp = await fetch(request);
          if (networkResp && networkResp.ok) {
            cache.put(request, networkResp.clone());
          }
          return networkResp;
        } catch {
          const cached = await cache.match(request);
          if (cached) return cached;
          if (request.mode === "navigate") {
            return cache.match("./index.html");
          }
          throw new Error("Offline and not cached");
        }
      })()
    );
    return;
  }

  // 2. Статичные файлы Firebase CDN и Google Fonts: сначала кэш (быстрее и работает без сети)
  if (
    url.hostname === "www.gstatic.com" ||
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com"
  ) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) return cached;

        const networkResp = await fetch(request);
        if (networkResp && (networkResp.ok || networkResp.type === "opaque")) {
          cache.put(request, networkResp.clone());
        }
        return networkResp;
      })()
    );
  }
});
