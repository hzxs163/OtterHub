// functions/utils/cache.ts

// 文件缓存统一 TTL（秒）。下载响应与 HTTP 缓存共用同一值，
// 避免「文件下载 max-age=3600」与「文件缓存 7 天」不一致。
export const FILE_CACHE_MAX_AGE = 86400 * 7; // 7 天
// 缩略图 TTL
export const THUMB_CACHE_MAX_AGE = 86400 * 1; // 1 天
// API TTL
export const API_CACHE_MAX_AGE = 3600; // 1 小时

// 命名空间文本缓存（如 tgpath）的条目上限，超出时按 LRU 淘汰
export const NAMESPACE_CACHE_CAP = 200;

export const CACHE_CONFIG = {
  file: { maxAge: FILE_CACHE_MAX_AGE },
  thumb: { maxAge: THUMB_CACHE_MAX_AGE },
  api: { maxAge: API_CACHE_MAX_AGE },
} as const;

const CACHE_NAME = "otterhub-cache";
const INTERNAL_CACHE_ORIGIN = "https://otterhub.internal";

// 命名空间缓存清单前缀（KV）
const NS_MANIFEST_PREFIX = "oh:cache-manifest:";

// 懒加载 Cache 实例，避免重复代码
const getCache = () => caches.open(CACHE_NAME);

/**
 * 统一处理 Cache Key，支持 Request 或 URL 字符串，强制转换为 GET 请求
 */
export const createCacheKey = (reqOrUrl: Request | string): Request => {
  const url = typeof reqOrUrl === "string" ? reqOrUrl : reqOrUrl.url;
  return new Request(url, { method: "GET" });
};

export const createNamespacedCacheKey = (namespace: string, key: string) =>
  createCacheKey(
    `${INTERNAL_CACHE_ORIGIN}/${namespace}/${encodeURIComponent(key)}`
  );

// ==========================================
// 标准 HTTP 响应缓存
// ==========================================

export async function getFromCache(request: Request): Promise<Response | null> {
  const result = await (await getCache()).match(createCacheKey(request));
  return result ?? null;
}

export async function putToCache(
  request: Request,
  response: Response,
  type: keyof typeof CACHE_CONFIG,
  kv?: KVLike
) {
  // 忽略非成功状态和 Cache API 不支持的 206 状态
  if (!response.ok || response.status === 206) return;

  // 必须解构创建全新的 Response 对象，因为原始 response.headers 是不可变 (immutable) 的
  const newHeaders = new Headers(response.headers);
  newHeaders.set(
    "Cache-Control",
    `public, max-age=${CACHE_CONFIG[type].maxAge}`
  );

  const cachedResp = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders,
  });

  const cacheKey = createCacheKey(request);
  await (await getCache()).put(cacheKey, cachedResp);

  // 记录缓存 URL 到清单，供清除时使用
  // （Cache.keys() 在部分环境不可用）
  if (kv) {
    try {
      await recordCacheUrl(kv, cacheKey.url);
    } catch (error) {
      console.warn("[cache] recordCacheUrl failed:", error);
    }
  }
}

export async function deleteCache(request: Request) {
  await (await getCache()).delete(createCacheKey(request));
}

export async function deleteFileCache(origin: string, key: string) {
  await (await getCache()).delete(createCacheKey(`${origin}/file/${key}`));
}

// ==========================================
// 缓存 URL 清单（KV，用于清除）
// ==========================================

const CACHE_URLS_KEY = "oh:cache-urls";

async function readCacheUrls(kv: KVLike): Promise<string[]> {
  const raw = await kv.get(CACHE_URLS_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as string[];
  } catch {
    return [];
  }
}

async function recordCacheUrl(kv: KVLike, url: string): Promise<void> {
  const urls = await readCacheUrls(kv);
  if (urls.includes(url)) return;
  urls.push(url);
  // 清单本身也有上限，避免无限增长
  while (urls.length > 5000) urls.shift();
  await kv.put(CACHE_URLS_KEY, JSON.stringify(urls));
}

