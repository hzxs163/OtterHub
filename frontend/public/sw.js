const CACHE_NAME = "otterhub-shell-v3";
const OFFLINE_URL = "/offline.html";
/** 静态资源缓存条目上限，防止旧 chunk 无限堆积 */
const STATIC_CACHE_LIMIT = 200;
const PRECACHE_URLS = [
  "/",
  "/login",
  OFFLINE_URL,
  "/manifest.webmanifest",
  "/favicon.ico",
  "/favicon.svg",
  "/apple-icon.png",
  "/icons/pwa-192.png",
  "/icons/pwa-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => {
            if (key !== CACHE_NAME) {
              return caches.delete(key);
            }
            return Promise.resolve(false);
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

function isStaticAsset(requestUrl, request) {
  if (request.headers.has("range")) {
    return false;
  }

  if (requestUrl.pathname.startsWith("/_next/")) {
    return true;
  }

  return [
    "/manifest.webmanifest",
    "/favicon.ico",
    "/favicon.svg",
    "/apple-icon.png",
    "/icons/pwa-192.png",
    "/icons/pwa-512.png",
  ].includes(requestUrl.pathname);
}

async function trimStaticCache(cache, keepUrl) {
  const keys = await cache.keys();
  if (keys.length <= STATIC_CACHE_LIMIT) return;
  // 按插入顺序删除最旧的
  const excess = keys.length - STATIC_CACHE_LIMIT;
  for (let i = 0; i < excess; i++) {
    if (keys[i].url !== keepUrl) {
      await cache.delete(keys[i]);
    }
  }
}

// 导航请求改为网络优先：在线时总能拿到最新 HTML（也就拿到最新 chunk 列表），
// 断网时回退缓存页面 / 离线页
async function handleNavigation(request) {
  const cache = await caches.open(CACHE_NAME);

  try {
    const response = await fetch(request);
    if (response.ok) {
      cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const cachedPage = await cache.match(request);
    if (cachedPage) {
      return cachedPage;
    }

    const offlinePage = await cache.match(OFFLINE_URL);
    if (offlinePage) {
      return offlinePage;
    }

    throw error;
  }
}

// 静态资源（/_next/ 指纹文件）：缓存兜底 + 后台更新（stale-while-revalidate）。
// 带 hash 的文件内容不会变，但部署后旧的 chunk 不再被引用，靠上限淘汰。
async function handleStaticAsset(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);

  if (cached) {
    void fetch(request)
      .then((response) => {
        if (response.ok) {
          cache.put(request, response.clone());
        }
      })
      .catch(() => undefined);

    return cached;
  }

  const response = await fetch(request);
  if (response.ok) {
    await cache.put(request, response.clone());
    await trimStaticCache(cache, request.url);
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;

  if (request.method !== "GET") {
    return;
  }

  const requestUrl = new URL(request.url);

  if (requestUrl.origin !== self.location.origin) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }

  if (isStaticAsset(requestUrl, request)) {
    event.respondWith(handleStaticAsset(request));
  }
});
