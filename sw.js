// Service Worker для Промт.ИИ (v3 — добавлена вкладка «Правки»)
// Стратегия Network-First с таймаутом 2.5с: при хорошем интернете правки с GitHub
// прилетают сразу, а в офлайне или на слабой связи приложение мгновенно берёт кэш.

const CACHE_NAME = "prompt-ai-shell-v3";

// Локальные файлы оболочки приложения
const APP_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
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

// Модули Firebase SDK (кэшируем отдельно, чтобы JS-импорты работали в офлайне)
const FIREBASE_CDN_ASSETS = [
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js",
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js",
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js"
];

// Запрос в сеть с таймаутом, чтобы при слабом сигнале не ждать ответа по 30 секунд
function fetchWithTimeout(request, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Network timeout")), timeoutMs);
    fetch(request)
      .then((resp) => {
        clearTimeout(timer);
        resolve(resp);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

// Хосты, которые нельзя перехватывать (живые запросы к БД и Google Auth)
function shouldBypass(url) {
  const host = url.hostname;
  return (
    host.includes("firestore.googleapis.com") ||
    host.includes("identitytoolkit.googleapis.com") ||
    host.includes("securetoken.googleapis.com") ||
    host.includes("accounts.google.com") ||
    (host.includes("googleapis.com") && !host.includes("fonts.googleapis.com"))
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(APP_ASSETS);
      await Promise.allSettled(
        FIREBASE_CDN_ASSETS.map((url) => cache.add(url))
      );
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

  // 1. Файлы нашего сайта: сеть (до 2.5с) -> при офлайне мгновенно кэш
  if (url.origin === self.location.origin) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const networkResp = await fetchWithTimeout(request, 2500);
          if (networkResp && networkResp.ok) {
            cache.put(request, networkResp.clone());
          }
          return networkResp;
        } catch {
          const cached = await cache.match(request, { ignoreSearch: true });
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

  // 2. Статика Firebase SDK и шрифты Google: сначала кэш (работает без сети)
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