/**
 * 清空全部 HTTP 响应缓存。
 * 优先按 KV 清单逐条删除；清单为空时回退到 Cache.keys()。
 * 返回删除条数。
 */
export async function clearAllCache(kv?: KVLike): Promise<number> {
  const cache = await getCache();
  let deleted = 0;

  if (kv) {
    const urls = await readCacheUrls(kv);
    for (const url of urls) {
      if (await cache.delete(createCacheKey(url))) {
        deleted++;
      }
    }
    await kv.put(CACHE_URLS_KEY, JSON.stringify([]));
    // 同时清空命名空间缓存清单
    for (const ns of ["tgpath"]) {
      await kv.put(`${NS_MANIFEST_PREFIX}${ns}`, "[]");
    }
    return deleted;
  }

  try {
    const keys = await cache.keys();
    for (const req of keys) {
      if (await cache.delete(req)) deleted++;
    }
  } catch (error) {
    console.warn("[cache] clearAllCache failed:", error);
    return -1;
  }
  return deleted;
}

// ==========================================
// 内部纯文本/KV 缓存（带上限 + LRU 淘汰）
// ==========================================

type KVLike = {
  get(key: string): Promise<any>;
  put(key: string, value: any, options?: any): Promise<void>;
  delete(key: string): Promise<void>;
};

type ManifestEntry = { key: string; ts: number };

async function readManifest(kv: KVLike, ns: string): Promise<ManifestEntry[]> {
  const raw = await kv.get(`${NS_MANIFEST_PREFIX}${ns}`);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as ManifestEntry[];
  } catch {
    return [];
  }
}

async function writeManifest(
  kv: KVLike,
  ns: string,
  entries: ManifestEntry[]
): Promise<void> {
  await kv.put(`${NS_MANIFEST_PREFIX}${ns}`, JSON.stringify(entries));
}

/** 淘汰超出上限的最久未使用条目 */
async function evictNamespace(
  kv: KVLike,
  ns: string,
  cache: Cache
): Promise<void> {
  const manifest = await readManifest(kv, ns);
  if (manifest.length <= NAMESPACE_CACHE_CAP) return;

  // 按时间升序，淘汰最旧的超出部分
  const overflow = manifest.slice(0, manifest.length - NAMESPACE_CACHE_CAP);
  for (const e of overflow) {
    await cache.delete(createNamespacedCacheKey(ns, e.key));
  }
  const next = manifest.slice(manifest.length - NAMESPACE_CACHE_CAP);
  await writeManifest(kv, ns, next);
}

export async function getTextFromCache(
  kv: KVLike,
  namespace: string,
  key: string
): Promise<string | null> {
  const cached = await (
    await getCache()
  ).match(createNamespacedCacheKey(namespace, key));
  if (!cached) return null;

  // 更新访问时间（LRU）
  try {
    const manifest = await readManifest(kv, namespace);
    const idx = manifest.findIndex((e) => e.key === key);
    if (idx >= 0) {
      manifest[idx].ts = Date.now();
      manifest.sort((a, b) => a.ts - b.ts);
      await writeManifest(kv, namespace, manifest);
    }
  } catch {
    // LRU 更新失败不影响读取
  }

  return cached.text();
}

export async function putTextToCache(
  kv: KVLike,
  namespace: string,
  key: string,
  value: string,
  maxAge: number
): Promise<void> {
  const cache = await getCache();
  await cache.put(
    createNamespacedCacheKey(namespace, key),
    new Response(value, {
      headers: { "Cache-Control": `public, max-age=${maxAge}` },
    })
  );

  // 维护清单并淘汰
  const manifest = await readManifest(kv, namespace);
  const idx = manifest.findIndex((e) => e.key === key);
  if (idx >= 0) {
    manifest[idx].ts = Date.now();
  } else {
    manifest.push({ key, ts: Date.now() });
  }
  manifest.sort((a, b) => a.ts - b.ts);
  await writeManifest(kv, namespace, manifest);
  await evictNamespace(kv, namespace, cache);
}
